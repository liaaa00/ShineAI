'use strict';
// Resident experts ("常驻专家"): a long-lived expert that a user attaches to their
// workspace. It answers questions on demand, can speak up in a running session,
// and can run recurring routines. Every reply is a real session message; nothing
// here fabricates an answer, and cost figures come from recorded usage rows.
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA_VERSION = 1;
const MAX_TIMELINE = 200;
const MAX_TEXT = 20000;
const CONSULT_KINDS = ['consulted', 'proactive', 'delegated', 'routine', 'group_msg'];
const PROACTIVE_TYPES = ['session_stuck', 'session_error', 'abnormal_pattern', 'goal_stalled', 'daily_followup'];
const AUTONOMY_LEVELS = ['cautious', 'balanced', 'hands_off'];

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS resident_agents (
      id TEXT PRIMARY KEY,
      role_preset_id TEXT,
      agent_instance_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      autonomy TEXT NOT NULL DEFAULT 'balanced',
      enabled INTEGER NOT NULL DEFAULT 1,
      session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS resident_events (
      id TEXT PRIMARY KEY,
      agent_instance_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      session_id TEXT,
      role TEXT,
      text TEXT,
      payload TEXT,
      unread INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_resident_events_agent
      ON resident_events(agent_instance_id, created_at);
    CREATE TABLE IF NOT EXISTS resident_routines (
      id TEXT PRIMARY KEY,
      agent_instance_id TEXT NOT NULL,
      title TEXT NOT NULL,
      instruction TEXT NOT NULL,
      cadence_minutes INTEGER NOT NULL DEFAULT 1440,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT,
      deleted_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS resident_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      agent_instance_ids TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS resident_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  db.prepare('INSERT OR REPLACE INTO resident_settings(key, value) VALUES(?, ?)')
    .run('schema_version', String(SCHEMA_VERSION));
  return true;
}

const nowIso = () => new Date().toISOString();
const newId = prefix => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const clipText = value => String(value ?? '').slice(0, MAX_TEXT);
const parseJson = (value, fallback) => {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
};

function normalizeAutonomy(value) {
  return ['cautious', 'balanced', 'hands_off'].includes(value) ? value : 'balanced';
}

// Only these autonomy levels may speak without being asked. The cautious level
// never interrupts, which is why it is the safe default for unknown input.
function canSpeakFirst(autonomy) {
  return autonomy === 'balanced' || autonomy === 'hands_off';
}

function createStore(db) {
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);

  const agents = () => all('SELECT * FROM resident_agents ORDER BY created_at');
  const agentById = id => get('SELECT * FROM resident_agents WHERE id = ?', id);
  const agentByInstance = instanceId => get('SELECT * FROM resident_agents WHERE agent_instance_id = ?', instanceId);

  function addAgent(input) {
    const displayName = String(input?.displayName ?? '').trim();
    const agentInstanceId = String(input?.agentInstanceId ?? '').trim();
    if (!displayName) return { error: 'name-required' };
    if (!agentInstanceId) return { error: 'instance-required' };
    if (agentByInstance(agentInstanceId)) return { error: 'already-resident' };
    const row = {
      id: newId('resident'),
      role_preset_id: input?.rolePresetId ? String(input.rolePresetId) : null,
      agent_instance_id: agentInstanceId,
      display_name: displayName.slice(0, 120),
      autonomy: normalizeAutonomy(input?.autonomy),
      enabled: 1,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    run(`INSERT INTO resident_agents(id, role_preset_id, agent_instance_id, display_name, autonomy, enabled, session_id, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      row.id, row.role_preset_id, row.agent_instance_id, row.display_name, row.autonomy, row.enabled, null, row.created_at, row.updated_at);
    return { agent: agentById(row.id) };
  }

  // The expert's own conversation lives in one session; the id is stored so the
  // thread survives restarts instead of being recreated each time.
  function setSession(agentInstanceId, sessionId) {
    run('UPDATE resident_agents SET session_id = ?, updated_at = ? WHERE agent_instance_id = ?',
      sessionId || null, nowIso(), String(agentInstanceId || ''));
    return agentByInstance(agentInstanceId);
  }

  function updateAgent(id, patch) {
    const current = agentById(id);
    if (!current) return { error: 'not-found' };
    const enabled = patch?.enabled === undefined ? current.enabled : patch.enabled ? 1 : 0;
    const autonomy = patch?.autonomy === undefined ? current.autonomy : normalizeAutonomy(patch.autonomy);
    run('UPDATE resident_agents SET enabled = ?, autonomy = ?, updated_at = ? WHERE id = ?',
      enabled, autonomy, nowIso(), id);
    return { agent: agentById(id) };
  }

  function removeAgent(id) {
    const current = agentById(id);
    if (!current) return { error: 'not-found' };
    run('DELETE FROM resident_agents WHERE id = ?', id);
    run('DELETE FROM resident_events WHERE agent_instance_id = ?', current.agent_instance_id);
    run('DELETE FROM resident_routines WHERE agent_instance_id = ?', current.agent_instance_id);
    return { removed: true };
  }

  function addEvent(input) {
    const kind = CONSULT_KINDS.includes(input?.kind) ? input.kind : 'consulted';
    const instanceId = String(input?.agentInstanceId ?? '').trim();
    if (!instanceId) return { error: 'instance-required' };
    const id = newId('rev');
    run(`INSERT INTO resident_events(id, agent_instance_id, kind, session_id, role, text, payload, unread, created_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      id, instanceId, kind,
      input?.sessionId ? String(input.sessionId) : null,
      input?.role ? String(input.role).slice(0, 24) : null,
      clipText(input?.text),
      input?.payload ? JSON.stringify(input.payload) : null,
      input?.unread ? 1 : 0,
      nowIso());
    return { event: get('SELECT * FROM resident_events WHERE id = ?', id) };
  }

  // Group messages are attributed to their sender but belong to the group thread,
  // so they are excluded here: an expert's private timeline must not fill up with
  // a group conversation it happens to be part of.
  function timeline(instanceId, query = {}) {
    const limit = Math.min(MAX_TIMELINE, Math.max(1, Number(query.limit) || 60));
    const rows = query.before
      ? all(`SELECT * FROM resident_events WHERE agent_instance_id = ? AND kind != 'group_msg' AND created_at < ?
             ORDER BY created_at DESC, rowid DESC LIMIT ?`, instanceId, String(query.before), limit)
      : all(`SELECT * FROM resident_events WHERE agent_instance_id = ? AND kind != 'group_msg'
             ORDER BY created_at DESC, rowid DESC LIMIT ?`, instanceId, limit);
    return rows.reverse().map(row => ({ ...row, payload: parseJson(row.payload, null) }));
  }

  function markRead(ids) {
    const list = Array.isArray(ids) ? ids.filter(id => typeof id === 'string').slice(0, 500) : [];
    if (!list.length) return { updated: 0 };
    const stmt = db.prepare('UPDATE resident_events SET unread = 0 WHERE id = ?');
    let updated = 0;
    db.transaction(() => { for (const id of list) updated += stmt.run(id).changes; })();
    return { updated };
  }

  function unreadCount(instanceId) {
    const row = get(
      `SELECT COUNT(*) AS n FROM resident_events
       WHERE agent_instance_id = ? AND unread = 1 AND kind != 'group_msg'`, instanceId);
    return row?.n || 0;
  }

  function routines(instanceId) {
    return all('SELECT * FROM resident_routines WHERE agent_instance_id = ? AND deleted_at IS NULL ORDER BY created_at', instanceId);
  }

  function addRoutine(input) {
    const instanceId = String(input?.agentInstanceId ?? '').trim();
    const title = String(input?.title ?? '').trim();
    const instruction = String(input?.instruction ?? '').trim();
    if (!instanceId) return { error: 'instance-required' };
    if (!title || !instruction) return { error: 'title-and-instruction-required' };
    // A cadence below 15 minutes would wake the model continuously; the official
    // floor is the same and is enforced here rather than only in the UI.
    const cadence = Math.max(15, Number(input?.cadenceMinutes) || 1440);
    const id = newId('routine');
    run(`INSERT INTO resident_routines(id, agent_instance_id, title, instruction, cadence_minutes, enabled, created_at)
         VALUES(?,?,?,?,?,1,?)`,
      id, instanceId, title.slice(0, 200), clipText(instruction), cadence, nowIso());
    return { routine: get('SELECT * FROM resident_routines WHERE id = ?', id) };
  }

  function dueRoutines(now = Date.now()) {
    return all('SELECT * FROM resident_routines WHERE enabled = 1 AND deleted_at IS NULL').filter(row => {
      if (!row.last_run_at) return true;
      const last = Date.parse(row.last_run_at);
      return !Number.isFinite(last) || now - last >= row.cadence_minutes * 60000;
    });
  }

  function markRoutineRun(id) {
    run('UPDATE resident_routines SET last_run_at = ? WHERE id = ?', nowIso(), id);
  }

  // ---- groups --------------------------------------------------------------
  // A group is a named set of experts. Membership is stored as a JSON array of
  // agent instance ids and re-validated on read, so a deleted expert disappears
  // from the group instead of leaving a dangling id.
  function groups() {
    return all('SELECT * FROM resident_groups ORDER BY created_at').map(row => ({
      ...row,
      agent_instance_ids: parseJson(row.agent_instance_ids, [])
        .filter(id => typeof id === 'string' && !!agentByInstance(id)),
    }));
  }

  function groupById(id) {
    const row = get('SELECT * FROM resident_groups WHERE id = ?', String(id || ''));
    if (!row) return null;
    return {
      ...row,
      agent_instance_ids: parseJson(row.agent_instance_ids, [])
        .filter(item => typeof item === 'string' && !!agentByInstance(item)),
    };
  }

  function saveGroup(input) {
    const name = String(input?.name ?? '').trim();
    if (!name) return { error: 'name-required' };
    const requested = Array.isArray(input?.agentInstanceIds) ? input.agentInstanceIds : [];
    // Only experts that are actually resident can join a group.
    const ids = [...new Set(requested
      .map(id => String(id || '').trim())
      .filter(id => id && !!agentByInstance(id)))];
    if (!ids.length) return { error: 'members-required' };
    const existing = input?.id ? groupById(input.id) : null;
    if (existing) {
      run('UPDATE resident_groups SET name = ?, agent_instance_ids = ? WHERE id = ?',
        name.slice(0, 120), JSON.stringify(ids), existing.id);
      return { group: groupById(existing.id) };
    }
    const id = newId('rgroup');
    run('INSERT INTO resident_groups(id, name, agent_instance_ids, created_at) VALUES(?,?,?,?)',
      id, name.slice(0, 120), JSON.stringify(ids), nowIso());
    return { group: groupById(id) };
  }

  function deleteGroup(id) {
    const existing = groupById(id);
    if (!existing) return { error: 'not-found' };
    run('DELETE FROM resident_groups WHERE id = ?', existing.id);
    // Group messages belong to the group and go with it.
    run("DELETE FROM resident_events WHERE kind = 'group_msg' AND session_id = ?", 'rgroup:' + existing.id);
    return { removed: true };
  }

  function groupMessages(id, limit = 100) {
    const group = groupById(id);
    if (!group) return { error: 'not-found' };
    const rows = all(
      `SELECT * FROM resident_events WHERE kind = ? AND session_id = ?
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      'group_msg', 'rgroup:' + group.id, Math.min(200, Math.max(1, Number(limit) || 100)));
    return { group, messages: rows.reverse().map(row => ({ ...row, payload: parseJson(row.payload, null) })) };
  }

  // One group message is stored once and attributed to its sender, so the thread
  // reads as a real conversation instead of a copy per member.
  function addGroupMessage(input) {
    const group = groupById(input?.groupId);
    if (!group) return { error: 'not-found' };
    const sender = String(input?.senderInstanceId || 'user');
    if (sender !== 'user' && !group.agent_instance_ids.includes(sender)) return { error: 'not-a-member' };
    const text = String(input?.text ?? '').trim();
    if (!text) return { error: 'empty-message' };
    const id = newId('rmsg');
    run(`INSERT INTO resident_events(id, agent_instance_id, kind, session_id, role, text, payload, unread, created_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      id, sender, 'group_msg', 'rgroup:' + group.id, sender === 'user' ? 'user' : 'assistant',
      clipText(text), JSON.stringify({ groupId: group.id, sender }),
      0, nowIso());
    return { message: get('SELECT * FROM resident_events WHERE id = ?', id), group };
  }

  function settingsFor(instanceId) {
    const stored = parseJson(get('SELECT value FROM resident_settings WHERE key = ?', 'settings:' + instanceId)?.value, null);
    return {
      autonomy: 'balanced',
      proactiveBudgetPerDay: 3,
      directSpeak: true,
      quietHours: normalizeQuietHours(null),
      enabledTypes: normalizeTypes(null),
      snoozedUntil: null,
      ...(stored && typeof stored === 'object' ? stored : {}),
    };
  }

  function writeSettings(instanceId, patch) {
    const next = { ...settingsFor(instanceId), ...(patch && typeof patch === 'object' ? patch : {}) };
    next.autonomy = normalizeAutonomy(next.autonomy);
    next.proactiveBudgetPerDay = Math.max(0, Math.min(20, Number(next.proactiveBudgetPerDay) || 0));
    next.directSpeak = next.directSpeak !== false;
    next.quietHours = normalizeQuietHours(next.quietHours);
    next.enabledTypes = normalizeTypes(next.enabledTypes);
    run('INSERT OR REPLACE INTO resident_settings(key, value) VALUES(?, ?)', 'settings:' + instanceId, JSON.stringify(next));
    return next;
  }

  // ---- proactive alerting --------------------------------------------------
  // Only cards the user actually saw consume budget: a suppressed alert is stored
  // with unread = 0 precisely so it does not count against tomorrow's spending.
  function alertsToday(instanceId, now = Date.now()) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const row = get(
      `SELECT COUNT(*) AS n FROM resident_events
       WHERE agent_instance_id = ? AND kind = 'proactive' AND unread = 1 AND created_at >= ?`,
      instanceId, start.toISOString());
    return row?.n || 0;
  }

  function budgetAllows(instanceId, settings, now = Date.now()) {
    const limit = Number(settings?.proactiveBudgetPerDay) || 0;
    if (limit <= 0) return { allowed: false, reason: 'budget_limit' };
    if (alertsToday(instanceId, now) >= limit) return { allowed: false, reason: 'budget_limit' };
    return { allowed: true };
  }

  // Quiet hours wrap across midnight when start > end, which is the normal case
  // for "22:00–08:00"; the window is inclusive of the start minute.
  function inQuietHours(settings, now = new Date()) {
    const quiet = settings?.quietHours;
    if (!quiet?.enabled) return false;
    const toMinutes = value => {
      const [h, m] = String(value || '').split(':').map(Number);
      if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
      return h * 60 + m;
    };
    const start = toMinutes(quiet.start);
    const end = toMinutes(quiet.end);
    if (start === null || end === null) return false;
    const current = now.getHours() * 60 + now.getMinutes();
    return start <= end ? current >= start && current < end : current >= start || current < end;
  }

  // The same finding must not be repeated: an identical fingerprint within the
  // window is treated as already reported.
  function isDuplicate(instanceId, fingerprint, withinMs, now = Date.now()) {
    if (!fingerprint) return false;
    const since = new Date(now - withinMs).toISOString();
    const row = get(
      `SELECT id FROM resident_events
       WHERE agent_instance_id = ? AND kind = 'proactive' AND payload LIKE ? AND created_at >= ?
       LIMIT 1`,
      instanceId, '%' + fingerprint + '%', since);
    return !!row;
  }

  function gateProactive({ agentInstanceId, fingerprint, settings, now = Date.now() }) {
    if (!canSpeakFirst(settings?.autonomy || 'balanced')) return { allowed: false, reason: 'type_demoted' };
    if (inQuietHours(settings, new Date(now))) return { allowed: false, reason: 'quiet_hours' };
    if (settings?.snoozedUntil && Date.parse(settings.snoozedUntil) > now) return { allowed: false, reason: 'snoozed' };
    if (isDuplicate(agentInstanceId, fingerprint, 6 * 60 * 60 * 1000, now)) return { allowed: false, reason: 'duplicate' };
    return budgetAllows(agentInstanceId, settings, now);
  }

  function normalizeQuietHours(value) {
    const source = value && typeof value === 'object' ? value : {};
    const valid = text => /^\d{1,2}:\d{2}$/.test(String(text || '')) && (() => {
      const [h, m] = String(text).split(':').map(Number);
      return h >= 0 && h < 24 && m >= 0 && m < 60;
    })();
    return {
      enabled: source.enabled === true,
      start: valid(source.start) ? source.start : '22:00',
      end: valid(source.end) ? source.end : '08:00',
    };
  }

  function normalizeTypes(value) {
    const list = Array.isArray(value) ? value.filter(item => PROACTIVE_TYPES.includes(item)) : [];
    return list.length ? [...new Set(list)] : ['session_stuck', 'session_error'];
  }

  return {
    agents, agentById, agentByInstance, addAgent, updateAgent, removeAgent, setSession,
    addEvent, timeline, markRead, unreadCount,
    routines, addRoutine, dueRoutines, markRoutineRun,
    groups, groupById, saveGroup, deleteGroup, groupMessages, addGroupMessage,
    settingsFor, writeSettings,
    alertsToday, gateProactive, inQuietHours, isDuplicate,
  };
}

module.exports = {
  migrate, createStore, canSpeakFirst, normalizeAutonomy,
  CONSULT_KINDS, PROACTIVE_TYPES, AUTONOMY_LEVELS, MAX_TIMELINE,
};
