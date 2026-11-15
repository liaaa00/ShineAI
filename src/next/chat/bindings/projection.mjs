// 真实消息 → 会话流 IR 的投影层。
//
// 输入是 `bindings/ipc.ts` 里的 ConversationMessage（session:conversation-history 的真实返回），
// 输出是 core/nodes.mjs 认识的那套轮次 IR（turns[{key,title,startedAt,endedAt,steps:[{index,items}]}]）。
//
// 为什么单独一层：core/ 不许 import bindings/（设计 §4 的硬约束），features 只拿 props。
// 所以形状转换只能落在这一层，node 测试也不需要 React 和 Electron。
//
// 已知边界（不猜的地方一律留 TODO，等真实 payload 补齐）：
//   - 消息里没有「节点类型」字段；命令/压缩/错误这些节点只能从 role+content 文本特征识别，
//     metadata 里若有类型线索，等见到真实样本再收紧（见 markNodeType TODO）。
//   - 轮次边界按「role=user 且 content 非空」切；system 注入块已由主进程剥掉（gE/mE），不重复处理。

const TITLE_MAX = 40;

const text = (value) => (typeof value === 'string' ? value : value == null ? '' : String(value));

/** 时间戳可能是 ISO、也可能是 SQLite 的 "YYYY-MM-DD HH:MM:SS"（无时区）。解析不了就返回 null。 */
function toMs(value) {
  if (!value) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const raw = String(value);
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw) ? `${raw.replace(' ', 'T')}Z` : raw;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function titleOf(content) {
  const firstLine = text(content).split(/\r?\n/).find((line) => line.trim()) ?? '';
  return firstLine.trim().slice(0, TITLE_MAX);
}

/** 节点类型：目前只有文本特征可用，metadata 里的类型线索还在等真实样本。 */
function markNodeType(message) {
  const role = text(message.role);
  const content = text(message.content);
  if (role === 'system' && /compact|压缩/i.test(content)) return 'compaction';
  return null;
}

function toolStatusOf(message) {
  return message.isError ? 'failed' : 'done';
}

/** 一条 tool_result 行（有 toolUseId、有 toolResult、没有 toolName）用来补全已派发的工具。 */
const isToolResultRow = (message) =>
  Boolean(message.toolUseId) && message.toolName == null && message.toolResult != null;

const isToolCallRow = (message) => Boolean(message.toolName);

/**
 * @param {ReadonlyArray<import('./ipc.ts').ConversationMessage>} messages
 * @param {{ running?: boolean }} [options] 最后一条轮次是否仍在跑（由 watch/activity 决定）
 */
export function toTurns(messages, options = {}) {
  const turns = [];
  /** 工具项按 toolUseId 索引，等 result 行回来补状态。 */
  const pendingTools = new Map();

  const pushStep = (turn) => {
    turn.steps.push({ index: turn.steps.length, items: [] });
    return turn.steps[turn.steps.length - 1];
  };
  const currentStep = (turn) => turn.steps[turn.steps.length - 1] ?? pushStep(turn);

  const openTurn = (message, { withUser = true } = {}) => {
    const at = toMs(message.timestamp);
    const turn = {
      key: `turn:${message.id || `idx-${turns.length}`}`,
      title: withUser ? titleOf(message.content) : '',
      startedAt: at ?? 0,
      endedAt: at ?? 0,
      steps: [],
    };
    if (withUser) pushStep(turn).items.push({ kind: 'user', text: text(message.content) });
    else pushStep(turn);
    turns.push(turn);
    pendingTools.clear();
    return turn;
  };

  let turn = null;

  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue;
    const role = text(message.role);
    const content = text(message.content);

    if (role === 'user' && content.trim()) {
      turn = openTurn(message);
      continue;
    }
    if (!turn) turn = openTurn(message, { withUser: false });

    const at = toMs(message.timestamp);
    if (at !== null) {
      turn.endedAt = Math.max(turn.endedAt, at);
      if (!turn.startedAt) turn.startedAt = at;
    }

    if (isToolResultRow(message)) {
      const tool = pendingTools.get(message.toolUseId);
      if (tool) {
        tool.result = text(message.toolResult);
        tool.status = toolStatusOf(message);
        const started = toMs(tool.__at);
        if (started !== null && at !== null && at >= started) tool.ms = at - started;
        delete tool.__at;
      }
      continue;
    }

    if (isToolCallRow(message)) {
      // 新的工具调用意味着上一段文本已经收尾，后续文本属于新的 step。
      const step = currentStep(turn);
      if (step.items.some((item) => item.kind === 'text') && step.items.some((item) => item.kind === 'tool')) {
        pushStep(turn);
      }
      const tool = {
        kind: 'tool',
        name: text(message.toolName),
        input: message.toolInput ?? undefined,
        status: 'running',
        __at: message.timestamp,
      };
      (currentStep(turn).items).push(tool);
      if (message.toolUseId) pendingTools.set(message.toolUseId, tool);
      continue;
    }

    const nodeType = markNodeType(message);
    // 工具之后的文本属于新的 step（工具段收尾），否则同一 step 里会出现「文本-工具-文本」错序折叠。
    let step = currentStep(turn);
    if (step.items.some((item) => item.kind === 'tool')) step = pushStep(turn);
    if (nodeType === 'compaction') {
      step.items.push({ kind: 'compaction', note: content || '上下文压缩' });
      continue;
    }
    if (text(message.thinkingText).trim()) {
      step.items.push({ kind: 'text', text: text(message.thinkingText), thinking: true });
    }
    if (content.trim()) step.items.push({ kind: 'text', text: content });
  }

  if (options.running && turns.length > 0) turns[turns.length - 1].running = true;
  return turns;
}

/**
 * 侧栏：持久化会话列表 → 按 workingDirectory 分组。
 * 分组键是 config.workingDirectory（真实字段），项目名取目录最后一段。
 */
export function groupByProject(sessions, options = {}) {
  const groups = new Map();
  for (const session of Array.isArray(sessions) ? sessions : []) {
    if (!session || !session.id) continue;
    const dir = text(session.config?.workingDirectory).replace(/[\\/]+$/, '');
    const key = dir || '(未指定目录)';
    const name = dir.split(/[\\/]/).filter(Boolean).pop() ?? key;
    if (!groups.has(key)) groups.set(key, { id: key, name, sessions: [] });
    groups.get(key).sessions.push({
      id: session.id,
      title: text(session.name) || '(未命名会话)',
      time: session.endedAt ?? session.startedAt ?? undefined,
      status: session.status,
    });
  }
  const activeDir = text(options.activeWorkingDirectory).replace(/[\\/]+$/, '');
  return [...groups.values()]
    .map((group) => ({ ...group, active: Boolean(activeDir) && group.id === activeDir }))
    .sort((a, b) => b.sessions.length - a.sessions.length);
}
