'use strict';
const fs = require('node:fs');
const path = require('node:path');
const directoryAccess = require('./directory-access.cjs');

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

/**
 * 只读命令的首个词。
 * 注意：解释器与包管理器（node/npm/python/go/cargo）**不在**这里——它们能执行任意脚本，
 * 当作只读放行等于绕过整个门禁（2026-11-16 修正）。
 */
const READ_ONLY_COMMANDS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'file', 'stat', 'rg', 'grep', 'find', 'pwd', 'echo',
  'which', 'where', 'date', 'whoami', 'id', 'hostname', 'uname', 'df', 'du', 'sort', 'uniq',
  'jq', 'diff', 'basename', 'dirname', 'realpath', 'ps', 'netstat', 'ss', 'printenv',
  'awk', 'sed', 'cut', 'tr', 'nl', 'column', 'od', 'xxd', 'printf',
  'tree', 'md5sum', 'sha256sum',
]);

/** 解释器：能执行任意脚本，一律 ask。 */
const INTERPRETERS = new Set(['node', 'python', 'python3', 'py', 'ruby', 'perl', 'php', 'bash', 'sh', 'zsh', 'powershell', 'pwsh', 'cmd']);

/** 包管理器：只有明确安全的子命令放行。 */
const SAFE_SCRIPT_SUBCOMMANDS = new Set(['test', 't', 'ls', 'list', 'view', 'outdated', 'audit', 'why', 'info']);
const SAFE_RUN_SCRIPTS = new Set(['test', 'build', 'lint', 'check', 'typecheck', 'type-check', 'test:', 'verify']);

/** 不改文件、纯进程/编排控制的工具：放行。 */
const META_TOOLS = new Set([
  'TaskOutput', 'TaskStop', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet',
  'update_plan', 'Monitor', 'ScheduleWakeup', 'AskUserQuestion',
  'EnterPlanMode', 'ExitPlanMode', 'Skill', 'CronList', 'CronDelete', 'TodoRead',
  'ListMcpResources', 'ReadMcpResource', 'get_agent_output', 'list_agents', 'wait_agent_idle',
]);

/** MCP 命名空间里"名字即只读"的那些（按 `__` 最后一段判定）。 */
const READ_ONLY_MCP = new Set([
  'search_skills', 'search_mcp_tools', 'list_mcp_servers', 'library_list', 'library_search',
  'library_read', 'memory_recall', 'memory_list', 'memory_verify', 'list_canvas_ideas',
  'org_my_tasks', 'org_task_detail', 'device_list', 'device_list_sessions', 'device_list_files',
  'org_draft_deliverable', 'list_providers', 'list_sessions', 'get_session_summary', 'search_sessions',
]);

/** 只读的 git 子命令。 */
const READ_ONLY_GIT = new Set([
  'status', 'log', 'diff', 'show', 'branch', 'remote', 'rev-parse', 'ls-files', 'blame', 'tag',
]);

/** 只读工具名。 */
const READ_ONLY_TOOLS = new Set([
  'Read', 'read_file', 'Grep', 'grep', 'Glob', 'glob', 'LS', 'ls', 'NotebookRead',
  'WebFetch', 'web_fetch', 'WebSearch', 'web_search', 'TodoWrite', 'todo_write',
  'view_image', 'ViewImage', 'repo_map',
]);

/** 必须问用户的写入类工具。 */
const WRITE_TOOLS = new Set([
  'Write', 'write_file', 'Edit', 'edit_file', 'MultiEdit', 'multi_edit', 'NotebookEdit',
  'apply_patch', 'create_file', 'delete_file',
  'shineai_edit_file', 'shineai_write_file', 'shineai_create_file', 'shineai_delete_file',
  'spectrai_edit_file', 'spectrai_write_file', 'spectrai_create_file', 'spectrai_delete_file',
]);

const SYSTEM_DESTRUCTIVE = [
  { re: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/|~|\/[a-z]+)\s*$/i, why: '删除根或家目录级路径' },
  { re: /\bmkfs(\.|\s)/i, why: '格式化文件系统' },
  { re: /\bformat\s+[a-z]:/i, why: '格式化磁盘' },
  { re: new RegExp('\\breg\\s+delete\\s+HKLM', 'i'), why: '删除系统注册表项' },
  { re: /\bdiskpart\b/i, why: '磁盘分区操作' },
];
const POWER_CMD_HEADS = new Set(['shutdown', 'reboot', 'halt', 'poweroff', 'restart-computer', 'stop-computer']);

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

/**
 * 把一条命令切成段（&& || ; | 与换行），**引号里的分隔符不算分隔符**。
 * 不认识引号会把 `grep -E 'a|b'` 切成两段，既制造误问，也可能让危险段被引号掩护。
 */
function shellSegments(command) {
  const text = typeof command === 'string' ? command.trim() : '';
  if (!text) return [];
  const out = [];
  let buf = '';
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      buf += ch;
      if (quote === '"' && ch === '\\' && i + 1 < text.length) {
        i += 1;
        buf += text[i];
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '\n' || ch === ';') {
      out.push(buf); buf = ''; continue;
    }
    if (ch === '|') {
      out.push(buf); buf = '';
      if (text[i + 1] === '|') i += 1;
      continue;
    }
    if (ch === '&') {
      if (text[i + 1] === '&') {
        out.push(buf); buf = ''; i += 1; continue;
      }
      // Keep redirection forms like `2>&1`, `>&2`, `&>` intact; split bare background `&`.
      const prev = i > 0 ? text[i - 1] : '';
      const next = text[i + 1] || '';
      if (prev === '>' || next === '>') {
        buf += ch;
        continue;
      }
      out.push(buf); buf = ''; continue;
    }
    buf += ch;
  }
  out.push(buf);
  return out.map((part) => part.trim()).filter(Boolean);
}

/** 首段形状（保留旧接口，供测试与日志使用）。 */
function shellShape(command) {
  const text = typeof command === 'string' ? command.trim() : '';
  if (!text) return { head: '', gitSub: '', text: '' };
  const first = shellSegments(command)[0] ?? text;
  const words = first.split(/\s+/);
  const head = (words[0] ?? '').replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat)$/i, '');
  const gitSub = head === 'git' ? (words[1] ?? '') : '';
  return { head, gitSub, text };
}

function splitSegmentTokens(segment) {
  const tokens = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote) {
      cur += ch;
      if (quote === '"' && ch === '\\' && i + 1 < segment.length) {
        i += 1;
        cur += segment[i];
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) { tokens.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function hasCommandSubstitution(segment) {
  let quote = '';
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote === '\'') {
      if (ch === '\'') quote = '';
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < segment.length) { i += 1; continue; }
      if (ch === '"') { quote = ''; continue; }
    } else if (ch === '\'' || ch === '"') {
      quote = ch;
      continue;
    } else if (ch === '\\' && i + 1 < segment.length) {
      i += 1;
      continue;
    }
    if (ch === '`') return true;
    if (ch === '$' && segment[i + 1] === '(') return true;
  }
  return false;
}

const ENV_ASSIGN_TOKEN_RE = /^[A-Za-z_][A-Za-z0-9_]*=.*$/;

/** 只改变进程状态、不碰文件系统的段：跳过不看。 */
function isNoiseSegment(segment) {
  const s = segment.trim();
  if (!s) return true;
  if (hasCommandSubstitution(s)) return false;
  if (/^(cd|pushd|popd)(\s|$)/i.test(s)) return true;
  if (/^set\s+-[a-z]+$/i.test(s)) return true;
  const tokens = splitSegmentTokens(s);
  if (tokens.length > 0) {
    const start = tokens[0] === 'export' ? 1 : 0;
    if (start < tokens.length && tokens.slice(start).every((tok) => ENV_ASSIGN_TOKEN_RE.test(tok))) {
      return true;
    }
  }
  if (/^(true|:|exit\s+0)$/i.test(s)) return true;
  if (/^sleep\s+\d+(\.\d+)?$/.test(s)) return true;
  return false;
}

/** 单段裁决。 */
function judgeSegment(segment) {
  const s = segment.trim();
  if (hasCommandSubstitution(s)) return askRule('命令替换可能执行任意命令');
  // 引号里的 `>` 是内容不是重定向（如 `'<!--BODY-->'`），先剥掉再判。
  const bare = s.replace(/'[^']*'/g, "''").replace(/"(?:\\.|[^"\\])*"/g, '""');
  // 输出重定向到 /dev/null、NUL 之类不写任何文件，不算写入。
  const sinks = /^(\/dev\/null|\/dev\/stdout|\/dev\/stderr|nul|NUL|nul:|\$null)$/;
  const redirects = bare.match(/[0-9]?>>?\s*[^\s&|>]+/g) || [];
  for (const hit of redirects) {
    const target = hit.replace(/^[0-9]?>>?\s*/, '').replace(/^["']|["']$/g, '');
    if (!sinks.test(target)) return askRule('重定向写入文件');
  }
  if (/\bsed\s+(?:-[a-z]*i|--in-place\b|-[a-z]*f\s+\S+\s+[a-z]*i)/.test(bare)) return askRule('sed 原地修改文件');
  for (const rule of NEEDS_CONFIRMATION) {
    if (rule.re.test(s)) return askRule(rule.why);
  }
  // 剥离前导环境变量赋值与 `env` / `command` / `nohup` / `time` 包装器后再判真实命令。
  const allTokens = splitSegmentTokens(s);
  let cmdIdx = 0;
  let sawEnvOnly = false;
  while (cmdIdx < allTokens.length) {
    const tok = allTokens[cmdIdx];
    if (ENV_ASSIGN_TOKEN_RE.test(tok)) {
      cmdIdx += 1;
      continue;
    }
    const base = tok.replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
    if (base === 'env') {
      sawEnvOnly = true;
      cmdIdx += 1;
      while (cmdIdx < allTokens.length) {
        const next = allTokens[cmdIdx];
        if (next === '-u' || next === '--unset' || next === '-C' || next === '--chdir') {
          cmdIdx += 2;
          continue;
        }
        if (next.startsWith('-') || ENV_ASSIGN_TOKEN_RE.test(next)) {
          cmdIdx += 1;
          continue;
        }
        break;
      }
      continue;
    }
    if (base === 'command' || base === 'nohup' || base === 'time') {
      cmdIdx += 1;
      while (cmdIdx < allTokens.length && allTokens[cmdIdx].startsWith('-')) cmdIdx += 1;
      continue;
    }
    break;
  }
  if (cmdIdx >= allTokens.length && sawEnvOnly) {
    return allowRule('env 打印环境变量属只读');
  }
  const words = allTokens.slice(cmdIdx);
  const head = (words[0] ?? '').replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat)$/i, '');
  const sub = words[1] ?? '';
  const rest = words.slice(1).join(' ');

  if (head === 'tee') return askRule('重定向写入文件');
  // 看似只读、实则能删改的形态。
  if (head === 'find' && /(-delete|-exec\b|-execdir\b|-ok\b)/.test(rest)) return askRule('find 带删除或执行参数');
  if (head === 'sed' && /(?:^|\s|['";])(?:w\s+\S+|e\b)/i.test(rest)) return askRule('sed 带文件写入或命令执行参数');
  if (head === 'awk' && (/\bsystem\s*\(/i.test(rest) || /\bgetline\b/i.test(rest) || />>?\s*["']|["']\s*\|/.test(rest) || /\|\s*["']/.test(rest))) {
    return askRule('awk 带外部命令或文件写入');
  }

  if (head === 'git') {
    if (!sub) return allowRule('git 无子命令属只读');
    if (!READ_ONLY_GIT.has(sub)) return askRule('git ' + sub);
    // branch/tag/remote 只有"查看形态"才算只读。
    if (['branch', 'tag', 'remote'].includes(sub) && /(^|\s)(-[dDmMcC]|--delete|--move|--copy|--force|add|remove|set-url|rename|prune)\b/.test(rest)) {
      return askRule('git ' + sub + ' 带修改参数');
    }
    return allowRule('git ' + sub + ' 属只读');
  }
  // 包管理器：安全子命令（npm test / npm run build / npm ls …）放行。
  if (['npm', 'pnpm', 'yarn'].includes(head)) {
    if (SAFE_SCRIPT_SUBCOMMANDS.has(sub)) return allowRule(head + ' ' + sub + ' 属只读');
    const scriptName = words[2] ?? '';
    if (sub === 'run' && (SAFE_RUN_SCRIPTS.has(scriptName) || scriptName.startsWith('test:'))) {
      return allowRule(head + ' run ' + scriptName);
    }
    return askRule(head + ' ' + (sub || '') + ' 可能安装依赖或执行脚本');
  }
  if (INTERPRETERS.has(head)) return askRule('执行 ' + head + ' 脚本可能改动工作区');
  if (READ_ONLY_COMMANDS.has(head)) return allowRule(head + ' 属只读');
  return askRule('此命令可能改动工作区');
}

/** 逐段裁决：任一段不通过就整条不通过（修掉"只看第一段"的绕过）。 */
function judgeCommand(command) {
  const segments = shellSegments(command);
  if (!segments.length) return askRule('未登记的工具调用');
  let judged = 0;
  let lastReason = '仅切换目录或设置环境变量';
  for (const segment of segments) {
    if (isNoiseSegment(segment)) continue;
    judged += 1;
    const verdict = judgeSegment(segment);
    if (verdict.decision !== 'allow') return verdict;
    lastReason = verdict.reason;
  }
  return allowRule(judged === 0 ? '仅切换目录或设置环境变量' : lastReason);
}

const denyRule = (why) => ({ decision: 'deny', reason: '系统级操作已阻止：' + why });
const askRule = (why) => ({ decision: 'ask', reason: '需要你确认：' + why });
const allowRule = (why) => ({ decision: 'allow', reason: why });

function checkSystemDestructive(toolName, toolInput) {
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const command = typeof input.command === 'string' ? input.command : '';
  if (!command) return null;

  for (const seg of shellSegments(command)) {
    for (const rule of SYSTEM_DESTRUCTIVE) {
      if (rule.re.test(seg)) return denyRule(rule.why);
    }
    const tokens = splitSegmentTokens(seg);
    let idx = 0;
    while (idx < tokens.length) {
      const t = tokens[idx];
      if (ENV_ASSIGN_TOKEN_RE.test(t)) { idx += 1; continue; }
      const b = t.replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
      if (b === 'sudo' || b === 'env' || b === 'command' || b === 'nohup' || b === 'time') {
        idx += 1;
        while (idx < tokens.length && (tokens[idx].startsWith('-') || ENV_ASSIGN_TOKEN_RE.test(tokens[idx]))) idx += 1;
        continue;
      }
      break;
    }
    const head = (tokens[idx] ?? '').replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
    if (POWER_CMD_HEADS.has(head)) return denyRule('关机或重启');
  }
  return null;
}

/** 规则表本体：纯函数。顺序刻意：先 deny（系统级）→ ask（写入/危险）→ allow（只读）→ 兜底 ask。 */
function ruleDecision(toolName, toolInput) {
  const name = typeof toolName === 'string' ? toolName.trim() : '';
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const command = typeof input.command === 'string' ? input.command : '';

  const destructive = checkSystemDestructive(name, input);
  if (destructive) return destructive;

  if (WRITE_TOOLS.has(name)) {
    const target = input.file_path ?? input.path ?? input.filePath ?? '';
    return askRule(target ? '写入 ' + target : '此工具会修改文件');
  }

  if (command) return judgeCommand(command);

  if (READ_ONLY_TOOLS.has(name)) return allowRule(name + ' 属只读');
  if (META_TOOLS.has(name)) return allowRule(name + ' 不修改文件');
  if (name.startsWith('mcp__')) {
    const leaf = name.slice(name.lastIndexOf('__') + 2);
    if (READ_ONLY_MCP.has(leaf)) return allowRule(leaf + ' 属只读');
    // 通用转发工具：真正调用的那个子工具是只读的，就按只读放行。
    if (leaf === 'call_mcp_tool') {
      const inner = String(input.tool_name ?? '');
      if (READ_ONLY_MCP.has(inner)) return allowRule('转发到只读工具 ' + inner);
    }
  }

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
 * 取向（默认 = workspace，按真实使用统计定的）：
 *   - 默认：**写自己工作区内的文件直接放行**，写工作区外照旧 ask；
 *           只读照旧 allow；系统级不可逆照旧 deny。
 *   - `SHINEAI_GATE_STRICT=1`：退回"写操作一律 ask"。
 *   - `SHINEAI_GATE_LOOSE=1`：与默认相同（保留旧名，避免既有配置失效）。
 * 依据：回放本机 23260 条真实工具调用，写操作 3495 条几乎全在会话工作区内，
 * 一律 ask 意味着约 15% 的调用都要弹窗。取向属于用户习惯，不该污染规则判定本身。
 * @param {{ toolName: string, toolInput: unknown, workspaceRoot?: string, env?: NodeJS.ProcessEnv }} input
 */
function realpathNearest(targetPath) {
  let cur = path.resolve(targetPath);
  const suffix = [];
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = fs.realpathSync.native ? fs.realpathSync.native(cur) : fs.realpathSync(cur);
      return suffix.length ? path.join(real, ...suffix.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      suffix.push(path.basename(cur));
      cur = parent;
    }
  }
  return path.resolve(targetPath);
}

function isPathInsideWorkspace(rawPath, workspaceRoot) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return false;
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) return false;
  try {
    const absRoot = realpathNearest(workspaceRoot.trim());
    const resolvedTarget = path.isAbsolute(rawPath.trim())
      ? rawPath.trim()
      : path.resolve(absRoot, rawPath.trim());
    const absTarget = realpathNearest(resolvedTarget);
    const normRoot = process.platform === 'win32' ? absRoot.toLowerCase() : absRoot;
    const normTarget = process.platform === 'win32' ? absTarget.toLowerCase() : absTarget;
    const rel = path.relative(normRoot, normTarget);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function isPathInsideAccessScope(rawPath, { workspaceRoot, additionalDirectories, directoryAccessMode, homeDir } = {}) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return false;
  const mode = directoryAccess.normalizeDirectoryAccessMode(directoryAccessMode, 'workspace');
  if (mode === 'workspace') {
    if (isPathInsideWorkspace(rawPath, workspaceRoot)) return true;
    const extras = Array.isArray(additionalDirectories) ? additionalDirectories : [];
    return extras.some((root) => isPathInsideWorkspace(rawPath, root));
  }
  const check = directoryAccess.checkPathAccess(rawPath, {
    workspaceRoot,
    additionalDirectories,
    directoryAccessMode: mode,
    homeDir,
  });
  if (!check.allowed) return false;
  if (directoryAccess.isSensitiveSystemOrCredentialPath(check.resolvedPath)) return false;
  return true;
}

/**
 * Returns true when an `ask` decision represents a high-risk operation
 * (destructive command like `git push`, `rm -rf`, a system/sensitive file write,
 * or an out-of-scope file write) that must NEVER be silently bypassed by a blanket
 * `allow-session-tool` grant.
 */
function isHighRiskAsk(toolName, toolInput, workspaceRoot, scopeOptions = {}) {
  const name = typeof toolName === 'string' ? toolName.trim() : '';
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const command = typeof input.command === 'string' ? input.command : '';
  if (command) {
    for (const rule of NEEDS_CONFIRMATION) {
      if (rule.re.test(command)) return true;
    }
    if (hasCommandSubstitution(command)) return true;
  }
  if (WRITE_TOOLS.has(name)) {
    const raw = input.file_path ?? input.path ?? input.filePath ?? '';
    if (raw) {
      const check = directoryAccess.checkPathAccess(raw, {
        workspaceRoot,
        additionalDirectories: scopeOptions?.additionalDirectories,
        directoryAccessMode: scopeOptions?.directoryAccessMode || 'workspace',
        homeDir: scopeOptions?.homeDir,
      });
      if (check.blacklisted || (check.resolvedPath && directoryAccess.isSensitiveSystemOrCredentialPath(check.resolvedPath))) {
        return true;
      }
      if (workspaceRoot && !isPathInsideAccessScope(raw, {
        workspaceRoot,
        additionalDirectories: scopeOptions?.additionalDirectories,
        directoryAccessMode: scopeOptions?.directoryAccessMode || 'workspace',
        homeDir: scopeOptions?.homeDir,
      })) {
        return true;
      }
    }
  }
  return false;
}

function evaluateToolRuleWithOrientation(input) {
  const {
    toolName,
    toolInput,
    workspaceRoot,
    directoryAccessMode,
    additionalDirectories,
    homeDir,
    env = process.env,
  } = input ?? {};
  const base = ruleDecision(toolName, toolInput);
  const plain = { allow: GRANTS.has(base.decision), decision: base.decision, reason: base.reason, rule: base.decision };
  const tool = String(toolName ?? '');
  const mode = directoryAccess.normalizeDirectoryAccessMode(directoryAccessMode, 'workspace');
  if (WRITE_TOOLS.has(tool) && (mode === 'full' || mode === 'extended')) {
    const raw = toolInput?.file_path ?? toolInput?.path ?? toolInput?.filePath ?? '';
    if (raw) {
      const bl = directoryAccess.checkPathAccess(raw, {
        workspaceRoot,
        additionalDirectories,
        directoryAccessMode: 'full',
        homeDir,
      });
      if (bl.blacklisted) {
        return { allow: false, decision: 'deny', reason: bl.reason, rule: 'deny' };
      }
    }
  }
  const strict = String(env.SHINEAI_GATE_STRICT ?? '') === '1';
  if (strict || base.decision !== 'ask') return plain;
  if (!WRITE_TOOLS.has(tool)) return plain;
  const raw = toolInput?.file_path ?? toolInput?.path ?? toolInput?.filePath ?? '';
  if (isPathInsideAccessScope(raw, { workspaceRoot, additionalDirectories, directoryAccessMode: mode, homeDir })) {
    const scopeLabel = mode === 'full' ? '完全访问范围内写入（按目录权限放行）'
      : mode === 'extended' ? '用户目录/工作区范围内写入（按目录权限放行）'
        : '工作区内写入（按取向放行）';
    return { allow: true, decision: 'allow', reason: scopeLabel, rule: 'allow' };
  }
  return plain;
}

module.exports = {
  evaluateToolRuleWithOrientation,
  checkSystemDestructive,
  isPathInsideWorkspace,
  isPathInsideAccessScope,
  isHighRiskAsk,
  hasCommandSubstitution,
  MAX_REASON, VOCABULARY, PRECEDENCE, reason, normalize, aggregate, decide, failed, evaluate,
  ruleDecision, evaluateToolRule, shellShape, shellSegments, judgeSegment, judgeCommand, isNoiseSegment,
  READ_ONLY_COMMANDS, READ_ONLY_GIT, READ_ONLY_TOOLS, WRITE_TOOLS,
  INTERPRETERS, META_TOOLS, READ_ONLY_MCP, SAFE_SCRIPT_SUBCOMMANDS, SAFE_RUN_SCRIPTS,
};

