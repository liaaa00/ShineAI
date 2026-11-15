// 会话流预览渲染 —— 结构与样式逐条对照 DeepSeek Harness 的实现（见 chat-v2.css 顶部来源清单）。
// 这一层只负责「画」：节点闭集与折叠决策在 core/，状态在 core/statusDot.mjs，
// 工具文案复用已有的 dev-tool-summary.mjs（不复制一份规则）。

import { buildTimeline, isCollapsed } from '../core/nodes.mjs';
import { describeTool, describeToolGroup, summarizeToolSegment } from '../../../renderer/assets/dev-tool-summary.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** dsh 的 IconChevronDownOutlineRegular：14px 线性 chevron，展开靠 CSS 旋转 180°。 */
function chevron(className) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  if (className) svg.setAttribute('class', className);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M4 6.2 8 10l4-3.8');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.3');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

/** 过程行左侧的活动图标：与 dsh 的 activity 分类一一对应（读/搜/写/改/命令/计划/问答/其他）。 */
function activityIcon(kind) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  const paths = {
    read: 'M4 3.2h5.6L12 5.6v7.2H4z M9.4 3.2v2.6H12',
    search: 'M7.2 2.8a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8z M10.6 10.6 13.4 13.4',
    write: 'M3.4 12.6h9.2 M4.6 9.8l6-6 1.6 1.6-6 6-2 .4z',
    edit: 'M3.2 12.8l.5-2.6 6.6-6.6 2.1 2.1-6.6 6.6z',
    command: 'M3.6 4.6 6 7l-2.4 2.4 M8.2 9.6h4.2',
    plan: 'M6 4.4h7 M6 8h7 M6 11.6h7 M3.2 4.4h.9 M3.2 8h.9 M3.2 11.6h.9',
    question: 'M6 6.2a2 2 0 1 1 2.6 2c-.5.2-.6.6-.6 1.1 M8 11.4h.01',
    other: 'M3.4 8h.01 M8 8h.01 M12.6 8h.01',
  };
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', paths[kind] ?? paths.other);
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.2');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

const ACTIVITY_OF_GROUP = { read: 'read', search: 'search', modify: 'edit', command: 'command', plan: 'plan', research: 'search', external: 'other', collab: 'other', diagnostics: 'other', other: 'other' };

/** dsh 的 formatRunDuration 口径：只给「1m 22s」「14s」「240ms」。 */
export function formatRunDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** 时长里的数字用等宽（dsh 的 .durationNumber）。 */
function durationParts(text) {
  const wrap = el('span');
  for (const piece of text.split(/(\d+)/)) {
    if (/^\d+$/.test(piece)) wrap.append(el('span', 'turn-process-duration', piece));
    else if (piece) wrap.append(document.createTextNode(piece));
  }
  return wrap;
}

// ---------- 用户消息卡（TurnTriggerNodeView） ----------
function triggerCard(text, time) {
  const card = el('section', 'trigger-card');
  card.dataset.turnTrigger = '';
  const head = el('button', 'trigger-header');
  head.type = 'button';
  head.setAttribute('aria-expanded', 'false');
  const iconWrap = el('span', 'trigger-icon');
  iconWrap.append(activityIcon('question'));
  head.append(iconWrap);
  const firstLine = String(text).split('\n')[0].trim();
  head.append(el('span', 'trigger-title', firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine));
  if (time) head.append(el('time', 'trigger-time', time));
  head.append(chevron('trigger-chevron'));

  const body = el('div', 'trigger-body');
  body.hidden = true;
  body.append(el('div', 'trigger-text', text));

  head.addEventListener('click', () => {
    body.hidden = !body.hidden;
    head.setAttribute('aria-expanded', String(!body.hidden));
    head.querySelector('svg').style.transform = body.hidden ? '' : 'rotate(180deg)';
  });

  card.append(head, body);
  return card;
}

// ---------- 轮次过程行（TurnProcessNodeView，位置在内容上方） ----------
function turnProcessRow(turn, open, onToggle) {
  const button = el('button', 'turn-process');
  button.type = 'button';
  if (open) button.dataset.open = '';
  button.setAttribute('aria-expanded', String(open));

  const label = el('span', 'turn-process-label');
  const failed = turn.nodes.some((node) => node.kind === 'turnError');
  const stopped = false;
  const duration = formatRunDuration((turn.endedAt ?? 0) - (turn.startedAt ?? 0));
  // dsh 的四种文案：已停止 / 本轮失败 / 用时 X / 工作完成
  if (stopped) label.append(document.createTextNode('已停止'));
  else if (failed) label.append(document.createTextNode('本轮失败'));
  else if (duration) {
    label.append(document.createTextNode('用时 '));
    label.append(durationParts(duration));
  } else label.append(document.createTextNode('工作完成'));
  button.append(label, chevron('turn-process-chevron'));

  button.addEventListener('click', onToggle);
  return button;
}

// ---------- 过程子行 ----------
function toolRow(tool, group) {
  const row = el('div', 'row');
  row.dataset.failed = String(tool.status === 'failed');
  const head = el('div', 'row-head');
  const leading = el('span', 'row-leading');
  leading.append(activityIcon(ACTIVITY_OF_GROUP[group] ?? 'other'));
  head.append(leading);
  head.append(el('span', 'row-title', describeTool(tool.name, tool.input)));
  head.append(el('span', 'row-separator'));
  if (tool.status === 'failed') head.append(el('span', 'row-summary', '失败'));
  else head.append(el('span', 'row-summary', tool.name));
  const meta = [tool.status === 'failed' ? null : formatRunDuration(tool.ms)].filter(Boolean).join(' · ');
  if (meta) head.append(el('span', 'row-meta', meta));
  row.append(head);
  if (tool.status === 'failed' && tool.result) {
    row.append(el('div', 'row-detail', String(tool.result).split('\n')[0]));
  }
  return row;
}

const asOperation = (tool) => ({ toolName: tool.name, toolInput: tool.input, isError: tool.status === 'failed' });

// ---------- 过程组（ChatGroupSeat） ----------
function groupBlock(node, collapsed, onToggle) {
  const wrap = el('div', 'group');
  const segment = summarizeToolSegment(node.tools.map(asOperation));
  const expanded = !collapsed;

  const title = el('button', 'group-title');
  title.type = 'button';
  title.setAttribute('aria-expanded', String(expanded));

  const leading = el('span', 'group-leading');
  const activity = el('span', 'group-activity');
  activity.append(activityIcon(ACTIVITY_OF_GROUP[segment.group] ?? 'other'));
  leading.append(activity, chevron('group-chevron'));
  title.append(leading, el('span', 'group-label', segment.text));

  const body = el('div', 'group-body');
  body.hidden = !expanded;
  for (const tool of node.tools) body.append(toolRow(tool, segment.group));

  title.addEventListener('click', () => {
    body.hidden = !body.hidden;
    title.setAttribute('aria-expanded', String(!body.hidden));
    onToggle?.();
  });

  wrap.append(title, body);
  return wrap;
}

// ---------- 正文 ----------
function assistantBlock(text) {
  const block = el('div', 'assistant');
  for (const paragraph of String(text).split(/\n{2,}/)) {
    if (!paragraph.trim()) continue;
    const p = el('p');
    for (const [index, piece] of paragraph.split('`').entries()) {
      if (index % 2 === 1) p.append(el('code', null, piece));
      else p.append(document.createTextNode(piece));
    }
    block.append(p);
  }
  return block;
}

function alertRow(kind, title, message) {
  const row = el('div', 'alert-row');
  row.dataset.kind = kind;
  row.append(el('span', 'alert-dot'));
  const copy = el('div', 'alert-copy');
  copy.append(el('span', 'alert-title', title));
  if (message) copy.append(el('span', 'alert-message', message));
  row.append(copy);
  return row;
}

function renderingFor(node, mode, turnRunning, redraw) {
  switch (node.kind) {
    case 'assistant':
      return assistantBlock(node.text);
    case 'processGroup':
      return groupBlock(node, isCollapsed(node, mode, turnRunning), redraw);
    case 'tool': {
      const tool = { name: node.name, input: node.input, status: node.status, ms: node.ms, result: node.result };
      const { group } = summarizeToolSegment([asOperation(tool)]);
      return toolRow(tool, group);
    }
    case 'compaction':
      return el('div', 'quiet-row', '上下文已压缩');
    case 'command': {
      const row = el('div', 'quiet-row');
      row.append(el('span', null, `/${String(node.name ?? '').replace(/^\//, '')}`));
      row.append(el('span', null, node.text || (node.ok ? '已完成' : '执行失败')));
      return row;
    }
    case 'turnError':
      return alertRow('error', '本轮失败', node.message);
    case 'turnMaxTokens':
      return alertRow('warn', '本轮触顶', '已停止生成');
    case 'inbox':
      return el('div', 'quiet-row', node.text);
    case 'steering': {
      const row = el('div', 'quiet-row');
      row.append(el('span', null, node.text));
      return row;
    }
    default: {
      const wrap = el('div', 'fallback');
      wrap.append(el('div', 'fallback-title', `未知节点 · ${String(node.raw?.kind ?? '?')}`));
      wrap.append(el('pre', 'fallback-body', JSON.stringify(node.raw, null, 2)));
      return wrap;
    }
  }
}

// ---------- 轮次 ----------
function turnSection(turn, mode, redraw, openState) {
  const section = el('section');
  section.dataset.turn = turn.key;

  const userNode = turn.nodes.find((node) => node.kind === 'user');
  if (userNode) section.append(triggerCard(userNode.text));

  const content = turn.nodes.filter((node) => node.kind !== 'user');
  // 未结束的轮次没有过程行（dsh：turn.status !== 'closed' → 不渲染）
  const open = openState.get(turn.key) ?? mode === 'full';
  if (!turn.running) {
    const row = turnProcessRow(turn, open, () => {
      openState.set(turn.key, !open);
      redraw();
    });
    section.append(row);
  }
  if (open || turn.running) {
    const body = el('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = '12px';
    for (const node of content) body.append(renderingFor(node, mode, turn.running, redraw));
    section.append(body);
  }
  return section;
}

export function renderChat(turns, mode = 'steps') {
  const scroll = el('div', 'v2-scroll');
  const column = el('div', 'v2-column');
  // 每一轮的展开状态存在这里：重绘时不能把别的轮次折回去。
  const openState = new Map();

  const draw = () => {
    column.replaceChildren();
    const timeline = buildTimeline(turns);
    for (const turn of timeline) column.append(turnSection(turn, mode, draw, openState));
    // 进行中：列末尾的蓝色状态行（ChatView .running）
    if (timeline.some((turn) => turn.running)) {
      const running = el('div', 'running');
      running.append(el('span', 'running-text', '深度思考中'));
      column.append(running);
    }
  };

  draw();
  scroll.append(column);
  return scroll;
}
