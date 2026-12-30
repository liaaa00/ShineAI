// Renderer helpers for transient stream interruption recovery (e.g. HTTP 499 / 502 / 504):
// 1) Subscribes to main-process recovery state so the bottom live spinner bar
//    shows "上游连接瞬时中断 (499)，正在自动续接 (1/3)…" seamlessly.
// 2) Detects circuit-breaker exhausted system notices and renders a clean
//    one-click "继续执行" button that sends a hidden resume instruction.

const EXHAUSTED_PREFIXES = [
  '⚠️ 上游服务连接连续中断',
  '⚠️ Upstream connection interrupted repeatedly',
];

export function isTransientExhaustedMessage(message) {
  if (!message || typeof message !== 'object') return false;
  if (message.metadata?.transientRecoveryExhausted) return true;
  if (message.role !== 'system') return false;
  const content = String(message.content || '').trim();
  return EXHAUSTED_PREFIXES.some(prefix => content.startsWith(prefix));
}

export function formatTransientRecoveryLabel(recovery, zh = true) {
  if (!recovery || !recovery.active) return '';
  const code = recovery.code && /^\d{3}$/.test(String(recovery.code)) ? ` (${recovery.code})` : '';
  const max = Number(recovery.maxAttempts) > 0 ? Number(recovery.maxAttempts) : 3;
  const attempt = Number(recovery.attempt) > 0 ? Number(recovery.attempt) : 0;
  const isRetry = recovery.mode === 'retry';
  if (zh) {
    const reason = recovery.zhReason || '上游连接瞬时中断';
    const verb = isRetry ? '自动重试' : '自动续接';
    return attempt > 0
      ? `${reason}${code}，正在${verb} (${attempt}/${max})`
      : `${reason}${code}，准备${verb}`;
  }
  const reason = recovery.enReason || 'Upstream connection interrupted';
  const verb = isRetry ? 'retrying' : 'auto-resuming';
  return attempt > 0
    ? `${reason}${code}, ${verb} (${attempt}/${max})`
    : `${reason}${code}, preparing to ${isRetry ? 'retry' : 'resume'}`;
}

export function formatTransientRecoveryHint(recovery, zh = true) {
  if (!recovery || !recovery.active) return '';
  if (recovery.mode === 'retry') {
    return zh
      ? '上下文完整保留，等待上游 API 响应后将自动继续'
      : 'Context preserved — continuing automatically once upstream responds';
  }
  return zh
    ? '上下文完整保留，断流恢复后将从中断处自动继续'
    : 'Context preserved — resuming seamlessly from where it stopped';
}

export function createStreamRecoveryUI({ React, jsx, language }) {
  const { useState, useEffect, useCallback } = React;

  function useStreamRecovery(sessionId) {
    const [state, setState] = useState(null);

    useEffect(() => {
      let alive = true;
      const api = globalThis?.window?.development?.streamRecovery;
      if (!sessionId || !api) {
        setState(null);
        return () => {};
      }
      Promise.resolve(api.get?.(sessionId))
        .then(initial => {
          if (alive) setState(initial || null);
        })
        .catch(() => {
          if (alive) setState(null);
        });
      const unsubscribe = typeof api.onChanged === 'function'
        ? api.onChanged(next => {
            if (!alive || !next || next.sessionId !== sessionId) return;
            setState(next);
          })
        : null;
      return () => {
        alive = false;
        if (typeof unsubscribe === 'function') unsubscribe();
      };
    }, [sessionId]);

    return state;
  }

  function TransientContinueAction({ sessionId, message }) {
    const [busy, setBusy] = useState(false);
    const [errText, setErrText] = useState('');
    const zh = (typeof language === 'function' ? language() : 'zh').startsWith('zh');

    const handleContinue = useCallback(async () => {
      if (busy || !sessionId) return;
      const api = globalThis?.window?.development?.streamRecovery;
      if (!api || typeof api.continue !== 'function') return;
      setBusy(true);
      setErrText('');
      try {
        const res = await api.continue(sessionId);
        if (!res?.success) {
          setErrText(res?.error || (zh ? '续接失败，请稍后再试' : 'Failed to resume, please retry'));
        }
      } catch (err) {
        setErrText(err?.message || (zh ? '续接失败，请稍后再试' : 'Failed to resume, please retry'));
      } finally {
        setBusy(false);
      }
    }, [busy, sessionId, zh]);

    if (!isTransientExhaustedMessage(message)) return null;

    const btnLabel = busy
      ? (zh ? '正在续接…' : 'Resuming…')
      : (zh ? '继续执行' : 'Continue');

    return jsx.jsxs('div', {
      className: 'wb-recovery-action-row',
      'data-testid': 'transient-recovery-continue-row',
      children: [
        jsx.jsxs('button', {
          type: 'button',
          disabled: busy,
          onClick: handleContinue,
          className: 'wb-recovery-continue-btn',
          'data-testid': 'transient-recovery-continue-btn',
          children: [
            jsx.jsxs('svg', {
              width: 13,
              height: 13,
              viewBox: '0 0 16 16',
              fill: 'none',
              'aria-hidden': true,
              className: busy ? 'wb-live-spinner flex-shrink-0' : 'flex-shrink-0',
              children: [
                jsx.jsx('path', {
                  d: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9',
                  stroke: 'currentColor',
                  strokeWidth: 1.6,
                  strokeLinecap: 'round',
                }),
                jsx.jsx('path', {
                  d: 'M13.5 2.75v2.75h-2.75',
                  stroke: 'currentColor',
                  strokeWidth: 1.6,
                  strokeLinecap: 'round',
                  strokeLinejoin: 'round',
                }),
              ],
            }),
            jsx.jsx('span', { children: btnLabel }),
          ],
        }),
        errText && jsx.jsx('span', { className: 'wb-recovery-continue-err', children: errText }),
      ],
    });
  }

  return { useStreamRecovery, TransientContinueAction };
}
