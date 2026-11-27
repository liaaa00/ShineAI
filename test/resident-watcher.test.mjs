import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createWatcher, isStuck, isFreshError, fingerprintFor } = require('../src/main/extensions/resident-watcher.cjs');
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

const MIN = 60 * 1000;

test('a running session with no recent activity is stuck', () => {
  const now = Date.now();
  assert.equal(isStuck({ status: 'running' }, now - 21 * MIN, now, 20 * MIN), true);
  assert.equal(isStuck({ status: 'running' }, now - 5 * MIN, now, 20 * MIN), false);
  assert.equal(isStuck({ status: 'done' }, now - 60 * MIN, now, 20 * MIN), false);
  assert.equal(isStuck({ status: 'running' }, NaN, now, 20 * MIN), false);
});

test('an error is only fresh shortly after it ended', () => {
  const now = Date.now();
  const fresh = { status: 'failed', exit_code: 1, ended_at: new Date(now - 30 * 1000).toISOString() };
  const stale = { status: 'failed', exit_code: 1, ended_at: new Date(now - 10 * MIN).toISOString() };
  assert.equal(isFreshError(fresh, now), true);
  assert.equal(isFreshError(stale, now), false);
  assert.equal(isFreshError({ status: 'failed', exit_code: 0, ended_at: fresh.ended_at }, now), false);
  assert.equal(isFreshError({ status: 'done', exit_code: 1, ended_at: fresh.ended_at }, now), false);
});

test('fingerprints include the session so two sessions never collide', () => {
  assert.equal(fingerprintFor('session_stuck', 's1'), 'session_stuck:s1');
  assert.notEqual(fingerprintFor('session_stuck', 's1'), fingerprintFor('session_stuck', 's2'));
});

function makeWatcher({ sessions = [], statuses = {}, messages = {}, now } = {}) {
  const { store } = makeStore();
  const context = {
    database: {
      getAllSessions: () => sessions,
      getConversationMessages: id => messages[id] || [],
    },
    sessionManagerV2: { getSession: id => (statuses[id] ? { status: statuses[id] } : null) },
    logger: { warn: () => undefined, info: () => undefined },
  };
  const watcher = createWatcher(context, store, () => undefined, { stuckMinutes: 20 });
  return { watcher, store, now: now ?? Date.now() };
}

test('the watcher ignores sessions with no activity and its own sessions', () => {
  const now = Date.now();
  const { watcher } = makeWatcher({
    sessions: [
      { id: 'resident:abc', name: 'resident', status: 'running', started_at: new Date(now - 90 * MIN).toISOString() },
    ],
    statuses: { 'resident:abc': 'running' },
    now,
  });
  assert.equal(watcher.detect(now).length, 0);
});

test('a stuck session becomes a candidate carrying its session id', () => {
  const now = Date.now();
  const started = new Date(now - 90 * MIN).toISOString();
  const { watcher } = makeWatcher({
    sessions: [{ id: 's1', name: '重构构建', status: 'running', started_at: started }],
    statuses: { s1: 'running' },
    messages: { s1: [{ role: 'assistant', content: 'x', timestamp: new Date(now - 60 * MIN).toISOString() }] },
    now,
  });
  const found = watcher.detect(now);
  assert.equal(found.length, 1);
  assert.equal(found[0].type, 'session_stuck');
  assert.equal(found[0].sessionId, 's1');
  assert.match(found[0].text, /重构构建/);
});

test('recent conversation activity keeps a long session out of the stuck list', () => {
  const now = Date.now();
  const { watcher } = makeWatcher({
    sessions: [{ id: 's2', name: '长构建', status: 'running', started_at: new Date(now - 90 * MIN).toISOString() }],
    statuses: { s2: 'running' },
    messages: { s2: [{ role: 'assistant', content: 'still working', timestamp: new Date(now - 2 * MIN).toISOString() }] },
    now,
  });
  assert.equal(watcher.detect(now).length, 0);
});

test('a failed session is reported once as an error finding', () => {
  const now = Date.now();
  const { watcher } = makeWatcher({
    sessions: [{
      id: 's3', name: '测试套件', status: 'failed', exit_code: 2,
      ended_at: new Date(now - 20 * 1000).toISOString(),
      started_at: new Date(now - 30 * MIN).toISOString(),
    }],
    statuses: { s3: 'failed' },
    now,
  });
  const found = watcher.detect(now);
  assert.equal(found.length, 1);
  assert.equal(found[0].type, 'session_error');
  assert.match(found[0].text, /退出码 2/);
});

test('tick routes findings through the gate and reports counts', async () => {
  const now = Date.now();
  const { watcher, store } = makeWatcher({
    sessions: [{ id: 's4', name: '卡住的会话', status: 'running', started_at: new Date(now - 90 * MIN).toISOString() }],
    statuses: { s4: 'running' },
    now,
  });
  store.addAgent({ displayName: '巡检', agentInstanceId: 'a1' });
  // Budget of one, then the second pass must be suppressed as duplicate.
  store.writeSettings('a1', { proactiveBudgetPerDay: 5 });
  const calls = [];
  const result = await watcher.tick({
    now,
    report: input => {
      calls.push(input);
      return { event: { id: 'e1' } };
    },
  });
  assert.equal(result.detected, 1);
  assert.equal(result.delivered, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'session_stuck');
  assert.equal(calls[0].agentInstanceId, 'a1');
});

test('tick does nothing when no expert is resident', async () => {
  const now = Date.now();
  const { watcher } = makeWatcher({
    sessions: [{ id: 's5', name: 'x', status: 'running', started_at: new Date(now - 90 * MIN).toISOString() }],
    statuses: { s5: 'running' },
    now,
  });
  let called = 0;
  const result = await watcher.tick({ now, report: () => { called += 1; return {}; } });
  assert.equal(called, 0);
  assert.equal(result.detected, 0);
});

test('a disabled expert is not asked to report', async () => {
  const now = Date.now();
  const { watcher, store } = makeWatcher({
    sessions: [{ id: 's6', name: 'x', status: 'running', started_at: new Date(now - 90 * MIN).toISOString() }],
    statuses: { s6: 'running' },
    now,
  });
  const { agent } = store.addAgent({ displayName: '停用', agentInstanceId: 'a2' });
  store.updateAgent(agent.id, { enabled: false });
  let called = 0;
  await watcher.tick({ now, report: () => { called += 1; return {}; } });
  assert.equal(called, 0);
});
