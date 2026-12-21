import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compareConversationMessages, pairCrossGroupToolResults } from '../src/renderer/assets/dev-tool-pairing.mjs';
import { stepLabel } from '../src/renderer/assets/dev-tool-summary.mjs';
import { patchToolPairingOrder, patchToolPairingOrderRenderer } from '../scripts/patch-tool-pairing-order.mjs';

test('same-millisecond assistant text stays before tool_use even when tool_use UUID sorts lower', () => {
  // Exact real-world incident from session-1797573784237 (rows 1444..1447)
  const assistant = { id: 'd642d951-1b43-4ca4-ba73-65c6290319bc', role: 'assistant', timestamp: '2026-12-18T06:23:07.722Z', content: '切换执行通道后重新派发。' };
  const cancelUse = { id: '5ad00e33-b8be-4877-83a5-173aeb93cbf6', role: 'tool_use', toolName: 'cancel_agent', toolUseId: 'call_00_nq', timestamp: '2026-12-18T06:23:07.722Z' };
  const cancelRes = { id: 'b1fda0b1-304f-4aad-8313-b749330e725c', role: 'tool_result', toolName: 'cancel_agent', toolUseId: 'call_00_nq', timestamp: '2026-12-18T06:23:07.801Z' };

  const rendererSorted = [cancelUse, assistant, cancelRes].sort((a, b) => compareConversationMessages(a, b, () => false));
  assert.deepEqual(rendererSorted.map(m => m.role), ['assistant', 'tool_use', 'tool_result']);

  // Same-ms tool_use stays before tool_result too
  const instantResult = { id: '00000000-0000-0000-0000-000000000000', role: 'tool_result', toolUseId: 'call_00_nq', timestamp: '2026-12-18T06:23:07.722Z' };
  const instantSorted = [instantResult, cancelUse, assistant].sort((a, b) => compareConversationMessages(a, b, () => false));
  assert.deepEqual(instantSorted.map(m => m.role), ['assistant', 'tool_use', 'tool_result']);

  // Streaming drafts always remain at the tail
  const draft = { id: 'delta-s1', role: 'assistant', timestamp: '2026-12-18T06:23:07.000Z', isDelta: true };
  const withDraft = [draft, assistant, cancelUse].sort((a, b) => compareConversationMessages(a, b, m => m.id.startsWith('delta-')));
  assert.equal(withDraft.at(-1).id, 'delta-s1');
});

test('pairCrossGroupToolResults re-attaches orphaned tool_result across intervening system notice without merging unrelated groups', () => {
  const groups = [
    {
      type: 'tool_group',
      messages: [
        { id: 'u1', role: 'tool_use', toolName: 'cancel_agent', toolUseId: 'call-1' },
      ],
    },
    { type: 'message', message: { id: 'sys1', role: 'system', content: '子 Agent 进展停滞' } },
    {
      type: 'tool_group',
      messages: [
        { id: 'r1', role: 'tool_result', toolName: 'cancel_agent', toolUseId: 'call-1', toolResult: '{"success":true}' },
      ],
    },
    { type: 'message', message: { id: 'a1', role: 'assistant', content: '下一步说明' } },
    {
      type: 'tool_group',
      messages: [
        { id: 'u2', role: 'tool_use', toolName: 'spawn_agent', toolUseId: 'call-2' },
        { id: 'r2', role: 'tool_result', toolName: 'spawn_agent', toolUseId: 'call-2' },
      ],
    },
  ];

  const paired = pairCrossGroupToolResults(groups);
  // First tool_group received r1; empty orphaned group dropped; second unrelated tool_group kept separate
  assert.equal(paired.length, 4);
  assert.equal(paired[0].type, 'tool_group');
  assert.deepEqual(paired[0].messages.map(m => m.id), ['u1', 'r1']);
  assert.equal(paired[1].type, 'message');
  assert.equal(paired[2].type, 'message');
  assert.equal(paired[3].type, 'tool_group');
  assert.deepEqual(paired[3].messages.map(m => m.id), ['u2', 'r2']);
});

test('stepLabel renders readable Chinese and English labels for subagent and built-in file tools', () => {
  assert.equal(stepLabel('cancel_agent', { agentId: '8db1254a' }, true), '取消子智能体');
  assert.equal(stepLabel('get_agent_status', { agentId: '8db1254a' }, true), '查询子智能体状态');
  assert.equal(stepLabel('get_agent_output', { agentId: '8db1254a' }, true), '查看子智能体输出');
  assert.equal(stepLabel('cancel_agent', { agentId: '8db1254a' }, false), 'Cancel subagent');

  assert.equal(
    stepLabel('call_mcp_tool', { server_id: '__builtin__', tool_name: 'shineai_write_file', arguments: { file_path: 'C:/work/whale.js', content: 'x' } }, true),
    '写入 whale.js'
  );
  assert.equal(
    stepLabel('call_mcp_tool', { server_id: '__builtin__', tool_name: 'shineai_edit_file', arguments: { file_path: 'C:/work/whale.js', old_string: 'a', new_string: 'b' } }, true),
    '修改 whale.js'
  );
  assert.equal(
    stepLabel('call_mcp_tool', { server_id: '__builtin__', tool_name: 'cancel_agent', arguments: { agentId: '8db1254a' } }, true),
    '取消子智能体'
  );
});

test('patch-tool-pairing-order is applied and idempotent', () => {
  const bundle = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');
  assert.ok(bundle.includes('/* shine-tool-pairing-order */'));
  assert.equal(patchToolPairingOrder(), false);
  assert.equal(patchToolPairingOrderRenderer(bundle).changed, false);
});
