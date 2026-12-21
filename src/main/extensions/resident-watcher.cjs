'use strict';
// Watches running sessions and proposes proactive alerts for a resident expert.
//
// This module only *detects* candidates; it never decides to interrupt. Every
// candidate goes through the resident gate (autonomy → quiet hours → snooze →
// duplicate → budget), which lives in resident-store.cjs, so a finding that the
// user should not be told about is recorded as suppressed with its reason rather
// than dropped.
//
// Two findings are produced from data the app already owns:
//   session_stuck  — running with no new conversation activity for N minutes
//   session_error  — the session ended with a non-zero exit code
// Nothing is inferred about code quality or intent; the text states only the
// observed fact, and the expert's session can then be asked for a real diagnosis.
const { judge } = require('./resident-judge.cjs');

const DEFAULT_STUCK_MINUTES = 20;
const ERROR_GRACE_MS = 60 * 1000;
const MAX_SESSIONS_PER_TICK = 200;

const textOf = content => {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => (typeof part === 'string' ? part : part?.text || '')).filter(Boolean).join('\n');
  }
  return '';
};

// A session is "stuck" when it is still running but nothing has happened for a
// while. The threshold is minutes, not a judgement about the work.
function isStuck(session, lastActivityAt, now, thresholdMs) {
  if (!session || session.status !== 'running') return false;
  if (!Number.isFinite(lastActivityAt)) return false;
  return now - lastActivityAt >= thresholdMs;
}

// An error is reported once, shortly after the session ended, so a long-dead
// session does not produce an alert every tick.
function isFreshError(session, now, graceMs = ERROR_GRACE_MS) {
  if (!session) return false;
  if (session.status !== 'failed' && session.status !== 'cancelled') return false;
  if (session.exit_code === 0 || session.exit_code === null) return false;
  const endedAt = Date.parse(session.ended_at || '');
  if (!Number.isFinite(endedAt)) return false;
  return now - endedAt <= graceMs;
}

function fingerprintFor(kind, sessionId, extra = '') {
  return kind + ':' + sessionId + (extra ? ':' + extra : '');
}

function createWatcher(context, store, notify, options = {}) {
  const database = context?.database;
  const stuckMinutes = Math.max(5, Number(options.stuckMinutes) || DEFAULT_STUCK_MINUTES);
  const log = context?.logger || console;
  let ticking = false;

  const listSessions = () => {
    try {
      const rows = database?.getAllSessions?.({ limit: MAX_SESSIONS_PER_TICK, lean: true });
      if (Array.isArray(rows)) return rows;
    } catch { /* fall through */ }
    return [];
  };

  // The DB row keeps the coarse status; the live manager knows the real one.
  const statusOf = session => {
    try {
      const live = context?.sessionManagerV2?.getSession?.(session.id);
      if (live?.status) return live.status;
    } catch { /* use the row */ }
    return session.status;
  };

  const lastActivityOf = session => {
    // Conversation timestamps are the honest source: a session can be "running"
    // for an hour while a long build keeps producing messages.
    try {
      const messages = database?.getConversationMessages?.(session.id, 1);
      const last = Array.isArray(messages) && messages.length ? messages[messages.length - 1] : null;
      const fromMessage = Date.parse(last?.timestamp || last?.createdAt || '');
      if (Number.isFinite(fromMessage)) return fromMessage;
    } catch { /* fall back to the row */ }
    const started = Date.parse(session.started_at || '');
    return Number.isFinite(started) ? started : NaN;
  };

  const describe = (kind, session) => {
    const name = String(session.name || session.id).slice(0, 80);
    if (kind === 'session_stuck') {
      return {
        text: `会话「${name}」已经 ${stuckMinutes} 分钟没有新动静了，可能卡住了。`,
        zh: true,
      };
    }
    return {
      text: `会话「${name}」异常结束（退出码 ${session.exit_code}）。`,
      zh: true,
    };
  };

  // Builds the candidate list without writing anything; exported for tests.
  function detect(now = Date.now()) {
    const threshold = stuckMinutes * 60000;
    const candidates = [];
    for (const session of listSessions()) {
      if (!session?.id) continue;
      if (String(session.id).startsWith('resident:')) continue; // never watch ourselves
      const status = statusOf(session);
      const view = { ...session, status };
      if (view.status === 'running' && isStuck(view, lastActivityOf(session), now, threshold)) {
        candidates.push({
          kind: 'session_stuck',
          type: 'session_stuck',
          sessionId: session.id,
          fingerprint: fingerprintFor('session_stuck', session.id, String(Math.floor(now / threshold))),
          ...describe('session_stuck', session),
        });
      } else if (isFreshError(view, now)) {
        candidates.push({
          kind: 'session_error',
          type: 'session_error',
          sessionId: session.id,
          fingerprint: fingerprintFor('session_error', session.id, String(session.exit_code)),
          ...describe('session_error', session),
        });
      }
    }
    return candidates;
  }

  // Routes each candidate through the gate. `report` is the same handler the IPC
  // channel uses, so both paths share one policy.
  async function tick({ report, now = Date.now(), judgeCandidate = null } = {}) {
    if (ticking) return { skipped: 'busy' };
    ticking = true;
    const result = { detected: 0, delivered: 0, suppressed: 0, errors: 0 };
    try {
      const agents = store.agents().filter(agent => agent.enabled);
      if (!agents.length || typeof report !== 'function') return result;
      const candidates = detect(now);
      result.detected = candidates.length;
      for (const candidate of candidates) {
        // One judgement per finding, not per expert: the question "is this worth
        // interrupting about" has the same answer for everyone who follows you.
        let verdict = null;
        const judgeFn = typeof judgeCandidate === 'function' ? judgeCandidate : options.judgeCandidate;
        if (typeof judgeFn === 'function') {
          try {
            verdict = await judgeFn(candidate);
          } catch (error) {
            verdict = { skipped: 'judge-error' };
            log.warn?.('[resident] judge failed:', error instanceof Error ? error.message : String(error));
          }
        }
        result.judged = (result.judged || 0) + (verdict && !verdict.skipped ? 1 : 0);
        if (verdict && verdict.skipped) result.judgeSkipped = (result.judgeSkipped || 0) + 1;
        if (verdict && !verdict.skipped && verdict.interrupt === false) {
          // The model said no: record why, without spending the interruption budget.
          result.suppressed += 1;
          for (const agent of agents) {
            try {
              await report({
                agentInstanceId: agent.agent_instance_id,
                type: candidate.type,
                text: candidate.text,
                fingerprint: candidate.fingerprint,
                sessionId: candidate.sessionId,
                preSuppressed: 'judge_silent',
                preSuppressedReason: verdict.reason,
              });
            } catch { /* recorded as best effort */ }
          }
          continue;
        }
        // Every resident expert gets the finding; the gate decides per expert.
        for (const agent of agents) {
          try {
            const outcome = await report({
              agentInstanceId: agent.agent_instance_id,
              type: candidate.type,
              text: candidate.text,
              fingerprint: candidate.fingerprint,
              sessionId: candidate.sessionId,
            });
            if (outcome?.suppressed) result.suppressed += 1;
            else if (outcome?.event) result.delivered += 1;
          } catch (error) {
            result.errors += 1;
            log.warn?.('[resident] watcher report failed:', error instanceof Error ? error.message : String(error));
          }
        }
      }
      notify?.({ action: 'watcher-tick', ...result });
      return result;
    } finally {
      ticking = false;
    }
  }

  return { detect, tick, isStuck, isFreshError, statusOf, lastActivityOf, stuckMinutes };
}

module.exports = { createWatcher, isStuck, isFreshError, fingerprintFor, DEFAULT_STUCK_MINUTES };
