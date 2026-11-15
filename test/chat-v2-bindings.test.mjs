// M0 契约测试：真实 payload 形状 → 会话流 IR / 侧栏分组。
// 夹具字段逐条来自 mapConversationRow 与 session:get-history 的真实映射（见 bindings/ipc.ts 注释）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { toTurns, groupByProject } from '../src/next/chat/bindings/projection.mjs';

const msg = (over) => ({
  id: 'm1',
  sessionId: 's1',
  role: 'assistant',
  content: null,
  timestamp: '2026-11-15 12:00:00',
  isError: false,
  ...over,
});

test('toTurns: user 起新轮次，assistant 文本归入同一轮', () => {
  const turns = toTurns([
    msg({ id: 'u1', role: 'user', content: '把第 4 节的编号改成业务语言', timestamp: '2026-11-15 12:00:00' }),
    msg({ id: 'a1', role: 'assistant', content: '先定位再改。', timestamp: '2026-11-15 12:00:05' }),
  ]);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].title, '把第 4 节的编号改成业务语言');
  assert.deepEqual(turns[0].steps[0].items.map((i) => i.kind), ['user', 'text']);
  assert.equal(turns[0].steps[0].items[1].text, '先定位再改。');
});

test('toTurns: tool_use 先 running，tool_result 按 toolUseId 补全并算耗时', () => {
  const turns = toTurns([
    msg({ id: 'u1', role: 'user', content: '跑一下构建', timestamp: '2026-11-15 12:00:00' }),
    msg({
      id: 't1',
      role: 'assistant',
      toolName: 'Bash',
      toolInput: { command: 'npm run build' },
      toolUseId: 'call_1',
      timestamp: '2026-11-15 12:00:01',
    }),
    msg({
      id: 'r1',
      role: 'tool',
      toolUseId: 'call_1',
      toolResult: 'built in 8s',
      timestamp: '2026-11-15 12:00:12',
    }),
  ]);
  const tool = turns[0].steps[0].items.find((i) => i.kind === 'tool');
  assert.equal(tool.status, 'done');
  assert.equal(tool.result, 'built in 8s');
  assert.equal(tool.ms, 11_000);
});

test('toTurns: isError 的 tool_result 记 failed，不吞结果', () => {
  const turns = toTurns([
    msg({ id: 'u1', role: 'user', content: '导出', timestamp: '2026-11-15 12:00:00' }),
    msg({ id: 't1', role: 'assistant', toolName: 'Bash', toolUseId: 'c1', timestamp: '2026-11-15 12:00:01' }),
    msg({ id: 'r1', role: 'tool', toolUseId: 'c1', toolResult: 'EACCES', isError: true, timestamp: '2026-11-15 12:00:02' }),
  ]);
  const tool = turns[0].steps[0].items.find((i) => i.kind === 'tool');
  assert.equal(tool.status, 'failed');
  assert.equal(tool.result, 'EACCES');
});

test('toTurns: 工具后又有文本时开新 step，thinking 文本保留在内容之前', () => {
  const turns = toTurns([
    msg({ id: 'u1', role: 'user', content: '查一下', timestamp: '2026-11-15 12:00:00' }),
    msg({ id: 'a1', role: 'assistant', content: '先看目录。', timestamp: '2026-11-15 12:00:01' }),
    msg({ id: 't1', role: 'assistant', toolName: 'Read', toolUseId: 'c1', timestamp: '2026-11-15 12:00:02' }),
    msg({ id: 'r1', role: 'tool', toolUseId: 'c1', toolResult: 'ok', timestamp: '2026-11-15 12:00:03' }),
    msg({ id: 'a2', role: 'assistant', content: '目录里没有目标文件。', timestamp: '2026-11-15 12:00:04' }),
    msg({ id: 'a3', role: 'assistant', content: '换个路径找。', thinkingText: '先猜一下路径', timestamp: '2026-11-15 12:00:05' }),
  ]);
  assert.equal(turns[0].steps.length, 2);
  const kinds = turns[0].steps[1].items.map((i) => (i.thinking ? 'thinking' : i.kind));
  assert.deepEqual(kinds, ['text', 'thinking', 'text']);
});

test('toTurns: system 压缩行记 compaction，空内容不产生节点', () => {
  const turns = toTurns([
    msg({ id: 'u1', role: 'user', content: '继续', timestamp: '2026-11-15 12:00:00' }),
    msg({ id: 's1', role: 'system', content: '上下文压缩：前 6 轮已折叠', timestamp: '2026-11-15 12:00:01' }),
    msg({ id: 'a1', role: 'assistant', content: '   ', timestamp: '2026-11-15 12:00:02' }),
  ]);
  const kinds = turns[0].steps[0].items.map((i) => i.kind);
  assert.deepEqual(kinds, ['user', 'compaction']);
});

test('toTurns: 空数组/脏数据不崩，running 只标最后一轮', () => {
  assert.deepEqual(toTurns(null), []);
  assert.deepEqual(toTurns([null, undefined, 42]), []);
  const turns = toTurns(
    [
      msg({ id: 'u1', role: 'user', content: '第一轮' }),
      msg({ id: 'u2', role: 'user', content: '第二轮' }),
    ],
    { running: true },
  );
  assert.equal(turns.length, 2);
  assert.equal(turns[0].running, undefined);
  assert.equal(turns[1].running, true);
});

test('groupByProject: 按 config.workingDirectory 分组，项目名取末段', () => {
  const groups = groupByProject(
    [
      { id: 'a', name: '改 PRD', status: 'completed', startedAt: '2026-11-15T12:00:00Z', endedAt: null, config: { workingDirectory: 'D:\\AI\\ShineAI' } },
      { id: 'b', name: '导出脚本', status: 'error', startedAt: '2026-11-15T11:00:00Z', config: { workingDirectory: 'D:\\AI\\ShineAI' } },
      { id: 'c', name: '周报', status: 'idle', config: { workingDirectory: 'd:/projects/lite-hr/' } },
      { id: 'd', name: '无目录', config: {} },
      { name: '没有 id 的脏数据', config: { workingDirectory: 'D:\\AI\\ShineAI' } },
    ],
    { activeWorkingDirectory: 'D:\\AI\\ShineAI' },
  );
  assert.deepEqual(
    groups.map((g) => [g.name, g.sessions.length, Boolean(g.active)]),
    [
      ['ShineAI', 2, true],
      ['lite-hr', 1, false],
      ['(未指定目录)', 1, false],
    ],
  );
  assert.equal(groups[1].sessions[0].time, undefined);
});

// ---- client.mjs：真机读取层（preload session.* 包装）----

import {
  buildIpcSessionApi,
  resolveSessionApi,
  hasSessionApi,
  loadSessionList,
  loadConversation,
  loadConversationPage,
  loadQueue,
  mergeMessages,
} from '../src/next/chat/bindings/client.mjs';

test('resolveSessionApi: 认 electronAPI.session 与 api.session，都没有返回 null', () => {
  assert.equal(resolveSessionApi({ electronAPI: { session: { getHistory() {} } } })?.getHistory instanceof Function, true);
  assert.equal(resolveSessionApi({ api: { session: { getConversation() {} } } })?.getConversation instanceof Function, true);
  assert.equal(resolveSessionApi({}), null);
  assert.equal(resolveSessionApi(undefined), null);
  assert.equal(hasSessionApi({ electronAPI: { session: { getHistory() {} } } }), true);
  assert.equal(hasSessionApi({}), false);
});

test('resolveSessionApi: 只有 window.electron.ipcRenderer 时按通道名兜底（真实 renderer 的情形）', async () => {
  const calls = [];
  const host = { electron: { ipcRenderer: { invoke: async (channel, ...args) => { calls.push([channel, ...args]); return []; } } } };
  const api = resolveSessionApi(host);
  assert.equal(typeof api?.getHistory, 'function');
  await api.getHistory({ limit: 5 });
  await api.getConversation('s1');
  assert.deepEqual(calls, [
    ['session:get-history', { limit: 5 }],
    ['session:conversation-history', 's1'],
  ]);
  assert.equal(buildIpcSessionApi(null), null);
});

test('loadSessionList / loadConversation: 通道抛错时返回空数组，不抛给界面', async () => {
  const boom = { getHistory: () => { throw new Error('channel closed'); }, getConversation: async () => { throw new Error('nope'); } };
  const errors = [];
  assert.deepEqual(await loadSessionList(boom, { onError: (e) => errors.push(e.message) }), []);
  assert.deepEqual(await loadConversation(boom, 's1', { onError: (e) => errors.push(e.message) }), []);
  assert.deepEqual(errors, ['channel closed', 'nope']);
  assert.deepEqual(await loadSessionList(null), []);
  assert.deepEqual(await loadConversation(undefined, 's1'), []);
});

test('loadConversation: 同时吃「数组」和 { messages } 两种返回', async () => {
  const asArrayApi = { getConversation: async () => [{ id: 'm1', role: 'user', content: 'x' }] };
  const asPageApi = { getConversation: async () => ({ messages: [{ id: 'm2', role: 'user', content: 'y' }] }) };
  assert.equal((await loadConversation(asArrayApi, 's1')).length, 1);
  assert.equal((await loadConversation(asPageApi, 's1'))[0].id, 'm2');
  assert.deepEqual(await loadConversation(asArrayApi, ''), []);
});

test('loadConversationPage / loadQueue: 形状容错 + 默认值', async () => {
  const api = {
    getConversationPaged: async (_id, options) => ({ messages: [{ id: 'm1' }], hasMore: true, echoed: options }),
    getQueue: async () => [{ id: 'q1', text: '排队中', state: 'pending' }],
  };
  const page = await loadConversationPage(api, 's1', { beforeId: 'm9', limit: 20 });
  assert.equal(page.hasMore, true);
  assert.equal(page.messages.length, 1);
  assert.deepEqual((await loadQueue(api, 's1')).map((q) => q.id), ['q1']);
  assert.deepEqual(await loadConversationPage(null, 's1'), { messages: [], hasMore: false });
  assert.deepEqual(await loadQueue({}, 's1'), []);
});

test('mergeMessages: 按 id 去重并按 timestamp 升序，无 id 的不去重', async () => {
  const merged = mergeMessages(
    [
      { id: 'b', role: 'user', content: '晚', timestamp: '2026-11-15 12:00:10' },
      { id: 'a', role: 'user', content: '早', timestamp: '2026-11-15 12:00:00' },
    ],
    [
      { id: 'a', role: 'user', content: '早（重复）', timestamp: '2026-11-15 12:00:00' },
      { role: 'assistant', content: '无 id', timestamp: '2026-11-15T12:00:05.000Z' },
    ],
  );
  assert.deepEqual(merged.map((m) => m.content), ['早', '无 id', '晚']);
});
