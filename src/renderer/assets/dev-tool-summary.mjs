// 工具调用摘要：复刻 WorkBuddy 的 metaFold 规则（只做展示）。
// 规范来源：WorkBuddy 本地资源 im-cloud-assistant-host-Cnzf0x_7.js
//   fpe（单条原子）→ Epe（决策 single/group/multiStage/categoryCount/fallback）→ Lpe（文案）。
// 要点：命令类不取目标；单条「动作 目标」；同组「组模板(主题)」；
//       跨组「动词1、动词2：主题」；无可归类工具 →「处理相关步骤」。

const FILE_FIELDS = ['filePath', 'file_path', 'path', 'notebook_path', 'target_file', 'file', 'name'];

// action：单条有目标；noObject：单条无目标。
const TOOL_SPECS = [
  { aliases: ['read_file', 'Read', 'read-file', 'shineai_read_file', 'read_document', 'read_attachment'], category: 'file_read', group: 'read', action: '读取', noObject: '查看相关文件', fields: FILE_FIELDS },
  { aliases: ['write_to_file', 'Write', 'write-file', 'write_file', 'shineai_write_file', 'create_file'], category: 'file_write', group: 'modify', action: '写入', noObject: '写入文件', fields: FILE_FIELDS },
  { aliases: ['replace_in_file', 'Edit', 'MultiEdit', 'edit-file', 'edit_file', 'apply_patch', 'apply_diff', 'shineai_edit_file', 'multi_edit', 'NotebookEdit', 'ReplaceFile', 'IDEReplaceFile', 'update_file'], category: 'file_edit', group: 'modify', action: '修改', noObject: '修改文件', fields: FILE_FIELDS },
  { aliases: ['append_to_file', 'append-to-file', 'NotebookWrite'], category: 'file_append', group: 'modify', action: '追加内容到', noObject: '追加文件内容', fields: FILE_FIELDS },
  { aliases: ['delete_files', 'delete_file', 'delete-files', 'remove_file'], category: 'file_delete', group: 'modify', action: '删除', noObject: '删除文件', fields: ['target_file', 'filePath', 'file_path', 'path', 'file'] },
  { aliases: ['list_dir', 'LS', 'list-dir', 'list_files', 'list-files', 'list_directory'], category: 'dir_list', group: 'read', action: '查看文件列表', noObject: '查看文件列表', fields: ['target_directory', 'root', 'path'] },
  { aliases: ['search_file', 'Glob', 'search-file', 'search_files', 'find', 'find_files'], category: 'file_search', group: 'search', action: '搜索文件', noObject: '搜索相关文件', fields: ['pattern', 'query', 'key', 'directory'] },
  { aliases: ['search_content', 'Grep', 'search-content', 'rg', 'search', 'search_file_content', 'RgSearchContent'], category: 'content_search', group: 'search', action: '搜索代码', noObject: '搜索相关代码', fields: ['pattern', 'query', 'key', 'directory'] },
  { aliases: ['codebase_search', 'CodebaseSearch', 'RAG_search'], category: 'codebase_search', group: 'search', action: '检索代码库', noObject: '检索代码库', fields: ['query'] },
  { aliases: ['read_lints', 'read-lints', 'LSP'], category: 'diagnostics', group: 'diagnostics', action: '检查诊断', noObject: '检查代码诊断', fields: ['paths', 'target'] },
  { aliases: ['execute_command', 'Bash', 'BashOutput', 'KillShell', 'PowerShell', 'execute', 'run_command', 'run_terminal_cmd', 'run_shell_command', 'shell', 'exec_command', 'commandExecution', 'localShellCall', 'local_shell_call', 'TerminalExecutor'], category: 'command', group: 'command', action: '运行命令', noObject: '运行命令', fields: [] },
  { aliases: ['web_search', 'WebSearch', 'websearch', 'web-search'], category: 'web_search', group: 'research', action: '搜索资料', noObject: '搜索网络资料', fields: ['query'] },
  { aliases: ['web_fetch', 'WebFetch', 'webfetch', 'web-fetch', 'fetch_url'], category: 'web_fetch', group: 'research', action: '读取网页', noObject: '读取网页内容', fields: ['title', 'url'] },
  { aliases: ['todo_write', 'TodoWrite', 'todo-write', 'todowrite', 'todoread', 'update_plan', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'], category: 'todo', group: 'plan', action: '整理任务计划', noObject: '整理任务计划', fields: [] },
  { aliases: ['plan_create', 'enter_plan_mode', 'EnterPlanMode'], category: 'plan', group: 'plan', action: '制定执行计划', noObject: '制定执行计划', fields: [] },
  { aliases: ['exit_plan_mode', 'exitPlanMode', 'ExitPlanMode'], category: 'plan_exit', group: 'plan', action: '等待确认执行计划', noObject: '等待确认执行计划', fields: [] },
  { aliases: ['task', 'Task', 'Agent', 'agent', 'spawn_agent', 'consult_experts', 'delegate_task'], category: 'subtask', group: 'collab', action: '调用子任务', noObject: '调用子任务', fields: ['description', 'subagent_name', 'agent'] },
  { aliases: ['send_message', 'SendMessage'], category: 'message', group: 'collab', action: '发送消息', noObject: '发送团队消息', fields: ['recipient', 'summary'] },
  { aliases: ['mcp_call_tool', 'call_mcp_tool', 'McpTool', 'mcp_call', 'DeferExecuteTool'], category: 'mcp_call', group: 'external', action: '调用 MCP', noObject: '调用 MCP 工具', fields: ['toolName', 'serverName'] },
  { aliases: ['skill', 'Skill', 'skills', 'use_skill', 'invoke_skill', 'load_skill', 'skill_search', 'search_skills', 'list_skills', 'skill_call', 'call_skill', 'fetch_skills', 'install_skill'], category: 'skill', group: 'external', action: '加载技能', noObject: '查找可用技能', fields: ['name', 'skill', 'query'] },
  { aliases: ['fetch_mcp_resource', 'mcp_resource'], category: 'mcp_resource', group: 'external', action: '读取 MCP 资源', noObject: '读取 MCP 资源', fields: ['uri', 'serverName'] },
  { aliases: ['view_image', 'ViewImage', 'image_read', 'imageview'], category: 'image', group: 'read', action: '读取', noObject: '查看相关文件', fields: ['image_path', 'path', 'file_path'] },
  { aliases: ['ImageGen', 'image_gen', 'generate_image'], category: 'image_gen', group: 'other', action: '生成图片', noObject: '生成图片', fields: [] },
  { aliases: ['AskUserQuestion', 'ask_user_question', 'askuserquestion'], category: 'user_question', group: 'collab', action: '等待你的回答', noObject: '等待你的回答', fields: [] },
];

const GROUP_TOPIC = { read: t => `查看 ${t}`, search: t => `定位${t}相关代码`, research: t => `收集${t}资料`, modify: t => `修改${t}`, command: t => `运行 ${t}`, diagnostics: t => `检查 ${t}`, plan: t => `整理 ${t} 计划`, collab: t => `协作处理${t}`, external: t => `获取 ${t}`, other: t => `处理${t}` };
const GROUP_NO_TOPIC = { read: '查看相关文件', search: '搜索相关代码', research: '收集资料', modify: '修改文件', command: '运行命令', diagnostics: '检查诊断', plan: '整理计划', collab: '协作分派', external: '调用外部服务', other: '处理多个步骤' };
const GROUP_VERB = { read: '查看文件', search: '定位代码', research: '收集资料', modify: '修改', command: '运行校验', diagnostics: '检查诊断', plan: '整理计划', collab: '协作分派', external: '调用服务', other: '处理' };
export const FALLBACK_SUMMARY = '处理相关步骤';

const UNKNOWN = { category: 'unknown', group: 'other', action: '执行操作', noObject: '执行其他操作', fields: [] };
const normalize = value => String(value || '').split('__').pop().trim().toLowerCase();
function findSpec(toolName) {
  const name = normalize(toolName);
  if (!name) return UNKNOWN;
  if (String(toolName).startsWith('mcp__')) return TOOL_SPECS.find(s => s.category === 'mcp_call');
  return TOOL_SPECS.find(spec => spec.aliases.some(alias => alias.toLowerCase() === name)) || UNKNOWN;
}

export const toolCategory = name => findSpec(name).category;
export const toolGroup = name => findSpec(name).group;
export const toolVerb = name => findSpec(name).action;

// WorkBuddy h2：含中日文按 16 字截断，其余按 6 个词截断。
function shortenText(value) {
  const text = String(value).trim();
  if (/[\u4e00-\u9fff\u3040-\u30ff]/.test(text)) return text.length > 16 ? `${text.slice(0, 16)}…` : text;
  const words = text.split(/\s+/);
  return words.length > 6 ? `${words.slice(0, 6).join(' ')}…` : text;
}
// WorkBuddy EI：去 file://、查询串、尾斜杠，取最后一段并解码。
function basename(value) {
  const text = String(value).replace(/^file:\/\//i, '').replace(/[?#].*$/, '').replace(/[\\/]+$/, '');
  const last = text.split(/[\\/]/).pop() || text;
  try { return decodeURIComponent(last); } catch { return last; }
}
// WorkBuddy dpe：路径取文件名，URL 取主机名，再截断。
function objectText(value) {
  if (value === undefined || value === null) return undefined;
  let text = (Array.isArray(value) ? value[0] : value);
  if (text === undefined || text === null || typeof text === 'object') return undefined;
  text = String(text).trim();
  if (!text) return undefined;
  if (/^file:\/\//i.test(text)) text = basename(text);
  else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = text.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/)?.[1] || text;
  else if (/^(?:[a-zA-Z]:[\\/]|\/|~[\\/]|\.{1,2}[\\/])/.test(text) || (/[\\/]/.test(text) && !/\s/.test(text))) text = basename(text);
  return shortenText(text);
}

export function toolObject(toolInput, toolName) {
  const spec = findSpec(toolName);
  if (spec.category === 'command') return '';
  for (const field of spec.fields) {
    const text = objectText(toolInput?.[field]);
    if (text) return text;
  }
  return '';
}

export function describeTool(toolName, toolInput) {
  const spec = findSpec(toolName);
  const object = toolObject(toolInput, toolName);
  return object ? `${spec.action} ${object}` : spec.noObject;
}

function operationName(op) { return op?.toolUse?.toolName || op?.result?.toolName || op?.liveResult?.toolName || op?.toolName || op?.name || ''; }
function operationInput(op) { return op?.toolUse?.toolInput || op?.result?.toolInput || op?.toolInput || op?.input || {}; }
function operationFailed(op) { return !!(op?.result?.isError || op?.isError || op?.status === 'failed' || op?.state === 'failed'); }

// 一段连续工具的摘要（WorkBuddy Epe + Lpe）。
export function describeToolGroup(operations) {
  const atoms = (operations || []).map(op => {
    const name = operationName(op);
    const spec = findSpec(name);
    return { spec, object: toolObject(operationInput(op), name) };
  }).filter(a => a.spec.category !== 'unknown' || a.object);
  if (!atoms.length) return FALLBACK_SUMMARY;
  if (atoms.length === 1) {
    const [{ spec, object }] = atoms;
    return object ? `${spec.action} ${object}` : spec.noObject;
  }
  const groups = [];
  for (const atom of atoms) {
    const found = groups.find(g => g.group === atom.spec.group);
    if (found) found.count += 1; else groups.push({ group: atom.spec.group, count: 1 });
  }
  const objects = atoms.map(a => a.object).filter(Boolean);
  const topic = objects.length ? objects[objects.length - 1] : '';
  if (groups.length === 1) return topic ? GROUP_TOPIC[groups[0].group](topic) : GROUP_NO_TOPIC[groups[0].group];
  if (topic) {
    const [a, b = a] = [...groups].sort((x, y) => y.count - x.count).slice(0, 2);
    return `${GROUP_VERB[a.group]}、${GROUP_VERB[b.group]}：${topic}`;
  }
  const categories = new Set(atoms.map(a => a.spec.category)).size;
  if (categories > 3) return `${categories} 类操作`;
  const largest = groups.reduce((best, g) => (g.count > best.count ? g : best), groups[0]);
  return GROUP_NO_TOPIC[largest.group];
}

function operationResultText(op) {
  return String(
    op?.result?.toolResult ?? op?.result?.content ?? op?.liveResult?.toolResult ?? op?.liveResult?.content ?? op?.toolResult ?? op?.content ?? ''
  ).replace(/<\/?tool_use_error>/gi, ' ').trim();
}
function operationHasResult(op) {
  return Boolean(op?.result) || op?.role === 'tool_result' || op?.toolResult !== undefined;
}
function trailingShellSegment(command) {
  const parts = String(command || '').split(/(?:&&|\|\||;)/);
  for (let i = parts.length - 1; i >= 0; i--) {
    const seg = parts[i].trim();
    if (seg) return seg;
  }
  return '';
}
const SEARCH_CLI_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)*(?:(?:env|command)\s+)*(?:(?:["']?(?:[^"'\\/\s]*[\\/])?)?(?:rg|grep|egrep|fgrep|ag|ack|findstr|select-string|sls)(?:\.exe)?\b|git(?:\.exe)?\s+grep\b)/i;
const REAL_SEARCH_ERR_RE = /(?:No such file or directory|cannot find the path|not recognized|command not found|Permission denied|Access is denied|os error|regex parse error|unrecognized|unknown flag|invalid option|Exit code (?!1(?:\D|$))\d+|exited with code (?!1(?:\D|$))\d+|exit status (?!1(?:\D|$))\d+|SyntaxError|fatal:|Segmentation fault)/i;
const EXIT_CODE_ONE_RE = /^(?:(?:Command\s+)?exited with code 1|Exit code 1(?:\s*\(no output\))?)\.?$/i;

/**
 * Detect expected non-match exit code 1 from search tools (`rg`, `grep`, etc.)
 * with no OS/CLI error output so normal codebase probing does not look broken.
 */
export function isBenignSearchMiss(op) {
  if (!operationFailed(op)) return false;
  const spec = findSpec(operationName(op));
  if (spec.category !== 'command' && spec.category !== 'content_search' && spec.category !== 'file_search') {
    return false;
  }
  if (spec.category === 'command') {
    const input = operationInput(op);
    const tail = trailingShellSegment(input?.command || input?.cmd || '');
    if (!tail || !SEARCH_CLI_RE.test(tail)) return false;
  }
  const text = operationResultText(op);
  if (REAL_SEARCH_ERR_RE.test(text)) return false;
  return !text || EXIT_CODE_ONE_RE.test(text);
}

/**
 * Classify a tool operation outcome as `ok`, `benign_miss` (e.g. `rg` exit 1
 * with zero matches), `recovered` (failed step retried cleanly later in the
 * same batch), or `failed` (genuine unresolved failure).
 */
export function classifyOperationOutcome(op, index = -1, operations = null) {
  if (!operationFailed(op)) return 'ok';
  if (isBenignSearchMiss(op)) return 'benign_miss';
  if (Array.isArray(operations) && index >= 0) {
    const category = findSpec(operationName(op)).category;
    if (category !== 'unknown') {
      for (let j = index + 1; j < operations.length; j++) {
        const later = operations[j];
        if (!later || !operationHasResult(later) || operationFailed(later)) continue;
        if (findSpec(operationName(later)).category === category) return 'recovered';
      }
    }
  }
  return 'failed';
}

// 渲染层用：一行摘要 + 决定图标的主组 + 失败数（仅未自愈的真实失败标红）。
export function summarizeToolSegment(operations) {
  const list = operations || [];
  const counts = new Map();
  let failed = 0;
  let softFailed = 0;
  for (let i = 0; i < list.length; i++) {
    const op = list[i];
    const group = findSpec(operationName(op)).group;
    counts.set(group, (counts.get(group) || 0) + 1);
    const outcome = classifyOperationOutcome(op, i, list);
    if (outcome === 'failed') failed++;
    else if (outcome === 'benign_miss' || outcome === 'recovered') softFailed++;
  }
  let group = 'other', best = 0;
  for (const [key, count] of counts) if (count > best) { group = key; best = count; }
  return { text: describeToolGroup(list), group, failed, softFailed };
}

// 进行中统一写作「正在…」，未知工具兜底同样给出明确的进行中反馈。
export function runningToolSummary(text) {
  if (!text) return text;
  return text.startsWith('正在') ? text : `正在${text}`;
}

export const WAITING_HINTS_ZH = [
  '正在建立上下文连接',
  '正在梳理上下文与执行步骤',
  '正在深度推理，请稍候',
  '正在组织回复内容',
];

export const WAITING_HINTS_EN = [
  'Connecting session context',
  'Planning execution steps',
  'Reasoning through details',
  'Composing response',
];

// 文件改动行路径展示：优先展示相对工作目录路径，深层或范围外路径收敛为「…/父目录/文件名」，完整路径留给悬停提示。
export function formatCompactFileChangePath(filePath, workingDirectory) {
  const raw = String(filePath || '').trim();
  if (!raw) return '';
  const norm = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!norm) return raw;

  const rawCwd = String(workingDirectory || '').trim();
  if (rawCwd) {
    const cwdNorm = rawCwd.replace(/\\/g, '/').replace(/\/+$/, '');
    if (cwdNorm) {
      const caseInsensitive = /^[A-Za-z]:\//.test(norm) || /^[A-Za-z]:\//.test(cwdNorm) || norm.startsWith('//');
      const fCmp = caseInsensitive ? norm.toLowerCase() : norm;
      const cCmp = caseInsensitive ? cwdNorm.toLowerCase() : cwdNorm;
      if (fCmp === cCmp) return '.';
      const prefix = cCmp.endsWith('/') ? cCmp : `${cCmp}/`;
      if (fCmp.startsWith(prefix)) {
        const rel = norm.slice(prefix.length);
        const relParts = rel.split('/').filter(Boolean);
        if (relParts.length > 4 && rel.length > 56) {
          return `…/${relParts.slice(-3).join('/')}`;
        }
        return rel || '.';
      }
    }
  }

  const isExplicitAbs = /^[A-Za-z]:\//.test(norm) || norm.startsWith('/') || norm.startsWith('//') || norm.startsWith('~/');
  const parts = norm.split('/').filter(Boolean);
  if (!isExplicitAbs) {
    if (parts.length > 4 && norm.length > 56) {
      return `…/${parts.slice(-3).join('/')}`;
    }
    return norm;
  }
  if (parts.length >= 3) {
    return `…/${parts.slice(-2).join('/')}`;
  }
  return norm;
}

function liveGroupKey(group) {
  if (!group) return '';
  if (group.type === 'tool_group') return `tg-${group.messages?.[0]?.id}`;
  return String(group.message?.id || '');
}

// 超长过程流进行中滑动窗口：短任务（<= threshold 步）保持全展开；
// 超过阈值时保留最近 keepTail 步实时展示，更早完成的步骤自动收拢为一行「已完成前 N 步 ˅」，点击即可一键展开/收起。
export function computeLiveProcessWindow(groups, { isLive = false, expandedTurns, threshold = 12, keepTail = 8 } = {}) {
  if (!isLive || !Array.isArray(groups) || groups.length === 0) return null;

  let lastUserIdx = -1;
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (g?.type === 'message' && g.message?.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }

  const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  const turnSlice = groups.slice(startIdx);
  if (turnSlice.length <= threshold) return null;

  const turnId = lastUserIdx >= 0
    ? String(groups[lastUserIdx].message?.id || '')
    : `orphan-${liveGroupKey(turnSlice[0])}`;
  if (!turnId) return null;

  const cutoff = Math.max(0, turnSlice.length - keepTail);
  const candidateKeys = [];
  for (let i = 0; i < cutoff; i++) {
    const g = turnSlice[i];
    const key = liveGroupKey(g);
    if (!key) continue;
    if (g.type === 'tool_group') {
      const hasPending = g.isActive === true || (Array.isArray(g.messages) && g.messages.some(m => m?.role === 'tool_use' && !turnSlice[i].messages.some(r => r?.role === 'tool_result' && r.toolUseId && r.toolUseId === m.toolUseId)));
      if (hasPending) continue;
      candidateKeys.push(key);
      continue;
    }
    if (g.type === 'file_change') {
      candidateKeys.push(key);
      continue;
    }
    const msg = g.message;
    if (!msg || msg.role !== 'assistant') continue;
    const text = String(msg.content || '').trim();
    if (msg.isThinking || msg.fileChange || text.length <= 240) {
      candidateKeys.push(key);
    }
  }

  if (candidateKeys.length < 3) return null;

  const expanded = Boolean(expandedTurns?.has?.(turnId));
  const hiddenKeys = expanded ? new Set() : new Set(candidateKeys);
  let anchorKey = '';
  if (expanded) {
    anchorKey = candidateKeys[0];
  } else {
    for (const g of turnSlice) {
      const k = liveGroupKey(g);
      if (k && !hiddenKeys.has(k)) {
        anchorKey = k;
        break;
      }
    }
  }
  if (!anchorKey) return null;

  return {
    turnId,
    expanded,
    foldedCount: candidateKeys.length,
    anchorKey,
    hiddenKeys,
  };
}

// 格式化运行耗时：60 秒内显示「12s」，超过 1 分钟显示「1m 24s」，配合 tabular-nums 跳秒不抖动。
export function formatLiveElapsed(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
}

function extractTargetFromDetail(detail, workingDirectory) {
  if (!detail || typeof detail !== 'string') return '';
  const trimmed = detail.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      for (const field of FILE_FIELDS) {
        if (typeof parsed?.[field] === 'string' && parsed[field].trim()) {
          return basename(formatCompactFileChangePath(parsed[field], workingDirectory));
        }
      }
    } catch {
      const m = trimmed.match(/"(?:file_path|filePath|path|target_file|name)"\s*:\s*"([^"\\]+)"/);
      if (m?.[1]) return basename(m[1]);
    }
    return '';
  }
  const cleaned = trimmed.replace(/^(?:tool_name|path|file)\s*:\s*/i, '').trim();
  if (!cleaned || cleaned.startsWith('{') || cleaned.startsWith('[')) return '';
  return objectText(cleaned) || '';
}

function hasUnresolvedToolCall(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const resolvedIds = new Set();
  for (const m of messages) {
    if (m?.role === 'tool_result' && m.toolUseId) resolvedIds.add(m.toolUseId);
  }
  for (const m of messages) {
    if (m?.role === 'tool_use') {
      if (!m.toolUseId || !resolvedIds.has(m.toolUseId)) return true;
    }
  }
  return false;
}

// WorkBuddy 风格底部常驻执行状态推导：
//   - waiting：首包尚未到达 →「等待模型响应」
//   - tool：工具正在执行或流式传输参数 →「正在写入 xxx.html / 正在运行命令 / …」
//   - thinking：模型正在推理思考 →「正在深度思考」
//   - generating：流式输出正文或步骤间推进 →「正在生成回复 / 正在推进下一步」
export function deriveLiveFooterStatus({
  groups,
  toolStatus,
  lastActivity,
  workingDirectory,
  zh = true,
} = {}) {
  const list = Array.isArray(groups) ? groups : [];
  let lastUserIdx = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    const g = list[i];
    if (g?.type === 'message' && g.message?.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const turnGroups = lastUserIdx >= 0 ? list.slice(lastUserIdx + 1) : list;

  // 1. 实时工具状态（包括工具参数仍在流式生成、尚未落成消息组之前）
  if (toolStatus && toolStatus.status && toolStatus.status !== 'completed') {
    const toolName = toolStatus.toolName || '';
    const spec = findSpec(toolName);
    const target = spec.category === 'command' ? '' : extractTargetFromDetail(toolStatus.detail, workingDirectory);
    if (zh) {
      const base = target ? `${spec.action} ${target}` : (toolName ? spec.noObject : '执行工具操作');
      return { phase: 'tool', waitingFirstReply: false, label: runningToolSummary(base) };
    }
    return {
      phase: 'tool',
      waitingFirstReply: false,
      label: target ? `Running ${toolName || 'tool'} · ${target}` : `Running ${toolName || 'tool'}`,
    };
  }

  // 2. 首包尚未到达
  if (turnGroups.length === 0) {
    return {
      phase: 'waiting',
      waitingFirstReply: true,
      label: zh ? '等待模型响应' : 'Waiting for model',
    };
  }

  const tail = turnGroups[turnGroups.length - 1];

  // 3. 末尾消息组自身仍处于活跃工具执行中
  if (tail?.type === 'tool_group' && (tail.isActive || hasUnresolvedToolCall(tail.messages))) {
    const ops = (tail.messages || [])
      .filter(m => m?.role === 'tool_use')
      .map(m => ({ toolName: m.toolName, toolInput: m.toolInput }));
    const summary = ops.length ? describeToolGroup(ops) : FALLBACK_SUMMARY;
    return {
      phase: 'tool',
      waitingFirstReply: false,
      label: zh ? runningToolSummary(summary) : 'Running tool step',
    };
  }

  // 4. 正在深度思考
  if (
    (tail?.type === 'message' && tail.message?.isThinking && !String(tail.message?.content || '').trim()) ||
    lastActivity?.type === 'thinking'
  ) {
    return {
      phase: 'thinking',
      waitingFirstReply: false,
      label: zh ? '正在深度思考' : 'Thinking deeply',
    };
  }

  // 5. 末尾是文件变更或刚跑完工具、正在衔接下一步
  if (tail?.type === 'file_change' || tail?.type === 'tool_group') {
    if (tail.type === 'file_change' && tail.isStreaming) {
      const fp = tail.fileChange?.filePath || tail.message?.fileChange?.filePath || '';
      const shortFile = fp ? basename(fp) : '';
      return {
        phase: 'tool',
        waitingFirstReply: false,
        label: zh ? (shortFile ? `正在写入 ${shortFile}` : '正在写入文件') : (shortFile ? `Writing ${shortFile}` : 'Writing file'),
      };
    }
    return {
      phase: 'generating',
      waitingFirstReply: false,
      label: zh ? '正在推进下一步' : 'Preparing next step',
    };
  }

  // 6. 正在流式输出或继续生成回复正文
  return {
    phase: 'generating',
    waitingFirstReply: false,
    label: zh ? '正在生成回复' : 'Generating response',
  };
}

/**
 * Strip raw SDK XML tags like `<tool_use_error>...</tool_use_error>` and
 * turn common JSON/schema validation traces into a concise row summary.
 */
export function formatToolResultSummary(value, zh = true) {
  const raw = String(value ?? '')
    .replace(/<\/?tool_use_error>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  if (/InputValidationError:\s*(?:\S+\s+)?was called with input that could not be parsed as JSON/i.test(raw)) {
    return zh ? '参数 JSON 格式异常（模型可自动重试）' : 'Invalid tool JSON arguments (auto-retrying)';
  }
  const missingMatch = raw.match(/InputValidationError:\s*(?:[^\n.]+\.)?\s*Missing required arguments:\s*(.+?)(?:\.\s*Call it again|$)/i);
  if (missingMatch) {
    return zh ? `缺少必填参数：${missingMatch[1].trim()}` : `Missing required arguments: ${missingMatch[1].trim()}`;
  }
  const genericInputErr = raw.match(/^InputValidationError:\s*(.+)$/i);
  if (genericInputErr) {
    return genericInputErr[1].trim();
  }
  return raw;
}

/**
 * Shorten verbose leading executable paths and shell wrappers in command rows
 * (e.g. `"C:\Users\...\Microsoft\WindowsApps\python.exe" script.py`) so
 * parallel/sequential commands remain distinguishable in narrow UI rows.
 */
export function formatCommandSummary(command, maxLength = 120) {
  let text = String(command ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';

  // Unwrap redundant cmd /c or powershell -Command wrappers when followed by inner command
  text = text.replace(
    /^(?:"[^"]*?(?:cmd|powershell|pwsh)(?:\.exe)?"|(?:[A-Za-z]:[\\/][^\s"]*|[^\s\\/]+)?(?:cmd|powershell|pwsh)(?:\.exe)?)\s+(?:\/[ck]|-(?:NoProfile|NonInteractive|ExecutionPolicy\s+\S+|WindowStyle\s+\S+|Command|c))\s+(?:-(?:NoProfile|NonInteractive|ExecutionPolicy\s+\S+|WindowStyle\s+\S+|Command|c)\s+)*/i,
    ''
  ).trim() || text;

  // Strip surrounding quotes if the whole unwrapped command was quoted
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    const inner = text.slice(1, -1).trim();
    if (inner) text = inner;
  }

  // Shorten a leading quoted path: "C:\...\python.exe" args -> python.exe args
  text = text.replace(/^"([^"]*?[\\/][^\\/"]+)"(?=\s|$)/, (_, exePath) => {
    const base = exePath.split(/[\\/]/).pop();
    return base || exePath;
  });

  // Shorten a leading unquoted path: C:\...\node.exe args -> node.exe args
  text = text.replace(/^((?:[A-Za-z]:)?[\\/][^\s]*[\\/][^\s\\/]+)(?=\s|$)/, (_, exePath) => {
    const base = exePath.split(/[\\/]/).pop();
    return base || exePath;
  });

  // If still long, compact deep Windows/POSIX paths inside arguments to basename
  if (text.length > 48) {
    text = text.replace(/(?:[A-Za-z]:[\\/]|~[\\/]|\/(?:Users|home|var|tmp|opt|usr)[\\/])[^\s"']*[\\/]([^\s"'\\/]+)/g, '…/$1');
  }

  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}


