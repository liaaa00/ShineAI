// Project run buttons. Every state shown here comes from an observable source:
// the configured command, the terminal tab it spawned, and that tab's real exit
// code. Nothing is reported as "passed" because a command was merely started.
const MAX_NAME = 60;

export function projectRunKey(dir) {
  return String(dir || '')
    .trim()
    .replace(/[\\/]\.shineai-worktrees(?:[\\/].*)?$/i, '')
    .replace(/[\\/]\.spectrai-worktrees(?:[\\/].*)?$/i, '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
}

// The official scanner prefers scripts whose names look like a dev/start/build
// entry point. That ordering is a display hint only, never a filter.
const PREFERRED = /(^|[\s·])(dev|start|serve|run|build)\b|·/i;
export function isPreferredCandidate(candidate) {
  return PREFERRED.test(candidate?.name || '');
}

export function sortScanCandidates(candidates) {
  const list = Array.isArray(candidates) ? [...candidates] : [];
  return list.sort((a, b) => Number(isPreferredCandidate(b)) - Number(isPreferredCandidate(a)));
}

// Run state is derived, not stored: a tab with no exit code is still running.
export function runStateOf(tabs, ptyId, stopped = {}) {
  const tab = ptyId ? (tabs || []).find(item => item.id === ptyId) : null;
  if (!tab) return 'idle';
  if (tab.exitCode === undefined || tab.exitCode === null) return 'running';
  if (stopped[tab.id]) return 'stopped';
  return tab.exitCode === 0 ? 'ok' : 'failed';
}

export function stripAnsi(value) {
  return String(value || '')
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g, '')
    .replace(/\r\n/g, '\n');
}

export function tailPlainText(chunks, maxLines = 60) {
  const text = stripAnsi((chunks || []).join(''))
    .split('\n')
    .map(line => line.slice(line.lastIndexOf('\r') + 1).trimEnd());
  while (text.length && !text[text.length - 1]) text.pop();
  const tail = text.slice(-maxLines);
  while (tail.length && !tail[0]) tail.shift();
  return tail.join('\n');
}

// Shell argument construction lives in the main process
// (extensions/project-run.cjs) because it depends on the resolved shell path
// reported by the terminal bridge. Keeping a copy here would silently drift.

export function clipName(value) {
  return String(value || '').trim().slice(0, MAX_NAME);
}

export function createProjectRunUI({ React, ReactDOM, jsxRuntimeExports, useSettingsStore, useUIStore, useShellTerminalStore, openDockPanel, language }) {
  // jsx/jsxs must be closed over from the caller's runtime; the panel builds both
  // single-child and multi-child trees.
  const jsx = jsxRuntimeExports?.jsx;
  const jsxs = jsxRuntimeExports?.jsxs;
  const { useState, useEffect, useRef, useCallback, useMemo } = React;
  const zh = () => String(language?.() || 'zh').startsWith('zh');
  const T = (cn, en) => (zh() ? cn : en);
  const bridge = () => window.projectRunBridge || window.development?.projectRun;

  const STATE_COPY = {
    idle: { zh: '未运行', en: 'Not run', dot: 'bg-text-muted', tone: 'text-text-muted' },
    running: { zh: '运行中', en: 'Running', dot: 'bg-accent-green animate-pulse', tone: 'text-accent-green' },
    ok: { zh: '上次跑完了（退出码 0）', en: 'Last run finished (exit 0)', dot: 'bg-text-muted', tone: 'text-text-muted' },
    failed: { zh: '上次失败', en: 'Last run failed', dot: 'bg-accent-red', tone: 'text-accent-red' },
    stopped: { zh: '已停止', en: 'Stopped', dot: 'bg-text-muted', tone: 'text-text-muted' },
  };
  const stateCopy = state => (STATE_COPY[state] || STATE_COPY.idle);

  // Shared across every project frame: one probe per project directory, so a
  // canvas with many frames does not re-scan the same folder repeatedly.
  const cache = new Map();

  function useProjectRunConfigs(dir) {
    const [configs, setConfigs] = useState(() => (dir ? cache.get(projectRunKey(dir)) || [] : []));
    const key = dir ? projectRunKey(dir) : '';
    const reload = useCallback(async () => {
      if (!dir || !bridge()?.list) { setConfigs([]); return; }
      try {
        const result = await bridge().list(dir);
        const list = result?.success ? result.configs || [] : [];
        if (key) cache.set(key, list);
        setConfigs(list);
      } catch { setConfigs([]); }
    }, [dir, key]);
    useEffect(() => { void reload(); }, [reload]);
    return { configs, reload };
  }

  function RunButton({ dir, className = '' }) {
    const enabled = useSettingsStore(s => s.settings.projectRunEnabled === true);
    const { configs, reload } = useProjectRunConfigs(enabled ? dir : null);
    const tabs = useShellTerminalStore(s => s.tabs);
    const [open, setOpen] = useState(false);
    const [stopped, setStopped] = useState({});
    const [runs, setRuns] = useState({});
    const [error, setError] = useState('');
    const [pending, setPending] = useState(false);
    const btnRef = useRef(null);
    const panelRef = useRef(null);

    const states = useMemo(() => new Map(configs.map(config => [config.id, runStateOf(tabs, runs[config.id], stopped)])), [configs, tabs, runs, stopped]);
    const anyRunning = [...states.values()].includes('running');
    const anyFailed = [...states.values()].includes('failed');
    const head = anyRunning ? 'running' : anyFailed ? 'failed' : 'idle';

    useEffect(() => {
      if (!open) return;
      const onDown = event => {
        if (btnRef.current?.contains(event.target) || panelRef.current?.contains(event.target)) return;
        setOpen(false);
      };
      const onKey = event => { if (event.key === 'Escape') { setOpen(false); btnRef.current?.focus(); } };
      window.addEventListener('pointerdown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      return () => { window.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey, true); };
    }, [open]);

    // Positioned from the button's viewport rect: the canvas clips overflow and
    // applies a zoom transform, so a dropdown inside it would be truncated.
    // Declared before the early return so hook order never changes.
    const [position, setPosition] = useState(null);
    useEffect(() => {
      if (!open) { setPosition(null); return; }
      const place = () => {
        const rect = btnRef.current?.getBoundingClientRect();
        if (!rect) return;
        const width = Math.min(420, window.innerWidth - 24);
        const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
        const below = rect.bottom + 6;
        const estimated = Math.min(420, 160 + configs.length * 62);
        const top = below + estimated > window.innerHeight ? Math.max(12, rect.top - estimated - 6) : below;
        setPosition({ left, top, width });
      };
      place();
      window.addEventListener('resize', place);
      return () => window.removeEventListener('resize', place);
    }, [open, configs.length]);
    const panelStyle = () => position || { left: 12, top: 64, visibility: 'hidden' };

    if (!enabled || !dir) return null;

    const run = async config => {
      setError('');
      openDockPanel?.();
      const existing = runs[config.id] ? tabs.find(tab => tab.id === runs[config.id]) : null;
      const store = useShellTerminalStore.getState();
      if (existing && existing.exitCode === undefined) { store.activateTab(existing.id); return; }
      if (existing) await store.closeTab(existing.id);
      // The command is handed to the shell as an argument, so it runs directly
      // and the tab's exit code is the command's real exit code.
      const id = await store.createTab(undefined, dir, { title: config.name, command: config.command });
      if (!id) {
        // Older terminal stores return nothing on success; fall back to the
        // newest tab in that case instead of reporting a false failure.
        const newest = useShellTerminalStore.getState().tabs[useShellTerminalStore.getState().tabs.length - 1];
        if (!newest) { setError(T('终端没打开（可能已到标签上限或创建失败）', 'The terminal did not open (tab limit or creation failed)')); return; }
        setRuns(prev => ({ ...prev, [config.id]: newest.id }));
        return;
      }
      setRuns(prev => ({ ...prev, [config.id]: id }));
    };

    const stop = async config => {
      const id = runs[config.id];
      if (!id) return;
      setStopped(prev => ({ ...prev, [id]: true }));
      await window.shineAI.pty.kill(id).catch(() => undefined);
    };

    const askAiToFix = async config => {
      const id = runs[config.id];
      const output = id ? (await window.shineAI.pty.getOutput(id).catch(() => '')) || '' : '';
      const tab = tabs.find(item => item.id === id);
      const exitCode = tab?.exitCode ?? '?';
      const prompt = T(
        `运行按钮「${config.name}」失败了（退出码 ${exitCode}）。命令：\n\n\`\`\`\n${config.command}\n\`\`\`\n\n输出：\n\n\`\`\`\n${tailPlainText([output]) || '（没有输出）'}\n\`\`\`\n\n请先诊断原因，再修到能跑通。`,
        `The run button "${config.name}" failed (exit ${exitCode}). Command:\n\n\`\`\`\n${config.command}\n\`\`\`\n\nOutput:\n\n\`\`\`\n${tailPlainText([output]) || '(no output)'}\n\`\`\`\n\nDiagnose it first, then fix it so it runs.`
      );
      // Reuse the existing new-session entry: prefill the prompt and the project
      // directory, then let the user review before anything is sent.
      const ui = useUIStore.getState();
      ui.setNewSessionDialogInitialPrompt?.(prompt);
      ui.setNewSessionDialogInitialDir?.(dir);
      ui.setShowNewSessionDialog?.(true);
      setOpen(false);
    };

    const removeConfig = async config => {
      if (!window.confirm(T(`删除运行按钮「${config.name}」？`, `Delete the run button "${config.name}"?`))) return;
      await bridge()?.remove?.({ dir, id: config.id }).catch(() => undefined);
      await reload();
    };

    return jsxs('div', { className: `relative ${className}`, children: [
      jsx('button', {
        ref: btnRef,
        type: 'button',
        'data-testid': 'project-run-button',
        'data-run-state': head,
        className: 'wb-group-btn nodrag flex items-center gap-1',
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        title: T('运行项目', 'Run project'),
        onClick: event => { event.stopPropagation(); setOpen(value => !value); },
        children: [
          jsx('span', { className: `inline-block h-1.5 w-1.5 rounded-full ${stateCopy(head).dot || 'bg-text-muted'}` }),
          jsx('span', { className: 'text-tiny', children: head === 'running' ? T('运行中', 'Running') : '▶' }),
        ],
      }),
      open && ReactDOM.createPortal(jsxs('div', {
        ref: panelRef,
        'data-testid': 'project-run-panel',
        // The canvas clips its overflow and applies a zoom transform, so a plain
        // absolute dropdown gets cut off near the edge. The panel is portalled
        // into the document body and positioned from the button's real rect.
        className: 'fixed z-[9999] w-[420px] max-w-[calc(100vw-24px)] rounded-xl border border-border bg-bg-primary p-3 text-caption shadow-2xl',
        style: panelStyle(),
        onClick: event => event.stopPropagation(),
        children: [
          jsxs('div', { className: 'mb-2 flex items-center justify-between', children: [
            jsx('span', { className: 'font-medium text-text-primary', children: T('项目运行', 'Project run') }),
            jsx('button', { type: 'button', className: 'text-tiny text-text-muted hover:text-text-primary', onClick: () => setOpen(false), children: T('关闭', 'Close') }),
          ] }),
          dir && jsx('p', { className: 'mb-2 break-all text-tiny text-text-muted', title: dir, children: dir }),
          error && jsx('p', { role: 'alert', className: 'mb-2 text-tiny text-accent-red', children: error }),
          configs.length === 0
            ? jsx('p', { className: 'py-2 leading-relaxed text-tiny text-text-muted', children: T(
              '还没有运行按钮。扫描项目里的 package.json、.NET 项目和脚本可以自动添加，也可以让 AI「把刚才的启动方式存成运行按钮」。',
              'No run buttons yet. Scan package.json, .NET projects and scripts to add some, or ask the AI to "save how you just started it as a run button".'
            ) })
            : jsx('ul', { className: 'max-h-[280px] space-y-1 overflow-y-auto', children: configs.map(config => {
              const state = states.get(config.id) || 'idle';
              const copy = stateCopy(state);
              return jsxs('li', { key: config.id, 'data-testid': 'project-run-row', 'data-run-state': state, className: 'flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-bg-hover/60', children: [
                jsx('span', { className: `mt-1 inline-block h-1.5 w-1.5 flex-none rounded-full ${copy.dot || 'bg-text-muted'}` }),
                jsxs('div', { className: 'min-w-0 flex-1', children: [
                  jsx('div', { className: 'truncate font-medium text-text-primary', children: config.name }),
                  jsx('div', { className: 'truncate font-mono text-[11px] text-text-muted', title: config.command, children: config.command }),
                  jsx('div', { className: `text-tiny ${copy.tone}`, children: zh() ? copy.zh : copy.en }),
                ] }),
                jsxs('div', { className: 'flex flex-none items-center gap-1', children: [
                  state === 'running'
                    ? jsx('button', { type: 'button', className: 'rounded px-1.5 py-0.5 text-tiny text-accent-red hover:bg-bg-hover', onClick: () => void stop(config), children: T('停止', 'Stop') })
                    : jsx('button', { type: 'button', className: 'rounded px-1.5 py-0.5 text-tiny text-accent-blue hover:bg-bg-hover', onClick: () => void run(config), children: state === 'idle' ? T('运行', 'Run') : T('再跑', 'Rerun') }),
                  runs[config.id] && jsx('button', { type: 'button', className: 'rounded px-1.5 py-0.5 text-tiny text-text-muted hover:bg-bg-hover', onClick: () => { openDockPanel?.(); useShellTerminalStore.getState().activateTab(runs[config.id]); }, children: T('终端', 'Terminal') }),
                  state === 'failed' && jsx('button', { type: 'button', className: 'rounded px-1.5 py-0.5 text-tiny text-accent-yellow hover:bg-bg-hover', onClick: () => void askAiToFix(config), children: T('交给 AI 修', 'Ask AI to fix') }),
                  jsx('button', { type: 'button', className: 'rounded px-1.5 py-0.5 text-tiny text-text-muted hover:bg-bg-hover', onClick: () => void removeConfig(config), children: T('删除', 'Delete') }),
                ] }),
              ] });
            }) }),
          jsxs('div', { className: 'mt-2 flex items-center gap-2 border-t border-border pt-2', children: [
            jsx('button', {
              type: 'button',
              disabled: pending,
              className: 'rounded border border-border bg-bg-tertiary px-2 py-1 text-tiny text-text-primary hover:bg-bg-hover disabled:opacity-50',
              onClick: async () => {
                setPending(true); setError('');
                try {
                  const result = await bridge()?.scan?.({ dir });
                  if (!result?.success) throw Error(result?.error || T('扫描失败', 'Scan failed'));
                  const candidates = sortScanCandidates(result.candidates);
                  if (!candidates.length) { setError(T('没扫到能直接跑的命令。', 'No runnable command was found.')); return; }
                  for (const candidate of candidates.slice(0, 8)) await bridge()?.save?.({ dir, name: clipName(candidate.name), command: candidate.command });
                  await reload();
                } catch (err) { setError(err?.message || T('扫描失败', 'Scan failed')); }
                finally { setPending(false); }
              },
              children: pending ? T('扫描中…', 'Scanning…') : T('扫描并添加', 'Scan and add'),
            }),
            jsx('span', { className: 'min-w-0 flex-1 text-tiny leading-snug text-text-muted', children: T('也可以在对话里让 AI 存运行按钮', 'You can also ask the AI to save one') }),
          ] }),
        ],
      }), document.body),
    ] });
  }

  return { RunButton, runStateOf, projectRunKey };
}
