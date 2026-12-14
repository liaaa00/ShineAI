// Local CLI availability for CLI-backed providers. Reported state comes from
// the main process probe; this module never guesses that a CLI exists and never
// claims a version it did not read from the program itself.
const ADAPTER_LABELS = {
  'claude-sdk': 'Claude Code', 'codex-appserver': 'Codex', 'copilot-sdk': 'GitHub Copilot',
  'cursor-acp': 'Cursor', 'kimi-acp': 'Kimi', 'grok-acp': 'Grok', 'mimo-acp': 'MiMo',
  'opencode-sdk': 'OpenCode', 'deveco-code': 'DevEco', 'iflow-acp': 'iFlow',
  'gemini-headless': 'Gemini', 'gemini-core': 'Gemini',
};
const STATE_COPY = {
  available: { zh: '可用', en: 'Available', tone: 'ok' },
  missing: { zh: '未安装', en: 'Not installed', tone: 'muted' },
  invalid: { zh: '路径无效', en: 'Invalid path', tone: 'bad' },
  error: { zh: '检测失败', en: 'Check failed', tone: 'warn' },
  timeout: { zh: '检测超时', en: 'Check timed out', tone: 'warn' },
  checking: { zh: '检测中', en: 'Checking', tone: 'muted' },
};
const INSTALL_HINTS = {
  'claude-sdk': 'npm install -g @anthropic-ai/claude-code',
  'codex-appserver': 'npm install -g @openai/codex',
  'copilot-sdk': 'npm install -g @github/copilot',
};

export function localCliStateCopy(state, zh) {
  const entry = STATE_COPY[state] || { zh: '未检测', en: 'Not checked', tone: 'muted' };
  return zh ? entry.zh : entry.en;
}

export function localCliTone(state) {
  return (STATE_COPY[state] || { tone: 'muted' }).tone;
}

export function localCliAdapterLabel(adapterType) {
  return ADAPTER_LABELS[adapterType] || adapterType || '';
}

// A blocking state is one the user must act on before a session can run. A
// timeout or a probe error is retryable and must not be presented as "missing".
export function isLocalCliBlocking(state) {
  return state === 'missing' || state === 'invalid';
}

export function createLocalCliStatusUI({ reactExports, jsxRuntimeExports, language }) {
  const { jsx, jsxs } = jsxRuntimeExports;
  const zh = () => String(language?.() || 'zh').startsWith('zh');
  const T = (cn, en) => (zh() ? cn : en);

  function useLocalCli(providers) {
    const [statuses, setStatuses] = reactExports.useState({});
    const [checking, setChecking] = reactExports.useState(false);
    const providerIds = reactExports.useMemo(
      () => (providers || []).map(item => item?.id).filter(Boolean),
      [providers]
    );
    const signature = providerIds.join(',');
    const run = reactExports.useCallback(async force => {
      const api = window.shineAI?.provider?.getLocalCliStatus;
      if (typeof api !== 'function') return;
      setChecking(true);
      try {
        const result = await api({ force });
        const next = {};
        for (const item of Array.isArray(result) ? result : []) if (item?.providerId) next[item.providerId] = item;
        setStatuses(next);
      } catch {
        // Keep the previous snapshot: a failed recheck must not invent a state.
      } finally {
        setChecking(false);
      }
    }, []);
    reactExports.useEffect(() => {
      if (!signature) return;
      const timer = setTimeout(() => void run(false), 250);
      return () => clearTimeout(timer);
    }, [signature, run]);
    return { statuses, checking, recheck: () => run(true) };
  }

  function Row({ provider, status, onPick }) {
    const state = status?.state || 'checking';
    const isEnabled = provider.enabled !== false;
    const tone = (!isEnabled && (state === 'missing' || state === 'error')) ? 'muted' : localCliTone(state);
    const toneClass = tone === 'ok' ? 'text-accent-green' : tone === 'bad' ? 'text-accent-red' : tone === 'warn' ? 'text-accent-yellow' : 'text-text-muted';
    const isBundled = status?.source === 'bundled';
    const detail = state === 'available'
      ? [
          isBundled ? T('内置引擎', 'Bundled') : null,
          status.resolvedPath,
          status.version ? 'v' + status.version : T('版本未确认', 'version unverified'),
        ].filter(Boolean).join(' · ')
      : state === 'invalid' ? (status?.resolvedPath || '')
      : state === 'error'
        ? [status?.resolvedPath, status?.reason].filter(Boolean).join(' · ')
      : state === 'timeout'
        ? [status?.resolvedPath, status?.reason || T('探测超时，请重试', 'Probe timed out, retry')].filter(Boolean).join(' · ')
      : INSTALL_HINTS[provider.adapterType]
        ? T('安装：', 'Install: ') + INSTALL_HINTS[provider.adapterType]
        : '';
    return jsxs('div', {
      'data-testid': 'local-cli-row',
      'data-cli-state': state,
      className: 'flex items-start justify-between gap-3 py-2 border-t border-border-faint first:border-t-0',
      children: [
        jsxs('div', { className: 'min-w-0 space-y-0.5', children: [
          jsxs('div', { className: 'flex items-center gap-2 text-caption', children: [
            jsx('span', { className: 'font-medium text-text-primary truncate', children: provider.name || provider.id }),
            jsx('span', { className: 'text-tiny text-text-muted', children: localCliAdapterLabel(provider.adapterType) }),
            isBundled && jsx('span', { className: 'rounded bg-bg-tertiary px-1.5 py-0.5 text-[11px] text-text-secondary', children: T('内置', 'Bundled') }),
            jsx('span', { 'data-testid': 'local-cli-state', className: `text-tiny font-medium ${toneClass}`, children: localCliStateCopy(state, zh()) }),
          ] }),
          detail && jsx('p', { className: 'text-tiny leading-relaxed break-all text-text-muted', children: detail })
        ] }),
        jsx('button', {
          type: 'button',
          className: 'flex-shrink-0 rounded border border-border bg-bg-secondary px-2 py-1 text-tiny text-text-muted hover:text-text-primary hover:border-accent-blue/50 btn-transition',
          onClick: () => onPick(provider),
          children: T('选择可执行文件', 'Choose executable'),
        }),
      ],
    });
  }

  return function LocalCliStatusSection({ providers }) {
    const candidates = reactExports.useMemo(
      () => (providers || []).filter(item => item?.adapterType && ADAPTER_LABELS[item.adapterType]),
      [providers]
    );
    const { statuses, checking, recheck } = useLocalCli(candidates);
    const [busyId, setBusyId] = reactExports.useState(null);
    const [error, setError] = reactExports.useState('');
    // Collapsed by default so the AI models list stays clean and accessible;
    // the header summary still surfaces probed availability counts.
    const [expanded, setExpanded] = reactExports.useState(false);
    if (!candidates.length) return null;

    const pick = async provider => {
      const api = window.shineAI?.provider?.selectLocalCliExecutable;
      if (typeof api !== 'function') { setError(T('当前版本不支持选择可执行文件', 'Choosing an executable is unavailable')); return; }
      setBusyId(provider.id); setError('');
      try {
        const result = await api(provider.id);
        if (result?.canceled) return;
        if (!result?.success) throw Error(result?.error || T('选择失败', 'Selection failed'));
        await recheck();
      } catch (e) { setError(e?.message || T('选择失败', 'Selection failed')); }
      finally { setBusyId(null); }
    };

    const available = candidates.filter(item => statuses[item.id]?.state === 'available');
    // Only an enabled provider can block a new session, so disabled rows are
    // reported in the list but never counted as a failure.
    const blocking = candidates.filter(item => item.enabled !== false && isLocalCliBlocking(statuses[item.id]?.state));
    const checked = candidates.filter(item => statuses[item.id]?.state && statuses[item.id].state !== 'checking').length;
    const isOptionalMissing = item => {
      const s = statuses[item.id];
      const hasManual = Boolean(String(item.executablePath || '').trim() || s?.source === 'manual');
      return item.enabled === false && !hasManual && s?.source !== 'bundled' && s?.state === 'missing';
    };
    const primaryCandidates = candidates.filter(item => !isOptionalMissing(item));
    const optionalMissingCandidates = candidates.filter(isOptionalMissing);
    const summary = checked === 0 ? T('检测中…', 'Checking…')
      : optionalMissingCandidates.length > 0
        ? T(`${available.length} 个可用 · ${optionalMissingCandidates.length} 个可选未安装`, `${available.length} available · ${optionalMissingCandidates.length} optional not installed`)
        : T(`${available.length} 个可用 · ${candidates.length - available.length} 个不可用`, `${available.length} available · ${candidates.length - available.length} unavailable`);

    return jsxs('section', {
      'data-testid': 'local-cli-status',
      'data-expanded': expanded ? 'true' : 'false',
      className: 'space-y-2 rounded-2xl border border-border bg-bg-secondary/50 p-4',
      children: [
        jsxs('div', { className: 'flex items-start justify-between gap-3', children: [
          jsxs('div', { className: 'min-w-0 space-y-0.5', children: [
            jsxs('div', { className: 'flex items-center gap-2', children: [
              jsx('h3', { className: 'text-sm font-medium text-text-primary', children: T('本机 CLI', 'Local CLI') }),
              jsx('span', { 'data-testid': 'local-cli-summary', className: 'text-tiny text-text-muted', children: summary }),
              blocking.length > 0 && jsx('span', { className: 'text-tiny font-medium text-accent-yellow', children: T(`${blocking.length} 个已启用但不可用`, `${blocking.length} enabled but unavailable`) }),
            ] }),
            jsx('p', { className: 'text-tiny leading-relaxed text-text-muted', children: T(
              '内置引擎优先检测应用自带的可执行文件，其余可选引擎按需在 PATH 上探测；未安装可选 CLI 不会影响使用。',
              'Built-in engines prefer bundled executables and optional CLIs probe PATH; missing optional CLIs do not affect usage.'
            ) }),
          ] }),
          jsxs('div', { className: 'flex flex-shrink-0 items-center gap-1.5', children: [
            jsx('button', {
              type: 'button',
              disabled: checking,
              className: 'rounded border border-border bg-bg-tertiary px-2 py-1 text-tiny text-text-muted hover:text-text-primary btn-transition disabled:opacity-50',
              onClick: () => void recheck(),
              children: checking ? T('检测中…', 'Checking…') : T('重新检测', 'Recheck'),
            }),
            jsx('button', {
              type: 'button',
              'aria-expanded': expanded,
              className: 'rounded border border-border bg-bg-tertiary px-2 py-1 text-tiny text-text-muted hover:text-text-primary btn-transition',
              onClick: () => setExpanded(value => !value),
              children: expanded ? T('收起', 'Collapse') : T('展开', 'Expand'),
            }),
          ] }),
        ] }),
        error && jsx('p', { role: 'alert', className: 'text-tiny text-accent-red', children: error }),
        expanded && jsxs('div', { className: 'max-h-72 overflow-y-auto pt-1 pr-1', children: [
          primaryCandidates.map(provider => jsx(Row, {
            provider,
            status: busyId === provider.id ? { ...statuses[provider.id], state: 'checking' } : statuses[provider.id],
            onPick: item => void pick(item),
          }, provider.id)),
          optionalMissingCandidates.length > 0 && jsxs('details', {
            'data-testid': 'local-cli-optional-missing',
            className: 'mt-1 border-t border-border-faint pt-1',
            children: [
              jsx('summary', {
                className: 'cursor-pointer select-none py-1 text-tiny text-text-muted hover:text-text-primary',
                children: T(`未安装的可选 CLI（${optionalMissingCandidates.length}）`, `Optional uninstalled CLIs (${optionalMissingCandidates.length})`),
              }),
              optionalMissingCandidates.map(provider => jsx(Row, {
                provider,
                status: busyId === provider.id ? { ...statuses[provider.id], state: 'checking' } : statuses[provider.id],
                onPick: item => void pick(item),
              }, provider.id)),
            ],
          }),
        ] }),
      ],
    });
  };
}
