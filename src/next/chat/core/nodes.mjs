// 会话流节点闭集（docs/SESSION-CHAT-REDESIGN-2026-11-15.md §6）。
//
// 这一层是纯的：不订阅 IPC、不碰 DOM、不 import bindings/。
// 输入是本文件下方定义的「轮次 IR」，输出是可直接渲染的节点序列。
// 真实 session:* payload 形状尚未确认（文档 §5 = M0），适配放在 bindings 之后做，
// 在此之前预览用 fixtures 驱动，绝不在 core 里猜上游字段。

/** 节点闭集：11 个已知 + fallback。新增节点必须先改这里和文档。 */
export const NODE_KINDS = Object.freeze([
  'assistant', 'user', 'steering', 'tool', 'processGroup',
  'compaction', 'command', 'turnError', 'turnMaxTokens', 'inbox', 'queue', 'fallback',
]);

/** 永不折叠的节点：正文、错误、触顶、失败命令（§8）。 */
const NEVER_FOLD = new Set(['assistant', 'user', 'turnError', 'turnMaxTokens']);

/**
 * 轮次 IR：
 *   turn   = { key, title?, startedAt?, endedAt?, steps: Step[], running? }
 *   step   = { index, items: Item[] }
 *   item   = { kind:'text'|'tool'|'compaction'|'command'|'steering'|'inbox'|..., ... }
 * tool   = { kind:'tool', name, input?, result?, status:'running'|'done'|'failed', ms? }
 */

function toolNode(item, stepIndex) {
  const settled = item.status === 'done' || item.status === 'failed';
  return {
    kind: 'tool',
    key: `${stepIndex}:${item.name}:${item.seq ?? ''}`,
    name: item.name,
    input: item.input,
    result: item.result,
    status: item.status ?? 'running',
    ms: item.ms,
    stepIndex,
    // 派发前不可展开：没有结果就没有可展开的内容（§7）。
    expandable: settled,
    fold: 'collapsed',
  };
}

function groupNode(tools, stepIndex) {
  const failed = tools.some((t) => t.status === 'failed');
  const running = tools.some((t) => t.status === 'running');
  return {
    kind: 'processGroup',
    key: `group:${stepIndex}`,
    stepIndex,
    tools,
    status: failed ? 'failed' : running ? 'running' : 'done',
    // 同一 step 的工具聚成一组，默认折叠；组里出现失败时组头不改图标只改状态（§7）。
    fold: 'collapsed',
    expandable: true,
  };
}

/** 把一个 step 的 items 折叠成节点：>=2 个工具聚成 processGroup，单条保持独立 tool。 */
function nodesForStep(step, stepIndex) {
  const nodes = [];
  let pending = [];

  const flush = () => {
    if (pending.length === 0) return;
    nodes.push(pending.length === 1 ? toolNode(pending[0], stepIndex) : groupNode(pending, stepIndex));
    pending = [];
  };

  for (const item of step.items ?? []) {
    if (item && item.kind === 'tool') { pending.push(item); continue; }
    flush();
    if (!item || typeof item !== 'object' || !item.kind) {
      nodes.push({ kind: 'fallback', key: `fallback:${stepIndex}:${nodes.length}`, raw: item, fold: 'collapsed', expandable: true });
      continue;
    }
    switch (item.kind) {
      case 'text':
        nodes.push({ kind: 'assistant', key: `text:${stepIndex}:${nodes.length}`, text: item.text ?? '', fold: 'never' });
        break;
      case 'user':
        nodes.push({ kind: 'user', key: `user:${stepIndex}:${nodes.length}`, text: item.text ?? '', fold: 'never' });
        break;
      case 'steering':
        nodes.push({ kind: 'steering', key: `steering:${stepIndex}:${nodes.length}`, text: item.text ?? '', fold: 'collapsed' });
        break;
      case 'compaction':
        nodes.push({ kind: 'compaction', key: `compaction:${stepIndex}:${nodes.length}`, fold: 'collapsed' });
        break;
      case 'command': {
        const failed = item.ok === false;
        nodes.push({
          kind: 'command',
          key: `command:${stepIndex}:${nodes.length}`,
          name: item.name,
          text: item.text ?? '',
          ok: !failed,
          fold: failed ? 'never' : 'collapsed',
          expandable: !failed,
        });
        break;
      }
      case 'turnError':
        nodes.push({ kind: 'turnError', key: `error:${stepIndex}:${nodes.length}`, message: item.message ?? '', fold: 'never' });
        break;
      case 'turnMaxTokens':
        nodes.push({ kind: 'turnMaxTokens', key: `maxtokens:${stepIndex}:${nodes.length}`, fold: 'never' });
        break;
      case 'inbox':
        nodes.push({ kind: 'inbox', key: `inbox:${stepIndex}:${nodes.length}`, text: item.text ?? '', fold: 'never' });
        break;
      default:
        nodes.push({ kind: 'fallback', key: `fallback:${stepIndex}:${nodes.length}`, raw: item, fold: 'collapsed', expandable: true });
    }
  }
  flush();
  return nodes;
}

/** 一个轮次 → 节点序列。queue 不进消息流（它是输入区状态，§6 末条）。 */
export function nodesForTurn(turn) {
  const out = [];
  (turn.steps ?? []).forEach((step, index) => out.push(...nodesForStep(step, index)));
  return out;
}

/** 整份会话 → 轮次数组，每轮带自己的节点序列。 */
export function buildTimeline(turns) {
  return turns.map((turn, index) => ({
    key: turn.key ?? `turn:${index}`,
    title: turn.title ?? '',
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
    running: Boolean(turn.running),
    nodes: nodesForTurn(turn),
  }));
}

/**
 * 折叠决策。mode: 'steps'（默认，过程折叠、结论可见）| 'full'（完全展开）。
 * 永不折叠的节点在两种模式下都可见；full 只影响已结束轮次的过程行。
 */
export function isCollapsed(node, mode, turnRunning) {
  if (node.fold === 'never') return false;
  // 进行中的轮次过程必须可见：它是「现在在干什么」的唯一信号。
  if (turnRunning) return false;
  // 完全展开模式下，已结束轮次的过程行也保持可见。
  if (mode === 'full') return false;
  return node.fold === 'collapsed';
}
