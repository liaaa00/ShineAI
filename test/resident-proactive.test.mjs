import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { migrate, createStore } = require('../src/main/extensions/resident-store.cjs');
const Database = require('better-sqlite3');

function makeStore() {
  const db = new Database(':memory:');
  migrate(db);
  db.exec(`CREATE TABLE IF NOT EXISTS usage_stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, date DATE NOT NULL,
    estimated_tokens INTEGER NOT NULL DEFAULT 0, active_minutes INTEGER NOT NULL DEFAULT 0)`);
  return { db, store: createStore(db) };
}

const base = {
  autonomy: 'balanced',
  proactiveBudgetPerDay: 3,
  directSpeak: true,
  quietHours: { enabled: false, start: '22:00', end: '08:00' },
  enabledTypes: ['session_stuck', 'session_error'],
};

test('quiet hours wrap across midnight', () => {
  const { store } = makeStore();
  const settings = { ...base, quietHours: { enabled: true, start: '22:00', end: '08:00' } };
  const at = (h, m) => new Date(2026, 0, 1, h, m);
  assert.equal(store.inQuietHours(settings, at(23, 30)), true);
  assert.equal(store.inQuietHours(settings, at(2, 0)), true);
  assert.equal(store.inQuietHours(settings, at(12, 0)), false);
  assert.equal(store.inQuietHours(settings, at(21, 59)), false);
  assert.equal(store.inQuietHours(settings, at(8, 0)), false);
});

test('quiet hours also work for a same-day window', () => {
  const { store } = makeStore();
  const settings = { ...base, quietHours: { enabled: true, start: '09:00', end: '18:00' } };
  const at = (h, m) => new Date(2026, 0, 1, h, m);
  assert.equal(store.inQuietHours(settings, at(10, 0)), true);
  assert.equal(store.inQuietHours(settings, at(18, 30)), false);
});

test('a disabled quiet window never blocks', () => {
  const { store } = makeStore();
  const settings = { ...base, quietHours: { enabled: false, start: '00:00', end: '23:59' } };
  assert.equal(store.inQuietHours(settings, new Date()), false);
});

test('cautious autonomy demotes every proactive alert', () => {
  const { store } = makeStore();
  store.addAgent({ displayName: 'x', agentInstanceId: 'a1' });
  const gate = store.gateProactive({ agentInstanceId: 'a1', settings: { ...base, autonomy: 'cautious' } });
  assert.deepEqual(gate, { allowed: false, reason: 'type_demoted' });
});

test('the daily budget stops alerts once it is spent', () => {
  const { store } = makeStore();
  store.addAgent({ displayName: 'x', agentInstanceId: 'a1' });
  for (let i = 0; i < 3; i += 1) {
    store.addEvent({ agentInstanceId: 'a1', kind: 'proactive', role: 'assistant', text: 'alert ' + i, unread: true });
  }
  assert.equal(store.alertsToday('a1'), 3);
  const gate = store.gateProactive({ agentInstanceId: 'a1', settings: base });
  assert.deepEqual(gate, { allowed: false, reason: 'budget_limit' });
});

test('a zero budget blocks everything', () => {
  const { store } = makeStore();
  store.addAgent({ displayName: 'x', agentInstanceId: 'a1' });
  const gate = store.gateProactive({ agentInstanceId: 'a1', settings: { ...base, proactiveBudgetPerDay: 0 } });
  assert.equal(gate.allowed, false);
  assert.equal(gate.reason, 'budget_limit');
});

test('the same fingerprint is not repeated inside the window', () => {
  const { store } = makeStore();
  store.addAgent({ displayName: 'x', agentInstanceId: 'a1' });
  store.addEvent({
    agentInstanceId: 'a1', kind: 'proactive', role: 'assistant', text: 'stuck', unread: true,
    payload: { fingerprint: 'stuck:session-1' },
  });
  const gate = store.gateProactive({ agentInstanceId: 'a1', settings: base, fingerprint: 'stuck:session-1' });
  assert.deepEqual(gate, { allowed: false, reason: 'duplicate' });
  // A different finding is still allowed.
  const other = store.gateProactive({ agentInstanceId: 'a1', settings: base, fingerprint: 'error:session-2' });
  assert.equal(other.allowed, true);
});

test('snooze suppresses until its timestamp', () => {
  const { store } = makeStore();
  store.addAgent({ displayName: 'x', agentInstanceId: 'a1' });
  const future = new Date(Date.now() + 60000).toISOString();
  const gate = store.gateProactive({ agentInstanceId: 'a1', settings: { ...base, snoozedUntil: future } });
  assert.deepEqual(gate, { allowed: false, reason: 'snoozed' });
  const past = new Date(Date.now() - 60000).toISOString();
  assert.equal(store.gateProactive({ agentInstanceId: 'a1', settings: { ...base, snoozedUntil: past } }).allowed, true);
});

test('quiet hours are checked before the budget', () => {
  const { store } = makeStore();
  store.addAgent({ displayName: 'x', agentInstanceId: 'a1' });
  const settings = {
    ...base,
    proactiveBudgetPerDay: 0,
    quietHours: { enabled: true, start: '00:00', end: '23:59' },
  };
  const gate = store.gateProactive({ agentInstanceId: 'a1', settings, now: Date.now() });
  assert.equal(gate.reason, 'quiet_hours');
});

test('unknown proactive types are rejected when settings are written', () => {
  const { store } = makeStore();
  const next = store.writeSettings('a1', { enabledTypes: ['made_up', 'session_stuck'] });
  assert.deepEqual(next.enabledTypes, ['session_stuck']);
  // An empty selection falls back to the safe default pair.
  const fallback = store.writeSettings('a1', { enabledTypes: [] });
  assert.deepEqual(fallback.enabledTypes, ['session_stuck', 'session_error']);
});

test('invalid quiet-hour text falls back instead of storing garbage', () => {
  const { store } = makeStore();
  const next = store.writeSettings('a1', { quietHours: { enabled: true, start: '99:99', end: 'abc' } });
  assert.equal(next.quietHours.start, '22:00');
  assert.equal(next.quietHours.end, '08:00');
});

test('suppressed alerts are stored with a reason and do not spend the budget', () => {
  const { store } = makeStore();
  store.addAgent({ displayName: 'x', agentInstanceId: 'a1' });
  const event = store.addEvent({
    agentInstanceId: 'a1', kind: 'proactive', role: 'system', unread: false,
    text: 'quiet', payload: { suppressed: 'quiet_hours' },
  }).event;
  assert.equal(event.unread, 0);
  assert.equal(JSON.parse(event.payload).suppressed, 'quiet_hours');
  assert.equal(store.alertsToday('a1'), 0);
});
