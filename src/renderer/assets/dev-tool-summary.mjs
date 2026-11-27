// 工具调用摘要：复刻 WorkBuddy 的 metaFold 规则（只做展示）。
// 规范来源：WorkBuddy 本地资源 im-cloud-assistant-host-Cnzf0x_7.js
//   fpe（单条原子）→ Epe（决策 single/group/multiStage/categoryCount/fallback）→ Lpe（文案）。
// 要点：命令类不取目标；单条「动作 目标」；同组「组模板(主题)」；
//       跨组「动词1、动词2：主题」；无可归类工具 →「继续处理任务过程」。

const FILE_FIELDS = ['filePath', 'file_path', 'path', 'notebook_path', 'target_file', 'file', 'name'];

// action：单条有目标；noObject：单条无目标。
const TOOL_SPECS = [
  { aliases: ['read_file', 'Read', 'read-file', 'shineai_read_file'], category: 'file_read', group: 'read', action: '读取', noObject: '查看相关文件', fields: FILE_FIELDS },
  { aliases: ['write_to_file', 'Write', 'write-file', 'write_file', 'shineai_write_file'], category: 'file_write', group: 'modify', action: '写入', noObject: '写入文件', fields: FILE_FIELDS },
  { aliases: ['replace_in_file', 'Edit', 'MultiEdit', 'edit-file', 'edit_file', 'apply_patch', 'shineai_edit_file', 'multi_edit', 'NotebookEdit', 'ReplaceFile', 'IDEReplaceFile'], category: 'file_edit', group: 'modify', action: '修改', noObject: '修改文件', fields: FILE_FIELDS },
  { aliases: ['append_to_file', 'append-to-file', 'NotebookWrite'], category: 'file_append', group: 'modify', action: '追加内容到', noObject: '追加文件内容', fields: FILE_FIELDS },
  { aliases: ['delete_files', 'delete_file', 'delete-files'], category: 'file_delete', group: 'modify', action: '删除', noObject: '删除文件', fields: ['target_file', 'filePath', 'file_path', 'path', 'file'] },
  { aliases: ['list_dir', 'LS', 'list-dir', 'list_files', 'list-files'], category: 'dir_list', group: 'read', action: '查看文件列表', noObject: '查看文件列表', fields: ['target_directory', 'root'] },
  { aliases: ['search_file', 'Glob', 'search-file', 'search_files', 'find'], category: 'file_search', group: 'search', action: '搜索文件', noObject: '搜索相关文件', fields: ['pattern', 'query', 'key', 'directory'] },
  { aliases: ['search_content', 'Grep', 'search-content', 'rg', 'search', 'search_file_content', 'RgSearchContent'], category: 'content_search', group: 'search', action: '搜索代码', noObject: '搜索相关代码', fields: ['pattern', 'query', 'key', 'directory'] },
  { aliases: ['codebase_search', 'CodebaseSearch', 'RAG_search'], category: 'codebase_search', group: 'search', action: '检索代码库', noObject: '检索代码库', fields: ['query'] },
  { aliases: ['read_lints', 'read-lints', 'LSP'], category: 'diagnostics', group: 'diagnostics', action: '检查诊断', noObject: '检查代码诊断', fields: ['paths', 'target'] },
  { aliases: ['execute_command', 'Bash', 'BashOutput', 'KillShell', 'PowerShell', 'execute', 'run_command', 'run_terminal_cmd', 'run_shell_command', 'shell', 'exec_command', 'commandExecution', 'localShellCall', 'local_shell_call', 'TerminalExecutor'], category: 'command', group: 'command', action: '运行命令', noObject: '运行命令', fields: [] },
  { aliases: ['web_search', 'WebSearch', 'websearch', 'web-search'], category: 'web_search', group: 'research', action: '搜索资料', noObject: '搜索网络资料', fields: ['query'] },
  { aliases: ['web_fetch', 'WebFetch', 'webfetch', 'web-fetch'], category: 'web_fetch', group: 'research', action: '读取网页', noObject: '读取网页内容', fields: ['title', 'url'] },
  { aliases: ['todo_write', 'TodoWrite', 'todo-write', 'todowrite', 'todoread', 'update_plan', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'], category: 'todo', group: 'plan', action: '整理任务计划', noObject: '整理任务计划', fields: [] },
  { aliases: ['plan_create', 'enter_plan_mode', 'EnterPlanMode'], category: 'plan', group: 'plan', action: '制定执行计划', noObject: '制定执行计划', fields: [] },
  { aliases: ['exit_plan_mode', 'exitPlanMode', 'ExitPlanMode'], category: 'plan_exit', group: 'plan', action: '等待确认执行计划', noObject: '等待确认执行计划', fields: [] },
  { aliases: ['task', 'Task', 'Agent', 'agent', 'spawn_agent', 'consult_experts'], category: 'subtask', group: 'collab', action: '调用子任务', noObject: '调用子任务', fields: ['description', 'subagent_name'] },
  { aliases: ['send_message', 'SendMessage'], category: 'message', group: 'collab', action: '发送消息', noObject: '发送团队消息', fields: ['recipient', 'summary'] },
  { aliases: ['mcp_call_tool', 'call_mcp_tool', 'McpTool', 'mcp_call', 'DeferExecuteTool'], category: 'mcp_call', group: 'external', action: '调用 MCP', noObject: '调用 MCP 工具', fields: ['toolName', 'serverName'] },
  { aliases: ['fetch_mcp_resource', 'mcp_resource'], category: 'mcp_resource', group: 'external', action: '读取 MCP 资源', noObject: '读取 MCP 资源', fields: ['uri', 'serverName'] },
  { aliases: ['skill', 'Skill', 'invoke_skill', 'load_skill'], category: 'skill', group: 'other', action: '加载技能', noObject: '加载技能', fields: ['skill', 'name'] },
  { aliases: ['view_image', 'ViewImage', 'image_read', 'imageview'], category: 'image', group: 'read', action: '读取', noObject: '查看相关文件', fields: ['image_path', 'path', 'file_path'] },
  { aliases: ['ImageGen', 'image_gen', 'generate_image'], category: 'image_gen', group: 'other', action: '生成图片', noObject: '生成图片', fields: [] },
  { aliases: ['AskUserQuestion', 'ask_user_question', 'askuserquestion'], category: 'user_question', group: 'collab', action: '等待你的回答', noObject: '等待你的回答', fields: [] },
];

const GROUP_TOPIC = { read: t => `查看 ${t}`, search: t => `定位${t}相关代码`, research: t => `收集${t}资料`, modify: t => `修改${t}`, command: t => `运行 ${t}`, diagnostics: t => `检查 ${t}`, plan: t => `整理 ${t} 计划`, collab: t => `协作处理${t}`, external: t => `获取 ${t}`, other: t => `处理${t}` };
const GROUP_NO_TOPIC = { read: '查看相关文件', search: '搜索相关代码', research: '收集资料', modify: '修改文件', command: '运行命令', diagnostics: '检查诊断', plan: '整理计划', collab: '协作分派', external: '调用外部服务', other: '处理多个步骤' };
const GROUP_VERB = { read: '查看文件', search: '定位代码', research: '收集资料', modify: '修改', command: '运行校验', diagnostics: '检查诊断', plan: '整理计划', collab: '协作分派', external: '调用服务', other: '处理' };
export const FALLBACK_SUMMARY = '继续处理任务过程';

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

// 渲染层用：一行摘要 + 决定图标的主组 + 失败数（失败行标红）。
export function summarizeToolSegment(operations) {
  const list = operations || [];
  const counts = new Map();
  for (const op of list) {
    const group = findSpec(operationName(op)).group;
    counts.set(group, (counts.get(group) || 0) + 1);
  }
  let group = 'other', best = 0;
  for (const [key, count] of counts) if (count > best) { group = key; best = count; }
  return { text: describeToolGroup(list), group, failed: list.filter(operationFailed).length };
}

// WorkBuddy metaFold.summary.running：进行中写作「正在…」。
export function runningToolSummary(text) {
  return text && text !== FALLBACK_SUMMARY ? `正在${text}` : text;
}
