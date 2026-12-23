export function renderInstallerUpdateCard(React) {
  return React.createElement(InstallerUpdateCard, { React });
}

export function renderInstallerUpdateTitlebarPill(React, ReactDOM) {
  return React.createElement(InstallerUpdateTitlebarPill, { React, ReactDOM });
}

export function shouldShowTitlebarUpdatePill(state) {
  if (!state || !state.canInstall) return false;
  return Boolean(
    state.status === 'downloaded'
    || state.installReady
    || state.status === 'verifying'
    || state.status === 'installing'
  );
}

function useInstallerUpdateState(React) {
  const [state, setState] = React.useState(null);
  React.useEffect(() => {
    let active = true;
    const api = window.shineAI?.installerUpdate;
    if (!api) return undefined;
    api.getState()
      .then((value) => { if (active) setState(value); })
      .catch((error) => { if (active) setState({ status: 'error', message: error.message }); });
    const off = api.onChanged((value) => { if (active) setState(value); });
    return () => { active = false; off(); };
  }, []);
  return [state, setState];
}

function renderRightArrowSvg(h) {
  return h('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2.2,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    className: 'shine-update-pill-arrow',
    'aria-hidden': true,
  },
    h('path', { d: 'M5 12h14' }),
    h('path', { d: 'm13 6 6 6-6 6' }),
  );
}

function InstallerUpdateTitlebarPill({ React, ReactDOM }) {
  const h = React.createElement;
  const [state, setState] = useInstallerUpdateState(React);
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [installError, setInstallError] = React.useState('');
  const [anchorRect, setAnchorRect] = React.useState(null);
  const btnRef = React.useRef(null);
  const popRef = React.useRef(null);

  const visible = shouldShowTitlebarUpdatePill(state);

  React.useEffect(() => {
    if (!visible && open) setOpen(false);
  }, [visible, open]);

  React.useEffect(() => {
    if (!open) return undefined;
    const updatePosition = () => {
      const rect = btnRef.current?.getBoundingClientRect?.();
      if (rect) setAnchorRect({ bottom: rect.bottom, right: Math.max(12, window.innerWidth - rect.right) });
    };
    updatePosition();
    const onDocDown = (ev) => {
      if (btnRef.current?.contains(ev.target) || popRef.current?.contains(ev.target)) return;
      setOpen(false);
    };
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      document.removeEventListener('mousedown', onDocDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open]);

  if (!visible) return null;

  const installing = pending || state.status === 'verifying' || state.status === 'installing';
  const pillLabel = state.status === 'installing'
    ? '正在重启更新…'
    : state.status === 'verifying'
      ? '正在校验更新…'
      : '重启以更新';

  const handleConfirmInstall = async () => {
    if (installing) return;
    setPending(true);
    setInstallError('');
    try {
      const res = await window.shineAI?.installerUpdate?.install?.();
      if (res?.state) setState(res.state);
      if (!res?.success) {
        setInstallError(res?.error || res?.state?.message || '暂时无法安装更新，请稍后再试。');
      }
    } catch (error) {
      setInstallError(error?.message || '暂时无法安装更新，请稍后再试。');
    } finally {
      setPending(false);
    }
  };

  const versionRange = state.currentVersion && state.latestVersion
    ? `v${state.currentVersion} → v${state.latestVersion}`
    : state.latestVersion
      ? `v${state.latestVersion}`
      : '';
  const errorText = installError || (state.status === 'error' ? state.message : '');

  const popoverNode = open && anchorRect
    ? h('div', {
        ref: popRef,
        role: 'dialog',
        'aria-label': '重启以更新',
        'data-shine-update-popover': 'true',
        className: 'shine-update-popover',
        style: {
          position: 'fixed',
          top: `${Math.round(anchorRect.bottom + 8)}px`,
          right: `${Math.round(anchorRect.right)}px`,
        },
      },
        h('div', { className: 'shine-update-popover-head' },
          h('span', { className: 'shine-update-popover-title' }, '新版本已下载就绪'),
          versionRange && h('span', { className: 'shine-update-popover-ver' }, versionRange),
        ),
        h('p', { className: 'shine-update-popover-desc' }, '安装包已通过完整性校验，重启安装不会丢失当前会话与配置。'),
        state.releaseNotes && h('div', { className: 'shine-update-popover-notes' }, state.releaseNotes),
        errorText && h('div', { role: 'alert', className: 'shine-update-popover-error' }, errorText),
        h('div', { className: 'shine-update-popover-actions' },
          h('button', {
            type: 'button',
            className: 'shine-update-popover-later',
            disabled: installing,
            onClick: () => setOpen(false),
          }, '稍后'),
          h('button', {
            type: 'button',
            'data-shine-update-confirm': 'true',
            className: 'shine-update-popover-cta',
            disabled: installing,
            onClick: () => { void handleConfirmInstall(); },
          }, installing ? '正在准备重启…' : '立即重启并更新'),
        ),
      )
    : null;

  return h(React.Fragment, null,
    h('button', {
      ref: btnRef,
      type: 'button',
      'data-shine-update-pill': 'true',
      'aria-haspopup': 'dialog',
      'aria-expanded': open,
      title: versionRange ? `新版本 ${versionRange} 已就绪，点击重启以更新` : '新版本已就绪，点击重启以更新',
      className: `shine-update-titlebar-pill${installing ? ' is-busy' : ''}`,
      style: { WebkitAppRegion: 'no-drag' },
      onClick: () => {
        setInstallError('');
        setOpen((prev) => !prev);
      },
    },
      h('span', { className: 'shine-update-pill-text' }, pillLabel),
      !installing && renderRightArrowSvg(h),
    ),
    popoverNode && (typeof ReactDOM?.createPortal === 'function' && typeof document !== 'undefined' && document.body
      ? ReactDOM.createPortal(popoverNode, document.body)
      : popoverNode),
  );
}

function InstallerUpdateCard({ React }) {
  const h = React.createElement;
  const [state, setState] = useInstallerUpdateState(React);
  const [pending, setPending] = React.useState(false);

  const invoke = async (action, arg) => {
    if (pending) return;
    setPending(true);
    try {
      const result = arg === undefined
        ? await window.shineAI.installerUpdate[action]()
        : await window.shineAI.installerUpdate[action](arg);
      if (result.state) setState(result.state);
      else if (!result.success) setState((value) => ({ ...value, status: 'error', message: result.error || '更新失败，请重试。' }));
    } catch (error) {
      setState((value) => ({ ...value, status: 'error', message: error.message || '更新失败，请重试。' }));
    } finally {
      setPending(false);
    }
  };

  const busy = pending || ['checking', 'downloading', 'verifying', 'installing'].includes(state?.status);
  const autoEnabled = state?.autoUpdateEnabled !== false;
  const button = (label, action, disabled = false, primary = false) => h('button', {
    type: 'button',
    disabled: busy || disabled,
    onClick: () => invoke(action),
    className: primary
      ? 'px-3 py-1.5 rounded-lg text-xs font-medium bg-accent-blue text-white disabled:opacity-50'
      : 'px-3 py-1.5 rounded-lg text-xs border border-border bg-bg-tertiary text-text-primary disabled:opacity-50',
    'data-update-action': action,
  }, label);

  const size = (bytes) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;

  return h('section', { 'data-installer-update': true, className: 'rounded-xl border border-border bg-bg-secondary p-4 space-y-3' },
    h('div', { className: 'flex items-center justify-between gap-3' },
      h('h3', { className: 'text-sm font-medium text-text-primary' }, '软件更新'),
      h('span', { className: 'text-xs text-text-muted' }, state?.currentVersion ? `当前版本 ${state.currentVersion}` : '正在读取版本…')),
    h('p', { role: 'status', 'aria-live': 'polite', className: 'text-sm text-text-primary', style: { overflowWrap: 'anywhere' } }, state?.message || '正在读取更新状态…'),
    state?.latestVersion && h('p', { className: 'text-xs text-text-muted' }, `新版 ${state.latestVersion} · 完整安装包 ${size(state.size || 0)}`),
    state?.status === 'downloading' && h('div', null,
      h('progress', { max: 100, value: state.percent || 0, style: { width: '100%' }, 'aria-label': '安装包下载进度' }),
      h('p', { className: 'text-xs text-text-muted' }, `${(state.percent || 0).toFixed(1)}% · ${size(state.transferred || 0)} / ${size(state.size || 0)}`)),
    state?.releaseNotes && h('details', null, h('summary', { className: 'text-xs cursor-pointer text-text-secondary' }, '更新说明'),
      h('div', { className: 'text-xs text-text-secondary mt-2', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 200, overflowY: 'auto' } }, state.releaseNotes)),
    h('div', { className: 'flex items-center justify-between gap-3 pt-1 border-t border-border/60' },
      h('div', { className: 'min-w-0' },
        h('div', { className: 'text-xs font-medium text-text-primary' }, '自动检查并后台下载更新'),
        h('div', { className: 'text-xs text-text-muted' }, 'Windows 安装版启动后静默检查并下载新版，校验完成后在顶部栏提示重启更新。')),
      h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': autoEnabled,
        'aria-label': '自动检查并后台下载更新',
        'data-update-auto-toggle': 'true',
        disabled: pending || !state,
        onClick: () => invoke('setAutoUpdate', !autoEnabled),
        className: `shine-update-switch${autoEnabled ? ' is-on' : ''}`,
      }, h('span', { className: 'shine-update-switch-thumb' }))),
    h('div', { className: 'flex flex-wrap gap-2' },
      button(state?.status === 'checking' ? '正在检查…' : '检查更新', 'check', !state),
      state?.latestVersion && !['downloaded', 'installing'].includes(state.status) && button(state.status === 'downloading' ? '正在下载…' : '下载更新', 'download'),
      (state?.status === 'downloaded' || (state?.status === 'error' && state?.installReady)) && button('退出并安装', 'install', !state.canInstall, true)),
    (state?.latestVersion || state?.status === 'downloaded' || state?.installReady) && h('p', { className: 'text-xs text-text-muted' }, state?.canInstall
      ? '下载不会中断当前任务。点击退出并安装或顶部栏「重启以更新」后，将更新原安装位置并重新打开；会话与配置保留。'
      : '开发版可检查和下载，安装操作仅在 Windows x64 安装版启用。'),
    state?.checkedAt && h('p', { className: 'text-xs text-text-muted' }, `上次检查：${new Date(state.checkedAt).toLocaleString()}`),
  );
}
