import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { migrate, createStore, canSpeakFirst, normalizeAutonomy } = require('../src/main/extensions/resident-store.cjs');
const Database = require('better-sqlite3');

function makeStore() {
  const db = new Database(':memory:');
  migrate(db);
  // usage_stats and its columns are created by the app, not by this module.
  db.exec(`CREATE TABLE IF NOT EXISTS usage_stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, date DATE NOT NULL,
    estimated_tokens INTEGER NOT NULL DEFAULT 0, active_minutes INTEGER NOT NULL DEFAULT 0)`);
  return { db, store: createStore(db) };
}

const agent = (store, overrides = {}) => store.addAgent({ displayName: '架构顾问', agentInstanceId: 'agent-1', ...overrides });

test('migration is idempotent and records the schema version', () => {
  const { db } = makeStore();
  migrate(db);
  migrate(db);
  const version = db.prepare("SELECT value FROM resident_settings WHERE key = 'schema_version'").get();
  assert.equal(version.value, '1');
});

test('an expert cannot be attached twice for the same instance', () => {
  const { store } = makeStore();
  assert.ok(agent(store).agent);
  const again = agent(store);
  assert.deepEqual(again, { error: 'already-resident' });
});

test('attaching requires a name and an instance', () => {
  const { store } = makeStore();
  assert.deepEqual(store.addAgent({ agentInstanceId: 'a' }), { error: 'name-required' });
  assert.deepEqual(store.addAgent({ displayName: 'x' }), { error: 'instance-required' });
});

test('unknown autonomy falls back to balanced rather than being stored', () => {
  const { store } = makeStore();
  const { agent: row } = agent(store, { autonomy: 'reckless' });
  assert.equal(row.autonomy, 'balanced');
  assert.equal(normalizeAutonomy('hands_off'), 'hands_off');
  assert.equal(normalizeAutonomy(undefined), 'balanced');
});

test('only balanced and hands_off may speak without being asked', () => {
  assert.equal(canSpeakFirst('cautious'), false);
  assert.equal(canSpeakFirst('balanced'), true);
  assert.equal(canSpeakFirst('hands_off'), true);
});

test('removing an expert drops its events and routines', () => {
  const { db, store } = makeStore();
  const { agent: row } = agent(store);
  store.addEvent({ agentInstanceId: row.agent_instance_id, kind: 'consulted', text: 'hi' });
  store.addRoutine({ agentInstanceId: row.agent_instance_id, title: 't', instruction: 'i' });
  store.removeAgent(row.id);
  assert.equal(store.agents().length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM resident_events').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM resident_routines').get().n, 0);
});

test('timeline returns oldest-first and caps the page size', () => {
  const { store } = makeStore();
  const { agent: row } = agent(store);
  for (let i = 0; i < 5; i += 1) store.addEvent({ agentInstanceId: row.agent_instance_id, kind: 'consulted', text: 'm' + i });
  const events = store.timeline(row.agent_instance_id, { limit: 3 });
  assert.equal(events.length, 3);
  assert.equal(events[2].text, 'm4');
});

test('unread events can be marked read and counted', () => {
  const { store } = makeStore();
  const { agent: row } = agent(store);
  const a = store.addEvent({ agentInstanceId: row.agent_instance_id, kind: 'consulted', text: 'a', unread: true }).event;
  store.addEvent({ agentInstanceId: row.agent_instance_id, kind: 'consulted', text: 'b', unread: true });
  assert.equal(store.unreadCount(row.agent_instance_id), 2);
  store.markRead([a.id]);
  assert.equal(store.unreadCount(row.agent_instance_id), 1);
});

test('routine cadence has a hard floor of 15 minutes', () => {
  const { store } = makeStore();
  const { agent: row } = agent(store);
  const created = store.addRoutine({ agentInstanceId: row.agent_instance_id, title: 't', instruction: 'i', cadenceMinutes: 1 }).routine;
  assert.equal(created.cadence_minutes, 15);
});

test('a routine without a title or instruction is rejected', () => {
  const { store } = makeStore();
  const { agent: row } = agent(store);
  assert.deepEqual(store.addRoutine({ agentInstanceId: row.agent_instance_id, title: 't' }), { error: 'title-and-instruction-required' });
});

test('a never-run routine is due; a fresh one is not', () => {
  const { store } = makeStore();
  const { agent: row } = agent(store);
  const created = store.addRoutine({ agentInstanceId: row.agent_instance_id, title: 't', instruction: 'i', cadenceMinutes: 60 }).routine;
  assert.equal(store.dueRoutines().length, 1);
  store.markRoutineRun(created.id);
  assert.equal(store.dueRoutines().length, 0);
  // A routine past its cadence becomes due again.
  assert.equal(store.dueRoutines(Date.now() + 61 * 60000).length, 1);
});

test('settings are clamped and defaulted', () => {
  const { store } = makeStore();
  const defaults = store.settingsFor('agent-1');
  assert.equal(defaults.autonomy, 'balanced');
  assert.equal(defaults.proactiveBudgetPerDay, 3);
  const next = store.writeSettings('agent-1', { autonomy: 'nonsense', proactiveBudgetPerDay: 999 });
  assert.equal(next.autonomy, 'balanced');
  assert.equal(next.proactiveBudgetPerDay, 20);
  assert.equal(store.settingsFor('agent-1').proactiveBudgetPerDay, 20);
});

test('an unknown event kind is stored as a consult rather than inventing a category', () => {
  const { store } = makeStore();
  const { agent: row } = agent(store);
  const event = store.addEvent({ agentInstanceId: row.agent_instance_id, kind: 'made-up', text: 'x' }).event;
  assert.equal(event.kind, 'consulted');
});
