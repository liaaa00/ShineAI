// Overview status describes runtime state, not guessed task completion.
const complete = new Set(['completed', 'terminated', 'done', 'succeeded']);
const failed = new Set(['error', 'failed']);
const inactive = new Set(['idle', 'waiting_input', 'interrupted', 'stopped', 'cancelled', 'paused']);
// Statuses where the run is genuinely stopped until the user answers. The set is
// deliberately narrow: "waiting_input" means the turn finished and the session is
// idle, so treating it as actionable made every finished session look like a todo.
const actionable = new Set([
  'waiting_confirmation',
  'waiting_ask_question',
  'waiting_plan_approval',
  'waiting_user',
  'waiting_permission',
  'waiting_approval',
  'waiting_question',
  'waiting_review',
  'user_question',
]);

// Sessions the auto-namer has not renamed yet carry a placeholder such as
// "新会话 13:48:10". Showing it verbatim makes a task list read like a log of
// timestamps, so it is treated as "no title" and the caller falls back.
const PLACEHOLDER_NAME = /^(新会话|未命名会话|会话|untitled( session)?|new session|session)\s*([0-9]{1,2}:[0-9]{2}(:[0-9]{2})?|\d+)?$/i;

export function isPlaceholderSessionName(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return !text || PLACEHOLDER_NAME.test(text);
}

function progressOf(value, status) {
  if (complete.has(status)) return 100;
  // Both fields are percentages. Do not convert duration/status into progress.
  const number = value.progressPercent ?? value.progress;
  return typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= 100 ? number : null;
}

export function describeButlerSession(session, interventionCount = 0, language = 'zh') {
  const zh = language.startsWith('zh');
  const status = String(session.status || 'unknown').toLowerCase();
  const detection = session.currentDetection;
  const detectionPending = detection && !detection.resolved && session.needsAttention !== false;
  const needsAction = Boolean(interventionCount > 0 || session.needsAttention || detectionPending || actionable.has(status));
  // Terminal outcomes take precedence over stale pending events.
  // A terminal status outranks a stale attention flag, and a live run outranks an
  // old detection: reporting a running session as "needs attention" is as wrong as
  // reporting a finished one.
  const statusKind = failed.has(status) ? 'error' : complete.has(status) ? 'completed' :
    ['running', 'starting', 'pending'].includes(status) ? 'running' :
    needsAction ? 'waiting' : 'idle';
  const statusLabel = statusKind === 'waiting' ? (zh ? '待处理' : 'Needs attention') :
    status === 'waiting_input' || status === 'idle' ? (zh ? '等待新消息' : 'Ready for a message') :
    statusKind === 'completed' ? (zh ? '已结束' : 'Finished') :
    statusKind === 'error' ? (zh ? '执行异常' : 'Failed') :
    status === 'interrupted' ? (zh ? '已中断' : 'Interrupted') :
    status === 'stopped' || status === 'cancelled' ? (zh ? '已停止' : 'Stopped') :
    status === 'paused' ? (zh ? '已暂停' : 'Paused') :
    status === 'starting' ? (zh ? '启动中' : 'Starting') :
    status === 'pending' ? (zh ? '排队中' : 'Queued') :
    status === 'running' ? (zh ? '运行中' : 'Running') : (zh ? '状态未知' : 'Unknown');
  const progress = progressOf(session, status);
  return { statusKind, statusLabel, isWaiting: statusKind === 'waiting', progress,
    progressLabel: progress === null ? '' : `${progress}%` };
}

export function describeButlerTeam(team, language = 'zh') {
  return describeButlerSession(team, 0, language);
}

export function getButlerOverviewCopy(counts, pendingCount = 0, language = 'zh') {
  const zh = language.startsWith('zh');
  return {
    title: counts.waiting > 0 ? (zh ? `需要你处理 · ${counts.waiting} 项任务` : `${counts.waiting} tasks need attention`) : (zh ? `任务状态 · ${counts.all} 项` : `${counts.all} tasks`),
    hint: zh ? '待处理优先显示，点击任务查看最近消息。' : 'Attention first. Select a task to see recent messages.',
    pending: zh ? `${pendingCount} 条待处理事件` : `${pendingCount} pending events`,
    action: zh ? '去处理' : 'Review'
  };
}
