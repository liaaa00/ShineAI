export function createXiangxinaiConnection({ React, jsx, jsxs, Fragment, api = globalThis.shineAI?.xiangxinai }) {
  const h = React.createElement;
  const empty = { connected: false, models: [], usage: null };
  function useConnection() {
    const [state, setState] = React.useState(empty);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const [form, setForm] = React.useState({ email: '', password: '', totpCode: '', tempToken: '' });
    React.useEffect(() => { let active = true; api?.getState?.().then(value => active && setState(value || empty)).catch(error2 => active && setError(error2.message)); return () => { active = false; }; }, []);
    const run = async action => { setBusy(true); setError(''); try { const result = await action(); if (result?.requires2FA) setForm(value => ({ ...value, tempToken: result.tempToken || '' })); if (result?.state) setState(result.state); if (result?.error) setError(result.error); return result; } catch (error2) { setError(error2.message || '相信AI连接失败'); return null; } finally { setBusy(false); } };
    return { state, busy, error, form, setForm, login: () => run(() => api.login(form)), login2FA: () => run(() => api.login2FA({ tempToken: form.tempToken, totpCode: form.totpCode })), refresh: () => run(() => api.refresh()), logout: () => run(() => api.logout()) };
  }
  function Card() {
    const connection = useConnection();
    const { state, busy, error, form, setForm } = connection;
    const update = key => event => setForm(value => ({ ...value, [key]: event.target.value }));
    const usage = state.usage;
    const formatAmount = value => `¥${value}`;
    const usageParts = [];
    if (usage?.balance != null) usageParts.push(`账户余额 ${formatAmount(usage.balance)}`);
    if (usage?.remaining != null) usageParts.push(`本设备剩余额度 ${formatAmount(usage.remaining)}`);
    const usageText = usageParts.length > 0 ? usageParts.join(' · ') : '额度暂未刷新';
    if (state.connected) return h('section', { className: 'shine-xiangxinai-card', 'data-testid': 'xiangxinai-connected-card' },
      h('div', { className: 'shine-xiangxinai-card__header' }, h('div', null, h('strong', null, '相信AI · 已连接'), h('div', { className: 'shine-xiangxinai-card__muted' }, state.user?.email || state.user?.username || '当前账号')), h('button', { type: 'button', onClick: connection.refresh, disabled: busy }, busy ? '刷新中…' : '刷新')),
      h('div', { className: 'shine-xiangxinai-card__balance' }, usageText, h('span', null, usage?.fetchedAt ? `更新于 ${new Date(usage.fetchedAt).toLocaleTimeString()}` : '')),
      h('div', { className: 'shine-xiangxinai-card__models' }, `可用模型 ${state.models?.length || 0} 个`, state.models?.slice(0, 4).map(model => h('span', { key: model }, model))),
      error && h('div', { className: 'shine-xiangxinai-card__error' }, error),
      h('button', { type: 'button', className: 'shine-xiangxinai-card__logout', onClick: connection.logout, disabled: busy }, '退出相信AI连接')
    );
    const needs2FA = Boolean(form.tempToken);
    return h('section', { className: 'shine-xiangxinai-card', 'data-testid': 'xiangxinai-login-card' },
      h('div', { className: 'shine-xiangxinai-card__header' }, h('div', null, h('strong', null, '连接相信AI'), h('div', { className: 'shine-xiangxinai-card__muted' }, '内测功能 · 登录后自动创建本机专用 API Key')), h('span', { className: 'shine-xiangxinai-card__badge' }, '内测')),
      !needs2FA && h(Fragment, null, h('input', { type: 'email', value: form.email, onChange: update('email'), placeholder: '邮箱', autoComplete: 'username' }), h('input', { type: 'password', value: form.password, onChange: update('password'), onKeyDown: event => { if (event.key === 'Enter' && form.email && form.password && !busy) connection.login(); }, placeholder: '密码', autoComplete: 'current-password' })),
      needs2FA && h('input', { inputMode: 'numeric', value: form.totpCode, onChange: update('totpCode'), onKeyDown: event => { if (event.key === 'Enter' && form.totpCode.length >= 6 && !busy) connection.login2FA(); }, placeholder: '输入 6 位验证器代码', autoComplete: 'one-time-code' }),
      error && h('div', { className: 'shine-xiangxinai-card__error' }, error),
      h('button', { type: 'button', className: 'shine-xiangxinai-card__primary', onClick: needs2FA ? connection.login2FA : connection.login, disabled: busy || (!needs2FA && (!form.email || !form.password)) || (needs2FA && form.totpCode.length < 6) }, busy ? '连接中…' : needs2FA ? '验证并连接' : '登录并连接'),
      h('div', { className: 'shine-xiangxinai-card__hint' }, '不会保存密码。退出连接时会撤销这台电脑创建的专用 Key。')
    );
  }
  return { Card, useConnection };
}
