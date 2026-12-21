'use strict';
// IPC surface for resident experts, plus the proactive alerting pipeline.
//
// Two rules govern this module:
//   1. An "answer" is only ever a real assistant message read back from the
//      expert's session. `send` therefore waits for the turn and stores what the
//      model actually said, or stores the real failure.
//   2. A proactive alert is only created when it passes the gate (autonomy → quiet
//      hours → snooze → duplicate → budget). A refused alert is recorded with its
//      reason, so "why didn't it tell me" has an answer.
const { migrate, createStore, canSpeakFirst, CONSULT_KINDS, PROACTIVE_TYPES } = require('./resident-store.cjs');
const { createRunner } = require('./resident-runner.cjs');
const { createWatcher } = require('./resident-watcher.cjs');
const { judge } = require('./resident-judge.cjs');

const channel = name => 'resident:' + name;

function register(context) {
  const electron = require('electron');
  const database = context?.database;
  const db = database?.getDb?.();
  if (!db) {
    console.warn('[resident] database unavailable; resident experts stay disabled');
    return { available: false };
  }
  migrate(db);
  const store = createStore(db);

  const broadcast = payload => {
    for (const window of electron.BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue;
      try { window.webContents.send(channel('changed'), payload); } catch { /* window closing */ }
    }
  };
  const runner = createRunner(context, store, broadcast);

  const handle = (name, action) => electron.ipcMain.handle(channel(name), async (event, ...args) => {
    try { return { ok: true, data: await action(event, ...args) }; }
    catch (error) {
      console.error('[resident] ' + name + ' failed:', error);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // ---- membership -------------------------------------------------------
  handle('list', () => ({ agents: store.agents(), available: true }));

  handle('set', (_event, input) => {
    const result = store.addAgent(input);
    if (result.error) return { error: result.error };
    broadcast({ action: 'set', agent: result.agent });
    return { agent: result.agent };
  });

  handle('unset', (_event, id) => {
    const result = store.removeAgent(String(id || ''));
    if (result.error) return { error: result.error };
    broadcast({ action: 'unset', id });
    return result;
  });

  // Accepts either the row id or the agent instance id: both identify one expert,
  // and callers should not have to know which one they hold.
  handle('update', (_event, id, patch) => {
    const key = String(id || '');
    const row = store.agentById(key) || store.agentByInstance(key);
    if (!row) return { error: 'not-found' };
    const result = store.updateAgent(row.id, patch);
    if (result.error) return { error: result.error };
    broadcast({ action: 'update', agent: result.agent });
    return { agent: result.agent };
  });

  // ---- conversation -----------------------------------------------------
  handle('timeline', (_event, agentInstanceId, query) => ({
    events: store.timeline(String(agentInstanceId || ''), query || {}),
    unread: store.unreadCount(String(agentInstanceId || '')),
  }));

  handle('mark-read', (_event, ids) => {
    const result = store.markRead(ids);
    broadcast({ action: 'mark-read' });
    return result;
  });

  // Records the user's turn immediately, then runs the real turn. The reply that
  // lands in the timeline is the session's actual assistant message.
  handle('send', async (_event, agentInstanceId, text) => {
    const instanceId = String(agentInstanceId || '');
    const body = String(text || '').trim();
    if (!body) return { error: 'empty-message' };
    const agent = store.agentByInstance(instanceId);
    if (!agent) return { error: 'not-resident' };
    if (!agent.enabled) return { error: 'disabled' };

    const recorded = store.addEvent({ agentInstanceId: instanceId, kind: 'consulted', role: 'user', text: body });
    if (recorded.error) return { error: recorded.error };
    broadcast({ action: 'sent', agentInstanceId: instanceId });

    const sessionId = agent.session_id || await runner.ensureSession({
      agentInstanceId: instanceId,
      displayName: agent.display_name,
      providerId: context?.defaultProviderId,
      workingDirectory: context?.defaultWorkingDirectory,
    });
    if (!sessionId) {
      // No session means no answer can exist; say so instead of pretending.
      store.addEvent({
        agentInstanceId: instanceId, kind: 'consulted', role: 'system', unread: true,
        text: '没有可用的会话，这条问题只存了下来，没有得到回答。',
      });
      broadcast({ action: 'timeline-updated', agentInstanceId: instanceId });
      return { event: recorded.event, answered: false, error: 'no-session' };
    }

    const outcome = await runner.ask({ agentInstanceId: instanceId, sessionId, question: body, kind: 'consulted' });
    return { event: recorded.event, answered: !outcome.error, outcome };
  });

  // Stores an event supplied by another surface. Kept for the session bridge and
  // for tests; it never synthesises text.
  handle('record', (_event, input) => {
    const result = store.addEvent({ ...input, unread: input?.unread !== false });
    if (result.error) return { error: result.error };
    broadcast({ action: 'timeline-updated', agentInstanceId: String(input?.agentInstanceId || '') });
    return { event: result.event };
  });

  // ---- settings ---------------------------------------------------------
  handle('get-settings', (_event, agentInstanceId) => ({
    ...store.settingsFor(String(agentInstanceId || '')),
    alertsToday: store.alertsToday(String(agentInstanceId || '')),
    types: PROACTIVE_TYPES,
  }));

  handle('update-settings', (_event, agentInstanceId, patch) => {
    const instanceId = String(agentInstanceId || '');
    const next = store.writeSettings(instanceId, patch);
    broadcast({ action: 'settings-updated', agentInstanceId: instanceId });
    return { ...next, alertsToday: store.alertsToday(instanceId) };
  });

  // "Don't disturb me for the rest of today" — an explicit snooze, not a mute that
  // silently persists into tomorrow.
  handle('snooze', (_event, agentInstanceId, until) => {
    const instanceId = String(agentInstanceId || '');
    const next = store.writeSettings(instanceId, { snoozedUntil: until || endOfToday() });
    broadcast({ action: 'settings-updated', agentInstanceId: instanceId });
    return { ...next, alertsToday: store.alertsToday(instanceId) };
  });

  // ---- proactive --------------------------------------------------------
  // Records one candidate alert. The gate decides whether the user sees it; the
  // refusal reason is written to the event so the "why" is inspectable.
  // The single gate implementation. Both the IPC channel and the background
  // watcher call this, so a finding cannot bypass the policy by using the other
  // entry point.
  function reportProactive(input) {
    const instanceId = String(input?.agentInstanceId || '');
    const agent = store.agentByInstance(instanceId);
    if (!agent) return { error: 'not-resident' };
    // A finding the judge already rejected is recorded but never shown. It is kept
    // (rather than dropped) so "why was this quiet" stays answerable.
    if (input?.preSuppressed) {
      const event = store.addEvent({
        agentInstanceId: instanceId, kind: 'proactive', role: 'system', unread: false,
        text: String(input?.text || ''),
        payload: {
          type: input?.type, fingerprint: input?.fingerprint,
          suppressed: input.preSuppressed, reason: String(input?.preSuppressedReason || ''),
          sessionId: input?.sessionId || null,
        },
      }).event;
      broadcast({ action: 'suppressed', agentInstanceId: instanceId, reason: input.preSuppressed });
      return { suppressed: input.preSuppressed, event };
    }
    const settings = { ...store.settingsFor(instanceId), autonomy: agent.autonomy };
    if (!settings.enabledTypes.includes(String(input?.type || ''))) return { error: 'type_disabled' };
    const gate = store.gateProactive({
      agentInstanceId: instanceId,
      fingerprint: input?.fingerprint,
      settings,
      now: Date.now(),
    });
    if (!gate.allowed) {
      const event = store.addEvent({
        agentInstanceId: instanceId, kind: 'proactive', role: 'system', unread: false,
        text: String(input?.text || ''),
        payload: { type: input?.type, fingerprint: input?.fingerprint, suppressed: gate.reason, sessionId: input?.sessionId || null },
      }).event;
      broadcast({ action: 'suppressed', agentInstanceId: instanceId, reason: gate.reason });
      return { suppressed: gate.reason, event };
    }
    const event = store.addEvent({
      agentInstanceId: instanceId, kind: 'proactive', role: 'assistant', unread: true,
      text: String(input?.text || ''),
      payload: { type: input?.type, fingerprint: input?.fingerprint, sessionId: input?.sessionId || null },
    }).event;
    broadcast({ action: 'proactive', agentInstanceId: instanceId, event });
    return { event, alertsToday: store.alertsToday(instanceId) };
  }

  handle('proactive', (_event, input) => reportProactive(input));

  // Sends an already-created alert into the session it is about. The message is
  // the alert's own text, so what the session receives is what the user saw.
  handle('deliver', async (_event, eventId) => {
    const row = db.prepare('SELECT * FROM resident_events WHERE id = ?').get(String(eventId || ''));
    if (!row) return { error: 'not_found' };
    if (row.kind !== 'proactive') return { error: 'not_proactive_event' };
    if (!row.text?.trim()) return { error: 'no_answer' };
    const payload = (() => { try { return row.payload ? JSON.parse(row.payload) : {}; } catch { return {}; } })();
    const target = payload.sessionId;
    if (!target) return { error: 'no_target_session' };
    const status = runner.sessionStatus(target);
    if (!status) return { error: 'session_not_found' };
    if (status === 'running' || status === 'starting') return { error: 'session_busy' };
    if (status === 'done' || status === 'cancelled') return { error: 'session_ended' };
    try {
      await context.sessionManagerV2.sendMessage(target, row.text, { resident: { agentInstanceId: row.agent_instance_id, kind: 'proactive' } });
    } catch (error) {
      return { error: 'send_failed', message: error instanceof Error ? error.message : String(error) };
    }
    db.prepare('UPDATE resident_events SET unread = 0 WHERE id = ?').run(row.id);
    broadcast({ action: 'delivered', eventId: row.id });
    return { delivered: true };
  });

  // ---- routines ---------------------------------------------------------
  handle('routine-list', (_event, agentInstanceId) => ({
    routines: store.routines(String(agentInstanceId || '')),
    due: store.dueRoutines().map(row => row.id),
  }));

  handle('routine-create', (_event, agentInstanceId, input) => {
    const result = store.addRoutine({ ...input, agentInstanceId: String(agentInstanceId || '') });
    if (result.error) return { error: result.error };
    broadcast({ action: 'routine-created', agentInstanceId: String(agentInstanceId || '') });
    return { routine: result.routine };
  });

  handle('routine-set-enabled', (_event, routineId, enabled) => {
    db.prepare('UPDATE resident_routines SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, String(routineId || ''));
    return { ok: true };
  });

  // "Run now" starts a real turn with the routine's instruction and stores the
  // answer, instead of only stamping a timestamp.
  handle('routine-run-now', async (_event, routineId) => {
    const routine = db.prepare('SELECT * FROM resident_routines WHERE id = ?').get(String(routineId || ''));
    if (!routine) return { error: 'not_found' };
    if (routine.deleted_at) return { error: 'deleted' };
    const agent = store.agentByInstance(routine.agent_instance_id);
    if (!agent) return { error: 'not_resident' };
    const sessionId = agent.session_id || await runner.ensureSession({
      agentInstanceId: agent.agent_instance_id,
      displayName: agent.display_name,
      providerId: context?.defaultProviderId,
      workingDirectory: context?.defaultWorkingDirectory,
    });
    store.markRoutineRun(routine.id);
    if (!sessionId) {
      store.addEvent({
        agentInstanceId: agent.agent_instance_id, kind: 'routine', role: 'system', unread: true,
        text: `例行任务「${routine.title}」没有可用会话，未执行。`,
      });
      broadcast({ action: 'timeline-updated', agentInstanceId: agent.agent_instance_id });
      return { error: 'no-session' };
    }
    const outcome = await runner.ask({
      agentInstanceId: agent.agent_instance_id,
      sessionId,
      question: routine.instruction,
      kind: 'routine',
    });
    return { routine: db.prepare('SELECT * FROM resident_routines WHERE id = ?').get(routine.id), outcome };
  });

  handle('routine-delete', (_event, routineId) => {
    db.prepare('UPDATE resident_routines SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), String(routineId || ''));
    return { removed: true };
  });

  handle('routine-restore', (_event, routineId) => {
    db.prepare('UPDATE resident_routines SET deleted_at = NULL WHERE id = ?').run(String(routineId || ''));
    return { restored: true };
  });

  // ---- groups -----------------------------------------------------------
  handle('group-list', () => ({ groups: store.groups() }));

  handle('group-save', (_event, input) => {
    const result = store.saveGroup(input || {});
    if (result.error) return { error: result.error };
    broadcast({ action: 'group-saved', groupId: result.group.id });
    return { group: result.group };
  });

  handle('group-delete', (_event, groupId) => {
    const result = store.deleteGroup(String(groupId || ''));
    if (result.error) return { error: result.error };
    broadcast({ action: 'group-deleted', groupId });
    return result;
  });

  handle('group-messages', (_event, groupId) => {
    const result = store.groupMessages(String(groupId || ''));
    if (result.error) return { error: result.error };
    return result;
  });

  // A user message in the group is stored once. It is not forwarded as a question
  // to every member automatically: that would spend tokens without being asked.
  // `group-ask-all` is the explicit action for that.
  handle('group-send', (_event, groupId, text) => {
    const result = store.addGroupMessage({ groupId: String(groupId || ''), senderInstanceId: 'user', text: String(text || '') });
    if (result.error) return { error: result.error };
    broadcast({ action: 'group-message', groupId, message: result.message });
    return { message: result.message };
  });

  // Sends the user's latest group message to every member's own session in parallel
  // and records each real answer back into the group thread.
  handle('group-ask-all', async (_event, groupId, userEventId) => {
    const group = store.groupById(String(groupId || ''));
    if (!group) return { error: 'not-found' };
    const threads = store.groupMessages(group.id);
    if (threads.error) return { error: threads.error };
    const question = (threads.messages || []).find(row => row.id === userEventId);
    if (!question) return { error: 'message-not-found' };
    const settled = await Promise.allSettled(group.agent_instance_ids.map(async (instanceId) => {
      const agent = store.agentByInstance(instanceId);
      if (!agent || !agent.enabled) return { instanceId, error: 'disabled' };
      const sessionId = agent.session_id || await runner.ensureSession({
        agentInstanceId: instanceId,
        displayName: agent.display_name,
        providerId: context?.defaultProviderId,
        workingDirectory: context?.defaultWorkingDirectory,
      });
      if (!sessionId) return { instanceId, error: 'no-session' };
      const outcome = await runner.ask({
        agentInstanceId: instanceId,
        sessionId,
        question: question.text,
        kind: 'group_msg',
      });
      if (outcome.error) return { instanceId, error: outcome.error };
      store.addGroupMessage({
        groupId: group.id,
        senderInstanceId: instanceId,
        text: outcome.event.text,
      });
      return { instanceId, ok: true };
    }));
    const answers = settled.map((item, idx) =>
      item.status === 'fulfilled'
        ? item.value
        : { instanceId: group.agent_instance_ids[idx], error: item.reason?.message || 'ask-failed' }
    );
    broadcast({ action: 'group-message', groupId: group.id });
    return { answers };
  });

  // ---- cost -------------------------------------------------------------
  // usage_stats records estimated tokens and active minutes per session per day;
  // it has no price column, so no money figure is derived here.
  handle('cost', (_event, agentInstanceId, days) => {
    const span = Math.max(1, Math.min(90, Number(days) || 7));
    const since = new Date(Date.now() - span * 86400000).toISOString().slice(0, 10);
    const agent = store.agentByInstance(String(agentInstanceId || ''));
    let rows = [];
    try {
      rows = db.prepare(`SELECT date, SUM(estimated_tokens) AS tokens, SUM(active_minutes) AS minutes, COUNT(*) AS days
                         FROM usage_stats WHERE session_id = ? AND date >= ?
                         GROUP BY date ORDER BY date`).all(agent?.session_id || '__none__', since);
    } catch { rows = []; }
    const totals = rows.reduce((acc, row) => ({
      tokens: acc.tokens + (row.tokens || 0),
      minutes: acc.minutes + (row.minutes || 0),
      days: acc.days + (row.days || 0),
    }), { tokens: 0, minutes: 0, days: 0 });
    return { days: span, rows, totals, hasSession: !!agent?.session_id };
  });

  // ---- scheduler tick ---------------------------------------------------
  // Called by the app's periodic hook. Due routines run one at a time so a slow
  // turn cannot pile up; each run stores its own real outcome.
  let ticking = false;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      for (const routine of store.dueRoutines()) {
        const agent = store.agentByInstance(routine.agent_instance_id);
        if (!agent || !agent.enabled) continue;
        const sessionId = agent.session_id || await runner.ensureSession({
          agentInstanceId: agent.agent_instance_id,
          displayName: agent.display_name,
          providerId: context?.defaultProviderId,
          workingDirectory: context?.defaultWorkingDirectory,
        });
        store.markRoutineRun(routine.id);
        if (!sessionId) continue;
        await runner.ask({
          agentInstanceId: agent.agent_instance_id,
          sessionId,
          question: routine.instruction,
          kind: 'routine',
        });
      }
    } catch (error) {
      console.error('[resident] scheduler tick failed:', error);
    } finally {
      ticking = false;
    }
  }

  // Detects stuck and failed sessions and feeds them through the same gate.
  const watcher = createWatcher(context, store, broadcast);

  // The judge is asked once per finding. When it is not configured this returns
  // { skipped } and the rule gate decides, so behaviour without a judge is unchanged.
  const judgeCandidate = async candidate => {
    const settings = store.settingsFor('__proactive__');
    let providers = [];
    try { providers = context?.database?.getAllProviders?.() || []; } catch { providers = []; }
    // The judge is a global setting, not per expert: one answer governs the finding.
    const globalJudge = (() => {
      try { return database.getAppSettings?.()?.proactiveJudge || null; } catch { return null; }
    })();
    if (!globalJudge) return { skipped: 'not-configured' };
    const contextText = (() => {
      try {
        const rows = database.getConversationMessages?.(candidate.sessionId, 6) || [];
        return rows.map(row => String(row.content || '')).filter(Boolean).join('\n');
      } catch { return ''; }
    })();
    return judge(candidate, contextText, {
      settings: { proactiveJudge: globalJudge },
      providers,
    });
  };

  return {
    available: true, store, runner, tick, watcher, judgeCandidate,
    reportProactive, canSpeakFirst, kinds: CONSULT_KINDS, types: PROACTIVE_TYPES,
  };
}

function endOfToday() {
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  return end.toISOString();
}

module.exports = { register, canSpeakFirst };
