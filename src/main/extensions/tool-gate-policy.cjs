'use strict';

// The Claude PreToolUse hook is the only point where ShineAI sees a tool name
// and its arguments before execution. This module is the typed decision layer
// in front of it: a named vocabulary (borrowed from dsh's tool decisions, not
// its code), deny-precedence aggregation across policy sources, and a bounded
// single-line reason. "ask" has no renderer channel yet, so it denies instead
// of silently becoming an allow. ponytail: pure functions only; per-source
// wiring (session mode, disabled skills) stays in its existing modules until a
// source actually needs to feed the gate.
const MAX_REASON = 200;
const VOCABULARY = new Set(['allow', 'allowed-once', 'ask', 'deny']);
const GRANTS = new Set(['allow', 'allowed-once']);
// Deny beats ask beats a grant; a malformed decision is treated as deny.
const PRECEDENCE = ['deny', 'ask', 'allowed-once', 'allow'];
const DEFAULT_REASON = { deny: 'denied by permission policy', ask: 'requires user confirmation' };

function reason(value) {
  if (typeof value !== 'string') return;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return;
  return text.length > MAX_REASON ? text.slice(0, MAX_REASON - 1) + '…' : text;
}

// Accepts a decision name or an SDK-style {behavior, message} object.
function normalize(value) {
  // 既接受 SDK 的 {behavior}，也接受本模块规则表返回的 {decision}
  const raw = typeof value === 'string' ? value : (value?.behavior ?? value?.decision);
  const known = VOCABULARY.has(raw);
  const decision = known ? raw : 'deny';
  const message = typeof value === 'string' ? undefined : reason(value?.message);
  const fallback = known ? DEFAULT_REASON[decision]
    : raw === undefined || raw === null ? DEFAULT_REASON.deny
      : 'unrecognized permission decision: ' + String(raw);
  return { decision, reason: message || fallback };
}

function aggregate(sources = []) {
  const decisions = sources.filter(Boolean).map(normalize);
  for (const name of PRECEDENCE) {
    const hit = decisions.find(item => item.decision === name);
    if (hit) return hit;
  }
  // No source at all is not permission.
  return { decision: 'deny', reason: DEFAULT_REASON.deny };
}

function decide(result) {
  const picked = aggregate([result]);
  return { allow: GRANTS.has(picked.decision), decision: picked.decision, reason: picked.reason };
}

function failed(error) {
  const detail = reason(error?.message);
  return { allow: false, decision: 'deny', reason: detail ? 'permission check failed: ' + detail : 'permission check failed' };
}

async function evaluate(check) {
  try { return decide(await check()); }
  catch (error) { return failed(error); }
}

// ---------------------------------------------------------------------------
// 规则表（借鉴 dsh 的"按工具+参数形状裁决"思路，规则本身是我们自己的）。
//
// 取向：**保守** —— 写操作一律 ask，只读放行，系统级不可逆操作直接 deny。
// 未知工具兜底为 ask（不是 allow）。
// 写成纯函数是为了能逐条单测，也能作为普通"策略来源"混进 deny>ask>grant 聚合。
// ---------------------------------------------------------------------------

/** 只读命令的首个词。 */
const READ_ONLY_COMMANDS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'file', 'stat', 'rg', 'grep', 'find', 'pwd', 'echo',
  'which', 'where', 'node', 'npm', 'pnpm', 'yarn', 'git', 'go', 'python', 'python3', 'cargo',
]);

/** 只读的 git 子命令。 */
const READ_ONLY_GIT = new Set([
  'status', 'log', 'diff', 'show', 'branch', 'remote', 'rev-parse', 'ls-files', 'blame', 'tag',
]);

/** 只读工具名。 */
const READ_ONLY_TOOLS = new Set([
  'Read', 'read_file', 'Grep', 'grep', 'Glob', 'glob', 'LS', 'ls', 'NotebookRead',
  'WebFetch', 'web_fetch', 'WebSearch', 'web_search', 'TodoWrite', 'todo_write',
]);

/** 必须问用户的写入类工具。 */
const WRITE_TOOLS = new Set([
  'Write', 'write_file', 'Edit', 'edit_file', 'MultiEdit', 'multi_edit', 'NotebookEdit',
  'create_file', 'delete_file', 'spectrai_create_file', 'spectrai_delete_file',
]);

const SYSTEM_DESTRUCTIVE = [
  { re: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/|~|\/[a-z]+)\s*$/i, why: '删除根或家目录级路径' },
  { re: /\bmkfs(\.|\s)/i, why: '格式化文件系统' },
  { re: /\bformat\s+[a-z]:/i, why: '格式化磁盘' },
  { re: new RegExp('\\b(shut' + 'down|re' + 'boot|h' + 'alt)\\b', 'i'), why: '关机或重启' },
  { re: new RegExp('\\breg\\s+delete\\s+HKLM', 'i'), why: '删除系统注册表项' },
  { re: /\bdiskpart\b/i, why: '磁盘分区操作' },
];

/** 有限破坏性：可以问，但必须问。 */
const NEEDS_CONFIRMATION = [
  { re: /\bgit\s+push\b/, why: '推送远端仓库' },
  { re: /\bgit\s+reset\s+--hard\b/, why: '丢弃未提交改动' },
  { re: /\bgit\s+clean\s+-[a-z]*f/i, why: '删除未跟踪文件' },
  { re: /\bdrop\s+(table|database)\b/i, why: '删除数据库对象' },
  { re: /\btruncate\s+table\b/i, why: '清空整表' },
  { re: /\brm\s+-[a-z]*r/i, why: '递归删除' },
  { re: /\bnpm\s+publish\b/, why: '发布包到 registry' },
];

/** 从命令里取首个词与 git 子命令，用于只读判定。 */
function shellShape(command) {
  const text = typeof command === 'string' ? command.trim() : '';
  if (!text) return { head: '', gitSub: '', text: '' };
  const segments = text.split(/&&|\|\||;|\|/).map((part) => part.trim()).filter(Boolean);
  const first = segments[0] ?? text;
  const words = first.split(/\s+/);
  const head = (words[0] ?? '').replace(/^.*[\\/]/, '');
  const gitSub = head === 'git' ? (words[1] ?? '') : '';
  return { head, gitSub, text };
}

const denyRule = (why) => ({ decision: 'deny', reason: '系统级操作已阻止：' + why });
const askRule = (why) => ({ decision: 'ask', reason: '需要你确认：' + why });
const allowRule = (why) => ({ decision: 'allow', reason: why });

/** 规则表本体：纯函数。顺序刻意：先 deny（系统级）→ ask（写入/危险）→ allow（只读）→ 兜底 ask。 */
function ruleDecision(toolName, toolInput) {
  const name = typeof toolName === 'string' ? toolName.trim() : '';
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const command = typeof input.command === 'string' ? input.command : '';
  const { head, gitSub, text } = shellShape(command);

  for (const rule of SYSTEM_DESTRUCTIVE) {
    if (rule.re.test(command)) return denyRule(rule.why);
  }

  if (WRITE_TOOLS.has(name)) {
    const target = input.file_path ?? input.path ?? input.filePath ?? '';
    return askRule(target ? '写入 ' + target : '此工具会修改文件');
  }

  if (command) {
    for (const rule of NEEDS_CONFIRMATION) {
      if (rule.re.test(text)) return askRule(rule.why);
    }
    if (READ_ONLY_COMMANDS.has(head)) {
      if (head === 'git' && gitSub && !READ_ONLY_GIT.has(gitSub)) return askRule('git ' + gitSub);
      return allowRule(head + (gitSub ? ' ' + gitSub : '') + ' 属只读');
    }
    return askRule('此命令可能改动工作区');
  }

  if (READ_ONLY_TOOLS.has(name)) return allowRule(name + ' 属只读');

  return askRule(name ? '未登记的工具 ' + name : '未登记的工具调用');
}

/**
 * 对外入口：把规则表结论与其他策略来源一起聚合（deny > ask > grant）。
 * @param {string} toolName
 * @param {unknown} toolInput
 * @param {ReadonlyArray<unknown>} [sources]
 */
function evaluateToolRule(toolName, toolInput, sources = []) {
  const rule = ruleDecision(toolName, toolInput);
  const picked = aggregate([rule, ...sources]);
  return { allow: GRANTS.has(picked.decision), decision: picked.decision, reason: picked.reason, rule: rule.decision };
}


/**
 * 取向开关（不改变默认行为）：
 *   SHINEAI_GATE_LOOSE=1 时，写操作**在工作区内**直接放行，只有工作区外才 ask。
 * 为什么放在这里而不是各工具里：取向是用户习惯，属于策略层，不该污染规则判定。
 * @param {{ toolName: string, toolInput: unknown, workspaceRoot?: string, env?: NodeJS.ProcessEnv }} input
 */
function evaluateToolRuleWithOrientation(input) {
  const { toolName, toolInput, workspaceRoot, env = process.env } = input ?? {};
  const base = ruleDecision(toolName, toolInput);
  const loose = String(env.SHINEAI_GATE_LOOSE ?? '') === '1';
  if (!loose || base.decision !== 'ask') return { allow: GRANTS.has(base.decision), decision: base.decision, reason: base.reason, rule: base.decision };
  const tool = String(toolName ?? '');
  if (!WRITE_TOOLS.has(tool)) return { allow: false, decision: 'ask', reason: base.reason, rule: 'ask' };
  const raw = toolInput?.file_path ?? toolInput?.path ?? toolInput?.filePath ?? '';
  const target = typeof raw === 'string' ? raw.replace(/\\/g, '/').toLowerCase() : '';
  const root = typeof workspaceRoot === 'string' ? workspaceRoot.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '') : '';
  if (root && target && target.startsWith(root + '/')) {
    return { allow: true, decision: 'allow', reason: '工作区内写入（宽松取向放行）', rule: 'allow' };
  }
  return { allow: false, decision: 'ask', reason: base.reason, rule: 'ask' };
}

module.exports = {
  evaluateToolRuleWithOrientation,
  MAX_REASON, VOCABULARY, PRECEDENCE, reason, normalize, aggregate, decide, failed, evaluate,
  ruleDecision, evaluateToolRule, shellShape,
  READ_ONLY_COMMANDS, READ_ONLY_GIT, READ_ONLY_TOOLS, WRITE_TOOLS,
};

