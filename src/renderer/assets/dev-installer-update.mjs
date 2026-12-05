export function renderInstallerUpdateCard(React) {
  return React.createElement(InstallerUpdateCard, { React });
}
function InstallerUpdateCard({ React }) {
  const h = React.createElement;
  const [state, setState] = React.useState(null);
  const [pending, setPending] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    const api = window.shineAI?.installerUpdate;
    if (!api) return;
    api.getState().then(value => { if (active) setState(value); }).catch(error => { if (active) setState({ status: 'error', message: error.message }); });
    const off = api.onChanged(value => { if (active) setState(value); });
    return () => { active = false; off(); };
  }, []);
  const invoke = async action => {
    if (pending) return;
    setPending(true);
    try {
      const result = await window.shineAI.installerUpdate[action]();
      if (result.state) setState(result.state);
      else if (!result.success) setState(value => ({ ...value, status: 'error', message: result.error || '更新失败，请重试。' }));
    } catch (error) { setState(value => ({ ...value, status: 'error', message: error.message || '更新失败，请重试。' })); }
    finally { setPending(false); }
  };
  const busy = pending || ['checking', 'downloading', 'verifying', 'installing'].includes(state?.status);
  const button = (label, action, disabled = false) => h('button', {
    type: 'button', disabled: busy || disabled, onClick: () => invoke(action),
    className: 'px-3 py-1.5 rounded-lg text-xs border border-border bg-bg-tertiary text-text-primary disabled:opacity-50',
    'data-update-action': action
  }, label);
  const size = bytes => `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return h('section', { 'data-installer-update': true, className: 'rounded-xl border border-border bg-bg-secondary p-4 space-y-3' },
    h('div', { className: 'flex items-center justify-between gap-3' },
      h('h3', { className: 'text-sm font-medium text-text-primary' }, '软件更新'),
      h('span', { className: 'text-xs text-text-muted' }, state?.currentVersion ? `当前版本 ${state.currentVersion}` : '正在读取版本…')),
    h('p', { className: 'text-xs text-text-muted' }, state?.source || 'GitHub · liaaa00/ShineAI'),
    h('p', { role: 'status', 'aria-live': 'polite', className: 'text-sm text-text-primary', style: { overflowWrap: 'anywhere' } }, state?.message || '正在读取更新状态…'),
    state?.latestVersion && h('p', { className: 'text-xs text-text-muted' }, `新版 ${state.latestVersion} · 完整安装包 ${size(state.size || 0)}`),
    state?.status === 'downloading' && h('div', null,
      h('progress', { max: 100, value: state.percent || 0, style: { width: '100%' }, 'aria-label': '安装包下载进度' }),
      h('p', { className: 'text-xs text-text-muted' }, `${(state.percent || 0).toFixed(1)}% · ${size(state.transferred || 0)} / ${size(state.size || 0)}`)),
    state?.releaseNotes && h('details', null, h('summary', { className: 'text-xs cursor-pointer text-text-secondary' }, '更新说明'),
      h('div', { className: 'text-xs text-text-secondary mt-2', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 200, overflowY: 'auto' } }, state.releaseNotes)),
    h('div', { className: 'flex flex-wrap gap-2' },
      button(state?.status === 'checking' ? '正在检查…' : '检查更新', 'check', !state),
      state?.latestVersion && !['downloaded', 'installing'].includes(state.status) && button(state.status === 'downloading' ? '正在下载…' : '下载更新', 'download'),
      (state?.status === 'downloaded' || state?.status === 'error' && state?.installReady) && button('退出并安装', 'install', !state.canInstall)),
    h('p', { className: 'text-xs text-text-muted' }, state?.canInstall
      ? '下载不会中断当前任务。点击退出并安装后，将更新原安装位置，完成后重新打开；会话与配置保留。'
      : '开发版可检查和下载，安装操作仅在 Windows x64 安装版启用。'),
    state?.checkedAt && h('p', { className: 'text-xs text-text-muted' }, `上次检查：${new Date(state.checkedAt).toLocaleString()}`)
  );
}
