import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createRunner, newestAnswerSince, textOf } = require('../src/main/extensions/resident-runner.cjs');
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

// The status sequence advances on every sample, so a turn that starts "running"
// and then reports "done" completes without the runner's real timeout.
function makeRunner({ messages = [], statuses = ['running', 'done'], onSend, throwOnSend } = {}) {
  const { db, store } = makeStore();
  let index = 0;
  const sent = [];
  const nextStatus = () => {
    const value = statuses[Math.min(index, statuses.length - 1)];
    index += 1;
    return value;
  };
  const context = {
    sessionManagerV2: {
      getSession: () => ({ status: nextStatus() }),
      getConversation: () => messages,
      sendMessage: async (sessionId, text, options) => {
        if (throwOnSend) throw new Error(throwOnSend);
        sent.push({ sessionId, text, options });
        if (onSend) onSend({ sessionId, text, options });
      },
      createSession: null,
    },
    database: {
      getConversationMessages: () => messages,
      getSession: () => ({ status: nextStatus() }),
    },
  };
  return { runner: createRunner(context, store, () => undefined), store, db, sent };
}

test('text is extracted from string and array content', () => {
  assert.equal(textOf('hello'), 'hello');
  assert.equal(textOf([{ text: 'a' }, { text: 'b' }]), 'a\nb');
  assert.equal(textOf([{ content: 'c' }]), 'c');
  assert.equal(textOf(null), '');
});

test('the newest assistant message after the turn wins', () => {
  const since = Date.parse('2026-01-01T00:00:00Z');
  const messages = [
    { role: 'assistant', content: 'old', timestamp: '2025-12-31T00:00:00Z' },
    { role: 'user', content: 'later', timestamp: '2026-01-01T00:01:00Z' },
    { role: 'assistant', content: 'newest', timestamp: '2026-01-01T00:02:00Z' },
    { role: 'assistant', content: '', timestamp: '2026-01-01T00:03:00Z' },
  ];
  assert.equal(newestAnswerSince(messages, since).text, 'newest');
});

test('an assistant message from before the turn is not reused as the answer', () => {
  const since = Date.parse('2026-01-01T00:00:00Z');
  const messages = [{ role: 'assistant', content: 'stale', timestamp: '2025-12-30T00:00:00Z' }];
  assert.equal(newestAnswerSince(messages, since), null);
});

test('no assistant message means no answer is invented', async () => {
  const { runner, store } = makeRunner({ messages: [{ role: 'user', content: 'hi', timestamp: new Date().toISOString() }] });
  store.addAgent({ displayName: 'x', agentInstanceId: 'a1' });
  const outcome = await runner.ask({ agentInstanceId: 'a1', sessionId: 's1', question: 'q' });
  assert.equal(outcome.error, 'no-answer');
  const events = store.timeline('a1');
  // Only the real outcome is stored, as a system note — never a fake reply.
  assert.equal(events.filter(e => e.role === 'assistant').length, 0);
  assert.equal(events.filter(e => e.role === 'system').length, 1);
});

test('a real assistant message is stored as the answer', async () => {
  const messages = [];
  const { runner, store } = makeRunner({
    messages,
    statuses: ['done'],
    onSend: () => {
      messages.push({ id: 'm-1', role: 'assistant', content: '拆分建议如下', timestamp: new Date().toISOString() });
    },
  });
  store.addAgent({ displayName: 'x', agentInstanceId: 'a2' });
  const outcome = await runner.ask({ agentInstanceId: 'a2', sessionId: 's2', question: 'q' });
  assert.equal(outcome.error, undefined);
  assert.equal(outcome.event.text, '拆分建议如下');
  assert.equal(store.timeline('a2')[0].role, 'assistant');
});

test('a send failure is reported as a failure, not swallowed', async () => {
  const { runner, store } = makeRunner({ throwOnSend: 'boom' });
  store.addAgent({ displayName: 'x', agentInstanceId: 'a3' });
  const outcome = await runner.ask({ agentInstanceId: 'a3', sessionId: 's3', question: 'q' });
  assert.equal(outcome.error, 'send-failed');
  const events = store.timeline('a3');
  assert.equal(events[0].role, 'system');
  assert.match(events[0].text, /boom/);
});

test('the runner passes the resident marker with the message', async () => {
  const now = new Date().toISOString();
  const sent = [];
  const { runner, store } = makeRunner({
    messages: [{ role: 'assistant', content: 'ok', timestamp: now }],
    statuses: ['done'],
    onSend: payload => sent.push(payload),
  });
  store.addAgent({ displayName: 'x', agentInstanceId: 'a4' });
  await runner.ask({ agentInstanceId: 'a4', sessionId: 's4', question: 'need answer' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, 'need answer');
  assert.equal(sent[0].options.resident.agentInstanceId, 'a4');
  assert.ok(typeof sent[0].options.resident.turnId === 'string' && sent[0].options.resident.turnId.length > 0);
});

test('undated historical assistant message is not reused when current turn produces no reply', async () => {
  const messages = [{ role: 'assistant', content: '上一轮回答（缺时间戳）' }];
  const { runner, store } = makeRunner({ messages, statuses: ['done'] });
  store.addAgent({ displayName: 'x', agentInstanceId: 'a5' });
  const outcome = await runner.ask({ agentInstanceId: 'a5', sessionId: 's5', question: '新问题' });
  assert.equal(outcome.error, 'no-answer');
  const events = store.timeline('a5');
  assert.equal(events.filter(e => e.role === 'assistant').length, 0);
  assert.equal(events.filter(e => e.role === 'system').length, 1);
});

test('reply from 500ms before the turn is not reused across consecutive questions', async () => {
  const priorAt = new Date(Date.now() - 500).toISOString();
  const messages = [
    { id: 'msg-1', role: 'user', content: '第一问', timestamp: priorAt },
    { id: 'msg-2', role: 'assistant', content: '第一问的回答', timestamp: priorAt },
  ];
  // Direct pure-function check without baseline must also reject pre-turn replies.
  assert.equal(newestAnswerSince(messages, Date.now()), null);

  let turn = 0;
  const { runner, store } = makeRunner({
    messages,
    statuses: ['done'],
    onSend: ({ text }) => {
      turn += 1;
      messages.push({ id: `u-${turn}`, role: 'user', content: text, timestamp: new Date().toISOString() });
      // Second turn produces no assistant message (e.g. cancelled or silent exit).
    },
  });
  store.addAgent({ displayName: 'x', agentInstanceId: 'a6' });
  const outcome = await runner.ask({ agentInstanceId: 'a6', sessionId: 's6', question: '第二问' });
  assert.equal(outcome.error, 'no-answer');
  assert.equal(store.timeline('a6').filter(e => e.role === 'assistant').length, 0);
});

test('tool-only output in current turn does not reuse previous reply or store tool blocks as answer', async () => {
  const messages = [
    { id: 'prev-a', role: 'assistant', content: '上一轮结论', timestamp: new Date(Date.now() - 200).toISOString() },
  ];
  const { runner, store } = makeRunner({
    messages,
    statuses: ['done'],
    onSend: () => {
      messages.push({
        id: 'tool-turn',
        role: 'assistant',
        content: [
          { type: 'tool_use', text: 'read_file src/app.js' },
          { type: 'tool_result', content: 'file contents' },
        ],
        timestamp: new Date().toISOString(),
      });
    },
  });
  store.addAgent({ displayName: 'x', agentInstanceId: 'a7' });
  const outcome = await runner.ask({ agentInstanceId: 'a7', sessionId: 's7', question: '只跑工具' });
  assert.equal(outcome.error, 'no-answer');
  assert.equal(store.timeline('a7').filter(e => e.role === 'assistant').length, 0);
});

test('explicit turnId matches the answer for the current turn even when history has undated replies', async () => {
  const messages = [
    { id: 'hist-1', role: 'assistant', content: '无时间戳旧回复' },
  ];
  const { runner, store } = makeRunner({
    messages,
    statuses: ['done'],
    onSend: ({ options }) => {
      messages.push({
        id: 'cur-1',
        role: 'assistant',
        turnId: options.turnId,
        content: '本轮准确回答',
      });
    },
  });
  store.addAgent({ displayName: 'x', agentInstanceId: 'a8' });
  const outcome = await runner.ask({ agentInstanceId: 'a8', sessionId: 's8', question: '按 turnId 匹配' });
  assert.equal(outcome.error, undefined);
  assert.equal(outcome.event.text, '本轮准确回答');
});
