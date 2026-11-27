// Read-only projection: task evidence wins over a resident member's online state.
const merged = new Set(['merged_to_integration', 'landed_to_target', 'accepted', 'completed']);
const merging = new Set(['submitted', 'merging_to_integration']);
const failures = new Set(['failed', 'blocked', 'conflict_with_integration', 'integration_timeout', 'skipped_due_to_conflict']);
export function teamPhases(instance, tasks) {
  const result = { executing: 0, merging: 0, reviewing: 0, pending: 0, blocked: 0, unknown: 0, done: 0, closing: false };
  const work = tasks.filter(task => task.type === 'task');
  for (const task of work) {
    if (failures.has(task.status) || task.submissionStatus === 'changes_requested') result.blocked++;
    else if (merging.has(task.status)) result.merging++;
    else if (task.status === 'under_review' || task.submissionStatus === 'review_pending') result.reviewing++;
    else if (task.status === 'in_progress') result.executing++;
    else if (task.status === 'pending') result.pending++;
    else if (merged.has(task.status)) result.done++;
    else result.unknown++;
  }
  if (instance.integrationStatus === 'corrupted') result.blocked++;
  result.closing = instance.status === 'running' && !result.blocked && work.length > 0 && result.done === work.length &&
    !(instance.members ?? []).some(member => member.roleName !== 'leader' && ['running', 'starting'].includes(member.status));
  return result;
}

export function isTeamPhaseEvent(type) {
  return ['team:task-updated', 'team:member-status', 'team:created', 'team:started', 'team:paused', 'team:resumed', 'team:finalized', 'team:stopped', 'team:leader-failed', 'team:needs-human'].includes(type) || type?.startsWith('integration:') || type?.startsWith('team:integration-');
}
function phaseSnapshot(id, instance, tasks) {
  return { id, instance: { status: instance.status, integrationStatus: instance.integrationStatus,
    members: (instance.members ?? []).map(({ roleName, status }) => ({ roleName, status })) },
    tasks: tasks.map(({ type, status, submissionStatus }) => ({ type, status, submissionStatus })) };
}
export function createTeamPhaseSummary({ React, jsx }) {
  return function TeamPhaseSummary({ instanceId, zh }) {
    const [snapshot, setSnapshot] = React.useState(null);
    const [error, setError] = React.useState(false);
    React.useEffect(() => {
      let live = true, busy = false, dirty = false, timer, previous = '';
      setSnapshot(null); setError(false);
      if (!instanceId) return;
      const api = window.shineAI.team;
      const refresh = async () => {
        if (!live) return;
        if (document.visibilityState === 'hidden') { dirty = true; return; }
        if (busy) { dirty = true; return; }
        busy = true; dirty = false;
        try {
          const [instance, tasks] = await Promise.all([api.getInstance(instanceId), api.getTasks(instanceId)]);
          if (!instance || !Array.isArray(tasks)) throw Error('Unavailable team snapshot');
          if (live) {
            const next = phaseSnapshot(instanceId, instance, tasks), signature = JSON.stringify(next);
            if (signature !== previous) { previous = signature; setSnapshot(next); }
            setError(false);
          }
        } catch { if (live) setError(true); }
        finally {
          busy = false;
          if (live && dirty) schedule();
        }
      };
      const schedule = () => { if (!timer && live) timer = setTimeout(() => { timer = null; void refresh(); }, 350); };
      const unsubscribe = api.onEvent(event => {
        if (event.instanceId === instanceId && isTeamPhaseEvent(event.type)) schedule();
      });
      const onVisible = () => { if (document.visibilityState === 'visible') schedule(); };
      document.addEventListener('visibilitychange', onVisible);
      void refresh();
      const poll = setInterval(refresh, 15000);
      return () => { live = false; clearTimeout(timer); clearInterval(poll); document.removeEventListener('visibilitychange', onVisible); unsubscribe?.(); };
    }, [instanceId]);
    if (!instanceId) return null;
    const current = snapshot?.id === instanceId ? snapshot : null;
    if (error) return jsx.jsx('div', { 'data-team-phases': 'error', role: 'status', className: 'px-4 py-2 text-xs text-accent-red border-b border-border', children: zh ? '团队阶段暂不可用，正在重试；请以任务详情为准。' : 'Team phases unavailable. Retrying; check task details.' });
    if (!current) return jsx.jsx('div', { 'data-team-phases': 'loading', className: 'px-4 py-2 text-xs text-text-muted', children: zh ? '正在读取团队阶段…' : 'Loading team phases…' });
    const { instance, tasks } = current;
    const p = teamPhases(instance, tasks);
    const terminal = ['completed', 'failed', 'paused', 'waiting_user'].includes(instance.status);
    const status = ({ completed: zh ? '团队已收尾' : 'Team closed', failed: zh ? '团队失败' : 'Team failed', paused: zh ? '团队已暂停' : 'Team paused', waiting_user: zh ? '等待你处理' : 'Waiting for your input' })[instance.status];
    const label = (cn, en, value) => `${zh ? cn : en} ${value}`;
    const cells = [
      ['executing', label('正在执行', 'Executing', p.executing)],
      ['merging', label('等待合入', 'Integration pending', p.merging)],
      ['reviewing', label('等待评审', 'Review pending', p.reviewing)],
      ['closing', zh ? `等待负责人收尾 ${p.closing ? 1 : 0}` : `Lead closeout ${p.closing ? 1 : 0}`]
    ];
    const hint = terminal ? status : p.closing ? (zh ? '已记录的任务均已完成，等待负责人确认整体交付。' : 'Recorded tasks are complete; waiting for the lead to confirm delivery.') :
      p.blocked ? (zh ? `${p.blocked} 项受阻或需返工，请查看任务详情。` : `${p.blocked} blocked or require rework; check task details.`) :
      p.unknown ? (zh ? `${p.unknown} 项状态未识别，不能判断已完成。` : `${p.unknown} tasks have unknown status.`) :
      p.pending ? (zh ? `${p.pending} 项待分配或等待依赖；已完成 ${p.done} 项。` : `${p.pending} pending assignment/dependencies; ${p.done} done.`) :
      tasks.some(task => task.type === 'task') ? (zh ? `已完成 ${p.done} 项。各阶段可能同时进行。` : `${p.done} done. Phases can overlap.`) :
      (zh ? '尚无拆分任务，等待负责人规划；成员在线不等于正在执行。' : 'No tasks yet; waiting for lead planning. Online does not mean busy.');
    return jsx.jsxs('section', { 'data-team-phases': instance.status, 'aria-label': zh ? '团队当前阶段' : 'Team phases', className: 'shrink-0 border-b border-border bg-bg-secondary px-4 py-2', children: [
      jsx.jsx('div', { className: 'flex flex-wrap gap-2', children: cells.map(([key, text]) => jsx.jsx('span', {
        'data-team-phase': key, className: 'rounded-md border px-2 py-1 text-xs ' + (!terminal && (key === 'closing' ? p.closing : p[key] > 0) ? 'border-accent-blue/30 bg-accent-blue/10 text-accent-blue' : 'border-border text-text-muted'), children: text
      }, key)) }),
      jsx.jsx('p', { className: 'mt-1 text-xs text-text-secondary', children: hint })
    ] });
  };
}
