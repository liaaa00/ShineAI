'use strict';
// Drives a real model turn for a resident expert and records the real answer.
//
// This is the part that must not be faked: the expert's reply is whatever the
// model actually produced in its session. The flow is
//   sendMessage → wait for the session to leave "running" → read the newest
//   assistant message → store it as a resident event.
// If any step fails, the failure is stored as an event carrying the real error so
// the user sees what happened instead of a silent gap.
const crypto = require('node:crypto');

const TURN_TIMEOUT_MS = 5 * 60 * 1000;
const POLL_MS = 700;

const RUNNING = new Set(['running', 'starting']);
const TERMINAL = new Set(['done', 'completed', 'waiting_input', 'failed', 'error', 'cancelled', 'terminated', 'sleeping', 'paused', 'waiting_approval', 'idle']);
const NON_ANSWER_PART_TYPES = new Set(['tool_use', 'tool_result', 'thinking', 'reasoning']);

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(part => {
        if (typeof part === 'string') return part;
        if (!part || typeof part !== 'object') return '';
        if (typeof part.type === 'string' && NON_ANSWER_PART_TYPES.has(part.type)) return '';
        return part.text || part.content || '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function messageIdOf(message) {
  const raw = message?.id ?? message?.messageId ?? message?.uuid;
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  return text || null;
}

function messageTurnIdOf(message) {
  const raw = message?.turnId ?? message?.metadata?.turnId ?? message?.resident?.turnId;
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  return text || null;
}

function messageSignatureOf(message) {
  return [
    String(message?.role || ''),
    textOf(message?.content).trim(),
    String(message?.timestamp || message?.createdAt || ''),
  ].join('\0');
}

function captureBaseline(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const ids = new Set();
  let lastId = null;
  const signatures = [];
  const signatureCounts = new Map();
  for (const message of list) {
    const id = messageIdOf(message);
    if (id) {
      ids.add(id);
      lastId = id;
    }
    const sig = messageSignatureOf(message);
    signatures.push(sig);
    signatureCounts.set(sig, (signatureCounts.get(sig) || 0) + 1);
  }
  return { count: list.length, ids, lastId, signatures, signatureCounts };
}

function candidateMessagesForTurn(list, baseline) {
  if (!baseline) return { candidates: list, provenNew: false };
  if (baseline.lastId) {
    let anchor = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (messageIdOf(list[i]) === baseline.lastId) {
        anchor = i;
        break;
      }
    }
    if (anchor >= 0) {
      return {
        candidates: list.slice(anchor + 1).filter(m => {
          const id = messageIdOf(m);
          return !id || !baseline.ids.has(id);
        }),
        provenNew: true,
      };
    }
    // Anchor scrolled out of the read window: trust only messages carrying a
    // genuinely new id; messages without an id fall back to strict timestamp checks.
    const byNewId = list.filter(m => {
      const id = messageIdOf(m);
      return Boolean(id && !baseline.ids.has(id));
    });
    if (byNewId.length) return { candidates: byNewId, provenNew: true };
  }

  // No stable ids in baseline: if the existing prefix is intact, slice after it.
  if (baseline.count === 0) {
    return { candidates: list, provenNew: true };
  }
  if (list.length >= baseline.count) {
    let prefixMatches = true;
    for (let i = 0; i < baseline.count; i += 1) {
      if (messageSignatureOf(list[i]) !== baseline.signatures[i]) {
        prefixMatches = false;
        break;
      }
    }
    if (prefixMatches) {
      return { candidates: list.slice(baseline.count), provenNew: true };
    }
  }

  // Fallback when baseline had no stable ids and the prefix was trimmed:
  // subtract seen signatures and require strict timestamps (>= since).
  const remaining = new Map(baseline.signatureCounts);
  const candidates = [];
  for (const message of list) {
    const id = messageIdOf(message);
    if (id && baseline.ids.has(id)) continue;
    const sig = messageSignatureOf(message);
    const seen = remaining.get(sig) || 0;
    if (seen > 0) {
      remaining.set(sig, seen - 1);
      continue;
    }
    candidates.push(message);
  }
  return { candidates, provenNew: false };
}

// Picks the newest assistant message produced by this turn.
// Prefers an explicit turnId match, then messages proven new after the pre-send
// baseline, and finally falls back to strict timestamps (>= since). Never
// recycles a pre-turn or timestamp-less historical reply.
function newestAnswerSince(messages, since, options = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const turnId = typeof options?.turnId === 'string' && options.turnId.trim() ? options.turnId.trim() : null;

  if (turnId) {
    let tagged = null;
    for (const message of list) {
      if (!message || message.role !== 'assistant') continue;
      if (messageTurnIdOf(message) !== turnId) continue;
      const text = textOf(message.content).trim();
      if (!text) continue;
      const at = Date.parse(message.timestamp || message.createdAt || '');
      const resolvedAt = Number.isFinite(at) ? at : since;
      if (!tagged || resolvedAt >= tagged.at) {
        tagged = { text, at: resolvedAt, id: messageIdOf(message) };
      }
    }
    if (tagged) return tagged;
  }

  const { candidates, provenNew } = candidateMessagesForTurn(list, options?.baseline || null);
  let best = null;
  for (const message of candidates) {
    if (!message || message.role !== 'assistant') continue;
    const text = textOf(message.content).trim();
    if (!text) continue;
    const at = Date.parse(message.timestamp || message.createdAt || '');
    if (provenNew) {
      // Even within the post-baseline slice, reject messages with a timestamp
      // clearly older than the turn start (e.g. out-of-order history backfill).
      if (Number.isFinite(at) && at < since) continue;
      const resolvedAt = Number.isFinite(at) ? at : since;
      if (!best || resolvedAt >= best.at) best = { text, at: resolvedAt, id: messageIdOf(message) };
    } else {
      // Without a baseline proving this message is new, require a real timestamp
      // at or after the turn start so undated or prior replies are never reused.
      if (!Number.isFinite(at) || at < since) continue;
      if (!best || at >= best.at) best = { text, at, id: messageIdOf(message) };
    }
  }
  return best;
}

function createRunner(context, store, notify) {
  const sessionManager = context?.sessionManagerV2;
  const database = context?.database;
  const log = context?.logger || console;

  const sessionStatus = id => {
    try {
      const session = sessionManager?.getSession?.(id);
      if (session?.status) return session.status;
      const row = database?.getSession?.(id);
      return row?.status || null;
    } catch { return null; }
  };

  const readMessages = id => {
    try {
      const live = sessionManager?.getConversation?.(id);
      if (Array.isArray(live) && live.length) return live;
    } catch { /* fall through to the database */ }
    try {
      const rows = database?.getConversationMessages?.(id, 40);
      if (Array.isArray(rows)) return rows;
    } catch { /* nothing readable */ }
    return [];
  };

  const waitForTurn = async (sessionId, deadline) => {
    // A turn may not have flipped to "running" yet when this starts, so the status
    // is sampled until it has been seen running and then left the running state.
    let sawRunning = false;
    while (Date.now() < deadline) {
      const status = sessionStatus(sessionId);
      if (RUNNING.has(status)) sawRunning = true;
      else if (sawRunning || TERMINAL.has(status)) return status;
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
    return 'timeout';
  };

  // Runs one question against the expert's own session and stores the answer.
  async function ask({ agentInstanceId, sessionId, question, kind = 'consulted', turnId: explicitTurnId }) {
    if (!sessionManager?.sendMessage) return { error: 'session-api-unavailable' };
    if (!sessionId) return { error: 'no-session' };
    const turnId = (typeof explicitTurnId === 'string' && explicitTurnId.trim())
      ? explicitTurnId.trim()
      : `resident-turn-${crypto.randomUUID()}`;
    const startedAt = Date.now();
    const beforeMessages = readMessages(sessionId);
    const baseline = captureBaseline(beforeMessages);
    try {
      await sessionManager.sendMessage(sessionId, question, { resident: { agentInstanceId, kind, turnId }, turnId });
    } catch (error) {
      store.addEvent({
        agentInstanceId, kind, sessionId, role: 'system',
        text: '发送失败：' + (error instanceof Error ? error.message : String(error)),
        unread: true,
        payload: { turnId },
      });
      notify?.({ action: 'timeline-updated', agentInstanceId });
      return { error: 'send-failed', turnId };
    }

    const status = await waitForTurn(sessionId, startedAt + TURN_TIMEOUT_MS);
    if (status === 'timeout') {
      store.addEvent({
        agentInstanceId, kind, sessionId, role: 'system', unread: true,
        text: '这一轮超过 5 分钟还没结束，先不写入回答。',
        payload: { turnId },
      });
      notify?.({ action: 'timeline-updated', agentInstanceId });
      return { error: 'turn-timeout', status, turnId };
    }

    const messages = readMessages(sessionId);
    const answer = newestAnswerSince(messages, startedAt, { baseline, turnId });
    if (!answer) {
      // No assistant message and no exception: report the real outcome, which may
      // be a turn that ended without producing text (cancelled, or tool-only).
      const added = candidateMessagesForTurn(messages, baseline).candidates.length;
      store.addEvent({
        agentInstanceId, kind, sessionId, role: 'system', unread: true,
        text: `这一轮结束了（${status || 'unknown'}），但没有产生可读的回答；已新增 ${added} 条消息。`,
        payload: { status, turnId },
      });
      notify?.({ action: 'timeline-updated', agentInstanceId });
      return { error: 'no-answer', status, turnId };
    }

    const stored = store.addEvent({
      agentInstanceId, kind, sessionId, role: 'assistant', text: answer.text, unread: true,
      payload: {
        status,
        at: new Date(answer.at).toISOString(),
        turnId,
        ...(answer.id ? { messageId: answer.id } : {}),
      },
    });
    notify?.({ action: 'timeline-updated', agentInstanceId });
    log.info?.('[resident] answer recorded for ' + agentInstanceId + ' (' + answer.text.length + ' chars)');
    return { event: stored.event, status, turnId };
  }

  // Creates the expert's dedicated session the first time it is needed, so the
  // conversation has a stable home that survives app restarts.
  async function ensureSession({ agentInstanceId, displayName, providerId, workingDirectory }) {
    const existing = store.agentByInstance(agentInstanceId);
    if (existing?.session_id) {
      try {
        if (sessionManager?.getSession?.(existing.session_id)) return existing.session_id;
        if (database?.getSession?.(existing.session_id)) return existing.session_id;
      } catch { /* recreate below */ }
    }
    // The session manager is the only place a session can be created; when it is
    // absent the caller stores "no-session" instead of failing silently.
    const manager = context?.sessionManagerV2;
    if (!manager?.createSession) return null;
    let provider = null;
    try {
      provider = context?.providerById?.(providerId) || context?.defaultProvider?.() || null;
    } catch { provider = null; }
    let id = null;
    try {
      id = manager.createSession({
        name: `常驻专家 · ${displayName}`,
        providerId: providerId || provider?.id || 'claude-code',
        workingDirectory: workingDirectory || context.defaultWorkingDirectory || process.cwd(),
        sessionType: 'resident',
      }, provider);
    } catch (error) {
      log.warn?.('[resident] could not create a session:', error instanceof Error ? error.message : String(error));
      return null;
    }
    if (!id) return null;
    try { await manager.waitForSessionReady?.(id, 60000); } catch { /* readiness is advisory */ }
    store.setSession(agentInstanceId, id);
    return id;
  }

  return { ask, ensureSession, sessionStatus, readMessages, newestAnswerSince, captureBaseline };
}

module.exports = { createRunner, newestAnswerSince, captureBaseline, textOf, TURN_TIMEOUT_MS };
