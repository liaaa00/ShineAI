// 状态点语义（docs/SESSION-CHAT-REDESIGN §8）：全局唯一，位置固定（行首 8px 槽）。
// idle 灰 / blocked 橙 / running 动画 / done 绿，外加 failed 红 —— failed 只在
// 「操作失败」这一种语义上出现，避免和 blocked（等你决定）混淆。
// 纯函数，不碰 DOM：颜色和动画在 chat-v2.css 里按 data-dot 选。

export const DOT_STATES = Object.freeze(['idle', 'blocked', 'running', 'done', 'failed']);

export const DOT_LABEL = Object.freeze({
  idle: '待命',
  blocked: '等你决定',
  running: '进行中',
  done: '已完成',
  failed: '失败',
});

/** 单个节点的状态点。 */
export function dotFor(node) {
  switch (node?.kind) {
    case 'tool':
    case 'processGroup':
      return node.status === 'failed' ? 'failed' : node.status === 'running' ? 'running' : 'done';
    case 'command':
      return node.ok === false ? 'failed' : 'done';
    case 'turnError':
    case 'turnMaxTokens':
      return 'blocked';
    case 'steering':
      return 'running';
    case 'compaction':
      return 'done';
    default:
      // assistant / user / inbox / fallback：正文类，不占用「进度」语义。
      return 'idle';
  }
}

/** 整轮的状态点：进行中优先，其次阻塞，再次失败，最后完成。 */
export function dotForTurn(turn) {
  if (turn?.running) return 'running';
  const nodes = turn?.nodes ?? [];
  if (nodes.some((n) => n.kind === 'turnError' || n.kind === 'turnMaxTokens')) return 'blocked';
  if (nodes.some((n) => dotFor(n) === 'failed')) return 'failed';
  return 'done';
}
