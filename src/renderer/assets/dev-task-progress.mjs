// A status strip based on observable runtime state, never a simulated percent
// or a claim that a task is done merely because its plan has been checked off.
import { formatCommandSummary } from './dev-tool-summary.mjs';
const aliases = {
  read: '读取文件', read_file: '读取文件', shineai_read_file: '读取文件',
  write: '写入文件', write_file: '写入文件', shineai_write_file: '写入文件',
  edit: '修改文件', edit_file: '修改文件', apply_patch: '修改文件', shineai_edit_file: '修改文件',
  bash: '执行命令', powershell: '执行命令', shell: '执行命令', exec_command: '执行命令', execute_command: '执行命令', execute: '执行命令', run_command: '执行命令',
  grep: '搜索内容', search: '搜索内容', search_content: '搜索内容', search_files: '搜索内容', glob: '查找文件', search_file: '查找文件', list_dir: '查看目录',
  websearch: '搜索网页', web_search: '搜索网页', webfetch: '读取网页', web_fetch: '读取网页',
  agent: '运行子任务', task: '运行子任务', spawn_agent: '启动子任务', consult_experts: '咨询专家',
  skill: '加载技能', invoke_skill: '加载技能', use_skill: '加载技能', search_skills: '查找技能',
  todowrite: '更新任务计划', todoread: '读取任务计划', update_plan: '更新任务计划',
  view_image: '查看图片', imageview: '查看图片', screenshot: '截图', browser_screenshot: '截图',
  browser_navigate: '打开网页', browser_click: '操作网页', browser_snapshot: '检查网页',
  call_mcp_tool: '调用外部工具', wait: '等待任务返回', write_stdin: '读取命令输出',
  ask_user_question: '等待你的回答', askuserquestion: '等待你的回答'
};
const timestamp = value => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value || {}; } catch { return {}; } };
const short = value => String(value || '').split('__').pop();

export function displayToolName(value, zh = true) {
  if (!zh) return short(value) || 'tool';
  return aliases[short(value).toLowerCase()] || (/browser/i.test(value) ? '操作浏览器' : '调用工具');
}

const TURN_ERROR_RE = /^(?:API Error:\s*\d{3}\b|API Error:|Error:\s*(?:400|401|403|404|408|429|499|500|502|503|504|529)\b|Initialization failed:|会话启动失败|请求失败|Not logged in\s*·|⚠️\s*上游服务连接连续中断|⚠️\s*Upstream connection interrupted repeatedly)/i;

export function isTurnErrorMessage(message) {
  if (!message || typeof message !== 'object') return false;
  if (message.role === 'error' || message.isError === true || message.isApiErrorMessage === true) return true;
  if (message.role !== 'assistant' && message.role !== 'system') return false;
  if (message.isThinking || message.isDelta) return false;
  const text = String(message.content || '').trim();
  return Boolean(text && TURN_ERROR_RE.test(text));
}

export function turnEndedWithError(messages = []) {
  const turn = currentTurn(messages);
  const candidates = turn.messages.filter(message => {
    if (!message || typeof message !== 'object') return false;
    if (message.role === 'error') return true;
    if ((message.role === 'assistant' || message.role === 'system') && !message.isThinking && !message.isDelta) {
      return Boolean(String(message.content || '').trim() || message.isError || message.isApiErrorMessage);
    }
    return false;
  });
  const last = candidates.at(-1);
  return isTurnErrorMessage(last);
}

// Translate known runtime notices only. Never rewrite paths, command output,
// provider errors, or arbitrary assistant prose in a log or history entry.
export function displayRuntimeActivity(text, zh = true, context = null) {
  const isTurnCompleted = /^Turn completed \(waiting for next input(?:, tokens: [\d,]+)?\)$/i.test(text);
  if (isTurnCompleted) {
    const failed = Boolean(context?.turnFailed || context?.sessionStatus === 'error' || (Array.isArray(context?.messages) && turnEndedWithError(context.messages)));
    if (failed) return zh ? '本轮请求失败，请检查模型或配置后重试' : 'Turn failed — check model/config and retry';
    if (zh) return '本轮回复已结束，等待下一条消息';
    return text;
  }
  if (!zh) return text;
  if (/^(Thinking|Thinking\.\.\.|Waiting for model response)$/i.test(text)) return '正在等待模型返回';
  return text;
}

export function formatTaskElapsed(seconds, zh = true) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0)), minutes = Math.floor(total / 60);
  return zh ? (minutes ? `${minutes} 分 ${total % 60} 秒` : `${total} 秒`) : (minutes ? `${minutes}m ${total % 60}s` : `${total}s`);
}

export function currentTurn(messages = []) {
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]?.role === 'user') { start = i; break; }
  return { user: messages[start], messages: messages.slice(start + 1) };
}

function truncateStepText(value, max = 38) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function compactPathTail(value) {
  const text = String(value || '').trim().replace(/[\\/]+$/, '');
  if (!text) return '';
  return truncateStepText(text.split(/[\\/]/).pop() || text, 32);
}

function stripLeadingCd(command) {
  const raw = String(command || '').replace(/\s+/g, ' ').trim();
  const stripped = raw.replace(/^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/i, '').trim();
  return stripped || raw;
}

export function formatOperationStepLabel(op, zh = true) {
  const input = op?.input && typeof op.input === 'object' ? op.input : parse(op?.input ?? op?.use?.toolInput);
  const action = operationLabel({ ...op, input }, zh);
  const cmd = input.command || input.cmd;
  const skill = input.skill || input.skill_name || (short(op?.name).toLowerCase().includes('skill') ? input.name : '');
  const filePath = input.file_path || input.filePath || input.path || input.target_file || input.image_path;
  const query = input.pattern || input.query;
  const url = input.url;
  const desc = input.description || input.subagent_name || input.agent;
  let target = '';
  if (typeof skill === 'string' && skill.trim()) target = truncateStepText(skill, 32);
  else if (typeof cmd === 'string' && cmd.trim()) target = truncateStepText(formatCommandSummary(stripLeadingCd(cmd), 64), 42);
  else if (typeof filePath === 'string' && filePath.trim()) target = compactPathTail(filePath);
  else if (typeof query === 'string' && query.trim()) target = truncateStepText(query, 32);
  else if (typeof url === 'string' && url.trim()) target = truncateStepText(url.replace(/^https?:\/\//i, ''), 34);
  else if (typeof desc === 'string' && desc.trim()) target = truncateStepText(desc, 32);
  return target ? `${action} · ${target}` : action;
}

function operations(messages, jobs, sessionId, zh = true) {
  const uses = new Map(), results = new Map();
  for (const message of messages) {
    const id = message?.toolUseId || message?.tool_use_id;
    if (!id) continue;
    if (message.role === 'tool_use') uses.set(id, message);
    if (message.role === 'tool_result') results.set(id, message);
  }
  return [...uses].map(([id, use]) => {
    const result = results.get(id);
    const job = jobs.find(item => item.sessionId === sessionId && item.toolUseId === id);
    const failedJob = job && (job.status === 'error' || job.status === 'exited' && Number.isInteger(job.exitCode) && job.exitCode !== 0);
    const state = job ? job.status === 'running' ? 'background' : failedJob ? 'failed' : job.status === 'exited' && job.exitCode === 0 ? 'done' : 'unknown'
      : result ? result.isError ? 'failed' : result.isDelta ? 'running' : 'done' : 'running';
    const input = parse(use.toolInput);
    const op = { id, name: use.toolName, input, use, result, state, at: timestamp(use.timestamp) };
    return { ...op, label: formatOperationStepLabel(op, zh) };
  });
}

function operationLabel(op, zh) {
  const input = op?.input || {};
  const rawName = short(op?.name).toLowerCase();
  const wrapped = input.tool_name || ((rawName === 'call_mcp_tool' || rawName === 'mcp_call_tool' || !rawName) ? input.name : '');
  return displayToolName(wrapped || op?.name, zh);
}

export function deriveTaskProgress(input = {}) {
  const zh = input.zh !== false, now = input.now || Date.now(), status = input.status || '';
  const turn = currentTurn(input.messages);
  const jobs = (input.jobs || []).filter(item => item.sessionId === input.sessionId);
  const ops = operations(turn.messages, jobs, input.sessionId, zh);
  const background = jobs.filter(job => job.status === 'running');
  const relatedFailures = jobs.filter(job => job.status === 'error' || job.status === 'exited' && Number.isInteger(job.exitCode) && job.exitCode !== 0);
  const hasAnswer = turn.messages.some(message => message.role === 'assistant' && !message.isThinking && !message.isDelta && String(message.content || '').trim());
  const terminal = ['error', 'interrupted', 'terminated'].includes(status);
  const ended = ['waiting_input', 'idle', 'completed'].includes(status);
  const waiting = !terminal && (input.pendingPermission || input.pendingAskQuestion || input.pendingPlanApproval);
  const active = !terminal && !ended && (status === 'starting' || status === 'running' || input.streaming || input.hasActiveAgents);
  const raw = input.toolStatus;
  const recorded = raw?.toolUseId && ops.find(op => op.id === raw.toolUseId);
  // An explicit result beats a late running event. lastActivity alone is never
  // evidence that a tool is still executing.
  const turnStart = timestamp(turn.user?.timestamp);
  const rawIsCurrent = recorded || !turnStart || timestamp(raw?.startedAt) >= turnStart;
  const tool = active && raw && rawIsCurrent && ['running', 'started', 'executing', 'pending'].includes(raw.status) && (!recorded || recorded.state === 'running') ? raw : null;
  const pendingOps = ops.filter(op => op.state === 'running');
  const unknownOps = ops.filter(op => op.state === 'unknown');
  const runningOp = active && (tool ? recorded || { name: tool.toolName, input: {}, at: timestamp(tool.startedAt) } : pendingOps.at(-1));
  const good = ops.filter(op => op.state === 'done').length, failed = ops.filter(op => op.state === 'failed').length;
  const hasDelta = turn.messages.some(message => message.role === 'assistant' && !message.isThinking && (message.isDelta || Boolean(String(message.content || '').trim())));
  const answerFailed = ended && turnEndedWithError(input.messages);
  let stage = 'unknown', label, animate = false;
  if (status === 'error') { stage = 'failed'; label = zh ? '本轮执行失败' : 'Turn failed'; }
  else if (answerFailed) { stage = 'failed'; label = zh ? '本轮请求失败，请检查模型或配置后重试' : 'Turn failed — check model/config and retry'; }
  else if (status === 'terminated') { stage = 'stopped'; label = zh ? '本轮已停止' : 'Turn stopped'; }
  else if (status === 'interrupted') { stage = 'interrupted'; label = zh ? '运行已中断，可继续会话' : 'Run interrupted'; }
  else if (waiting) { stage = 'waiting'; label = zh ? input.pendingAskQuestion ? '等待你的回答' : input.pendingPlanApproval ? '等待你确认计划' : '等待你确认操作' : 'Waiting for your response'; }
  else if (status === 'paused') { stage = 'paused'; label = zh ? '当前会话已暂停' : 'Session paused'; }
  else if (active) {
    // The session is running, so the turn is alive: reasoning models can stay
    // silent for minutes before streaming anything. Report the real sub-state
    // and never escalate a quiet wait into an error or a delivery claim.
    animate = true;
    stage = status === 'starting' ? 'starting' : runningOp ? 'tool' : hasDelta ? 'answer' : 'thinking';
    label = zh ? ({ starting: '正在启动对话运行环境', tool: `正在${operationLabel(runningOp, true)}`, answer: '正在生成回复', thinking: '等待模型返回' })[stage]
      : ({ starting: 'Starting conversation runtime', tool: `Running · ${operationLabel(runningOp, false)}`, answer: 'Writing the reply', thinking: 'Waiting for the model' })[stage];
  }
  else if (background.length) { stage = 'background'; animate = false; label = zh ? '回复已结束' : 'Reply ended'; }
  else if (input.hasActiveAgents) { stage = 'agents'; animate = true; label = zh ? '子任务仍在运行' : 'Child tasks still running'; }
  else if (ended && (hasAnswer || ops.length)) { stage = pendingOps.length || unknownOps.length ? 'unconfirmed' : 'complete'; label = zh ? stage === 'unconfirmed' ? '本轮已结束，部分操作结果未确认' : '本轮回复已结束' : 'Turn ended'; }
  else { label = zh ? '状态暂未确认' : 'Status not confirmed'; }
  const allRelatedFailures = relatedFailures.filter(job => ops.some(op => op.id === job.toolUseId));
  // 与 WorkBuddy 对齐：过程信息由对话内的折叠头承载，输入框上方不再常驻状态框。
  // 这里只在「需要你介入」时保留一行轻提示：等待授权、等待回答、失败或后台任务未结束。
  const needsAttention = !!(waiting || status === 'error' || answerFailed || status === 'terminated' || status === 'interrupted' || background.length > 0 || input.hasActiveAgents);
  const visible = needsAttention;
  const parts = [];
  if (background.length) parts.push(zh ? `${background.length} 个后台运行中` : `${background.length} in background`);
  if (failed) parts.push(zh ? `${failed} 个操作失败` : `${failed} failed`);
  if (!parts.length && stage === 'thinking') parts.push(zh ? '尚未收到下一步结果' : 'Waiting for the next result');
  const latestAt = turn.messages.reduce((latest, message) => Math.max(latest, timestamp(message.timestamp)), 0);
  const start = turnStart || timestamp(input.startedAt);
  const lastJobEnd = jobs.reduce((latest, job) => Math.max(latest, timestamp(job.endedAt)), 0);
  const end = animate ? now : Math.max(latestAt, lastJobEnd) || start;
  const elapsed = start ? Math.max(0, Math.floor((end - start) / 1000)) : null;
  const rawDetail = String(tool?.detail || (runningOp ? runningOp.input.file_path || runningOp.input.path || runningOp.input.command || '' : '') || input.liveProgressText || '').slice(0, 2400);
  const freshest = Math.max(timestamp(input.heartbeat?.lastBeatAt), timestamp(input.lastActivity?.timestamp), latestAt);
  return { visible, stage, label, animate, summary: parts.join(' · '), completed: good, failed, total: ops.length,
    pending: active ? pendingOps.length : 0, elapsed, rawDetail, operations: ops, background,
    stale: animate && freshest > 0 && now - freshest >= 45000 };
}

export function createTaskProgressUI({ React, jsx, language }) {
  function TaskProgress(props) {
    const zh = String(language?.() || 'zh-CN').startsWith('zh');
    const [now, setNow] = React.useState(Date.now);
    const data = React.useMemo(() => deriveTaskProgress({ ...props, zh, now }), [props, zh, now]);
    const [openBadge, setOpenBadge] = React.useState(null);
    React.useEffect(() => {
      if (!data.animate) return;
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(timer);
    }, [data.animate, props.sessionId]);
    if (!data.visible) return null;
    const failedOps = data.operations.filter(op => op.state === 'failed');
    const backgroundOps = data.operations.filter(op => op.state === 'background');
    const backgroundCount = Math.max(backgroundOps.length, data.background.length);
    const badges = [];
    if (backgroundCount > 0) badges.push({ key: 'background', variant: 'waiting', label: zh ? `${backgroundCount} 个后台任务` : `${backgroundCount} background` });
    if (data.failed > 0) badges.push({ key: 'failed', variant: 'failed', label: zh ? `${data.failed} 个失败` : `${data.failed} failed` });
    const activeKey = badges.some(badge => badge.key === openBadge) ? openBadge : null;
    const rows = activeKey === 'failed' ? failedOps : activeKey === 'background' ? backgroundOps : [];
    const noteOf = row => {
      const raw = row?.result?.toolResult ?? row?.result?.content ?? '';
      const text = String(raw || '').replace(/\s+/g, ' ').trim();
      return text.length > 140 ? `${text.slice(0, 139)}…` : text;
    };
    const indicator = data.animate ? '' : data.failed || data.stage === 'failed' ? '!' : data.stage === 'complete' ? '✓' : '•';
    return jsx.jsxs('section', { className: 'shine-task-progress', 'data-testid': 'task-progress', 'data-task-stage': data.stage, 'data-animating': String(data.animate), children: [
      jsx.jsxs('div', { className: 'shine-task-progress-heading', children: [
        jsx.jsx('span', { className: `shine-task-indicator ${data.animate ? 'is-running' : data.failed || data.stage === 'failed' ? 'is-failed' : data.stage === 'complete' ? 'is-ended' : 'is-waiting'}`, 'aria-hidden': true, children: indicator }),
        jsx.jsx('span', { className: 'shine-task-label', role: 'status', 'aria-live': 'polite', children: data.label }),
        ...badges.map(badge => jsx.jsx('button', {
          type: 'button',
          className: `shine-task-badge is-${badge.variant}`,
          'data-testid': `task-badge-${badge.key}`,
          'aria-expanded': String(activeKey === badge.key),
          onClick: () => setOpenBadge(current => current === badge.key ? null : badge.key),
          children: badge.label
        }, badge.key))
      ] }),
      activeKey && jsx.jsx('ul', { className: 'shine-task-badge-rows', 'data-testid': `task-badge-rows-${activeKey}`, children: rows.length
        ? rows.map((row, index) => jsx.jsxs('li', { children: [
            jsx.jsx('span', { className: 'shine-task-badge-row-label', children: row.label || row.name || '' }),
            noteOf(row) && jsx.jsx('span', { className: 'shine-task-badge-row-note', children: noteOf(row) })
          ] }, row.id || index))
        : jsx.jsx('li', { className: 'shine-task-badge-row-note', children: zh ? '没有可显示的条目' : 'Nothing to show' }) })
    ] });
  }
  return { TaskProgress };
}
