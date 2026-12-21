import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_VISIBLE_SUBAGENTS,
  stripAgentPrefix,
  sortSidebarAgents,
  sliceVisibleSidebarAgents,
  getSidebarAgentVisual,
  buildSidebarAgentTooltip,
} from '../src/renderer/assets/dev-sidebar-subagents.mjs';
import { patchSidebarSubagentsSource } from '../scripts/patch-sidebar-subagents.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('stripAgentPrefix removes redundant Agent: prefix while keeping non-empty fallback', () => {
  assert.equal(stripAgentPrefix('Agent: SLC023 检查脚本'), 'SLC023 检查脚本');
  assert.equal(stripAgentPrefix('agent：隔离发布验证'), '隔离发布验证');
  assert.equal(stripAgentPrefix('直接任务名'), '直接任务名');
  assert.equal(stripAgentPrefix('Agent: '), 'Agent:');
});

test('sortSidebarAgents places active and failed sub-agents before completed and sorts newest first', () => {
  const agents = [
    { agentId: 'a-old', name: 'Agent: old', status: 'completed', createdAt: '2026-12-17T01:00:00Z' },
    { agentId: 'a-fail', name: 'Agent: fail', status: 'failed', createdAt: '2026-12-17T02:00:00Z' },
    { agentId: 'a-new', name: 'Agent: new', status: 'completed', createdAt: '2026-12-17T05:00:00Z' },
    { agentId: 'a-run', name: 'Agent: run', status: 'running', createdAt: '2026-12-17T03:00:00Z' },
    { agentId: 'a-pend', name: 'Agent: pend', status: 'pending', createdAt: '2026-12-17T04:00:00Z' },
  ];
  const sorted = sortSidebarAgents(agents);
  assert.deepEqual(
    sorted.map((a) => a.agentId),
    ['a-run', 'a-pend', 'a-fail', 'a-new', 'a-old'],
  );
});

test('sliceVisibleSidebarAgents caps historical items to 6 while preserving all active sub-agents', () => {
  const completedMany = Array.from({ length: 109 }, (_, idx) => ({
    agentId: `c-${idx}`,
    name: `Agent: task-${idx}`,
    status: 'completed',
  }));
  const collapsed = sliceVisibleSidebarAgents(completedMany, false);
  assert.equal(collapsed.visible.length, DEFAULT_VISIBLE_SUBAGENTS);
  assert.equal(collapsed.hiddenCount, 103);

  const expanded = sliceVisibleSidebarAgents(completedMany, true);
  assert.equal(expanded.visible.length, 109);
  assert.equal(expanded.hiddenCount, 0);

  const eightActive = [
    ...Array.from({ length: 8 }, (_, idx) => ({ agentId: `r-${idx}`, status: 'running' })),
    { agentId: 'c-1', status: 'completed' },
  ];
  const activeSlice = sliceVisibleSidebarAgents(eightActive, false);
  assert.equal(activeSlice.visible.length, 8, 'must never hide active running sub-agents behind the default cap');
  assert.equal(activeSlice.hiddenCount, 1);
});

test('getSidebarAgentVisual avoids bright-blue completed text and keeps active/failed cues', () => {
  const completed = getSidebarAgentVisual('completed');
  assert.equal(completed.showLabel, false);
  assert.notEqual(completed.dotColor, '#58A6FF');

  const running = getSidebarAgentVisual('running');
  assert.equal(running.showLabel, true);
  assert.equal(running.pulse, true);

  const failed = getSidebarAgentVisual('failed');
  assert.equal(failed.showLabel, true);
  assert.equal(failed.pulse, false);
});

test('buildSidebarAgentTooltip formats clean name, status, and model metadata', () => {
  const tip = buildSidebarAgentTooltip(
    { agentId: 'a1', name: 'Agent: 隔离发布补验', status: 'completed' },
    '已完成',
    { config: { providerId: 'codex', model: 'gpt-5.4' } },
  );
  assert.equal(tip, '隔离发布补验\n已完成\ncodex · gpt-5.4');
});

test('sidebar sub-agents patch is applied, idempotent, and preserves React hook ordering', () => {
  const rendererSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(rendererSrc.includes('/* shine-sidebar-agent-badge-compact */'));
  assert.ok(rendererSrc.includes('/* shine-sidebar-subagent-sort-v2 */'));
  assert.ok(rendererSrc.includes('/* shine-sidebar-subagent-list */'));
  assert.equal(patchSidebarSubagentsSource(rendererSrc).changed, false);

  const sortIdx = rendererSrc.indexOf('/* shine-sidebar-subagent-sort-v2 */');
  const earlyReturnIdx = rendererSrc.indexOf('if (expertAgents.length === 0 && normalAgents.length === 0) return null;', sortIdx);
  assert.ok(sortIdx > 0 && earlyReturnIdx > sortIdx, 'useMemo hooks must run before early return in AgentSubList');
});
