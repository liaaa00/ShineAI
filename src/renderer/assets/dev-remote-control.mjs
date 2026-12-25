// Dedicated Settings → 远程控制 page for ShineAI Mobile Remote Control.
// Minimalist product-first UI: primary toggle, QR pairing, paired phones, and local preferences.
// Technical relay/LAN/host-ID options are tucked cleanly inside a collapsed "高级连接设置" disclosure.

function useMobileRemoteState(React) {
  const [state, setState] = React.useState(null);
  React.useEffect(() => {
    let active = true;
    const api = window.shineAI?.mobileRemote;
    if (!api) return undefined;
    api.getState().then((next) => { if (active) setState(next); }).catch(() => {});
    const off = typeof api.onChanged === 'function'
      ? api.onChanged((next) => { if (active) setState(next); })
      : null;
    return () => {
      active = false;
      if (typeof off === 'function') off();
    };
  }, []);
  return [state, setState];
}

function cleanDeviceName(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'Android 手机';
  const cleaned = s.replace(/\s+Build\/.*$/i, '').replace(/;\s*wv$/i, '').trim();
  return cleaned || s;
}

function formatPairCode(code) {
  const s = String(code || '').replace(/\s+/g, '');
  return s.length === 6 ? `${s.slice(0, 3)} ${s.slice(3)}` : s;
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return '刚刚活跃';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  return days === 1 ? '昨天' : `${days} 天前`;
}

function MobileRemotePage({ React }) {
  const h = React.createElement;
  const [state, setState] = useMobileRemoteState(React);
  const [relayPreset, setRelayPreset] = React.useState('community');
  const [relayUrl, setRelayUrl] = React.useState('');
  const [relayToken, setRelayToken] = React.useState('');
  const [hostName, setHostName] = React.useState('');
  const [nameDirty, setNameDirty] = React.useState(false);
  const [relayDirty, setRelayDirty] = React.useState(false);
  const [showAdvanced, setShowAdvanced] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState('');
  const [countdown, setCountdown] = React.useState(0);

  React.useEffect(() => {
    if (!state) return;
    if (!nameDirty) setHostName(state.hostName || '');
    if (!relayDirty) {
      setRelayPreset(state.relayPreset === 'custom' ? 'custom' : 'community');
      setRelayUrl(state.relayUrl || state.defaultCommunityRelayUrl || '');
      setRelayToken(state.relayToken || '');
    }
  }, [state, nameDirty, relayDirty]);

  React.useEffect(() => {
    if (!state?.pairing?.active || !state.pairing.expiresAt) {
      setCountdown(0);
      return undefined;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((state.pairing.expiresAt - Date.now()) / 1000));
      setCountdown(rem);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [state?.pairing?.active, state?.pairing?.expiresAt]);

  const api = window.shineAI?.mobileRemote;
  if (!api) return null;

  const runAction = async (fn, successMsg = '') => {
    if (busy) return;
    setBusy(true);
    setFeedback('');
    try {
      const res = await fn();
      if (res?.state) setState(res.state);
      if (res && res.success === false) {
        setFeedback(res.error || '操作失败');
      } else if (successMsg) {
        setFeedback(successMsg);
      }
    } catch (err) {
      setFeedback(err?.message || '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const effectiveUrl = relayPreset === 'community'
    ? (state?.defaultCommunityRelayUrl || relayUrl)
    : relayUrl;

  const handleSaveHostName = () => runAction(async () => {
    const trimmed = hostName.trim();
    if (!trimmed) return { success: false, error: '请输入本机名称' };
    const res = await api.saveConfig({ hostName: trimmed });
    if (res?.success) setNameDirty(false);
    return res;
  }, '已更新本机名称');

  const handleSaveRelay = () => runAction(async () => {
    const patch = relayPreset === 'community'
      ? { relayPreset: 'community', relayUrl: effectiveUrl, relayToken: '' }
      : { relayPreset: 'custom', relayUrl, relayToken };
    const res = await api.saveConfig(patch);
    if (res?.success) setRelayDirty(false);
    return res;
  }, '已更新服务器配置');

  const handleSwitchPreset = (nextPreset) => {
    setRelayPreset(nextPreset);
    if (nextPreset === 'community') {
      const defaultUrl = state?.defaultCommunityRelayUrl || '';
      setRelayUrl(defaultUrl);
      setRelayToken('');
      setRelayDirty(false);
      void runAction(
        () => api.saveConfig({ relayPreset: 'community', relayUrl: defaultUrl, relayToken: '' }),
        '已切回默认加密服务',
      );
    } else {
      setRelayDirty(true);
    }
  };

  const handleTest = async () => {
    if (busy) return;
    setBusy(true);
    setFeedback('正在检测连通性…');
    try {
      const res = await api.testRelay(effectiveUrl);
      if (res?.ok) {
        setFeedback(`连接正常 · 延迟 ${res.latencyMs}ms`);
      } else {
        setFeedback(res?.error || '连接失败');
      }
    } catch (err) {
      setFeedback(err?.message || '检测失败');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback(`已复制${label}`);
    } catch {
      setFeedback('复制失败，请手动选中复制');
    }
  };

  const enabled = Boolean(state?.enabled);
  const keepAwake = state?.keepAwake !== false;
  const lanEnabled = Boolean(state?.lanEnabled);
  const devices = Array.isArray(state?.devices) ? state.devices : [];
  const onlineCount = devices.filter((d) => d.online).length;

  const statusMap = {
    disabled: { text: '未开启', dot: '#9ca3af', bg: 'rgba(156,163,175,0.12)', fg: 'var(--color-text-muted, #888)' },
    connecting: { text: '正在连接…', dot: '#f59e0b', bg: 'rgba(245,158,11,0.12)', fg: '#d97706' },
    connected: { text: '已就绪 · 端到端加密', dot: '#22c55e', bg: 'rgba(34,197,94,0.12)', fg: '#16a34a' },
    idle: { text: '等待配置', dot: '#f59e0b', bg: 'rgba(245,158,11,0.12)', fg: '#d97706' },
    error: { text: '连接异常', dot: '#ef4444', bg: 'rgba(239,68,68,0.12)', fg: '#dc2626' },
  };
  const badge = statusMap[state?.status || 'disabled'] || statusMap.disabled;

  const inputStyle = {
    width: '100%',
    height: '32px',
    padding: '0 10px',
    borderRadius: '8px',
    border: '1px solid var(--color-border, rgba(128,128,128,0.24))',
    background: 'var(--color-bg-tertiary, rgba(128,128,128,0.07))',
    color: 'inherit',
    fontSize: '12.5px',
    outline: 'none',
  };

  const segBtnStyle = (active) => ({
    padding: '5px 12px',
    borderRadius: '7px',
    fontSize: '12px',
    fontWeight: active ? 500 : 400,
    border: active ? '1px solid var(--color-border, rgba(128,128,128,0.3))' : '1px solid transparent',
    background: active ? 'var(--color-bg-secondary, #fff)' : 'transparent',
    color: active ? 'var(--color-text-primary, inherit)' : 'var(--color-text-muted, #888)',
    boxShadow: active ? '0 1px 2px rgba(0,0,0,0.06)' : 'none',
    cursor: 'pointer',
  });

  return h('div', {
    'data-mobile-remote': true,
    className: 'space-y-4',
    style: { maxWidth: '640px' },
  },
    // Minimal Page Header
    h('div', { className: 'space-y-1' },
      h('h2', { className: 'text-base font-semibold text-text-primary' }, '手机远程控制'),
      h('p', { className: 'text-xs text-text-muted', style: { lineHeight: 1.6 } }, '离开电脑也能用手机继续对话、审批高危操作与查看代码改动。所有内容全程端到端加密，仅你配对的手机可访问本机。'),
    ),

    // 1. Primary Control & Pairing Card
    h('section', { className: 'rounded-xl border border-border bg-bg-secondary p-4 space-y-3.5' },
      h('div', { className: 'flex items-center justify-between gap-3' },
        h('div', { className: 'min-w-0 space-y-1.5' },
          h('div', { className: 'flex flex-wrap items-center gap-2' },
            h('span', { className: 'text-sm font-medium text-text-primary' }, '开启手机远程控制'),
            h('span', {
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '2px 8px',
                borderRadius: '999px',
                fontSize: '11px',
                fontWeight: 500,
                background: badge.bg,
                color: badge.fg,
              },
            },
              h('span', { style: { width: '6px', height: '6px', borderRadius: '50%', background: badge.dot } }),
              badge.text,
            ),
          ),
          h('div', { className: 'text-xs text-text-muted' },
            enabled
              ? (devices.length > 0
                  ? `已绑定 ${devices.length} 台手机${onlineCount > 0 ? ` · ${onlineCount} 台在线` : ' · 当前离线'}`
                  : '已就绪，点击下方按钮扫码绑定你的手机')
              : '关闭状态下不建立任何网络连接，零后台占用',
          ),
        ),
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': enabled,
          'aria-label': '开启手机远程控制',
          'data-mobile-remote-toggle': 'true',
          disabled: busy || !state,
          onClick: () => runAction(() => api.saveConfig({
            enabled: !enabled,
            relayPreset,
            relayUrl: effectiveUrl,
            relayToken: relayPreset === 'community' ? '' : relayToken,
            hostName: hostName.trim() || state?.hostName,
          })),
          className: `shine-update-switch${enabled ? ' is-on' : ''}`,
        }, h('span', { className: 'shine-update-switch-thumb' })),
      ),

      state?.lastError && h('div', {
        className: 'rounded-lg px-3 py-2 text-xs',
        style: { background: 'rgba(239,68,68,0.08)', color: '#dc2626', overflowWrap: 'anywhere' },
      }, state.lastError),

      enabled && h('div', { className: 'flex flex-wrap items-center gap-2.5 pt-0.5' },
        h('button', {
          type: 'button',
          disabled: busy || !enabled,
          onClick: () => runAction(() => api.startPairing()),
          className: 'px-3.5 py-1.5 rounded-lg text-xs font-medium bg-accent-blue text-white disabled:opacity-50',
          'data-mobile-remote-pair': 'true',
          style: { cursor: busy ? 'wait' : 'pointer' },
        }, state?.pairing?.active ? '刷新二维码' : '扫码连接手机'),
        feedback && h('span', { className: 'text-xs text-text-muted', role: 'status' }, feedback),
      ),

      !enabled && feedback && h('p', { className: 'text-xs text-text-muted', role: 'status' }, feedback),

      // Clean inline 120s single-use QR drawer
      state?.pairing?.active && h('div', {
        className: 'rounded-xl border border-border bg-bg-tertiary/50 p-4 flex flex-wrap items-center gap-4',
        'data-mobile-remote-qr': 'true',
      },
        h('img', {
          src: state.pairing.qrDataUrl,
          alt: '手机扫码配对二维码',
          width: 152,
          height: 152,
          style: {
            borderRadius: '10px',
            background: '#ffffff',
            padding: '6px',
            boxShadow: '0 2px 10px rgba(0,0,0,0.06)',
            flexShrink: 0,
          },
        }),
        h('div', { className: 'space-y-2 flex-1 min-w-[200px]' },
          h('div', { className: 'flex items-center gap-2' },
            h('span', { className: 'text-xs font-medium text-text-primary' }, '手机扫码连接'),
            h('span', {
              className: 'text-xs text-text-muted',
              style: { fontVariantNumeric: 'tabular-nums' },
            }, `${countdown}s 后失效 · 单次有效`),
          ),
          h('div', {
            className: 'font-mono font-semibold text-text-primary',
            style: { fontSize: '22px', letterSpacing: '0.14em', lineHeight: 1.2 },
          }, formatPairCode(state.pairing.pairCode)),
          h('p', { className: 'text-xs text-text-muted', style: { lineHeight: 1.55 } }, '用手机相机或微信扫一扫直接进入；也可在手机页面输入上方 6 位数字配对码。'),
          h('div', { className: 'flex flex-wrap gap-2 pt-0.5' },
            h('button', {
              type: 'button',
              onClick: () => handleCopy(state.pairing.pairUrl, '配对链接'),
              className: 'px-2.5 py-1 rounded-md text-xs border border-border bg-bg-secondary text-text-primary',
            }, '复制链接'),
            h('button', {
              type: 'button',
              onClick: () => handleCopy(state.pairing.pairCode, '配对码'),
              className: 'px-2.5 py-1 rounded-md text-xs border border-border bg-bg-secondary text-text-primary',
            }, '复制配对码'),
            h('button', {
              type: 'button',
              onClick: () => runAction(() => api.cancelPairing()),
              className: 'px-2.5 py-1 rounded-md text-xs text-text-muted hover:text-text-primary',
            }, '取消'),
          ),
        ),
      ),
    ),

    // 2. Paired Phones Card (prominent, human-readable)
    h('section', { className: 'rounded-xl border border-border bg-bg-secondary p-4 space-y-2.5' },
      h('div', { className: 'flex items-center justify-between' },
        h('div', { className: 'flex items-center gap-2' },
          h('span', { className: 'text-sm font-medium text-text-primary' }, '已连接的手机'),
          devices.length > 0 && h('span', {
            className: 'text-xs text-text-muted',
            style: {
              padding: '0 7px',
              borderRadius: '999px',
              background: 'var(--color-bg-tertiary, rgba(128,128,128,0.1))',
              fontVariantNumeric: 'tabular-nums',
            },
          }, String(devices.length)),
        ),
        devices.length > 1 && h('button', {
          type: 'button',
          disabled: busy,
          onClick: () => runAction(() => api.revokeAllDevices(), '已解绑全部手机'),
          className: 'text-xs text-text-muted hover:text-text-primary',
        }, '全部解绑'),
      ),
      devices.length === 0
        ? h('p', { className: 'text-xs text-text-muted py-1' }, '暂未绑定手机。开启上方开关并点击「扫码连接手机」即可使用。')
        : h('div', { className: 'space-y-1.5' },
            devices.map((d) => {
              const displayName = cleanDeviceName(d.deviceName);
              const lastActive = d.online ? (d.transport === 'lan' ? '局域网在线' : '在线') : (formatRelativeTime(d.lastSeenAt) || '离线');
              return h('div', {
                key: d.deviceId,
                className: 'flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg bg-bg-tertiary/45',
              },
                h('div', { className: 'flex items-center gap-2.5 min-w-0' },
                  h('span', {
                    style: {
                      width: '7px',
                      height: '7px',
                      borderRadius: '50%',
                      flexShrink: 0,
                      background: d.online ? '#22c55e' : '#9ca3af',
                    },
                  }),
                  h('div', { className: 'min-w-0' },
                    h('div', { className: 'text-xs font-medium text-text-primary truncate' }, displayName),
                    h('div', { className: 'text-xs text-text-muted', style: { fontSize: '11px' } }, lastActive),
                  ),
                ),
                h('button', {
                  type: 'button',
                  disabled: busy,
                  onClick: () => runAction(() => api.revokeDevice(d.deviceId), `已解绑 ${displayName}`),
                  className: 'px-2.5 py-1 rounded-md border border-border text-xs text-text-secondary hover:text-text-primary',
                  style: { flexShrink: 0 },
                }, '解绑'),
              );
            }),
          ),
    ),

    // 3. Local Preferences Card (Device Display Name + Keep Awake)
    h('section', { className: 'rounded-xl border border-border bg-bg-secondary p-4 space-y-3' },
      h('div', { className: 'flex flex-wrap items-center justify-between gap-3' },
        h('div', { className: 'min-w-0' },
          h('div', { className: 'text-xs font-medium text-text-primary' }, '本机名称'),
          h('div', { className: 'text-xs text-text-muted mt-0.5' }, '手机上切换多台电脑时显示的名称'),
        ),
        h('div', { className: 'flex items-center gap-2', style: { minWidth: '220px', flex: '0 1 260px' } },
          h('input', {
            type: 'text',
            value: hostName,
            placeholder: '例如 我的工作电脑',
            style: inputStyle,
            onChange: (e) => { setHostName(e.target.value); setNameDirty(true); },
            onKeyDown: (e) => { if (e.key === 'Enter' && nameDirty) handleSaveHostName(); },
          }),
          nameDirty && h('button', {
            type: 'button',
            disabled: busy,
            onClick: handleSaveHostName,
            className: 'px-3 py-1.5 rounded-lg text-xs font-medium bg-accent-blue text-white disabled:opacity-50',
            style: { flexShrink: 0 },
          }, '保存'),
        ),
      ),

      h('div', { className: 'flex items-center justify-between gap-3 pt-3 border-t border-border/60' },
        h('div', { className: 'min-w-0' },
          h('div', { className: 'flex items-center gap-2' },
            h('span', { className: 'text-xs font-medium text-text-primary' }, '远程任务期间防止休眠'),
            state?.keepAwakeActive && h('span', {
              style: { fontSize: '11px', color: '#16a34a', fontWeight: 500 },
            }, '生效中'),
          ),
          h('div', { className: 'text-xs text-text-muted mt-0.5' }, '离开工位可放心 Win+L 锁屏，避免电脑深度睡眠导致远程断开'),
        ),
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': keepAwake,
          disabled: busy || !state,
          onClick: () => runAction(() => api.saveConfig({ keepAwake: !keepAwake })),
          className: `shine-update-switch${keepAwake ? ' is-on' : ''}`,
        }, h('span', { className: 'shine-update-switch-thumb' })),
      ),
    ),

    // 4. Collapsed Advanced Connection Settings Disclosure (Hidden by default!)
    h('div', { className: 'rounded-xl border border-border/70 bg-bg-secondary/60 overflow-hidden' },
      h('button', {
        type: 'button',
        'aria-expanded': showAdvanced,
        'data-mobile-remote-advanced': 'true',
        onClick: () => setShowAdvanced((v) => !v),
        className: 'w-full flex items-center justify-between px-4 py-3 text-left text-xs text-text-secondary hover:text-text-primary',
        style: { background: 'transparent', border: 'none', cursor: 'pointer' },
      },
        h('span', { className: 'font-medium' }, '高级连接设置'),
        h('span', { className: 'flex items-center gap-2 text-text-muted' },
          h('span', null, relayPreset === 'custom' ? '自定义私有服务器' : '默认加密服务'),
          h('span', { style: { fontSize: '10px', transition: 'transform 150ms', transform: showAdvanced ? 'rotate(90deg)' : 'none' } }, '▶'),
        ),
      ),

      showAdvanced && h('div', { className: 'px-4 pb-4 pt-2 border-t border-border/60 space-y-3.5' },
        // Server Mode Switcher
        h('div', { className: 'space-y-2' },
          h('div', { className: 'flex items-center justify-between gap-2 flex-wrap' },
            h('span', { className: 'text-xs font-medium text-text-primary' }, '连接服务'),
            h('div', {
              style: {
                display: 'inline-flex',
                gap: '3px',
                padding: '3px',
                borderRadius: '9px',
                background: 'var(--color-bg-tertiary, rgba(128,128,128,0.1))',
              },
            },
              h('button', {
                type: 'button',
                style: segBtnStyle(relayPreset === 'community'),
                onClick: () => handleSwitchPreset('community'),
              }, '默认服务（推荐）'),
              h('button', {
                type: 'button',
                style: segBtnStyle(relayPreset === 'custom'),
                onClick: () => handleSwitchPreset('custom'),
              }, '自定义私有服务器'),
            ),
          ),

          relayPreset === 'community'
            ? h('div', { className: 'flex items-center justify-between gap-2 flex-wrap text-xs text-text-muted pt-0.5' },
                h('span', null, '所有用户开箱即用，服务器仅转发密文，无法读取任何内容。'),
                h('button', {
                  type: 'button',
                  disabled: busy || !effectiveUrl.trim(),
                  onClick: handleTest,
                  className: 'px-2.5 py-1 rounded-md border border-border bg-bg-tertiary text-text-primary disabled:opacity-50',
                }, '测试连接'),
              )
            : h('div', { className: 'space-y-2 pt-1' },
                h('label', { className: 'space-y-1 block' },
                  h('span', { className: 'text-xs text-text-secondary' }, '私有服务器地址（公网 IP + 端口或域名）'),
                  h('input', {
                    type: 'text',
                    value: relayUrl,
                    placeholder: '例如 http://your-server-ip:18765',
                    style: inputStyle,
                    'data-mobile-remote-url': 'true',
                    onChange: (e) => { setRelayUrl(e.target.value); setRelayDirty(true); },
                  }),
                ),
                h('label', { className: 'space-y-1 block' },
                  h('span', { className: 'text-xs text-text-secondary' }, '访问密钥（选填，仅私有密钥模式需要）'),
                  h('input', {
                    type: 'password',
                    value: relayToken,
                    placeholder: '若自建服务配置了 RELAY_TOKEN 请填入',
                    style: inputStyle,
                    'data-mobile-remote-token': 'true',
                    onChange: (e) => { setRelayToken(e.target.value); setRelayDirty(true); },
                  }),
                ),
                h('div', { className: 'flex items-center gap-2 pt-1' },
                  h('button', {
                    type: 'button',
                    disabled: busy,
                    onClick: handleSaveRelay,
                    className: 'px-3 py-1.5 rounded-lg text-xs font-medium bg-accent-blue text-white disabled:opacity-50',
                  }, '保存并重连'),
                  h('button', {
                    type: 'button',
                    disabled: busy || !effectiveUrl.trim(),
                    onClick: handleTest,
                    className: 'px-3 py-1.5 rounded-lg text-xs border border-border bg-bg-tertiary text-text-primary disabled:opacity-50',
                  }, '测试连接'),
                ),
              ),
        ),

        // Optional LAN Direct
        h('div', { className: 'flex items-center justify-between gap-3 pt-3 border-t border-border/60' },
          h('div', { className: 'min-w-0' },
            h('div', { className: 'text-xs font-medium text-text-primary' }, '同 Wi-Fi 局域网直连'),
            h('div', { className: 'text-xs text-text-muted mt-0.5' }, lanEnabled && state?.lanUrls?.length ? `已监听 ${state.lanUrls[0]}` : '同一局域网下直连本机，不经过外部服务器'),
          ),
          h('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': lanEnabled,
            disabled: busy || !state,
            onClick: () => runAction(() => api.saveConfig({ lanEnabled: !lanEnabled })),
            className: `shine-update-switch${lanEnabled ? ' is-on' : ''}`,
          }, h('span', { className: 'shine-update-switch-thumb' })),
        ),

        // Read-only Host ID for diagnostics
        h('div', { className: 'flex items-center justify-between gap-2 pt-3 border-t border-border/60 text-xs text-text-muted' },
          h('span', { className: 'truncate font-mono' }, `设备识别码：${state?.hostId || '-'}`),
          state?.hostId && h('button', {
            type: 'button',
            onClick: () => handleCopy(state.hostId, '设备识别码'),
            className: 'px-2 py-0.5 rounded border border-border text-text-secondary hover:text-text-primary',
            style: { flexShrink: 0 },
          }, '复制'),
        ),
      ),
    ),
  );
}

export function renderMobileRemoteCard(React) {
  return React.createElement(MobileRemotePage, { React, key: 'mobile-remote-page' });
}

export const renderMobileRemotePage = renderMobileRemoteCard;
