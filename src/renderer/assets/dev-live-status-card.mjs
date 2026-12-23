import { formatOperationStepLabel } from './dev-task-progress.mjs';
import { formatLiveElapsed } from './dev-tool-summary.mjs';

export function deriveLiveSteps({ sessionTodos, progress, liveLabel, waitingFirstReply, zh = true }) {
  if (Array.isArray(sessionTodos?.items) && sessionTodos.items.length > 0) {
    return sessionTodos.items.slice(0, 6).map(item => ({
      label: String(item?.content || '').trim() || liveLabel,
      status: item?.status || 'pending',
    }));
  }
  const ops = Array.isArray(progress?.operations) ? progress.operations : [];
  if (ops.length > 0) {
    return ops.slice(-4).map(op => ({
      label: String(op?.label || formatOperationStepLabel(op, zh) || op?.name || liveLabel),
      status: op?.state === 'done' ? 'completed' : op?.state === 'failed' ? 'error' : 'in_progress',
    }));
  }
  if (liveLabel && !waitingFirstReply) {
    return [{ label: liveLabel, status: 'in_progress' }];
  }
  return [];
}

export function createLiveStatusUI({ reactExports, jsxRuntimeExports, deriveTaskProgress }) {
  const { jsx, jsxs } = jsxRuntimeExports;

  function useLeafElapsedSeconds(timerStartMs, fallbackSeconds = 0) {
    if (!reactExports?.useState || !reactExports?.useEffect) return fallbackSeconds;
    const compute = () => (timerStartMs > 0 && Date.now() >= timerStartMs && Date.now() - timerStartMs < 864e5
      ? Math.floor((Date.now() - timerStartMs) / 1e3)
      : fallbackSeconds);
    const [secs, setSecs] = reactExports.useState(compute);
    reactExports.useEffect(() => {
      if (!(timerStartMs > 0)) { setSecs(fallbackSeconds); return; }
      const tick = () => setSecs(compute());
      tick();
      const id = setInterval(tick, 1e3);
      return () => clearInterval(id);
    }, [timerStartMs]);
    return secs;
  }

  function LiveTurnStatusBlock({
    liveStatus,
    elapsedShort,
    timerStartMs = 0,
    recoveringActive,
    recoveryAttempt,
    recoveryLabel,
    recoveryHint,
    waitingFirstReply,
    waitingHint,
    waitingHints,
    liveHint,
    liveTips,
    zh,
  }) {
    const liveSecs = useLeafElapsedSeconds(timerStartMs, 0);
    const displayElapsed = timerStartMs > 0 ? formatLiveElapsed(liveSecs) : elapsedShort;
    const displayWaitingHint = timerStartMs > 0 && Array.isArray(waitingHints) && waitingHints.length
      ? waitingHints[Math.floor(liveSecs / 4) % waitingHints.length]
      : waitingHint;
    const displayLiveHint = timerStartMs > 0 && Array.isArray(liveTips) && liveTips.length
      ? liveTips[Math.floor(liveSecs / 8) % liveTips.length]
      : liveHint;
    const statusLine = (() => {
      if (recoveringActive) {
        return jsxs('div', {
          className: 'wb-live-tip wb-live-tip--recovering',
          'data-testid': 'live-process-tip',
          'data-live-phase': 'recovering',
          'data-recovery-attempt': String(recoveryAttempt || 0),
          children: [
            jsxs('span', {
              className: 'wb-live-status-main',
              children: [
                jsx('span', { className: 'wb-live-pulse-ring', 'aria-hidden': true }),
                jsx('span', { className: 'wb-live-action wb-running-shimmer', children: recoveryLabel }),
                jsx('span', { className: 'wb-live-elapsed', children: '· ' + displayElapsed }),
              ],
            }),
            jsx('span', { className: 'wb-live-tip-bar', 'aria-hidden': true }),
            jsx('span', { className: 'wb-live-tip-hint', children: recoveryHint }),
          ],
        });
      }
      if (waitingFirstReply) {
        const prefix = liveStatus?.label || (zh ? '等待模型响应' : 'Waiting for model');
        return jsxs('div', {
          className: 'wb-waiting-placeholder',
          'data-testid': 'waiting-model-placeholder',
          'data-live-phase': liveStatus?.phase || 'waiting',
          children: [
            jsxs('div', {
              className: 'wb-waiting-subline wb-live-tip-row',
              children: [
                jsxs('span', {
                  className: 'wb-live-status-main',
                  children: [
                    jsx('span', { className: 'wb-live-pulse-ring', 'aria-hidden': true }),
                    jsx('span', { className: 'wb-live-action wb-running-shimmer', children: prefix }),
                    jsx('span', { className: 'wb-live-elapsed', children: '· ' + displayElapsed }),
                  ],
                }),
                jsx('span', { className: 'wb-live-tip-bar', 'aria-hidden': true }),
                jsx('span', { className: 'wb-live-tip-hint', children: displayWaitingHint }),
              ],
            }),
          ],
        });
      }
      const runText = liveStatus?.label || (zh ? '正在运行' : 'Running');
      return jsxs('div', {
        className: 'wb-live-tip',
        'data-testid': 'live-process-tip',
        'data-live-phase': liveStatus?.phase || 'running',
        children: [
          jsxs('span', {
            className: 'wb-live-status-main',
            children: [
              jsx('span', { className: 'wb-live-pulse-ring', 'aria-hidden': true }),
              jsx('span', { className: 'wb-live-action wb-running-shimmer', children: runText }),
              jsx('span', { className: 'wb-live-elapsed', children: '· ' + displayElapsed }),
            ],
          }),
          jsx('span', { className: 'wb-live-tip-bar', 'aria-hidden': true }),
          jsx('span', { className: 'wb-live-tip-hint', children: displayLiveHint }),
        ],
      });
    })();

    return jsxs('div', {
      className: 'wb-live-turn-block',
      'data-testid': 'live-turn-status-block',
      children: [
        statusLine,
      ],
    });
  }

  function DockedRunningPill({ zh, elapsedShort, timerStartMs = 0, label, onJumpToBottom }) {
    const liveSecs = useLeafElapsedSeconds(timerStartMs, 0);
    const displayElapsed = timerStartMs > 0 ? formatLiveElapsed(liveSecs) : elapsedShort;
    const text = label || (zh ? '正在运行' : 'Running');
    return jsxs('button', {
      type: 'button',
      'data-testid': 'docked-running-pill',
      className: 'wb-docked-running-pill',
      onClick: onJumpToBottom,
      title: zh ? '滚动到底部查看实时进度' : 'Scroll to live output',
      children: [
        jsx('span', { className: 'wb-live-pulse-ring', 'aria-hidden': true }),
        jsx('span', { className: 'wb-running-shimmer wb-docked-running-label', children: text }),
        jsx('span', { className: 'wb-live-elapsed', children: '· ' + displayElapsed }),
        jsx('span', { className: 'wb-docked-running-jump', children: zh ? '回到底部 ↓' : 'Jump ↓' }),
      ],
    });
  }

  return { LiveTurnStatusBlock, DockedRunningPill };
}
