// 工具调用摘要：复刻 WorkBuddy 的 metaFold 规则（只做展示）。
// 规范来源：WorkBuddy 本地资源 im-cloud-assistant-host-Cnzf0x_7.js
//   fpe（单条原子）→ Epe（决策 single/group/multiStage/categoryCount/fallback）→ Lpe（文案）。
// 要点：命令类不取目标；单条「动作 目标」；同组「组模板(主题)」；
//       跨组「动词1、动词2：主题」；无可归类工具 →「处理相关步骤」。

const FILE_FIELDS = ['filePath', 'file_path', 'path', 'notebook_path', 'target_file', 'file', 'name'];

// action：单条有目标；noObject：单条无目标。
const TOOL_SPECS = [
  { aliases: ['read_file', 'Read', 'read-file', 'shineai_read_file', 'read_document', 'read_attachment'], category: 'file_read', group: 'read', action: '读取', noObject: '查看相关文件', fields: FILE_FIELDS },
  { aliases: ['write_to_file', 'Write', 'write-file', 'write_file', 'shineai_write_file', 'shineai_create_file', 'spectrai_write_file', 'spectrai_create_file', 'create_file'], category: 'file_write', group: 'modify', action: '写入', noObject: '写入文件', fields: FILE_FIELDS },
  { aliases: ['replace_in_file', 'Edit', 'MultiEdit', 'edit-file', 'edit_file', 'apply_patch', 'apply_diff', 'shineai_edit_file', 'spectrai_edit_file', 'multi_edit', 'NotebookEdit', 'ReplaceFile', 'IDEReplaceFile', 'update_file'], category: 'file_edit', group: 'modify', action: '修改', noObject: '修改文件', fields: FILE_FIELDS },
  { aliases: ['append_to_file', 'append-to-file', 'NotebookWrite'], category: 'file_append', group: 'modify', action: '追加内容到', noObject: '追加文件内容', fields: FILE_FIELDS },
  { aliases: ['delete_files', 'delete_file', 'delete-files', 'remove_file', 'shineai_delete_file', 'spectrai_delete_file'], category: 'file_delete', group: 'modify', action: '删除', noObject: '删除文件', fields: ['target_file', 'filePath', 'file_path', 'path', 'file'] },
  { aliases: ['list_dir', 'LS', 'list-dir', 'list_files', 'list-files', 'list_directory'], category: 'dir_list', group: 'read', action: '查看文件列表', noObject: '查看文件列表', fields: ['target_directory', 'root', 'path'] },
  { aliases: ['repo_map', 'RepoMap', 'repo-map'], category: 'repo_map', group: 'read', action: '扫描代码结构', noObject: '扫描代码结构', fields: ['subdir', 'focus_files'] },
  { aliases: ['search_file', 'Glob', 'search-file', 'search_files', 'find', 'find_files'], category: 'file_search', group: 'search', action: '搜索文件', noObject: '搜索相关文件', fields: ['pattern', 'query', 'key', 'directory'] },
  { aliases: ['search_content', 'Grep', 'search-content', 'rg', 'search', 'search_file_content', 'RgSearchContent'], category: 'content_search', group: 'search', action: '搜索代码', noObject: '搜索相关代码', fields: ['pattern', 'query', 'key', 'directory'] },
  { aliases: ['codebase_search', 'CodebaseSearch', 'RAG_search'], category: 'codebase_search', group: 'search', action: '检索代码库', noObject: '检索代码库', fields: ['query'] },
  { aliases: ['read_lints', 'read-lints', 'LSP'], category: 'diagnostics', group: 'diagnostics', action: '检查诊断', noObject: '检查代码诊断', fields: ['paths', 'target'] },
  { aliases: ['execute_command', 'Bash', 'BashOutput', 'KillShell', 'PowerShell', 'execute', 'run_command', 'run_terminal_cmd', 'run_shell_command', 'shell', 'exec_command', 'commandExecution', 'localShellCall', 'local_shell_call', 'TerminalExecutor'], category: 'command', group: 'command', action: '运行命令', noObject: '运行命令', fields: [] },
  { aliases: ['run_guarded_sequence', 'RunGuardedSequence', 'guarded_sequence'], category: 'guarded_sequence', group: 'command', action: '按条件连跑', noObject: '按条件连跑步骤', fields: [] },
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
const MCP_CALL_SPEC = TOOL_SPECS.find(s => s.category === 'mcp_call') || UNKNOWN;
const TOOL_SPEC_BY_ALIAS = new Map();
for (const spec of TOOL_SPECS) {
  for (const alias of spec.aliases) {
    TOOL_SPEC_BY_ALIAS.set(alias.toLowerCase(), spec);
  }
}
const normalize = value => String(value || '').split('__').pop().trim().toLowerCase();
function findSpec(toolName) {
  const name = normalize(toolName);
  if (!name) return UNKNOWN;
  if (String(toolName).startsWith('mcp__')) return MCP_CALL_SPEC;
  return TOOL_SPEC_BY_ALIAS.get(name) || UNKNOWN;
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
const parsedStringCache = new Map();
const opInputCache = new WeakMap();
const opInputKeyCache = new WeakMap();
export function parseStepInput(input) {
  if (typeof input === 'string') {
    if (parsedStringCache.has(input)) return parsedStringCache.get(input);
    let parsed;
    try { parsed = JSON.parse(input); } catch { parsed = {}; }
    const result = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    if (parsedStringCache.size >= 512) parsedStringCache.delete(parsedStringCache.keys().next().value);
    parsedStringCache.set(input, result);
    return result;
  }
  return input && typeof input === 'object' && !Array.isArray(input) ? input : {};
}
function operationInput(op) {
  if (!op || typeof op !== 'object') return {};
  const raw = op.toolUse?.toolInput || op.result?.toolInput || op.toolInput || op.input;
  const cached = opInputCache.get(op);
  if (cached && cached.raw === raw) return cached.parsed;
  const parsed = parseStepInput(raw);
  opInputCache.set(op, { raw, parsed });
  return parsed;
}
const OP_KEY_FIELDS = [
  'file_path', 'filePath', 'path', 'target_file', 'notebook_path',
  'command', 'cmd', 'pattern', 'query', 'url', 'server_id', 'serverName',
  'tool_name', 'toolName', 'name', 'skill', 'directory', 'root', 'uri',
];
function operationInputKey(op) {
  if (!op || typeof op !== 'object') return '';
  const input = operationInput(op);
  const cached = opInputKeyCache.get(op);
  if (cached && cached.input === input) return cached.key;
  const keys = Object.keys(input);
  let key = '';
  if (keys.length) {
    const parts = [];
    for (const f of OP_KEY_FIELDS) {
      const v = input[f];
      if (v !== undefined && v !== null && v !== '') {
        const s = typeof v === 'string' ? v : (typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
        if (s) parts.push(`${f}=${s.length > 256 ? s.slice(0, 256) : s}`);
      }
    }
    if (parts.length) {
      key = parts.join('\x1f');
    } else {
      // Fallback for custom small inputs without serializing huge file bodies.
      const compact = {};
      for (const k of keys.slice(0, 8)) {
        const v = input[k];
        if (typeof v === 'string') compact[k] = v.length > 256 ? v.slice(0, 256) : v;
        else if (typeof v === 'number' || typeof v === 'boolean') compact[k] = v;
      }
      key = Object.keys(compact).length ? JSON.stringify(compact) : '';
    }
  }
  opInputKeyCache.set(op, { input, key });
  return key;
}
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
  if (atoms.every(a => a.spec.category === 'skill' && a.object)) {
    const names = { 'frontend-design': '网页设计', 'image-generation': '图片生成' };
    const labels = [...new Set(atoms.map(a => names[a.object] || a.object))];
    return `加载${labels.slice(0, 3).join('、')}${labels.length > 3 ? '等' : ''}技能`;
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
const EXISTENCE_PROBE_CLI_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)*(?:(?:env|command)\s+)*(?:(?:["']?(?:[^"'\\/\s]*[\\/])?)?(?:ls|dir|gci|get-childitem|get-command|gcm|get-item|gi|resolve-path|test-path|which|where|stat|test|type)(?:\.exe)?\b|command\s+-v\b)/i;
const SILENCED_STDERR_RE = /2>\s*(?:\/dev\/null|\$null|nul\b)|-(?:ErrorAction|ea)(?:\s+|:)(?:SilentlyContinue|Ignore|0)\b/i;
const DESTRUCTIVE_PIPE_RE = /\|\s*(?:remove-item|rm|del|erase|ri|set-content|out-file|xargs)\b/i;
const REAL_SEARCH_ERR_RE = /(?:No such file or directory|cannot find the path|not recognized|command not found|Permission denied|Access is denied|os error|regex parse error|unrecognized|unknown flag|invalid option|Exit code (?!1(?:\D|$))\d+|exited with code (?!1(?:\D|$))\d+|exit status (?!1(?:\D|$))\d+|SyntaxError|fatal:|Segmentation fault)/i;
const REAL_PROBE_ERR_RE = /(?:not recognized|command not found|Permission denied|Access is denied|unrecognized|unknown flag|invalid option|SyntaxError|ParserError|CommandNotFoundException|CategoryInfo|FullyQualifiedErrorId|fatal:|Segmentation fault)/i;
const EXIT_CODE_ONE_RE = /^(?:(?:Command\s+)?exited with code 1|Exit code 1(?:\s*\(no output\))?)\.?$/i;
const EXIT_CODE_PROBE_RE = /^(?:(?:Command\s+)?exited with code [12]|Exit code [12])(?:\s*\(no output\))?\.?$/i;

function isBenignExistenceProbe(command, text) {
  const cmd = String(command || '').trim();
  if (!cmd) return false;
  const tail = trailingShellSegment(cmd);
  if (!tail || !EXISTENCE_PROBE_CLI_RE.test(tail)) return false;
  if (!SILENCED_STDERR_RE.test(tail) || DESTRUCTIVE_PIPE_RE.test(tail)) return false;
  if (REAL_PROBE_ERR_RE.test(text)) return false;
  if (!text) return true;
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return true;
  // First line may be "Exit code 1/2" (or exit line at end) followed by paths/info found by probe segments.
  const hasProbeExit = lines.some(l => EXIT_CODE_PROBE_RE.test(l));
  const nonExitLines = lines.filter(l => !EXIT_CODE_PROBE_RE.test(l));
  if (!hasProbeExit) return false;
  return nonExitLines.every(l => !/(?:error:|exception|cannot access|no such file|categoryinfo|fullyqualifiederrorid)/i.test(l));
}

/**
 * Detect expected non-match exit code 1 from search tools (`rg`, `grep`, etc.)
 * or quiet multi-path existence probes (`ls ... 2>/dev/null`) with no OS/CLI error output
 * so normal environment/codebase probing does not look broken.
 */
export function isBenignSearchMiss(op) {
  if (!operationFailed(op)) return false;
  const spec = findSpec(operationName(op));
  if (spec.category !== 'command' && spec.category !== 'content_search' && spec.category !== 'file_search') {
    return false;
  }
  const text = operationResultText(op);
  if (spec.category === 'command') {
    const input = operationInput(op);
    const cmd = input?.command || input?.cmd || '';
    if (isBenignExistenceProbe(cmd, text)) return true;
    const tail = trailingShellSegment(cmd);
    if (!tail || !SEARCH_CLI_RE.test(tail)) return false;
  }
  if (REAL_SEARCH_ERR_RE.test(text)) return false;
  return !text || EXIT_CODE_ONE_RE.test(text);
}

const EDIT_MISMATCH_RE = /(?:String to replace not found in file|old_string not found|old_string matched \d+ times|Patch hunk #\d+ failed)/i;
function normalizedEditTarget(op) {
  const spec = findSpec(operationName(op));
  if (spec.category !== 'file_edit') return '';
  const input = operationInput(op);
  const raw = input?.file_path || input?.filePath || input?.path || input?.target_file || '';
  return typeof raw === 'string' ? raw.trim().replace(/\\/g, '/').toLowerCase() : '';
}

/**
 * Classify a tool operation outcome as `ok`, `benign_miss` (e.g. `rg` exit 1
 * with zero matches or quiet `ls ... 2>/dev/null` probe), `recovered` (failed step
 * retried cleanly later in the same batch), or `failed` (genuine unresolved failure).
 */
export function classifyOperationOutcome(op, index = -1, operations = null) {
  if (!operationFailed(op)) return 'ok';
  if (isBenignSearchMiss(op)) return 'benign_miss';
  if (Array.isArray(operations) && index >= 0) {
    // Matching the category alone hides unrelated failures (e.g. Read A, then Read B).
    const tool = operationName(op);
    const key = operationInputKey(op);
    const editTarget = normalizedEditTarget(op);
    const isEditMismatch = Boolean(editTarget && EDIT_MISMATCH_RE.test(operationResultText(op)));
    if (!tool || (!key && !isEditMismatch)) return 'failed';
    for (let j = index + 1; j < operations.length; j++) {
      const later = operations[j];
      if (!later || !operationHasResult(later) || operationFailed(later) || later.result?.isDelta) continue;
      if (key && operationName(later) === tool && operationInputKey(later) === key) return 'recovered';
      if (isEditMismatch && normalizedEditTarget(later) === editTarget) return 'recovered';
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
  // Single backward pass builds latest-success indices so recovery check stays O(N).
  const lastOkByToolKey = new Map();
  const lastOkEditTarget = new Map();
  for (let i = list.length - 1; i >= 0; i--) {
    const later = list[i];
    if (!later || !operationHasResult(later) || operationFailed(later) || later.result?.isDelta) continue;
    const tool = operationName(later);
    const key = operationInputKey(later);
    if (tool && key) {
      const tk = `${tool}\x00${key}`;
      if (!lastOkByToolKey.has(tk)) lastOkByToolKey.set(tk, i);
    }
    const editTarget = normalizedEditTarget(later);
    if (editTarget && !lastOkEditTarget.has(editTarget)) lastOkEditTarget.set(editTarget, i);
  }
  for (let i = 0; i < list.length; i++) {
    const op = list[i];
    const tool = operationName(op);
    const group = findSpec(tool).group;
    counts.set(group, (counts.get(group) || 0) + 1);
    if (!operationFailed(op)) continue;
    if (isBenignSearchMiss(op)) { softFailed++; continue; }
    const key = operationInputKey(op);
    const editTarget = normalizedEditTarget(op);
    const isEditMismatch = Boolean(editTarget && EDIT_MISMATCH_RE.test(operationResultText(op)));
    const recoveredByKey = Boolean(tool && key && (lastOkByToolKey.get(`${tool}\x00${key}`) ?? -1) > i);
    const recoveredByEdit = Boolean(isEditMismatch && (lastOkEditTarget.get(editTarget) ?? -1) > i);
    if (recoveredByKey || recoveredByEdit) softFailed++;
    else failed++;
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

function pendingStep(messages = []) {
  const resolved = new Set();
  let unkeyed = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === 'tool_result' && !m.isDelta) {
      if (m.toolUseId) resolved.add(m.toolUseId); else unkeyed = true;
    } else if (m?.role === 'tool_use') {
      if (m.toolUseId ? !resolved.has(m.toolUseId) : !unkeyed) return m;
      unkeyed = false;
    }
  }
}

const stepActions = new Map([
  ['search_mcp_tools', ['查找可用工具','Find available tools']], ['toolsearch',['查找可用工具','Find available tools']],
  ['tool_search',['查找可用工具','Find available tools']], ['list_mcp_servers',['获取可用工具列表','List tool services']],
  ['list_mcp_tools',['获取可用工具列表','List tools']], ['update_plan',['更新任务计划','Update task plan']],
  ['todowrite',['更新任务计划','Update task plan']], ['todo_write',['更新任务计划','Update task plan']],
  ['search_skills',['查找可用技能','Find skills']], ['list_skills',['查看可用技能','List skills']],
  ['skill_search',['查找可用技能','Find skills']], ['web_search',['搜索网页','Search the web']],
  ['websearch',['搜索网页','Search the web']], ['write_stdin',['向终端发送输入','Send terminal input']],
  ['generate_image',['生成图片','Generate image']], ['generate_video',['生成视频','Generate video']],
  ['get_agent_status',['查询子智能体状态','Check subagent status']],
  ['get_agent_output',['查看子智能体输出','Read subagent output']],
  ['cancel_agent',['取消子智能体','Cancel subagent']],
  ['list_agents',['查看子智能体列表','List subagents']],
  ['wait_agent',['等待子智能体完成','Wait for subagent']],
  ['wait_agent_idle',['等待子智能体空闲','Wait for subagent idle']],
  ['send_to_agent',['向子智能体发送指令','Message subagent']],
  ['spawn_subagent',['启动子智能体','Start subagent']],
  ['list_providers',['查看可用模型服务商','List providers']],
  ['list_sessions',['查看会话列表','List sessions']],
  ['get_session_summary',['查看会话摘要','Read session summary']],
  ['enter_worktree',['进入隔离工作区','Enter isolated worktree']]
]);
const skillTitles = new Map([['frontend-design','网页设计'], ['design','设计'], ['image-generation','图片生成']]);
function commandAction(command, zh) {
  const text = formatCommandSummary(command, 600);
  const say = (cn,en) => zh ? cn : en;
  if (/^(?:get-date|date)(?:\s|$)/i.test(text)) {
    return /(?:&&|;|\|)\s*(?:pwd|get-location)\b/i.test(text) ? say('获取当前时间和工作目录','Check time and working directory') : say('获取当前时间','Check current time');
  }
  if (/^(?:pwd|get-location)\b/i.test(text)) return say('查看工作目录','Check working directory');
  if (/^(?:curl(?:\.exe)?|wget|invoke-webrequest|invoke-restmethod)\s/i.test(text)) {
    const url = String(command).match(/https?:\/\/[^\s"'<>]+/i)?.[0];
    if (url) try {
      const {hostname,pathname} = new URL(url);
      const check = /(?:^|\s)(?:-I|--head|--write-out|-w)(?:\s|$)/.test(text);
      if (/(^|\.)wikipedia\.org$/i.test(hostname)) {
        if (check) return say('检查维基百科页面','Check Wikipedia page');
        return pathname.includes('/page/summary/') ? say('查询维基百科摘要','Get Wikipedia summary') : say('读取维基百科页面','Read Wikipedia page');
      }
      return say(check?'检查网页连接':'请求网页',check?'Check site':'Request page') + ' ' + hostname;
    } catch { /* incomplete streaming arguments */ }
    return say('请求网页','Request page');
  }
  const file = text.match(/(?:^|[\\/\s"'])([\w.\u4e00-\u9fff-]+\.(?:md|txt|js|ts|json|mjs|css|html|py|pdf))(?=["'\s;|]|$)/i)?.[1];
  if (/^(?:ls|dir|test|test-path|get-childitem|stat)\b/i.test(text)) return file ? say('检查文件 ','Check file ') + file : say('查看目录内容','List directory');
  if (/^(?:head|tail|cat|type|get-content)\b/i.test(text)) return file ? say('读取 ','Read ') + file : say('读取文件内容','Read file contents');
  if (SEARCH_CLI_RE.test(text)) return say('搜索文件内容','Search file contents');
  if (/^(?:npm|pnpm|yarn)\s+(?:run\s+)?build\b/i.test(text)) return say('构建项目','Build project');
  if (/^(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|check|smoke)\b|^(?:node --test|pytest|vitest)\b/i.test(text)) return say('运行测试','Run tests');
  if (/^git\s+status\b/i.test(text)) return say('检查工作区状态','Check workspace status');
  if (/^git\s+diff\b/i.test(text)) return say('查看代码改动','Review changes');
  if (/^pdfinfo\b/i.test(text)) return say('检查 PDF 信息','Check PDF metadata');
  return say('执行命令','Run command');
}

const TOOL_DISCOVERY_TOOLS = new Set(['search_mcp_tools', 'toolsearch', 'tool_search']);
const SKILL_DISCOVERY_TOOLS = new Set(['search_skills', 'skill_search']);
const MCP_WRAPPER_TOOLS = new Set(['call_mcp_tool', 'mcp_call_tool', 'mcp_call', 'mcptool']);
const IGNORED_MCP_SERVERS = new Set(['__builtin__', 'builtin', 'shineai-agent', 'shineai_agent', 'default']);

const MCP_SUBTOOL_LABELS = new Map([
  // Built-in browser (shineai-claw) & Playwright / Chrome DevTools MCP
  ['browser_navigate', { zh: '打开网页', en: 'Open page', target: 'url' }],
  ['navigate', { zh: '打开网页', en: 'Open page', target: 'url' }],
  ['navigate_page', { zh: '打开网页', en: 'Open page', target: 'url' }],
  ['goto', { zh: '打开网页', en: 'Open page', target: 'url' }],
  ['open_url', { zh: '打开网页', en: 'Open page', target: 'url' }],
  ['browser_new_tab', { zh: '新建标签页', en: 'New browser tab', target: 'url' }],
  ['new_tab', { zh: '新建标签页', en: 'New browser tab', target: 'url' }],
  ['new_page', { zh: '新建标签页', en: 'New browser tab', target: 'url' }],
  ['browser_close_tab', { zh: '关闭标签页', en: 'Close browser tab' }],
  ['close_tab', { zh: '关闭标签页', en: 'Close browser tab' }],
  ['close_page', { zh: '关闭标签页', en: 'Close browser tab' }],
  ['browser_reload', { zh: '刷新网页', en: 'Reload page' }],
  ['reload', { zh: '刷新网页', en: 'Reload page' }],
  ['browser_back', { zh: '返回上一页', en: 'Go back' }],
  ['browser_go_back', { zh: '返回上一页', en: 'Go back' }],
  ['go_back', { zh: '返回上一页', en: 'Go back' }],
  ['browser_forward', { zh: '前进下一页', en: 'Go forward' }],
  ['browser_go_forward', { zh: '前进下一页', en: 'Go forward' }],
  ['go_forward', { zh: '前进下一页', en: 'Go forward' }],
  ['browser_snapshot', { zh: '读取页面内容', en: 'Read page content' }],
  ['browser_get_page_text', { zh: '读取页面内容', en: 'Read page content' }],
  ['browser_extract', { zh: '提取页面内容', en: 'Extract page content' }],
  ['get_page_text', { zh: '读取页面内容', en: 'Read page content' }],
  ['page_snapshot', { zh: '读取页面内容', en: 'Read page content' }],
  ['take_snapshot', { zh: '读取页面内容', en: 'Read page content' }],
  ['browser_screenshot', { zh: '截取网页画面', en: 'Take page screenshot' }],
  ['browser_take_screenshot', { zh: '截取网页画面', en: 'Take page screenshot' }],
  ['take_screenshot', { zh: '截取网页画面', en: 'Take page screenshot' }],
  ['screenshot', { zh: '截取网页画面', en: 'Take page screenshot' }],
  ['browser_click', { zh: '点击页面元素', en: 'Click page element' }],
  ['click', { zh: '点击页面元素', en: 'Click page element' }],
  ['browser_double_click', { zh: '双击页面元素', en: 'Double-click element' }],
  ['double_click', { zh: '双击页面元素', en: 'Double-click element' }],
  ['browser_hover', { zh: '悬停页面元素', en: 'Hover page element' }],
  ['hover', { zh: '悬停页面元素', en: 'Hover page element' }],
  ['browser_type', { zh: '输入页面内容', en: 'Type into page' }],
  ['browser_fill', { zh: '输入页面内容', en: 'Type into page' }],
  ['browser_input', { zh: '输入页面内容', en: 'Type into page' }],
  ['fill', { zh: '输入页面内容', en: 'Type into page' }],
  ['fill_form', { zh: '填写页面表单', en: 'Fill page form' }],
  ['type_text', { zh: '输入页面内容', en: 'Type into page' }],
  ['browser_press_key', { zh: '发送按键操作', en: 'Press key' }],
  ['press_key', { zh: '发送按键操作', en: 'Press key' }],
  ['browser_select_option', { zh: '选择页面选项', en: 'Select page option' }],
  ['select_option', { zh: '选择页面选项', en: 'Select page option' }],
  ['browser_scroll', { zh: '滚动网页', en: 'Scroll page' }],
  ['scroll', { zh: '滚动网页', en: 'Scroll page' }],
  ['browser_wait', { zh: '等待页面加载', en: 'Wait for page' }],
  ['browser_wait_for', { zh: '等待页面加载', en: 'Wait for page' }],
  ['wait_for', { zh: '等待页面加载', en: 'Wait for page' }],
  ['browser_evaluate', { zh: '执行页面脚本', en: 'Run page script' }],
  ['evaluate_script', { zh: '执行页面脚本', en: 'Run page script' }],
  ['run_script', { zh: '执行页面脚本', en: 'Run page script' }],
  ['browser_set_viewport', { zh: '调整页面视口', en: 'Resize viewport' }],
  ['resize_page', { zh: '调整页面视口', en: 'Resize viewport' }],
  ['browser_download_url', { zh: '下载网页资源', en: 'Download web file', target: 'url' }],
  ['download_url', { zh: '下载网页资源', en: 'Download web file', target: 'url' }],
  ['browser_get_diagnostics', { zh: '检查页面诊断', en: 'Check page diagnostics' }],
  ['browser_console_messages', { zh: '检查页面日志', en: 'Check console logs' }],
  ['list_console_messages', { zh: '检查页面日志', en: 'Check console logs' }],
  ['get_console_message', { zh: '检查页面日志', en: 'Check console logs' }],
  ['browser_network_requests', { zh: '检查网络请求', en: 'Check network requests' }],
  ['list_network_requests', { zh: '检查网络请求', en: 'Check network requests' }],
  ['get_network_request', { zh: '检查网络请求', en: 'Check network requests' }],
  ['browser_list_targets', { zh: '查看浏览器状态', en: 'Inspect browser state' }],
  ['browser_list_windows', { zh: '查看浏览器窗口', en: 'List browser windows' }],
  ['browser_list_tabs', { zh: '查看标签页列表', en: 'List browser tabs' }],
  ['browser_get_app_state', { zh: '查看浏览器状态', en: 'Inspect browser state' }],
  ['browser_get_capabilities', { zh: '查看浏览器能力', en: 'Check browser capabilities' }],
  ['list_pages', { zh: '查看标签页列表', en: 'List browser tabs' }],
  ['browser_select_tab', { zh: '切换标签页', en: 'Switch browser tab' }],
  ['browser_switch_tab', { zh: '切换标签页', en: 'Switch browser tab' }],
  ['select_page', { zh: '切换标签页', en: 'Switch browser tab' }],
  // SSH / remote host
  ['ssh_connect', { zh: '连接远程主机', en: 'Connect remote host', target: 'host' }],
  ['ssh_exec', { zh: '执行远程命令', en: 'Run remote command', target: 'host' }],
  ['ssh_exec_safe', { zh: '执行远程命令', en: 'Run remote command', target: 'host' }],
  ['ssh_profile_list', { zh: '查看远程主机列表', en: 'List SSH profiles' }],
  ['ssh_profile_save', { zh: '保存远程主机配置', en: 'Save SSH profile', target: 'host' }],
  ['ssh_upload', { zh: '上传远程文件', en: 'Upload remote file', target: 'file' }],
  ['sftp_upload', { zh: '上传远程文件', en: 'Upload remote file', target: 'file' }],
  ['ssh_download', { zh: '下载远程文件', en: 'Download remote file', target: 'file' }],
  ['sftp_download', { zh: '下载远程文件', en: 'Download remote file', target: 'file' }],
  // Memory & knowledge library
  ['memory_recall', { zh: '检索长期记忆', en: 'Recall memory', target: 'query' }],
  ['recall_memory', { zh: '检索长期记忆', en: 'Recall memory', target: 'query' }],
  ['memory_save', { zh: '保存长期记忆', en: 'Save memory' }],
  ['save_memory', { zh: '保存长期记忆', en: 'Save memory' }],
  ['memory_update', { zh: '更新长期记忆', en: 'Update memory' }],
  ['update_memory', { zh: '更新长期记忆', en: 'Update memory' }],
  ['memory_forget', { zh: '归档长期记忆', en: 'Archive memory' }],
  ['memory_archive', { zh: '归档长期记忆', en: 'Archive memory' }],
  ['memory_list', { zh: '查看记忆列表', en: 'List memories' }],
  ['memory_list_pending', { zh: '查看待核验记忆', en: 'List pending memories' }],
  ['memory_verify', { zh: '核验长期记忆', en: 'Verify memory' }],
  ['library_search', { zh: '搜索资料库', en: 'Search library', target: 'query' }],
  ['library_read', { zh: '读取资料库', en: 'Read library', target: 'file_or_query' }],
  ['library_list', { zh: '查看资料库列表', en: 'List library' }],
  // Office / skills / sessions / team built-ins
  ['office_generate', { zh: '生成办公文档', en: 'Generate document', target: 'file_or_query' }],
  ['office_read', { zh: '读取办公文档', en: 'Read document', target: 'file' }],
  ['create_learned_skill', { zh: '沉淀可复用技能', en: 'Create reusable skill', target: 'query' }],
  ['analyze_skill_repo', { zh: '分析技能仓库', en: 'Analyze skill repo', target: 'url_or_query' }],
  ['install_skill', { zh: '安装技能', en: 'Install skill', target: 'query' }],
  ['install_plugin', { zh: '安装插件', en: 'Install plugin', target: 'query' }],
  ['create_standalone_session', { zh: '创建独立会话', en: 'Create standalone session' }],
  ['send_to_session', { zh: '向其他会话发消息', en: 'Message session' }],
  ['watch_session', { zh: '监听会话状态', en: 'Watch session' }],
  ['unwatch_session', { zh: '取消会话监听', en: 'Unwatch session' }],
  ['list_session_watches', { zh: '查看会话监听列表', en: 'List session watches' }],
  ['team_land_integration', { zh: '合并团队成果', en: 'Land team integration' }],
  ['check_merge_conflict', { zh: '检查合并冲突', en: 'Check merge conflict' }],
]);

function shortStepToken(value, maxLen = 24) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text || text.startsWith('{') || text.startsWith('[')) return '';
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

function extractUrlHost(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return '';
  try {
    return new URL(trimmed).hostname || '';
  } catch {
    return '';
  }
}

function cleanMcpServerId(value) {
  const raw = shortStepToken(typeof value === 'string' ? value : '', 24);
  if (!raw || IGNORED_MCP_SERVERS.has(raw.toLowerCase())) return '';
  const stripped = raw.replace(/^mcp[-_]/i, '').trim();
  return stripped || raw;
}

function cleanMcpSubToolDisplay(toolName, serverId) {
  let clean = shortStepToken(toolName, 32);
  if (!clean) return '';
  if (serverId) {
    const lowServer = serverId.toLowerCase();
    const lowClean = clean.toLowerCase();
    if (lowClean.startsWith(`${lowServer}_`) || lowClean.startsWith(`${lowServer}-`)) {
      const rest = clean.slice(serverId.length + 1).trim();
      if (rest) clean = rest;
    }
  }
  return clean.length > 26 ? `${clean.slice(0, 25)}…` : clean;
}

function pickMcpTarget(args, mode = 'auto') {
  if (!args || typeof args !== 'object') return '';
  const pickUrl = () => extractUrlHost(args.url || args.href || args.uri || args.repo_url || args.repoUrl);
  const pickHost = () => shortStepToken(args.profile || args.host || args.hostname || args.alias || args.target_host, 20);
  const pickFile = () => {
    for (const k of ['file_path', 'filePath', 'path', 'target_file', 'output_path', 'outputPath', 'filename', 'file']) {
      if (typeof args[k] === 'string' && args[k].trim()) return shortStepToken(basename(args[k]), 24);
    }
    return '';
  };
  const pickQuery = () => {
    for (const k of ['query', 'keyword', 'keywords', 'search', 'q', 'topic', 'title', 'name', 'repo', 'repository', 'table', 'channel']) {
      const token = shortStepToken(args[k], 22);
      if (token) return token;
    }
    return '';
  };
  if (mode === 'url') return pickUrl();
  if (mode === 'host') return pickHost();
  if (mode === 'file') return pickFile();
  if (mode === 'query') return pickQuery();
  if (mode === 'file_or_query') return pickFile() || pickQuery();
  if (mode === 'url_or_query') return pickUrl() || pickQuery();
  return pickUrl() || pickFile() || pickQuery();
}

function parseDirectMcpTool(tool) {
  const raw = String(tool || '').trim();
  if (!raw.startsWith('mcp__')) return { server: '', name: normalize(raw).replace(/^mcp_shineai-agent_/, '') };
  const parts = raw.split('__').filter(Boolean);
  if (parts.length >= 3) {
    return { server: parts[1], name: parts.slice(2).join('__').trim().toLowerCase() };
  }
  return { server: '', name: normalize(raw).replace(/^mcp_shineai-agent_/, '') };
}

function formatMcpSubToolLabel(nested, nestedArgs, serverId, zh, allowGeneric = true) {
  const known = MCP_SUBTOOL_LABELS.get(nested);
  if (known) {
    const base = zh ? known.zh : known.en;
    const target = known.target ? pickMcpTarget(nestedArgs, known.target) : '';
    if (!target) return base;
    return known.target === 'query' ? `${base} · ${target}` : `${base} ${target}`;
  }
  if (!allowGeneric || !nested) return '';
  const srv = cleanMcpServerId(serverId);
  const toolDisp = cleanMcpSubToolDisplay(nested, srv);
  if (!toolDisp) return '';
  const target = pickMcpTarget(nestedArgs, 'auto');
  const head = srv
    ? (zh ? `调用 ${srv} · ${toolDisp}` : `Call ${srv} · ${toolDisp}`)
    : (zh ? `调用外部工具 · ${toolDisp}` : `Call external tool · ${toolDisp}`);
  if (target && (head.length + target.length + 3) <= 52) {
    return `${head} · ${target}`;
  }
  return head;
}

function discoveryQuery(args) {
  return shortStepToken(args.query || args.keyword || args.keywords || args.server_id || args.serverId, 24);
}

// Compact rows never use result text as their title. The disclosure owns the raw data.
export function stepLabel(tool, input, zh = true, {fileLink = false, fallback = ''} = {}) {
  const args = parseStepInput(input);
  const { server: directServer, name } = parseDirectMcpTool(tool);
  const say = (cn,en) => zh ? cn : en;
  if (TOOL_DISCOVERY_TOOLS.has(name) || SKILL_DISCOVERY_TOOLS.has(name)) {
    const base = stepActions.get(name)[zh ? 0 : 1];
    const q = discoveryQuery(args);
    return q ? `${base} · ${q}` : base;
  }
  if (stepActions.has(name)) return stepActions.get(name)[zh ? 0 : 1];
  if (MCP_WRAPPER_TOOLS.has(name)) {
    const nested = normalize(args.tool_name || args.toolName || args.name);
    const nestedArgs = parseStepInput(args.arguments ?? args.args ?? {});
    const serverId = args.server_id || args.serverId || args.serverName || args.server || '';
    if (TOOL_DISCOVERY_TOOLS.has(nested) || SKILL_DISCOVERY_TOOLS.has(nested)) {
      return stepLabel(nested, nestedArgs, zh, { fileLink, fallback });
    }
    if (stepActions.has(nested)) return stepActions.get(nested)[zh ? 0 : 1];
    if (nested && nested !== name && toolCategory(nested) !== 'unknown') {
      return stepLabel(nested, nestedArgs, zh, { fileLink, fallback });
    }
    const mcpLabel = formatMcpSubToolLabel(nested, nestedArgs, serverId, zh, true);
    return mcpLabel || say('调用外部工具','Call external tool');
  }
  const category = toolCategory(name);
  if (category === 'skill') {
    const skill = args.skill || args.name || args.skill_name || args.command;
    if (typeof skill !== 'string' || !/^[\p{L}\d_.-]{1,50}$/u.test(skill)) return say('加载技能','Load skill');
    return zh ? skillTitles.has(skill) ? `加载${skillTitles.get(skill)}技能` : `加载技能 ${skill}` : `Load skill ${skill}`;
  }
  const command = args.command || args.cmd;
  if (category === 'command' || command && category === 'unknown') return commandAction(Array.isArray(command) ? command.join(' ') : command, zh);
  if (category === 'subtask') return fallback || say('协调智能体','Coordinate agents');
  if (category === 'file_read' && fileLink && /\.(?:png|webp|jpg|jpeg|gif|bmp|svg|avif|ico)$/i.test(args.file_path || args.path || '')) return say('读取图片','Read image');
  if (['file_read','file_write','file_edit','file_delete','file_append','image'].includes(category)) {
    const target = !fileLink && (args.file_path || args.path || args.filePath || args.image_path || args.file || args.target_file);
    const action = zh ? toolVerb(name) : ({file_read:'Read',file_write:'Write',file_edit:'Edit',file_delete:'Delete',file_append:'Append to',image:'View'})[category];
    return action + (typeof target === 'string' ? ' ' + basename(target) : '');
  }
  if (category === 'web_fetch') return say('读取网页','Read web page');
  if (category === 'file_search') {
    const rawPat = typeof args.pattern === 'string' ? args.pattern.trim() : (typeof args.query === 'string' ? args.query.trim() : '');
    const pat = rawPat ? (rawPat.length > 36 ? `${rawPat.slice(0, 35)}…` : rawPat) : '';
    return pat ? `${say('搜索文件', 'Find files')} ${pat}` : say('搜索文件', 'Find files');
  }
  if (category === 'content_search') {
    const rawPat = typeof args.pattern === 'string' ? args.pattern.trim() : (typeof args.query === 'string' ? args.query.trim() : '');
    const pat = rawPat ? (rawPat.length > 32 ? `${rawPat.slice(0, 31)}…` : rawPat) : '';
    return pat ? `${say('搜索内容', 'Search content')} ${pat}` : say('搜索文件内容', 'Search file contents');
  }
  if (category === 'dir_list') return say('查看目录内容','List directory');
  if (category === 'repo_map') {
    const sub = typeof args.subdir === 'string' ? args.subdir.trim() : '';
    return sub ? `${say('扫描代码结构', 'Scan code structure')} ${basename(sub)}` : say('扫描代码结构', 'Scan code structure');
  }
  if (category !== 'unknown' && zh) return findSpec(name).noObject;
  const directMcpLabel = formatMcpSubToolLabel(name, args, directServer, zh, Boolean(directServer && !IGNORED_MCP_SERVERS.has(directServer.toLowerCase())));
  if (directMcpLabel) return directMcpLabel;
  return fallback || say('调用工具','Run tool');
}

function collapsibleRunCategory(op) {
  const { name } = parseDirectMcpTool(operationName(op));
  if (TOOL_DISCOVERY_TOOLS.has(name)) return 'tool_discovery';
  const cat = toolCategory(name);
  if (cat === 'file_search' || cat === 'content_search') return cat;
  return null;
}

/**
 * Collapses long contiguous runs of completed, non-failing read-only searches
 * (e.g. >=4 parallel `glob`/`grep` probes or >=3 consecutive `search_mcp_tools`
 * lookups) into one expandable batch item so the conversation stays scannable.
 */
export function groupConsecutiveSearchRuns(operations = [], { minCollapse = 4, minToolDiscoveryCollapse = 3 } = {}) {
  const list = Array.isArray(operations) ? operations : [];
  const items = [];
  let i = 0;
  while (i < list.length) {
    const op = list[i];
    const cat = collapsibleRunCategory(op);
    const collapsible = Boolean(cat)
      && op?.outcomeStatus !== 'failed'
      && Boolean(op?.result);
    if (!collapsible) {
      items.push({ type: 'single', operation: op });
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < list.length) {
      const nextOp = list[j];
      const nextCat = collapsibleRunCategory(nextOp);
      if (nextCat !== cat || nextOp?.outcomeStatus === 'failed' || !nextOp?.result) break;
      j += 1;
    }
    const runLen = j - i;
    const threshold = cat === 'tool_discovery' ? minToolDiscoveryCollapse : minCollapse;
    if (runLen >= threshold) {
      const run = list.slice(i, j);
      const patterns = [];
      const seen = new Set();
      for (const item of run) {
        const inp = operationInput(item);
        const rawPat = cat === 'tool_discovery'
          ? (inp?.query || inp?.keyword || inp?.keywords || inp?.server_id || inp?.serverId || '')
          : (inp?.pattern || inp?.query || '');
        const pat = typeof rawPat === 'string' ? rawPat.replace(/\s+/g, ' ').trim() : '';
        if (pat && !seen.has(pat)) {
          seen.add(pat);
          if (patterns.length < 4) patterns.push(pat.length > 22 ? `${pat.slice(0, 21)}…` : pat);
        }
      }
      items.push({
        type: 'search_batch',
        id: `search-batch-${run[0]?.id || i}`,
        category: cat,
        count: runLen,
        patterns,
        operations: run,
      });
    } else {
      for (let k = i; k < j; k += 1) {
        items.push({ type: 'single', operation: list[k] });
      }
    }
    i = j;
  }
  return items;
}

export function stepFailureLabel(text, zh = true) {
  return /CallTool timed out|\b(?:ETIMEDOUT|timed? out|timeout)\b/i.test(String(text ?? '').slice(0,500))
    ? zh ? '失败 · 超时' : 'Failed · timeout' : zh ? '失败' : 'Failed';
}

// WorkBuddy 风格底部常驻执行状态推导：
//   - waiting：首包尚未到达 →「等待模型响应」
//   - tool：工具正在执行或流式传输参数 →「正在写入 xxx.html / 正在运行命令 / …」
//   - thinking：模型推理阶段 →「正在分析任务」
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
  if (toolStatus?.status && !/^(completed|failed|error|cancelled|stopped|done|idle|interrupted|timeout)$/i.test(toolStatus.status)) {
    const toolName = toolStatus.toolName || '';
    const spec = findSpec(normalize(toolName));
    if (stepActions.has(normalize(toolName)) || spec.category === 'command' || spec.category === 'skill' || spec.category === 'mcp_call' || MCP_SUBTOOL_LABELS.has(normalize(toolName))) {
      const label = stepLabel(toolName, toolStatus.detail, zh);
      return { phase:'tool', waitingFirstReply:false, label:zh ? runningToolSummary(label) : label };
    }
    const target = ['file_read','file_write','file_edit','file_delete','image'].includes(spec.category) ? extractTargetFromDetail(toolStatus.detail, workingDirectory) : '';
    if (zh) {
      if (spec.category === 'subtask') return { phase: 'tool', waitingFirstReply: false, label: '正在协调智能体' };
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
  const pending = tail?.type === 'tool_group' && pendingStep(tail.messages);
  if (pending) {
    const summary = stepLabel(pending.toolName, pending.toolInput, zh);
    return {
      phase: 'tool',
      waitingFirstReply: false,
      label: zh ? runningToolSummary(summary) : summary,
    };
  }

  // 4. Some adapters put analysis in content. A new answer delta supersedes stale activity.
  const lastMessage = tail?.type === 'message' ? tail.message : null;
  const writingAnswer = lastMessage?.role === 'assistant' && lastMessage.isDelta && !lastMessage.isThinking;
  if (lastMessage?.isThinking || (lastActivity?.type === 'thinking' && !writingAnswer)) {
    return {
      phase: 'thinking',
      waitingFirstReply: false,
      label: zh ? '正在分析任务' : 'Analyzing task',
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


