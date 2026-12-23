// Modular renderer UI for Web LLM per-site sub-model selection & thinking-effort control.
// Mounts cleanly inside:
// 1. Composer model popover (`SessionToolbar`) when `adapterType === 'web-llm'`
// 2. Settings -> Work tools -> Web models (`SettingsSurface`) for per-site default management

const FALLBACK_THINKING_OPTIONS = [
  { value: '', labelZh: '默认', labelEn: 'Default', descZh: '跟随网页当前选择' },
  { value: 'off', labelZh: '快速', labelEn: 'Fast / Off', descZh: '关闭深度思考或切到快速模式' },
  { value: 'low', labelZh: '低 (Low)', labelEn: 'Low', descZh: '快速高效' },
  { value: 'medium', labelZh: '思考', labelEn: 'Thinking', descZh: '开启深度思考 / 平衡强度' },
  { value: 'high', labelZh: '深度', labelEn: 'Deep / High', descZh: '高思考强度 / 深度推理' },
];

const DEFAULT_VISIBLE_THINKING_OPTIONS = FALLBACK_THINKING_OPTIONS.filter((o) => o.value !== 'low');

function resolveEffortLabel(effort, thinkingOptions, zh = true) {
  const clean = String(effort || '').trim();
  if (!clean) return '';
  const list = Array.isArray(thinkingOptions) && thinkingOptions.length > 0
    ? thinkingOptions
    : FALLBACK_THINKING_OPTIONS;
  const meta = list.find((o) => o.value === clean) || FALLBACK_THINKING_OPTIONS.find((o) => o.value === clean);
  if (!meta) return clean;
  if (meta.rawLevel) return meta.rawLevel;
  return zh ? meta.labelZh : meta.labelEn;
}

export function formatWebLlmButtonLabel(siteLabel, control, zh = true) {
  const base = String(siteLabel || '').trim();
  if (!base || !control) return base;
  const sub = String(control.subModel || '').trim();
  const effort = String(control.thinkingEffort || '').trim();
  const effortLabel = resolveEffortLabel(effort, control.thinkingOptions, zh);
  const suffix = sub && effortLabel && sub.toLowerCase() !== effortLabel.toLowerCase()
    ? `${sub} · ${effortLabel}`
    : (sub || effortLabel);
  return suffix ? `${base} · ${suffix}` : base;
}

function formatLivePageBadge(control, zh = true) {
  const curModel = String(control?.currentModel || '').trim();
  const curLevel = String(control?.currentThinkingLevel || '').trim();
  const text = [curModel, curLevel].filter(Boolean).join(' · ');
  if (!text) return '';
  return zh ? `当前网页：${text}` : `Live page: ${text}`;
}

export function createWebLlmControlsUI({ React, jsx, jsxs, language }) {
  const isZh = () => String(typeof language === 'function' ? language() : 'zh').startsWith('zh');

  function useWebLlmSiteControl({ enabled, siteId, sessionId = '' }) {
    const [control, setControl] = React.useState(null);
    const [thinkingOptions, setThinkingOptions] = React.useState(DEFAULT_VISIBLE_THINKING_OPTIONS);
    const [loading, setLoading] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [inspecting, setInspecting] = React.useState(false);
    const [inspectNote, setInspectNote] = React.useState('');
    const [noteTone, setNoteTone] = React.useState('info');

    const normalizedSiteId = String(siteId || '').trim().toLowerCase();

    const applyPayload = React.useCallback((res) => {
      if (!res?.ok) return;
      const cur = res.current || null;
      setControl(cur);
      const nextOpts = Array.isArray(cur?.thinkingOptions) && cur.thinkingOptions.length > 0
        ? cur.thinkingOptions
        : (Array.isArray(res.thinkingOptions) && res.thinkingOptions.length > 0
            ? res.thinkingOptions
            : DEFAULT_VISIBLE_THINKING_OPTIONS);
      setThinkingOptions(nextOpts);
    }, []);

    const load = React.useCallback(async () => {
      if (!enabled || !normalizedSiteId) {
        setControl(null);
        return;
      }
      const api = window.shineAI?.webLlm?.getControls;
      if (typeof api !== 'function') return;
      setLoading(true);
      try {
        const res = await api({ siteId: normalizedSiteId, sessionId: sessionId || undefined });
        applyPayload(res);
      } catch {
        // Non-blocking: composer still works even if controls API is unavailable.
      } finally {
        setLoading(false);
      }
    }, [enabled, normalizedSiteId, sessionId, applyPayload]);

    React.useEffect(() => {
      void load();
      setInspectNote('');
      setNoteTone('info');
    }, [load]);

    React.useEffect(() => {
      if (!enabled || !normalizedSiteId) return;
      const subscribe = window.shineAI?.webLlm?.onControlsChanged;
      if (typeof subscribe !== 'function') return;
      return subscribe((payload) => {
        if (!payload || payload.siteId === normalizedSiteId) {
          void load();
        }
      });
    }, [enabled, normalizedSiteId, load]);

    const updateControl = React.useCallback(async (patch) => {
      if (!normalizedSiteId) return;
      const api = window.shineAI?.webLlm?.setControls;
      if (typeof api !== 'function') return;
      const zh = isZh();
      setSaving(true);
      setControl((prev) => (prev ? { ...prev, ...patch } : prev));
      const willSync = Boolean((patch.subModel ?? control?.subModel) || (patch.thinkingEffort ?? control?.thinkingEffort));
      if (willSync) {
        setInspectNote(zh ? '正在同步到当前网页…' : 'Syncing to live page…');
        setNoteTone('info');
      }
      try {
        const res = await api({
          siteId: normalizedSiteId,
          sessionId: sessionId || undefined,
          ...patch,
        });
        applyPayload(res);
        const ls = res?.liveSync;
        if (ls?.synced) {
          const verified = [
            ls.currentModel || ls.appliedModel,
            ls.currentThinkingLevel || ls.appliedThinkingLevel,
          ].filter(Boolean).join(' · ');
          const extraNote = !verified && Array.isArray(ls.notes) && ls.notes[0] ? ls.notes[0] : '';
          setInspectNote(
            verified
              ? (zh ? `✓ 网页已同步：${verified}` : `✓ Synced on page: ${verified}`)
              : (extraNote || (zh ? '✓ 已同步到网页' : '✓ Synced to page')),
          );
          setNoteTone('ok');
        } else if (ls?.busy) {
          setInspectNote(ls.notes?.[0] || (zh ? '网页正在生成中，已保存并将于下轮生效' : 'Page busy; saved for next turn'));
          setNoteTone('info');
        } else if (ls?.notes?.length) {
          setInspectNote(ls.notes[0]);
          setNoteTone('warn');
        } else if (willSync) {
          setInspectNote(zh ? '已保存，发送消息前自动切换网页' : 'Saved; will switch page before sending');
          setNoteTone('info');
        } else {
          setInspectNote(zh ? '已设为跟随网页当前状态' : 'Following live page selection');
          setNoteTone('info');
        }
      } catch (err) {
        setInspectNote(err?.message || (zh ? '保存失败' : 'Save failed'));
        setNoteTone('warn');
      } finally {
        setSaving(false);
      }
    }, [normalizedSiteId, sessionId, control?.subModel, control?.thinkingEffort, applyPayload]);

    const inspectLive = React.useCallback(async () => {
      if (!normalizedSiteId || inspecting) return;
      const api = window.shineAI?.webLlm?.inspectControls;
      if (typeof api !== 'function') return;
      const zh = isZh();
      setInspecting(true);
      setInspectNote(zh ? '正在从网页读取可用模型与思考强度…' : 'Reading models & thinking levels from page…');
      setNoteTone('info');
      try {
        const res = await api({ siteId: normalizedSiteId, sessionId: sessionId || undefined });
        if (res?.ok) {
          applyPayload(res);
          const mCount = Array.isArray(res.inspected?.models) ? res.inspected.models.length : 0;
          const tCount = Array.isArray(res.inspected?.thinkingLevels) ? res.inspected.thinkingLevels.length : 0;
          const curStr = [res.inspected?.currentModel, res.inspected?.currentThinkingLevel].filter(Boolean).join(' · ');
          if (mCount > 0 || tCount > 0) {
            const parts = [];
            if (mCount > 0) parts.push(zh ? `${mCount} 个模型` : `${mCount} models`);
            if (tCount > 0) parts.push(zh ? `${tCount} 档思考` : `${tCount} thinking levels`);
            else if (res.inspected?.hasThinkingToggle) parts.push(zh ? '深度思考开关' : 'thinking toggle');
            const summary = zh
              ? `✓ 已读取 ${parts.join(' + ')}${curStr ? `（当前 ${curStr}）` : ''}`
              : `✓ Read ${parts.join(' + ')}${curStr ? ` (${curStr})` : ''}`;
            setInspectNote(summary);
            setNoteTone('ok');
          } else if (res.inspected?.hasThinkingToggle) {
            setInspectNote(zh ? '✓ 已检测到页面深度思考开关' : '✓ Detected page thinking toggle');
            setNoteTone('ok');
          } else {
            setInspectNote(zh ? '未检测到模型菜单，请先在内置浏览器打开并登录该站' : 'No model menu found; open & sign in via built-in browser first');
            setNoteTone('warn');
          }
        } else {
          setInspectNote(res?.error || (zh ? '读取失败，请先打开并登录该站' : 'Failed to inspect page'));
          setNoteTone('warn');
        }
      } catch (err) {
        setInspectNote(err?.message || (zh ? '读取失败' : 'Inspect failed'));
        setNoteTone('warn');
      } finally {
        setInspecting(false);
      }
    }, [normalizedSiteId, sessionId, inspecting, applyPayload]);

    return {
      control,
      thinkingOptions,
      loading,
      saving,
      inspecting,
      inspectNote,
      noteTone,
      updateControl,
      inspectLive,
    };
  }

  function WebLlmComposerSections({
    siteId,
    control,
    thinkingOptions = DEFAULT_VISIBLE_THINKING_OPTIONS,
    saving = false,
    inspecting = false,
    inspectNote = '',
    noteTone = 'info',
    updateControl,
    inspectLive,
    ModelMenuSummary,
  }) {
    const zh = isZh();
    const [customDraft, setCustomDraft] = React.useState('');
    const activeSubModel = String(control?.subModel || '');
    const activeThinking = String(control?.thinkingEffort || '');
    const availableModels = Array.isArray(control?.availableModels) ? control.availableModels : [];
    const effectiveThinkingOpts = Array.isArray(control?.thinkingOptions) && control.thinkingOptions.length > 0
      ? control.thinkingOptions
      : thinkingOptions;
    const detectedSet = React.useMemo(
      () => new Set((control?.detectedModels || []).map((m) => String(m).toLowerCase())),
      [control?.detectedModels],
    );
    const subtitleByModel = React.useMemo(() => {
      const map = new Map();
      for (const item of control?.modelDetails || []) {
        if (item?.label && item?.subtitle) {
          map.set(String(item.label).toLowerCase(), String(item.subtitle));
        }
      }
      return map;
    }, [control?.modelDetails]);

    const activeThinkingLabel = resolveEffortLabel(activeThinking, effectiveThinkingOpts, zh)
      || (zh ? '默认' : 'Default');
    const liveBadge = formatLivePageBadge(control, zh);

    if (!siteId) return null;

    const commitCustom = () => {
      const trimmed = customDraft.trim();
      if (!trimmed) return;
      setCustomDraft('');
      void updateControl?.({ subModel: trimmed });
    };

    const noteColor = noteTone === 'ok'
      ? 'text-emerald-600 dark:text-emerald-400'
      : (noteTone === 'warn' ? 'text-amber-600 dark:text-amber-400' : 'text-text-muted');

    return jsxs('div', {
      'data-shine-web-llm-controls': 'true',
      children: [
        jsxs('details', {
          open: true,
          'data-shine-model-option-section': 'web-submodel',
          children: [
            ModelMenuSummary
              ? jsx(ModelMenuSummary, {
                  label: zh ? '网页子模型' : 'Web model',
                  value: activeSubModel || (control?.currentModel ? `${control.currentModel}` : (zh ? '跟随网页' : 'Page default')),
                })
              : null,
            jsxs('div', {
              className: 'px-2 pb-2 space-y-1.5',
              children: [
                jsxs('div', {
                  className: 'flex items-center justify-between gap-2',
                  children: [
                    jsx('span', {
                      className: 'text-tiny text-text-muted truncate',
                      children: liveBadge || (zh ? '选择后立即同步当前网页' : 'Syncs directly to live page'),
                    }),
                    jsx('button', {
                      type: 'button',
                      disabled: inspecting,
                      onClick: (e) => {
                        e.stopPropagation();
                        void inspectLive?.();
                      },
                      className: 'shine-popover-inline-action flex-shrink-0 disabled:opacity-50',
                      children: inspecting
                        ? (zh ? '读取中…' : 'Reading…')
                        : (control?.detectedAt ? (zh ? '重新读取' : 'Refresh') : (zh ? '从网页读取' : 'Read from page')),
                    }),
                  ],
                }),
                jsxs('div', {
                  className: 'flex flex-wrap gap-1.5',
                  children: [
                    jsx('button', {
                      type: 'button',
                      disabled: saving,
                      onClick: () => void updateControl?.({ subModel: '' }),
                      className: `shine-popover-chip ${activeSubModel === '' ? 'is-active' : ''}`,
                      children: zh ? '默认（跟随网页）' : 'Default (page)',
                    }),
                    ...availableModels.map((modelName) => {
                      const low = modelName.toLowerCase();
                      const active = activeSubModel.toLowerCase() === low;
                      const fromPage = detectedSet.has(low);
                      const subtitle = subtitleByModel.get(low) || '';
                      const title = subtitle
                        ? `${modelName} — ${subtitle}`
                        : (fromPage ? (zh ? '来自当前登录网页' : 'Detected from live page') : undefined);
                      return jsxs(
                        'button',
                        {
                          type: 'button',
                          disabled: saving,
                          onClick: () => void updateControl?.({ subModel: modelName }),
                          title,
                          className: `shine-popover-chip ${active ? 'is-active' : ''}`,
                          children: [
                            jsx('span', { className: 'truncate max-w-[140px]', children: modelName }),
                            fromPage && jsx('span', {
                              className: 'inline-block w-1.5 h-1.5 rounded-full bg-emerald-500/80 flex-shrink-0',
                              'aria-hidden': true,
                            }),
                          ],
                        },
                        modelName,
                      );
                    }),
                  ],
                }),
                jsxs('div', {
                  className: 'flex items-center gap-1.5 pt-1',
                  children: [
                    jsx('input', {
                      type: 'text',
                      value: customDraft,
                      onChange: (e) => setCustomDraft(e.target.value),
                      onKeyDown: (e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          commitCustom();
                        }
                      },
                      placeholder: zh ? '自定义网页模型名，回车应用…' : 'Custom model name, Enter…',
                      className: 'shine-popover-input flex-1 min-w-0',
                    }),
                    customDraft.trim() && jsx('button', {
                      type: 'button',
                      onClick: commitCustom,
                      className: 'shine-popover-chip is-active flex-shrink-0',
                      children: zh ? '应用' : 'Apply',
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
        jsxs('details', {
          open: true,
          'data-shine-model-option-section': 'web-thinking',
          children: [
            ModelMenuSummary
              ? jsx(ModelMenuSummary, {
                  label: zh ? '思考强度' : 'Thinking effort',
                  value: activeThinkingLabel,
                })
              : null,
            jsxs('div', {
              className: 'px-2 pb-2 space-y-1.5',
              children: [
                jsx('div', {
                  className: 'flex flex-wrap gap-1.5',
                  children: effectiveThinkingOpts.map((opt) => {
                    const active = activeThinking === opt.value;
                    return jsx(
                      'button',
                      {
                        type: 'button',
                        disabled: saving,
                        title: opt.descZh || undefined,
                        onClick: () => void updateControl?.({ thinkingEffort: opt.value }),
                        className: `shine-popover-chip ${active ? 'is-active' : ''}`,
                        children: zh ? opt.labelZh : opt.labelEn,
                      },
                      opt.value || 'default',
                    );
                  }),
                }),
                (control?.hintZh || control?.hintEn) && jsx('div', {
                  className: 'text-tiny text-text-muted leading-snug',
                  children: zh ? control.hintZh : control.hintEn,
                }),
                inspectNote && jsx('div', {
                  className: `text-tiny leading-snug ${noteColor}`,
                  children: inspectNote,
                }),
              ],
            }),
          ],
        }),
      ],
    });
  }

  function WebLlmSettingsDefaultsCard() {
    const zh = isZh();
    const [sites, setSites] = React.useState([]);
    const [inspectingId, setInspectingId] = React.useState('');
    const [statusBySite, setStatusBySite] = React.useState({});
    const [customDrafts, setCustomDrafts] = React.useState({});

    const loadAll = React.useCallback(async () => {
      const api = window.shineAI?.webLlm?.getControls;
      if (typeof api !== 'function') return;
      try {
        const res = await api({});
        if (res?.ok) {
          setSites(Array.isArray(res.sites) ? res.sites : []);
        }
      } catch {}
    }, []);

    React.useEffect(() => {
      void loadAll();
      const unsub = window.shineAI?.webLlm?.onControlsChanged?.(() => {
        void loadAll();
      });
      return typeof unsub === 'function' ? unsub : undefined;
    }, [loadAll]);

    const saveForSite = async (siteId, patch) => {
      const api = window.shineAI?.webLlm?.setControls;
      if (typeof api !== 'function') return;
      setSites((prev) => prev.map((item) => (item.siteId === siteId ? { ...item, ...patch } : item)));
      try {
        const res = await api({ siteId, ...patch });
        if (res?.ok && Array.isArray(res.sites)) setSites(res.sites);
        if (res?.liveSync?.synced) {
          const verified = [res.liveSync.currentModel || res.liveSync.appliedModel, res.liveSync.currentThinkingLevel || res.liveSync.appliedThinkingLevel].filter(Boolean).join(' · ');
          setStatusBySite((prev) => ({
            ...prev,
            [siteId]: verified ? (zh ? `✓ 网页已同步：${verified}` : `✓ Synced: ${verified}`) : (zh ? '✓ 已同步到网页' : '✓ Synced'),
          }));
        }
      } catch (err) {
        setStatusBySite((prev) => ({ ...prev, [siteId]: err?.message || (zh ? '保存失败' : 'Save failed') }));
      }
    };

    const inspectForSite = async (siteId) => {
      const api = window.shineAI?.webLlm?.inspectControls;
      if (typeof api !== 'function' || inspectingId) return;
      setInspectingId(siteId);
      setStatusBySite((prev) => ({ ...prev, [siteId]: zh ? '正在从网页读取…' : 'Inspecting page…' }));
      try {
        const res = await api({ siteId });
        if (res?.ok) {
          if (Array.isArray(res.sites)) setSites(res.sites);
          const mCount = Array.isArray(res.inspected?.models) ? res.inspected.models.length : 0;
          const tCount = Array.isArray(res.inspected?.thinkingLevels) ? res.inspected.thinkingLevels.length : 0;
          const curStr = [res.inspected?.currentModel, res.inspected?.currentThinkingLevel].filter(Boolean).join(' · ');
          setStatusBySite((prev) => ({
            ...prev,
            [siteId]: (mCount > 0 || tCount > 0)
              ? (zh ? `✓ 已读取 ${mCount} 个模型${tCount ? ` + ${tCount} 档思考` : ''}${curStr ? `（当前 ${curStr}）` : ''}` : `✓ Detected ${mCount} models${tCount ? ` + ${tCount} levels` : ''}`)
              : (res.inspected?.hasThinkingToggle
                  ? (zh ? '✓ 已检测到深度思考开关' : '✓ Detected thinking toggle')
                  : (zh ? '未检测到模型下拉（可手动输入模型名）' : 'No model menu detected')),
          }));
        } else {
          setStatusBySite((prev) => ({ ...prev, [siteId]: res?.error || (zh ? '读取失败' : 'Failed') }));
        }
      } catch (err) {
        setStatusBySite((prev) => ({ ...prev, [siteId]: err?.message || (zh ? '读取失败' : 'Failed') }));
      } finally {
        setInspectingId('');
      }
    };

    if (!sites.length) return null;

    return jsxs('section', {
      'data-testid': 'web-llm-controls-settings',
      className: 'mt-6 rounded-xl border border-border bg-bg-secondary/50 p-4 space-y-3',
      children: [
        jsxs('div', {
          className: 'space-y-0.5',
          children: [
            jsx('h3', {
              className: 'text-sm font-semibold text-text-primary',
              children: zh ? '默认网页子模型与思考强度' : 'Default Web Models & Thinking Effort',
            }),
            jsx('p', {
              className: 'text-xs text-text-muted',
              children: zh
                ? '在输入栏切换时会自动同步到这里并立即作用于当前网页；留空（默认）则沿用网页当前选中状态。'
                : 'Changes sync between the composer and live page automatically. Leave on Default to follow the page.',
            }),
          ],
        }),
        jsx('div', {
          className: 'divide-y divide-border/60',
          children: sites.map((site) => {
            const draftVal = customDrafts[site.siteId] ?? '';
            const models = Array.isArray(site.availableModels) ? site.availableModels : [];
            const siteThinkingOpts = Array.isArray(site.thinkingOptions) && site.thinkingOptions.length > 0
              ? site.thinkingOptions
              : DEFAULT_VISIBLE_THINKING_OPTIONS;
            const liveBadge = formatLivePageBadge(site, zh);
            const note = statusBySite[site.siteId] || '';
            return jsxs(
              'div',
              {
                className: 'py-3 first:pt-1 last:pb-0 space-y-2',
                children: [
                  jsxs('div', {
                    className: 'flex items-center justify-between gap-2',
                    children: [
                      jsxs('div', {
                        className: 'min-w-0',
                        children: [
                          jsx('div', {
                            className: 'text-xs font-medium text-text-primary',
                            children: `${site.siteName} (${site.siteId})${liveBadge ? ` · ${liveBadge}` : ''}`,
                          }),
                          jsx('div', {
                            className: 'text-tiny text-text-muted',
                            children: zh ? site.hintZh : site.hintEn,
                          }),
                        ],
                      }),
                      jsx('button', {
                        type: 'button',
                        disabled: Boolean(inspectingId),
                        onClick: () => void inspectForSite(site.siteId),
                        className: 'px-2.5 py-1 rounded-md border border-border text-xs text-text-secondary hover:text-text-primary hover:bg-bg-hover disabled:opacity-50 transition-colors flex-shrink-0',
                        children: inspectingId === site.siteId
                          ? (zh ? '读取中…' : 'Reading…')
                          : (zh ? '从网页读取模型' : 'Read from page'),
                      }),
                    ],
                  }),
                  jsxs('div', {
                    className: 'flex flex-wrap items-center gap-2',
                    children: [
                      jsx('span', {
                        className: 'text-tiny text-text-muted w-14 flex-shrink-0',
                        children: zh ? '网页模型' : 'Model',
                      }),
                      jsxs('select', {
                        value: models.includes(site.defaultSubModel) ? site.defaultSubModel : (site.defaultSubModel ? '__custom__' : ''),
                        onChange: (e) => {
                          if (e.target.value !== '__custom__') {
                            void saveForSite(site.siteId, { subModel: e.target.value });
                          }
                        },
                        className: 'px-2 py-1 text-xs rounded-md bg-bg-primary border border-border text-text-primary focus:outline-none focus:border-accent-blue/50',
                        children: [
                          jsx('option', { value: '', children: zh ? '默认（跟随网页）' : 'Default (page)' }),
                          ...models.map((m) => jsx('option', { value: m, children: m }, m)),
                          site.defaultSubModel && !models.includes(site.defaultSubModel)
                            ? jsx('option', { value: '__custom__', children: site.defaultSubModel })
                            : null,
                        ],
                      }),
                      jsx('input', {
                        type: 'text',
                        value: draftVal,
                        onChange: (e) => setCustomDrafts((prev) => ({ ...prev, [site.siteId]: e.target.value })),
                        onKeyDown: (e) => {
                          if (e.key === 'Enter' && draftVal.trim()) {
                            e.preventDefault();
                            const val = draftVal.trim();
                            setCustomDrafts((prev) => ({ ...prev, [site.siteId]: '' }));
                            void saveForSite(site.siteId, { subModel: val });
                          }
                        },
                        placeholder: zh ? '或输入自定义模型名回车' : 'Or type custom model + Enter',
                        className: 'w-44 px-2 py-1 text-xs rounded-md bg-bg-primary border border-border text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue/50',
                      }),
                    ],
                  }),
                  jsxs('div', {
                    className: 'flex flex-wrap items-center gap-2',
                    children: [
                      jsx('span', {
                        className: 'text-tiny text-text-muted w-14 flex-shrink-0',
                        children: zh ? '思考强度' : 'Thinking',
                      }),
                      jsx('div', {
                        className: 'flex flex-wrap gap-1',
                        children: siteThinkingOpts.map((opt) => {
                          const active = (site.defaultThinkingEffort || '') === opt.value;
                          return jsx(
                            'button',
                            {
                              type: 'button',
                              onClick: () => void saveForSite(site.siteId, { thinkingEffort: opt.value }),
                              className: `px-2 py-0.5 rounded-md text-xs font-medium transition-colors ${
                                active
                                  ? 'bg-accent-blue/15 text-accent-blue'
                                  : 'text-text-muted hover:bg-bg-hover hover:text-text-secondary'
                              }`,
                              children: zh ? opt.labelZh : opt.labelEn,
                            },
                            opt.value || 'default',
                          );
                        }),
                      }),
                    ],
                  }),
                  note && jsx('div', {
                    className: 'text-tiny text-emerald-600 dark:text-emerald-400',
                    children: note,
                  }),
                ],
              },
              site.siteId,
            );
          }),
        }),
      ],
    });
  }

  return {
    useWebLlmSiteControl,
    formatWebLlmButtonLabel,
    WebLlmComposerSections,
    WebLlmSettingsDefaultsCard,
  };
}
