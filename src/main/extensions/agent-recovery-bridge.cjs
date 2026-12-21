'use strict';

// Bridges transient upstream retry/exhaustion state from transient-stream-recovery.cjs
// into AgentManagerV2 so background subagents never silently sit in `waiting_input`
// until a multi-minute AGENT_STALLED timeout fires:
// 1. While retrying (active=true), record activity and surface retry status detail
//    on the child session activity stream.
// 2. When retries are exhausted (exhausted=true), immediately fail oneShot subagents
//    with the actual upstream error (e.g. HTTP 503) or notify the parent supervisor
//    for persistent/team subagents with `provider_api_error`.

const TERMINAL_AGENT_STATUSES = new Set(['completed', 'failed', 'cancelled']);

function formatUpstreamReason(state) {
  const codeText = state?.label || state?.zhReason || (state?.code ? String(state.code) : '网络异常');
  const attempts = Number(state?.attempt) || Number(state?.maxAttempts) || 0;
  return attempts > 0
    ? `上游服务连接连续中断（${codeText}，已自动重试 ${attempts} 次）`
    : `上游服务连接中断（${codeText}）`;
}

function formatRetryActivityDetail(state) {
  const reason = state?.zhReason || '上游服务暂不可用';
  const codePart = state?.label ? `（${state.label}）` : '';
  const attempt = Number(state?.attempt) || 1;
  const maxAttempts = Number(state?.maxAttempts) || 3;
  return `${reason}${codePart}，正在自动重试（${attempt}/${maxAttempts}）…`;
}

function installAgentRecoveryBridge(agentManager, recoveryController) {
  if (!agentManager || !recoveryController || typeof recoveryController.subscribe !== 'function') {
    return () => {};
  }
  const reportedExhaustedVersions = new Map();

  const unsubscribe = recoveryController.subscribe((state) => {
    try {
      if (!state || typeof state.sessionId !== 'string' || !state.sessionId) return;
      const agentId = agentManager.childToAgent?.get?.(state.sessionId);
      if (!agentId) return;
      const agent = agentManager.agents?.get?.(agentId);
      if (!agent || TERMINAL_AGENT_STATUSES.has(agent.info?.status)) return;

      const nowIso = new Date().toISOString();

      if (state.active && !state.exhausted) {
        agentManager.oneShotDetector?.recordActivityAt?.(agentId, nowIso);
        const detail = formatRetryActivityDetail(state);
        agentManager.sessionManager?.emit?.('activity', state.sessionId, {
          type: 'status',
          sessionId: state.sessionId,
          timestamp: nowIso,
          detail,
          data: {
            source: 'transient_stream_recovery',
            attempt: state.attempt,
            maxAttempts: state.maxAttempts,
            code: state.code,
            label: state.label,
          },
        });
        return;
      }

      if (state.exhausted) {
        const verKey = `${state.version ?? 0}:${state.attempt ?? 0}:${state.code ?? ''}`;
        if (reportedExhaustedVersions.get(agentId) === verKey) return;
        reportedExhaustedVersions.set(agentId, verKey);

        const reason = formatUpstreamReason(state);
        if (agent.oneShot && typeof agentManager.completeAgent === 'function') {
          agentManager.completeAgent(agentId, 1, reason);
          return;
        }
        if (typeof agentManager.notifyParentAgentLifecycle === 'function') {
          agentManager.notifyParentAgentLifecycle(agent, {
            tag: 'AGENT_BLOCKED',
            status: 'blocked',
            reasonCode: 'provider_api_error',
            reason,
            summary: reason,
            sessionStatus: 'waiting_input',
          });
        }
      }
    } catch (err) {
      console.warn('[AgentRecoveryBridge] failed to handle child recovery state:', err?.message || err);
    }
  });

  // Ensure cleanup() on AgentManagerV2 unsubscribes cleanly if called.
  if (typeof agentManager.cleanup === 'function' && !agentManager._recoveryBridgeWrappedCleanup) {
    const origCleanup = agentManager.cleanup.bind(agentManager);
    agentManager._recoveryBridgeWrappedCleanup = true;
    agentManager.cleanup = () => {
      try { unsubscribe(); } catch {}
      reportedExhaustedVersions.clear();
      return origCleanup();
    };
  }

  return unsubscribe;
}

module.exports = {
  formatUpstreamReason,
  formatRetryActivityDetail,
  installAgentRecoveryBridge,
};
