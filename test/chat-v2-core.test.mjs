import test from 'node:test';
import assert from 'node:assert/strict';

import { buildTimeline, isCollapsed, NODE_KINDS } from '../src/next/chat/core/nodes.mjs';
import { dotFor, dotForTurn, DOT_STATES } from '../src/next/chat/core/statusDot.mjs';
import { FIXTURE_TURNS, FIXTURE_WITH_UNKNOWN } from '../src/next/chat/preview/fixture.mjs';

const step = (items) => ({ index: 0, items });

test('两条以上工具聚成 processGroup，单条保持独立 tool 节点', () => {
  const [turn] = buildTimeline([
    { steps: [step([{ kind: 'tool', name: 'Read', status: 'done' }, { kind: 'tool', name: 'Grep', status: 'done' }])] },
  ]);
  assert.equal(turn.nodes.length, 1);
  assert.equal(turn.nodes[0].kind, 'processGroup');
  assert.equal(turn.nodes[0].tools.length, 2);

  const [single] = buildTimeline([{ steps: [step([{ kind: 'tool', name: 'Bash', status: 'running' }])] }]);
  assert.equal(single.nodes[0].kind, 'tool');
});

test('派发前的工具不可展开，派发后可展开', () => {
  const [running] = buildTimeline([{ steps: [step([{ kind: 'tool', name: 'Bash', status: 'running' }])] }]);
  const [done] = buildTimeline([{ steps: [step([{ kind: 'tool', name: 'Bash', status: 'done', result: 'ok' }])] }]);
  assert.equal(running.nodes[0].expandable, false);
  assert.equal(done.nodes[0].expandable, true);
});

test('正文与错误永不折叠；过程组默认折叠；完全展开时已结束轮全部可见', () => {
  const [turn] = buildTimeline([
    {
      steps: [
        step([
          { kind: 'text', text: '正文' },
          { kind: 'tool', name: 'Read', status: 'done' },
          { kind: 'tool', name: 'Grep', status: 'done' },
          { kind: 'turnError', message: '出错了' },
        ]),
      ],
    },
  ]);
  const byKind = Object.fromEntries(turn.nodes.map((node) => [node.kind, node]));
  assert.equal(isCollapsed(byKind.assistant, 'steps', false), false);
  assert.equal(isCollapsed(byKind.turnError, 'full', false), false);
  assert.equal(isCollapsed(byKind.processGroup, 'steps', false), true);
  assert.equal(isCollapsed(byKind.processGroup, 'full', false), false);
  // 进行中的轮次在两种模式下都必须展开过程
  assert.equal(isCollapsed(byKind.processGroup, 'steps', true), false);
});

test('失败的斜杠命令永远可见，成功的可折叠', () => {
  const [turn] = buildTimeline([
    { steps: [step([{ kind: 'command', name: 'plan', ok: false }, { kind: 'command', name: 'compact', ok: true }])] },
  ]);
  assert.equal(turn.nodes[0].fold, 'never');
  assert.equal(turn.nodes[1].fold, 'collapsed');
});

test('闭集之外的节点落成 fallback，并保留原始内容', () => {
  const turn = buildTimeline(FIXTURE_WITH_UNKNOWN).find((t) => t.key === 'turn-4');
  const fallback = turn.nodes.find((node) => node.kind === 'fallback');
  assert.ok(fallback, '未知节点必须产生 fallback');
  assert.equal(fallback.raw.kind, 'future_node');
  assert.ok(NODE_KINDS.includes('fallback'));
});

test('状态点：进行中优先、阻塞次之、失败再次、其余完成', () => {
  const running = buildTimeline([{ running: true, steps: [step([{ kind: 'tool', name: 'Bash', status: 'running' }])] }])[0];
  assert.equal(dotForTurn(running), 'running');

  const blocked = buildTimeline([{ steps: [step([{ kind: 'turnMaxTokens' }])] }])[0];
  assert.equal(dotForTurn(blocked), 'blocked');

  const failed = buildTimeline([{ steps: [step([{ kind: 'tool', name: 'Bash', status: 'failed' }])] }])[0];
  assert.equal(dotForTurn(failed), 'failed');

  const done = buildTimeline([{ steps: [step([{ kind: 'text', text: '好了' }])] }])[0];
  assert.equal(dotForTurn(done), 'done');

  for (const node of buildTimeline(FIXTURE_TURNS).flatMap((t) => t.nodes)) {
    assert.ok(DOT_STATES.includes(dotFor(node)), `${node.kind} 的状态必须是闭集之一`);
  }
});

test('真实夹具能完整构建，且每轮都有节点', () => {
  const turns = buildTimeline(FIXTURE_TURNS);
  assert.equal(turns.length, FIXTURE_TURNS.length);
  for (const turn of turns) assert.ok(turn.nodes.length > 0, `${turn.key} 没有节点`);
  // 进行中的那一轮必须被判为 running
  assert.equal(dotForTurn(turns[turns.length - 1]), 'running');
});
