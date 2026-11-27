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

function withTwo(store) {
  store.addAgent({ displayName: '架构', agentInstanceId: 'a1' });
  store.addAgent({ displayName: '测试', agentInstanceId: 'a2' });
}

test('a group needs a name and at least one real member', () => {
  const { store } = makeStore();
  withTwo(store);
  assert.deepEqual(store.saveGroup({ agentInstanceIds: ['a1'] }), { error: 'name-required' });
  assert.deepEqual(store.saveGroup({ name: '评审组' }), { error: 'members-required' });
  assert.deepEqual(store.saveGroup({ name: '评审组', agentInstanceIds: [] }), { error: 'members-required' });
});

test('non-resident ids are dropped from membership instead of stored', () => {
  const { store } = makeStore();
  withTwo(store);
  const { group } = store.saveGroup({ name: '评审组', agentInstanceIds: ['a1', 'ghost', 'a2', 'a1'] });
  assert.deepEqual(group.agent_instance_ids.sort(), ['a1', 'a2']);
});

test('a removed expert disappears from the group on read', () => {
  const { store } = makeStore();
  withTwo(store);
  const { group } = store.saveGroup({ name: '评审组', agentInstanceIds: ['a1', 'a2'] });
  const row = store.agentByInstance('a2');
  store.removeAgent(row.id);
  assert.deepEqual(store.groupById(group.id).agent_instance_ids, ['a1']);
});

test('updating a group replaces its members and name', () => {
  const { store } = makeStore();
  withTwo(store);
  const { group } = store.saveGroup({ name: '旧名', agentInstanceIds: ['a1', 'a2'] });
  const updated = store.saveGroup({ id: group.id, name: '新名', agentInstanceIds: ['a2'] });
  assert.equal(updated.group.name, '新名');
  assert.deepEqual(updated.group.agent_instance_ids, ['a2']);
  assert.equal(store.groups().length, 1);
});

test('a group message is stored once and keeps its sender', () => {
  const { store } = makeStore();
  withTwo(store);
  const { group } = store.saveGroup({ name: '评审组', agentInstanceIds: ['a1', 'a2'] });
  const sent = store.addGroupMessage({ groupId: group.id, senderInstanceId: 'user', text: '这个方案怎么看？' });
  assert.equal(sent.message.role, 'user');
  assert.equal(JSON.parse(sent.message.payload).sender, 'user');

  const reply = store.addGroupMessage({ groupId: group.id, senderInstanceId: 'a1', text: '我建议拆开' });
  assert.equal(reply.message.role, 'assistant');

  const thread = store.groupMessages(group.id);
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.messages[0].text, '这个方案怎么看？');
  assert.equal(thread.messages[1].text, '我建议拆开');
});

test('a non-member cannot post into the group', () => {
  const { store } = makeStore();
  withTwo(store);
  store.addAgent({ displayName: '外部', agentInstanceId: 'a3' });
  const { group } = store.saveGroup({ name: '评审组', agentInstanceIds: ['a1'] });
  assert.deepEqual(
    store.addGroupMessage({ groupId: group.id, senderInstanceId: 'a3', text: '插一句' }),
    { error: 'not-a-member' }
  );
});

test('an empty group message is rejected', () => {
  const { store } = makeStore();
  withTwo(store);
  const { group } = store.saveGroup({ name: '评审组', agentInstanceIds: ['a1'] });
  assert.deepEqual(store.addGroupMessage({ groupId: group.id, senderInstanceId: 'user', text: '   ' }), { error: 'empty-message' });
});

test('deleting a group takes its messages with it', () => {
  const { store, db } = makeStore();
  withTwo(store);
  const { group } = store.saveGroup({ name: '评审组', agentInstanceIds: ['a1'] });
  store.addGroupMessage({ groupId: group.id, senderInstanceId: 'user', text: 'hi' });
  store.deleteGroup(group.id);
  assert.equal(store.groups().length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM resident_events WHERE kind = 'group_msg'").get().n, 0);
});

test('group messages do not leak into an expert timeline', () => {
  const { store } = makeStore();
  withTwo(store);
  const { group } = store.saveGroup({ name: '评审组', agentInstanceIds: ['a1'] });
  store.addGroupMessage({ groupId: group.id, senderInstanceId: 'a1', text: '群里的回答' });
  store.addEvent({ agentInstanceId: 'a1', kind: 'consulted', text: '一对一的回答' });
  const timeline = store.timeline('a1');
  assert.equal(timeline.length, 1);
  assert.equal(timeline[0].text, '一对一的回答');
});

test('group messages do not consume the proactive budget', () => {
  const { store } = makeStore();
  withTwo(store);
  const { group } = store.saveGroup({ name: '评审组', agentInstanceIds: ['a1'] });
  store.addGroupMessage({ groupId: group.id, senderInstanceId: 'a1', text: '回答' });
  assert.equal(store.alertsToday('a1'), 0);
});

test('a message in a missing group is refused', () => {
  const { store } = makeStore();
  withTwo(store);
  assert.deepEqual(store.addGroupMessage({ groupId: 'nope', senderInstanceId: 'user', text: 'x' }), { error: 'not-found' });
  assert.deepEqual(store.groupMessages('nope'), { error: 'not-found' });
});
