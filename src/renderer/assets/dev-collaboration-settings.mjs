export function createCollaborationSettings({ React, jsx }) {
  const field = 'w-full min-w-0 rounded-md border border-border bg-bg-primary px-2 py-1 text-xs text-text-primary';
  return function CollaborationSettings({ providers, zh, dispatchPool = null }) {
    const api = window.development?.collaboration;
    const [draft, setDraft] = React.useState(null);
    const [saved, setSaved] = React.useState(null);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');
    const [savedNotice, setSavedNotice] = React.useState(false);
    React.useEffect(() => {
      if (!api?.get) return;
      let live = true;
      Promise.resolve().then(() => api.get()).then(value => {
        if (live) { setDraft(value); setSaved(value); }
      }).catch(() => { if (live) setError(zh ? '无法读取设置' : 'Could not load settings'); });
      return () => { live = false; };
    }, [api, zh]);
    React.useEffect(() => {
      if (!savedNotice) return;
      const t = setTimeout(() => setSavedNotice(false), 2400);
      return () => clearTimeout(t);
    }, [savedNotice]);
    const label = (text, control) => jsx.jsxs('label', { className: 'grid min-w-0 gap-1 text-xs text-text-secondary', children: [text, control] });
    const routes = providers.flatMap(({ id, name, availableModels, defaultModel }) =>
      [...new Set([defaultModel, ...(Array.isArray(availableModels) ? availableModels : [])])]
        .filter(model => typeof model === 'string' && model.trim())
        .map(model => ({ key: JSON.stringify({ providerId: id, model }), name: `${name} · ${model}` })));
    const selected = draft?.route ? JSON.stringify(draft.route) : '';
    const routeExcludedByPool = Boolean(
      draft?.route && dispatchPool && Array.isArray(dispatchPool.allowedAgentProviders) && (
        !dispatchPool.allowedAgentProviders.includes(draft.route.providerId) || (
          dispatchPool.allowedAgentModels &&
          Array.isArray(dispatchPool.allowedAgentModels[draft.route.providerId]) &&
          dispatchPool.allowedAgentModels[draft.route.providerId].length > 0 &&
          !dispatchPool.allowedAgentModels[draft.route.providerId].includes(draft.route.model)
        )
      )
    );
    const formId = React.useId();
    const limits = {maxDepth: [0, 8], maxActive: [1, 32]};
    const inRange = key => {
      const value = draft?.[key], [min, max] = limits[key];
      return Number.isInteger(value) && value >= min && value <= max;
    };
    const valid = Object.keys(limits).every(inRange);
    const number = key => {
      const [min, max] = limits[key], invalid = !inRange(key), hintId = `${formId}-${key}-error`;
      return jsx.jsxs('span', {className: 'grid gap-1', children: [
        jsx.jsx('input', { className: field, type: 'number', min, max, step: 1, value: draft[key], disabled: saving,
          'aria-invalid': invalid, 'aria-describedby': invalid ? hintId : undefined,
          onChange: event => { const value = event.target.value; setDraft(previous => ({ ...previous, [key]: value === '' ? '' : Number(value) })); } }),
        invalid && jsx.jsx('span', { id: hintId, className: 'text-xs text-accent-red', children: zh ? `请输入 ${min}–${max} 的整数` : `Enter a whole number from ${min} to ${max}` })
      ]});
    };
    return jsx.jsxs('section', { className: 'grid gap-3 border-y border-border/60 py-3', 'data-shine-collaboration-settings': true, children: [
      jsx.jsx('h4', { className: 'text-sm font-semibold text-text-primary', children: zh ? '子智能体默认设置' : 'Subagent defaults' }),
      draft && jsx.jsxs('form', { className: 'grid gap-3', onSubmit: async event => {
        event.preventDefault();
        if (!api?.save || saving || !valid || JSON.stringify(draft) === JSON.stringify(saved)) return;
        setSaving(true); setError(''); setSavedNotice(false);
        try { const next = await api.save(draft); setDraft(next); setSaved(next); setSavedNotice(true); }
        catch { setError(zh ? '保存失败，请重试' : 'Could not save settings'); }
        finally { setSaving(false); }
      }, children: [
        jsx.jsxs('div', { className: 'grid grid-cols-2 gap-2', children: [
          label(zh ? '最大嵌套层级' : 'Max depth', number('maxDepth')),
          label(zh ? '同时运行上限' : 'Max concurrent', number('maxActive'))
        ] }),
        label(zh ? '子智能体模型' : 'Subagent model', jsx.jsxs('select', { className: field, value: selected, disabled: saving,
          onChange: event => setDraft({ ...draft, route: event.target.value ? JSON.parse(event.target.value) : null }), children: [
            jsx.jsx('option', { value: '', children: zh ? '按下方调度池自动路由（推荐）' : 'Follow dispatch pool below (recommended)' }),
            selected && !routes.some(route => route.key === selected) && jsx.jsx('option', { value: selected, children: `${draft.route.model} (${zh ? '不可用' : 'Unavailable'})` }),
            ...routes.map(route => jsx.jsx('option', { value: route.key, children: route.name }, route.key))
          ] })),
        routeExcludedByPool && jsx.jsx('p', { role: 'status', className: 'text-xs text-accent-yellow', children: zh
          ? '提示：当前固定的「子智能体模型」未包含在下方调度池勾选中，实际派发会被调度池拦截。建议选「按下方调度池自动路由」或在下方勾选该服务商/模型。'
          : 'Note: The fixed subagent model is not checked in the dispatch pool below and will be rejected. Switch to "Follow dispatch pool" or check that provider/model below.' }),
        jsx.jsxs('div', { className: 'flex items-center justify-end gap-2', children: [
          savedNotice && jsx.jsx('span', { role: 'status', className: 'text-xs text-accent-green', children: zh ? '已保存' : 'Saved' }),
          jsx.jsx('button', { type: 'submit',
            className: 'rounded-md bg-accent-blue px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50',
            disabled: saving || !valid || JSON.stringify(draft) === JSON.stringify(saved),
            children: saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存默认设置' : 'Save defaults') })
        ] })
      ] }),
      error && jsx.jsx('p', { role: 'alert', className: 'px-3 pb-2 text-xs text-accent-red', children: error })
    ] });
  };
}
