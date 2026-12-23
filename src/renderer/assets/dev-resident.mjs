// Resident experts UI. Every number and status shown here comes from the main
// process: membership from resident:list, conversation from resident:timeline,
// cost from recorded usage rows. Nothing is optimistically assumed — attaching an
// expert reads back the stored row, and sending a question only claims "sent"
// once the event exists on disk.
const AUTONOMY_COPY = {
  cautious: { zh: '谨慎', en: 'Cautious', hintZh: '只在被问到时回答，绝不主动插话', hintEn: 'Answers only when asked; never interrupts' },
  balanced: { zh: '平衡', en: 'Balanced', hintZh: '卡住或有明确发现时会提醒你（有每日上限）', hintEn: 'Speaks up when blocked or when it finds something; daily cap applies' },
  hands_off: { zh: '放手', en: 'Hands-off', hintZh: '尽量自己推进，只在要拍板或完成时找你', hintEn: 'Pushes ahead on its own, only surfacing decisions and results' },
};

const SUPPRESS_COPY = {
  budget_limit: { zh: '今天的提醒额度用完了', en: "today's alert budget is spent" },
  quiet_hours: { zh: '处于静默时段', en: 'inside quiet hours' },
  snoozed: { zh: '你今天设了静音', en: 'you muted it for today' },
  duplicate: { zh: '同一件事刚提醒过', en: 'the same finding was just reported' },
  type_demoted: { zh: '当前自主档位不主动插话', en: 'the current autonomy level does not interrupt' },
};

const ALERT_TYPE_COPY = {
  session_stuck: { zh: '会话卡住', en: 'Session stuck' },
  session_error: { zh: '会话出错', en: 'Session error' },
  abnormal_pattern: { zh: '异常模式', en: 'Abnormal pattern' },
  goal_stalled: { zh: '目标停滞', en: 'Goal stalled' },
  daily_followup: { zh: '每日跟进', en: 'Daily follow-up' },
};

export function autonomyLabel(value, zh) {
  const entry = AUTONOMY_COPY[value] || AUTONOMY_COPY.balanced;
  return zh ? entry.zh : entry.en;
}

export function autonomyHint(value, zh) {
  const entry = AUTONOMY_COPY[value] || AUTONOMY_COPY.balanced;
  return zh ? entry.hintZh : entry.hintEn;
}

export function clampCadence(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1440;
  return Math.max(15, Math.min(1440 * 7, Math.round(n)));
}

// Cost rows come from usage_stats, which records tokens and active minutes but
// has no per-call pricing, so the panel reports volume and never money.
export function summarizeCost(data) {
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const totals = data?.totals || { tokens: 0, minutes: 0, days: 0 };
  return {
    tokens: Number(totals.tokens) || 0,
    minutes: Number(totals.minutes) || 0,
    days: Number(totals.days) || 0,
    hasData: rows.some(row => (Number(row.tokens) || 0) > 0 || (Number(row.minutes) || 0) > 0),
    rows,
  };
}

export function formatTokens(value) {
  const n = Number(value) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(n);
}

export function createResidentUI({ React, ReactDOM, jsxRuntimeExports, useProviders, language }) {
  const jsx = jsxRuntimeExports?.jsx;
  const jsxs = jsxRuntimeExports?.jsxs;
  const { useState, useEffect, useCallback, useRef } = React;
  const zh = () => String(language?.() || 'zh').startsWith('zh');
  const T = (cn, en) => (zh() ? cn : en);
  const api = () => window.residentApi;
  const btn = 'rounded-lg border border-border bg-bg-tertiary px-3 py-1.5 text-sm text-text-primary hover:bg-bg-hover disabled:opacity-40';
  const input = 'w-full rounded-lg border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary';

  function useResident() {
    const [state, setState] = useState({ agents: [], loading: true, error: '' });
    const load = useCallback(async () => {
      const bridge = api();
      if (!bridge?.list) { setState({ agents: [], loading: false, error: T('常驻专家不可用', 'Resident experts unavailable') }); return; }
      try {
        const res = await bridge.list();
        if (!res?.ok) throw Error(res?.error || 'list failed');
        setState({ agents: res.data.agents || [], loading: false, error: '' });
      } catch (e) { setState({ agents: [], loading: false, error: e?.message || 'list failed' }); }
    }, []);
    useEffect(() => { void load(); }, [load]);
    useEffect(() => {
      const off = api()?.onChanged?.(() => void load());
      return () => off?.();
    }, [load]);
    return { ...state, reload: load };
  }

  // ---------------- attach flow ----------------
  function AttachForm({ onDone }) {
    const providers = useProviders();
    const presets = React.useMemo(() => {
      const list = [];
      for (const provider of providers || []) {
        const models = provider.availableModels || [];
        if (!models.length) continue;
        for (const model of models.slice(0, 12)) list.push({ provider, model });
      }
      return list;
    }, [providers]);
    const [name, setName] = useState('');
    const [preset, setPreset] = useState('balanced');
    const [picked, setPicked] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const submit = async () => {
      setBusy(true); setError('');
      try {
        if (!name.trim()) throw Error(T('先给它起个名字', 'Give it a name first'));
        // The instance id is derived from the chosen provider/model so two experts
        // on the same model stay distinct rows but never collide.
        const instanceId = (picked || 'default') + ':' + Date.now().toString(36);
        const res = await api().set({ displayName: name.trim(), agentInstanceId: instanceId, autonomy: preset, rolePresetId: picked || undefined });
        if (!res?.ok) throw Error(res?.error || 'attach failed');
        if (res.data?.error) throw Error(res.data.error);
        onDone?.();
      } catch (e) { setError(e?.message || T('添加失败', 'Could not attach')); }
      finally { setBusy(false); }
    };

    return jsxs('div', { 'data-testid': 'resident-attach-form', className: 'space-y-3 rounded-xl border border-border bg-bg-secondary/50 p-4', children: [
      jsx('h4', { className: 'text-sm font-medium text-text-primary', children: T('添加常驻专家', 'Attach a resident expert') }),
      jsx('input', { className: input, value: name, maxLength: 120, placeholder: T('例如：架构顾问', 'e.g. Architecture advisor'), onChange: e => setName(e.target.value) }),
      jsxs('div', { className: 'space-y-1', children: [
        jsx('p', { className: 'text-xs text-text-muted', children: T('自主档位', 'Autonomy') }),
        jsx('div', { className: 'grid grid-cols-3 gap-2', children: Object.keys(AUTONOMY_COPY).map(key => jsxs('button', {
          type: 'button',
          'aria-pressed': preset === key,
          className: `rounded-lg border px-2 py-1.5 text-left text-xs ${preset === key ? 'border-accent-blue bg-accent-blue/10 text-accent-blue' : 'border-border bg-bg-tertiary text-text-secondary'}`,
          onClick: () => setPreset(key),
          children: [
            jsx('div', { className: 'font-medium', children: autonomyLabel(key, zh()) }),
            jsx('div', { className: 'mt-0.5 text-tiny leading-snug text-text-muted', children: autonomyHint(key, zh()) }),
          ],
        }, key)) }),
      ] }),
      presets.length > 0 && jsxs('div', { className: 'space-y-1', children: [
        jsx('p', { className: 'text-xs text-text-muted', children: T('绑定模型', 'Model') }),
        jsx('select', { className: input, value: picked, onChange: e => setPicked(e.target.value), children: [
          jsx('option', { value: '', children: T('先用默认模型', 'Use the default model') }),
          ...presets.map(item => jsx('option', { value: item.provider.id + '/' + item.model, children: `${item.provider.name} · ${item.model}` }, item.provider.id + '/' + item.model)),
        ] }),
      ] }),
      error && jsx('p', { role: 'alert', className: 'text-xs text-accent-red', children: error }),
      jsxs('div', { className: 'flex items-center gap-2', children: [
        jsx('button', { type: 'button', disabled: busy, className: btn, onClick: () => void submit(), children: busy ? T('添加中…', 'Attaching…') : T('添加', 'Attach') }),
        jsx('button', { type: 'button', className: 'text-xs text-text-muted', onClick: () => onDone?.(), children: T('取消', 'Cancel') }),
      ] }),
    ] });
  }

  // ---------------- conversation ----------------
  function Timeline({ agent }) {
    const instanceId = agent.agent_instance_id;
    const [events, setEvents] = useState([]);
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const listRef = useRef(null);

    const load = useCallback(async () => {
      try {
        const res = await api().timeline(instanceId, { limit: 60 });
        if (res?.ok) setEvents(res.data.events || []);
      } catch { /* keep the previous list */ }
    }, [instanceId]);

    useEffect(() => { void load(); }, [load]);
    // The main process broadcasts as soon as it stores the user's turn, so the
    // message shows up immediately instead of after the whole turn finishes.
    useEffect(() => {
      const off = api()?.onChanged?.(payload => {
        if (payload?.agentInstanceId && payload.agentInstanceId !== instanceId) return;
        void load();
      });
      return () => off?.();
    }, [load, instanceId]);
    useEffect(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }, [events.length]);

    const send = async () => {
      const body = text.trim();
      if (!body || busy) return;
      setBusy(true); setError('');
      setText('');
      try {
        const res = await api().send(instanceId, body);
        if (!res?.ok) throw Error(res?.error || 'send failed');
        // A stored question with no answer is a real outcome, not a send failure.
        if (res.data?.error === 'no-session') {
          setError(T('没有可用的会话，问题已存下但没有得到回答。', 'No usable session: the question was saved but not answered.'));
        } else if (res.data?.outcome?.error) {
          setError(T('这一轮没有得到回答：', 'This turn produced no answer: ') + res.data.outcome.error);
        }
        await load();
      } catch (e) {
        setError(e?.message || T('没发出去', 'Could not send'));
        setText(body);
      } finally { setBusy(false); }
    };

    return jsxs('div', { 'data-testid': 'resident-timeline', className: 'flex min-h-0 flex-1 flex-col gap-2', children: [
      jsx('div', { ref: listRef, className: 'min-h-[160px] flex-1 space-y-2 overflow-y-auto rounded-xl border border-border bg-bg-secondary/40 p-3', children: events.length === 0
        ? jsx('p', { className: 'py-6 text-center text-xs text-text-muted', children: T('还没有对话。问它一个问题试试。', 'No conversation yet. Ask it something.') })
        : events.map(event => jsxs('div', {
          key: event.id,
          'data-testid': 'resident-event',
          'data-kind': event.kind,
          className: `max-w-[85%] rounded-lg px-3 py-2 text-sm ${event.role === 'user' ? 'ml-auto bg-accent-blue/15 text-text-primary' : 'bg-bg-tertiary text-text-secondary'}`,
          children: [
            jsx('div', { className: 'mb-0.5 text-tiny text-text-muted', children: [
              event.kind === 'routine' ? T('例行', 'Routine')
                : event.kind === 'proactive' ? T('主动提醒', 'Proactive')
                  : event.role === 'user' ? T('你', 'You') : agent.display_name,
              event.payload?.suppressed ? ' · ' + T('已拦下', 'blocked') : '',
            ].join('') }),
            jsx('p', { className: 'whitespace-pre-wrap break-words leading-relaxed', children: event.text || '' }),
            // A blocked alert explains itself instead of vanishing.
            event.payload?.suppressed && jsx('p', { className: 'mt-1 text-tiny text-accent-yellow', children: T('原因：', 'Reason: ') + (SUPPRESS_COPY[event.payload.suppressed]?.[zh() ? 'zh' : 'en'] || event.payload.suppressed) }),
          ],
        }, event.id)) }),
      busy && jsx('p', { 'data-testid': 'resident-thinking', className: 'text-xs text-accent-blue', children: T('专家正在回答，这一轮可能要一会儿…', 'The expert is answering; a turn can take a while…') }),
      error && jsx('p', { role: 'alert', className: 'text-xs text-accent-red', children: error }),
      jsxs('div', { className: 'flex items-end gap-2', children: [
        jsx('textarea', {
          className: input + ' min-h-[38px] resize-none',
          rows: 1,
          value: text,
          placeholder: T('问它一个问题…', 'Ask it something…'),
          onChange: e => setText(e.target.value),
          onKeyDown: e => { if (e.nativeEvent?.isComposing || e.keyCode === 229) return; if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } },
        }),
        jsx('button', { type: 'button', disabled: busy || !text.trim(), className: btn + ' flex-none whitespace-nowrap', onClick: () => void send(), children: busy ? T('发送中…', 'Sending…') : T('发送', 'Send') }),
      ] }),
      jsx('p', { className: 'text-tiny leading-relaxed text-text-muted', children: T(
        '这里的回复来自真实会话；专家没回话时这里不会凭空生成回答。',
        'Replies come from real sessions. When the expert has not answered, nothing is invented here.'
      ) }),
    ] });
  }

  // ---------------- routines ----------------
  function Routines({ agent }) {
    const [rows, setRows] = useState([]);
    const [title, setTitle] = useState('');
    const [instruction, setInstruction] = useState('');
    const [cadence, setCadence] = useState(1440);
    const [error, setError] = useState('');

    const load = useCallback(async () => {
      try {
        const res = await api().listRoutines(agent.agent_instance_id);
        if (res?.ok) setRows(res.data.routines || []);
      } catch { /* keep */ }
    }, [agent.agent_instance_id]);
    useEffect(() => { void load(); }, [load]);

    const create = async () => {
      setError('');
      try {
        const res = await api().createRoutine(agent.agent_instance_id, { title, instruction, cadenceMinutes: clampCadence(cadence) });
        if (!res?.ok || res.data?.error) throw Error(res?.data?.error || res?.error || 'failed');
        setTitle(''); setInstruction('');
        await load();
      } catch (e) { setError(e?.message || T('创建失败', 'Could not create')); }
    };

    return jsxs('div', { 'data-testid': 'resident-routines', className: 'space-y-2', children: [
      rows.length === 0
        ? jsx('p', { className: 'text-xs text-text-muted', children: T('还没有例行任务。', 'No routines yet.') })
        : jsx('ul', { className: 'space-y-1', children: rows.map(row => jsxs('li', { className: 'flex items-center justify-between gap-2 rounded-lg border border-border bg-bg-secondary/40 px-3 py-2', children: [
          jsxs('div', { className: 'min-w-0', children: [
            jsx('div', { className: 'truncate text-sm text-text-primary', children: row.title }),
            jsx('div', { className: 'text-tiny text-text-muted', children: T(`每 ${row.cadence_minutes} 分钟`, `every ${row.cadence_minutes} min`) }),
          ] }),
          jsxs('div', { className: 'flex flex-none gap-1', children: [
            jsx('button', { type: 'button', className: 'text-tiny text-text-muted hover:text-text-primary', onClick: async () => { await api().setRoutineEnabled(row.id, !row.enabled); await load(); }, children: row.enabled ? T('停用', 'Disable') : T('启用', 'Enable') }),
            jsx('button', { type: 'button', className: 'text-tiny text-accent-blue', onClick: async () => { await api().runRoutineNow(row.id); await load(); }, children: T('立即运行', 'Run now') }),
            jsx('button', { type: 'button', className: 'text-tiny text-text-muted hover:text-accent-red', onClick: async () => { await api().deleteRoutine(row.id); await load(); }, children: T('删除', 'Delete') }),
          ] }),
        ] }, row.id)) }),
      jsxs('div', { className: 'space-y-2 rounded-xl border border-border bg-bg-secondary/40 p-3', children: [
        jsx('input', { className: input, value: title, placeholder: T('例行任务名称', 'Routine name'), onChange: e => setTitle(e.target.value) }),
        jsx('textarea', { className: input + ' min-h-[56px]', value: instruction, placeholder: T('每次要它做什么', 'What should it do each time?'), onChange: e => setInstruction(e.target.value) }),
        jsxs('div', { className: 'flex items-center gap-2', children: [
          jsx('input', { type: 'number', min: 15, step: 15, className: input + ' w-32', value: cadence, onChange: e => setCadence(e.target.value) }),
          jsx('span', { className: 'text-xs text-text-muted', children: T('分钟一次（最少 15）', 'minutes (minimum 15)') }),
          jsx('button', { type: 'button', disabled: !title.trim() || !instruction.trim(), className: btn, onClick: () => void create(), children: T('添加', 'Add') }),
        ] }),
      ] }),
      error && jsx('p', { role: 'alert', className: 'text-xs text-accent-red', children: error }),
    ] });
  }

  // ---------------- cost ----------------
  function Cost({ agent }) {
    const [data, setData] = useState(null);
    useEffect(() => {
      let alive = true;
      void api().cost(agent.agent_instance_id, 7).then(res => { if (alive && res?.ok) setData(res.data); }).catch(() => undefined);
      return () => { alive = false; };
    }, [agent.agent_instance_id]);
    const summary = summarizeCost(data);
    return jsxs('div', { 'data-testid': 'resident-cost', className: 'space-y-1 text-xs text-text-secondary', children: [
      jsx('div', { className: 'flex items-center justify-between', children: [
        jsx('span', { children: T('近 7 天用量', 'Last 7 days') }),
        jsx('span', { className: 'font-medium text-text-primary', children: summary.hasData ? `${formatTokens(summary.tokens)} tokens · ${summary.minutes} min` : T('暂无记录', 'No usage recorded') }),
      ] }),
      jsx('p', { className: 'text-tiny leading-relaxed text-text-muted', children: T(
        '统计来自本地用量记录，只含 token 与活跃时长；本版没有单价数据，因此不折算金额。',
        'Derived from local usage records: tokens and active minutes only. This build has no price data, so no money figure is shown.'
      ) }),
    ] });
  }

  // ---------------- groups ----------------
  // A group is a named set of resident experts that share one thread. Sending a
  // message into the group stores it once; asking all members is a separate,
  // explicit action so a click never spends a model call per member by surprise.
  function Groups({ agents }) {
    const [groups, setGroups] = useState([]);
    const [activeId, setActiveId] = useState(null);
    const [thread, setThread] = useState([]);
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [creating, setCreating] = useState(false);
    const [draftName, setDraftName] = useState('');
    const [draftMembers, setDraftMembers] = useState([]);

    const loadGroups = useCallback(async () => {
      try {
        const res = await api().listGroups();
        if (res?.ok) setGroups(res.data.groups || []);
      } catch { /* keep previous */ }
    }, []);

    const loadThread = useCallback(async groupId => {
      if (!groupId) { setThread([]); return; }
      try {
        const res = await api().groupMessages(groupId);
        if (res?.ok) setThread(res.data.messages || []);
      } catch { /* keep previous */ }
    }, []);

    useEffect(() => { void loadGroups(); }, [loadGroups]);
    useEffect(() => { void loadThread(activeId); }, [activeId, loadThread]);
    useEffect(() => {
      const off = api()?.onChanged?.(payload => {
        if (payload?.action?.startsWith('group')) { void loadGroups(); void loadThread(activeId); }
      });
      return () => off?.();
    }, [loadGroups, loadThread, activeId]);

    const active = groups.find(group => group.id === activeId) || groups[0] || null;
    useEffect(() => {
      if (!activeId && groups.length) setActiveId(groups[0].id);
    }, [groups, activeId]);

    const create = async () => {
      setError('');
      try {
        const res = await api().saveGroup({ name: draftName, agentInstanceIds: draftMembers });
        if (!res?.ok || res.data?.error) throw Error(res?.data?.error || res?.error || 'failed');
        setCreating(false); setDraftName(''); setDraftMembers([]);
        await loadGroups();
        setActiveId(res.data.group.id);
      } catch (e) { setError(e?.message || T('创建失败', 'Could not create')); }
    };

    const send = async () => {
      const body = text.trim();
      if (!body || !active || busy) return;
      setBusy(true); setError(''); setText('');
      try {
        const res = await api().sendGroup(active.id, body);
        if (!res?.ok || res.data?.error) throw Error(res?.data?.error || res?.error || 'failed');
        await loadThread(active.id);
      } catch (e) { setError(e?.message || T('没发出去', 'Could not send')); setText(body); }
      finally { setBusy(false); }
    };

    const askAll = async () => {
      if (!active || busy) return;
      const lastUser = [...thread].reverse().find(row => row.role === 'user');
      if (!lastUser) { setError(T('先在群里说一句，再让所有专家回答。', 'Post a message first, then ask everyone.')); return; }
      setBusy(true); setError('');
      try {
        const res = await api().askGroupAll(active.id, lastUser.id);
        if (!res?.ok || res.data?.error) throw Error(res?.data?.error || res?.error || 'failed');
        const failed = (res.data.answers || []).filter(item => item.error);
        if (failed.length) setError(T(`${failed.length} 位专家没有回答（${failed.map(item => item.error).join('、')}）`, `${failed.length} expert(s) did not answer`));
        await loadThread(active.id);
      } catch (e) { setError(e?.message || T('没能让大家回答', 'Could not ask the group')); }
      finally { setBusy(false); }
    };

    if (!agents.length) return jsx('p', { className: 'text-xs text-text-muted', children: T('先添加常驻专家，才能建群。', 'Add a resident expert before creating a group.') });

    return jsxs('div', { 'data-testid': 'resident-groups', className: 'space-y-3', children: [
      jsxs('div', { className: 'flex items-center gap-2', children: [
        jsx('select', {
          className: 'rounded-lg border border-border bg-bg-secondary px-2 py-1.5 text-sm text-text-primary',
          value: active?.id || '',
          onChange: e => setActiveId(e.target.value),
          children: groups.length
            ? groups.map(group => jsx('option', { value: group.id, children: group.name }, group.id))
            : jsx('option', { value: '', children: T('还没有群', 'No groups yet') }),
        }),
        jsx('button', { type: 'button', className: btn, onClick: () => setCreating(v => !v), children: creating ? T('收起', 'Close') : T('新建群', 'New group') }),
        active && jsx('button', {
          type: 'button', className: 'text-tiny text-text-muted hover:text-accent-red',
          onClick: async () => {
            if (!window.confirm(T(`删除群「${active.name}」？群里的消息会一起删除。`, `Delete "${active.name}"? Its messages are deleted too.`))) return;
            await api().deleteGroup(active.id);
            setActiveId(null);
            await loadGroups();
          },
          children: T('删除群', 'Delete'),
        }),
      ] }),
      creating && jsxs('div', { className: 'space-y-2 rounded-xl border border-border bg-bg-secondary/40 p-3', children: [
        jsx('input', { className: input, value: draftName, placeholder: T('群名称，例如：评审组', 'Group name, e.g. Review board'), onChange: e => setDraftName(e.target.value) }),
        jsx('div', { className: 'flex flex-wrap gap-2', children: agents.map(agent => jsxs('label', { className: 'flex items-center gap-1 text-xs text-text-secondary', children: [
          jsx('input', {
            type: 'checkbox', checked: draftMembers.includes(agent.agent_instance_id),
            onChange: e => setDraftMembers(prev => e.target.checked
              ? [...prev, agent.agent_instance_id]
              : prev.filter(id => id !== agent.agent_instance_id)),
          }),
          agent.display_name,
        ] }, agent.id)) }),
        jsx('button', { type: 'button', disabled: !draftName.trim() || !draftMembers.length, className: btn, onClick: () => void create(), children: T('创建', 'Create') }),
      ] }),
      active && jsxs('div', { className: 'space-y-2', children: [
        jsx('div', { className: 'text-tiny text-text-muted', children: T(
          `${active.agent_instance_ids.length} 位专家在群里`,
          `${active.agent_instance_ids.length} expert(s) in this group`
        ) }),
        jsx('div', { 'data-testid': 'resident-group-thread', className: 'max-h-72 space-y-2 overflow-y-auto rounded-xl border border-border bg-bg-secondary/40 p-3', children: thread.length === 0
          ? jsx('p', { className: 'py-4 text-center text-xs text-text-muted', children: T('群里还没有消息。', 'No messages yet.') })
          : thread.map(row => {
            const sender = row.payload?.sender;
            const name = sender === 'user' ? T('你', 'You') : (agents.find(a => a.agent_instance_id === sender)?.display_name || sender);
            return jsxs('div', {
              key: row.id,
              'data-testid': 'resident-group-message',
              className: `max-w-[85%] rounded-lg px-3 py-2 text-sm ${row.role === 'user' ? 'ml-auto bg-accent-blue/15 text-text-primary' : 'bg-bg-tertiary text-text-secondary'}`,
              children: [
                jsx('div', { className: 'mb-0.5 text-tiny text-text-muted', children: name }),
                jsx('p', { className: 'whitespace-pre-wrap break-words leading-relaxed', children: row.text || '' }),
              ],
            }, row.id);
          }) }),
        error && jsx('p', { role: 'alert', className: 'text-xs text-accent-red', children: error }),
        jsxs('div', { className: 'flex items-end gap-2', children: [
          jsx('textarea', {
            className: input + ' min-h-[38px] resize-none', rows: 1, value: text,
            placeholder: T('在群里说一句…', 'Say something to the group…'),
            onChange: e => setText(e.target.value),
            onKeyDown: e => { if (e.nativeEvent?.isComposing || e.keyCode === 229) return; if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } },
          }),
          jsx('button', { type: 'button', disabled: busy || !text.trim(), className: btn + ' flex-none whitespace-nowrap', onClick: () => void send(), children: T('发送', 'Send') }),
        ] }),
        jsxs('div', { className: 'flex items-center gap-2', children: [
          jsx('button', { type: 'button', disabled: busy, className: btn, onClick: () => void askAll(), children: busy ? T('正在问…', 'Asking…') : T('让所有专家回答上一句', 'Ask everyone about the last message') }),
        ] }),
        jsx('p', { className: 'text-tiny leading-relaxed text-text-muted', children: T(
          '发消息不会自动消耗模型调用；要让专家回答，需要点上面这个按钮。',
          'Posting does not call any model; use the button above to actually ask the experts.'
        ) }),
      ] }),
    ] });
  }

  // ---------------- alerts ----------------
  // Every switch maps to a stored setting the main process enforces, so the panel
  // cannot advertise a limit the backend does not apply.
  function Alerts({ agent }) {
    const [state, setState] = useState(null);
    const [error, setError] = useState('');
    const load = useCallback(async () => {
      try {
        const res = await api().getSettings(agent.agent_instance_id);
        if (res?.ok) setState(res.data);
      } catch { /* keep previous */ }
    }, [agent.agent_instance_id]);
    useEffect(() => { void load(); }, [load]);

    const save = async patch => {
      setError('');
      try {
        const res = await api().updateSettings(agent.agent_instance_id, patch);
        if (!res?.ok) throw Error(res?.error || 'save failed');
        setState(prev => ({ ...prev, ...res.data }));
      } catch (e) { setError(e?.message || T('保存失败', 'Could not save')); }
    };

    if (!state) return jsx('p', { className: 'text-xs text-text-muted', children: T('读取提醒设置…', 'Loading alert settings…') });
    const quiet = state.quietHours || { enabled: false, start: '22:00', end: '08:00' };
    const types = state.types || [];
    const enabledTypes = state.enabledTypes || [];
    const snoozed = state.snoozedUntil && Date.parse(state.snoozedUntil) > Date.now();

    return jsxs('div', { 'data-testid': 'resident-alerts', className: 'space-y-4', children: [
      jsxs('div', { className: 'space-y-1', children: [
        jsxs('div', { className: 'flex items-center justify-between', children: [
          jsx('span', { className: 'text-sm text-text-primary', children: T('今天已提醒', 'Alerts today') }),
          jsx('span', { 'data-testid': 'resident-alerts-today', className: 'text-sm font-medium text-text-primary', children: `${state.alertsToday ?? 0} / ${state.proactiveBudgetPerDay}` }),
        ] }),
        jsx('p', { className: 'text-tiny leading-relaxed text-text-muted', children: T('到上限后今天不再主动打扰你。', 'Once the limit is reached it stops interrupting you for the rest of today.') }),
      ] }),
      // `input` sets w-full, which stretches the number box and squeezes the label
      // onto two lines; the width is pinned here instead.
      jsxs('div', { className: 'flex items-center gap-2', children: [
        jsx('label', { className: 'flex-none whitespace-nowrap text-xs text-text-muted', children: T('每天最多', 'Daily limit') }),
        jsx('input', {
          type: 'number', min: 0, max: 20, value: state.proactiveBudgetPerDay,
          className: 'w-16 flex-none rounded-lg border border-border bg-bg-secondary px-2 py-1.5 text-sm text-text-primary',
          onChange: e => void save({ proactiveBudgetPerDay: Number(e.target.value) }),
        }),
        jsx('span', { className: 'flex-none whitespace-nowrap text-xs text-text-muted', children: T('条', 'alerts') }),
      ] }),
      jsxs('div', { className: 'space-y-2 rounded-xl border border-border bg-bg-secondary/40 p-3', children: [
        jsxs('label', { className: 'flex items-center gap-2 text-sm text-text-primary', children: [
          jsx('input', { type: 'checkbox', checked: quiet.enabled, onChange: e => void save({ quietHours: { ...quiet, enabled: e.target.checked } }) }),
          T('静默时段', 'Quiet hours'),
        ] }),
        quiet.enabled && jsxs('div', { className: 'flex items-center gap-2', children: [
          jsx('input', { type: 'time', className: input + ' w-32', value: quiet.start, onChange: e => void save({ quietHours: { ...quiet, start: e.target.value } }) }),
          jsx('span', { className: 'text-xs text-text-muted', children: T('到', 'to') }),
          jsx('input', { type: 'time', className: input + ' w-32', value: quiet.end, onChange: e => void save({ quietHours: { ...quiet, end: e.target.value } }) }),
        ] }),
        jsx('p', { className: 'text-tiny text-text-muted', children: T('这段时间内它不会主动找你。', 'It will not interrupt you during this window.') }),
      ] }),
      jsxs('div', { className: 'space-y-1', children: [
        jsx('p', { className: 'text-sm text-text-primary', children: T('提醒哪些情况', 'What to alert on') }),
        jsx('div', { className: 'flex flex-wrap gap-2', children: types.map(type => jsxs('label', { className: 'flex items-center gap-1 text-xs text-text-secondary', children: [
          jsx('input', {
            type: 'checkbox', checked: enabledTypes.includes(type),
            onChange: e => {
              const next = e.target.checked ? [...enabledTypes, type] : enabledTypes.filter(item => item !== type);
              void save({ enabledTypes: next });
            },
          }),
          ALERT_TYPE_COPY[type] ? (zh() ? ALERT_TYPE_COPY[type].zh : ALERT_TYPE_COPY[type].en) : type,
        ] }, type)) }),
      ] }),
      jsxs('div', { className: 'flex items-center gap-2', children: [
        jsx('button', {
          type: 'button', className: btn,
          onClick: async () => { await api().snooze(agent.agent_instance_id); await load(); },
          children: snoozed ? T('已静音到今天结束', 'Muted until tomorrow') : T('今天别打扰我', "Don't disturb me today"),
        }),
        snoozed && jsx('button', {
          type: 'button', className: 'text-xs text-text-muted',
          onClick: async () => { await api().updateSettings(agent.agent_instance_id, { snoozedUntil: null }); await load(); },
          children: T('取消静音', 'Unmute'),
        }),
      ] }),
      error && jsx('p', { role: 'alert', className: 'text-xs text-accent-red', children: error }),
      jsx('p', { className: 'text-tiny leading-relaxed text-text-muted', children: T(
        '被拦下的提醒会记下原因（预算、静默时段、重复、自主档位），不会悄悄消失。',
        'A blocked alert is recorded with its reason (budget, quiet hours, duplicate, autonomy) rather than disappearing silently.'
      ) }),
    ] });
  }

  // ---------------- panel ----------------
  function ResidentPanel() {
    const { agents, loading, error, reload } = useResident();
    const [selectedId, setSelectedId] = useState(null);
    const [attaching, setAttaching] = useState(false);
    const [tab, setTab] = useState('chat');
    const selected = agents.find(item => item.id === selectedId) || agents[0] || null;

    const detach = async agent => {
      if (!window.confirm(T(`移除常驻专家「${agent.display_name}」？它的对话记录和例行任务会一起删除。`, `Remove "${agent.display_name}"? Its conversation and routines are deleted too.`))) return;
      await api().unset(agent.id);
      setSelectedId(null);
      await reload();
    };

    const setAutonomy = async (agent, autonomy) => {
      await api().update(agent.id, { autonomy });
      await reload();
    };

    if (loading) return jsx('p', { className: 'text-sm text-text-muted', children: T('读取常驻专家…', 'Loading resident experts…') });
    if (error) return jsx('p', { role: 'alert', className: 'text-sm text-accent-red', children: error });
    if (!window.residentApi) return jsx('p', { className: 'text-sm text-text-muted', children: T('当前版本没有常驻专家接口。', 'This build has no resident expert API.') });

    return jsxs('div', { 'data-testid': 'resident-panel', className: 'space-y-4', children: [
      jsxs('div', { className: 'flex items-start justify-between gap-3', children: [
        jsxs('div', { children: [
          jsx('h3', { className: 'text-base font-semibold text-text-primary', children: T('常驻专家', 'Resident experts') }),
          jsx('p', { className: 'mt-1 text-xs leading-relaxed text-text-muted', children: T(
            '常驻专家会长期跟着你的工作：你可以随时问它，它也能在卡住时提醒你、按例行计划自己跑。',
            'A resident expert stays with your work: ask it anytime, and it can flag blockers or run recurring routines on its own.'
          ) }),
        ] }),
        jsx('button', { type: 'button', className: btn, onClick: () => setAttaching(value => !value), children: attaching ? T('收起', 'Close') : T('添加专家', 'Attach expert') }),
      ] }),
      attaching && jsx(AttachForm, { onDone: async () => { setAttaching(false); await reload(); } }),
      agents.length === 0 && !attaching
        ? jsx('div', { className: 'rounded-xl border border-dashed border-border p-6 text-center text-sm text-text-muted', children: T('还没有常驻专家。添加一个开始使用。', 'No resident expert yet. Attach one to start.') })
        : agents.length > 0 && jsxs('div', { className: 'flex gap-4', children: [
          jsx('ul', { className: 'w-52 flex-none space-y-1', children: agents.map(agent => jsxs('li', { children: [
            jsx('button', {
              type: 'button',
              'aria-current': selected?.id === agent.id,
              className: `w-full rounded-lg px-3 py-2 text-left ${selected?.id === agent.id ? 'bg-accent-blue/10 text-accent-blue' : 'text-text-secondary hover:bg-bg-hover'}`,
              onClick: () => setSelectedId(agent.id),
              children: [
                jsx('div', { className: 'truncate text-sm font-medium', children: agent.display_name }),
                jsx('div', { className: 'text-tiny text-text-muted', children: autonomyLabel(agent.autonomy, zh()) }),
              ],
            }),
          ] }, agent.id)) }),
          selected && jsxs('div', { className: 'min-w-0 flex-1 space-y-3', children: [
            jsxs('div', { className: 'flex flex-wrap items-center gap-2', children: [
              jsx('span', { className: 'text-xs text-text-muted', children: T('自主档位', 'Autonomy') }),
              ...Object.keys(AUTONOMY_COPY).map(key => jsx('button', {
                type: 'button',
                'aria-pressed': selected.autonomy === key,
                className: `rounded border px-2 py-0.5 text-tiny ${selected.autonomy === key ? 'border-accent-blue text-accent-blue' : 'border-border text-text-muted'}`,
                onClick: () => void setAutonomy(selected, key),
                title: autonomyHint(key, zh()),
                children: autonomyLabel(key, zh()),
              }, key)),
              jsx('span', { className: 'flex-1' }),
              jsx('button', { type: 'button', className: 'text-tiny text-text-muted hover:text-accent-red', onClick: () => void detach(selected), children: T('移除', 'Remove') }),
            ] }),
            jsxs('div', { className: 'flex gap-1 border-b border-border', children: [
              [['chat', T('对话', 'Chat')], ['routines', T('例行任务', 'Routines')], ['groups', T('专家群', 'Groups')], ['alerts', T('提醒', 'Alerts')], ['cost', T('用量', 'Usage')]].map(([key, label]) => jsx('button', {
                type: 'button',
                'aria-pressed': tab === key,
                className: `px-3 py-1.5 text-xs ${tab === key ? 'border-b-2 border-accent-blue text-accent-blue' : 'text-text-muted'}`,
                onClick: () => setTab(key),
                children: label,
              }, key)),
            ] }),
            tab === 'chat' && jsx(Timeline, { agent: selected }),
            tab === 'routines' && jsx(Routines, { agent: selected }),
            tab === 'groups' && jsx(Groups, { agents }),
            tab === 'alerts' && jsx(Alerts, { agent: selected }),
            tab === 'cost' && jsx(Cost, { agent: selected }),
          ] }),
        ] }),
    ] });
  }

  return { ResidentPanel };
}
