import { formatOperationStepLabel } from './dev-task-progress.mjs';

function stepIcon(status, jsx) {
  if (status === 'completed') {
    return jsx('span', { className: 'wb-step-icon wb-step-icon--done', 'aria-hidden': true, children: '✓' });
  }
  if (status === 'in_progress') {
    return jsx('span', {
      className: 'wb-step-icon wb-step-icon--active wb-step-dots',
      'aria-hidden': true,
      children: [0, 1, 2, 3].map(idx => jsx('i', { className: 'wb-step-dot' }, idx)),
    });
  }
  if (status === 'error' || status === 'failed') {
    return jsx('span', { className: 'wb-step-icon wb-step-icon--err', 'aria-hidden': true, children: '!' });
  }
  if (status === 'cancelled') {
    return jsx('span', { className: 'wb-step-icon wb-step-icon--cancelled', 'aria-hidden': true, children: '—' });
  }
  return jsx('span', { className: 'wb-step-icon wb-step-icon--pending', 'aria-hidden': true });
}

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

export function createLiveStatusUI({ jsxRuntimeExports, deriveTaskProgress }) {
  const { jsx, jsxs } = jsxRuntimeExports;

  function LiveTurnStatusBlock({
    sessionId,
    status,
    messages,
    jobs,
    streaming,
    hasActiveAgents,
    lastActivity,
    liveProgressText,
    toolStatus,
    sessionTodos,
    liveStatus,
    elapsedShort,
    recoveringActive,
    recoveryAttempt,
    recoveryLabel,
    recoveryHint,
    waitingFirstReply,
    waitingHint,
    liveHint,
    zh,
  }) {
    const progress = deriveTaskProgress({
      sessionId,
      status,
      messages,
      jobs,
      streaming,
      hasActiveAgents,
      lastActivity,
      liveProgressText,
      toolStatus,
      zh,
    });
    const steps = recoveringActive
      ? []
      : deriveLiveSteps({ sessionTodos, progress, liveLabel: liveStatus?.label || '', waitingFirstReply, zh });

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
                jsx('span', { className: 'wb-live-elapsed', children: '· ' + elapsedShort }),
              ],
            }),
            jsx('span', { className: 'wb-live-tip-bar', 'aria-hidden': true }),
            jsx('span', { className: 'wb-live-tip-hint', children: recoveryHint }),
          ],
        });
      }
      if (waitingFirstReply) {
        const prefix = zh ? '正在运行 · 等待模型响应' : 'Running · Waiting for model';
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
                    jsx('span', { className: 'wb-live-elapsed', children: '· ' + elapsedShort }),
                  ],
                }),
                jsx('span', { className: 'wb-live-tip-bar', 'aria-hidden': true }),
                jsx('span', { className: 'wb-live-tip-hint', children: waitingHint }),
              ],
            }),
          ],
        });
      }
      const runText = zh
        ? `正在运行${liveStatus?.label ? ' · ' + liveStatus.label : ''}`
        : `Running${liveStatus?.label ? ' · ' + liveStatus.label : ''}`;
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
              jsx('span', { className: 'wb-live-elapsed', children: '· ' + elapsedShort }),
            ],
          }),
          jsx('span', { className: 'wb-live-tip-bar', 'aria-hidden': true }),
          jsx('span', { className: 'wb-live-tip-hint', children: liveHint }),
        ],
      });
    })();

    return jsxs('div', {
      className: 'wb-live-turn-block',
      'data-testid': 'live-turn-status-block',
      children: [
        steps.length > 0 && jsx('div', {
          className: 'wb-live-step-card',
          'data-testid': 'live-step-card',
          children: steps.map((step, idx) => jsxs('div', {
            className: `wb-live-step-row wb-live-step-row--${step.status}`,
            'data-step-status': step.status,
            children: [
              stepIcon(step.status, jsx),
              jsx('span', { className: 'wb-live-step-label', children: step.label }),
            ],
          }, `${idx}-${step.label}`)),
        }),
        statusLine,
      ],
    });
  }

  function DockedRunningPill({ zh, elapsedShort, label, onJumpToBottom }) {
    const text = zh
      ? `正在运行${label ? ' · ' + label : ''}`
      : `Running${label ? ' · ' + label : ''}`;
    return jsxs('button', {
      type: 'button',
      'data-testid': 'docked-running-pill',
      className: 'wb-docked-running-pill',
      onClick: onJumpToBottom,
      title: zh ? '滚动到底部查看实时进度' : 'Scroll to live output',
      children: [
        jsx('span', { className: 'wb-live-pulse-ring', 'aria-hidden': true }),
        jsx('span', { className: 'wb-running-shimmer wb-docked-running-label', children: text }),
        jsx('span', { className: 'wb-live-elapsed', children: '· ' + elapsedShort }),
        jsx('span', { className: 'wb-docked-running-jump', children: zh ? '回到底部 ↓' : 'Jump ↓' }),
      ],
    });
  }

  return { LiveTurnStatusBlock, DockedRunningPill };
}
