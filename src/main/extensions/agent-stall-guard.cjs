'use strict';

// Accurate stall detection for background sub-agents.
// Fixes false-positive "子 Agent 进展停滞" (AGENT_STALLED) alerts caused by:
// 1. Missing activity refreshes on `conversation-message` (text_delta /
//    tool_result_delta) and `tool-status` (tool_use_end) events.
// 2. Too-short 120s threshold while a child is legitimately running a long
//    shell/build/render tool (foreground bash timeout is 300s) or waiting on a
//    slow reasoning model / proxy (ApiClient streamIdleTimeout is 300s).
// 3. Not checking live adapter heartbeats or active transient stream recovery.

const RUNNING_STALL_THRESHOLD_MS = 330_000;      // 5m 30s (above 300s API streamIdleTimeout)
const INFLIGHT_TOOL_STALL_THRESHOLD_MS = 420_000; // 7m 00s (above 300s foreground bash timeout)
const WAITING_INPUT_STALL_THRESHOLD_MS = 120_000; // 2m 00s (fast alert for genuinely idle oneShot children)
const ZERO_PROGRESS_WAITING_STALL_MS = 45_000;    // 45s fast-fail for oneShot children stuck in waiting_input with 0 output & 0 tools

function toFiniteMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

function getRecoveryController() {
  try {
    return require('./transient-stream-recovery.cjs');
  } catch {
    return null;
  }
}

function installChildProgressListeners(agentManager) {
  if (!agentManager || !agentManager.sessionManager || agentManager._shineStallProgressInstalled) {
    return () => {};
  }
  agentManager._shineStallProgressInstalled = true;
  const sm = agentManager.sessionManager;

  const onConversationMessage = (sessionId, message) => {
    try {
      const agentId = agentManager.childToAgent?.get?.(sessionId);
      if (!agentId) return;
      const ts = message?.timestamp || new Date().toISOString();
      agentManager.oneShotDetector?.recordActivityAt?.(agentId, ts);
      const role = message?.role;
      const hasOutput = (typeof message?.content === 'string' && message.content.trim().length > 0)
        || (typeof message?.toolResult === 'string' && message.toolResult.trim().length > 0)
        || (typeof message?.thinkingText === 'string' && message.thinkingText.trim().length > 0);
      if (hasOutput && (role === 'assistant' || role === 'tool_result')) {
        agentManager.oneShotDetector?.recordOutputAt?.(agentId, ts);
      }
    } catch {}
  };

  const onToolStatus = (sessionId) => {
    try {
      const agentId = agentManager.childToAgent?.get?.(sessionId);
      if (!agentId) return;
      agentManager.oneShotDetector?.recordActivityAt?.(agentId, new Date().toISOString());
    } catch {}
  };

  sm.on?.('conversation-message', onConversationMessage);
  sm.on?.('tool-status', onToolStatus);

  const detach = () => {
    try { sm.off?.('conversation-message', onConversationMessage); } catch {}
    try { sm.off?.('tool-status', onToolStatus); } catch {}
    agentManager._shineStallProgressInstalled = false;
  };

  if (typeof agentManager.cleanup === 'function' && !agentManager._shineStallCleanupWrapped) {
    const origCleanup = agentManager.cleanup.bind(agentManager);
    agentManager._shineStallCleanupWrapped = true;
    agentManager.cleanup = () => {
      detach();
      return origCleanup();
    };
  }

  return detach;
}

function inspectChildRuntimeProgress(agentManager, agentId, agent, options = {}) {
  const sm = agentManager?.sessionManager;
  const childSessionId = agent?.childSessionId;
  const childSession = childSessionId ? sm?.getSession?.(childSessionId) : null;
  const recovery = options.recoveryController || getRecoveryController();

  const isRecovering = Boolean(childSessionId && recovery?.isRecovering?.(childSessionId));

  let hasInFlightTool = false;
  const activeToolNames = [];
  let latestActivityMs = Math.max(
    toFiniteMs(agentManager?.oneShotDetector?.getActivityAt?.(agentId)),
    toFiniteMs(agent?.info?.createdAt),
  );

  // 1. Check SessionManagerV2.toolExecutionTimers for any active tool on this child session.
  const timers = sm?.toolExecutionTimers;
  if (timers && typeof timers.values === 'function' && childSessionId) {
    for (const entry of timers.values()) {
      if (entry && entry.sessionId === childSessionId) {
        hasInFlightTool = true;
        if (entry.toolName) activeToolNames.push(String(entry.toolName));
        const started = toFiniteMs(entry.startTime);
        if (started > latestActivityMs) latestActivityMs = started;
      }
    }
  }

  // 2. Inspect live adapter session state (Codex, OpenAI API, Claude SDK, ACP adapters).
  try {
    const adapter = childSession && typeof sm?.resolveAdapter === 'function'
      ? sm.resolveAdapter(childSession.provider)
      : null;
    const native = adapter?.sessions?.get?.(childSessionId);
    if (native && typeof native === 'object') {
      // Omit `lastServerEventAt` so silent Codex keepalive frames cannot mask a stalled child.
      for (const field of ['lastSubstantiveEventAt', 'lastActivityAt', 'lastOutputAt', 'lastEventAt']) {
        const ms = toFiniteMs(native[field]);
        if (ms > latestActivityMs) latestActivityMs = ms;
      }
      if (native.activeToolCalls && native.activeToolCalls.size > 0) {
        hasInFlightTool = true;
      }
      if (native.activeToolUseIds && native.activeToolUseIds.size > 0) {
        hasInFlightTool = true;
      }
      if (native.agentLoop) {
        const loopState = typeof native.agentLoop.getState === 'function'
          ? native.agentLoop.getState()
          : native.agentLoop.state;
        if (loopState === 'executing_tools') hasInFlightTool = true;
        if (native.agentLoop.activeToolAbortControllers && native.agentLoop.activeToolAbortControllers.size > 0) {
          hasInFlightTool = true;
        }
      }
    }
  } catch {}

  return {
    isRecovering,
    hasInFlightTool,
    activeToolNames,
    latestActivityMs,
  };
}

function evaluateAgentStall(agentManager, agentId, agent, sessionStatus, options = {}) {
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const progress = inspectChildRuntimeProgress(agentManager, agentId, agent, options);

  // Sync fresher adapter/tool timestamps back into oneShotDetector so getAgentStatus reflects reality.
  const recordedMs = toFiniteMs(agentManager?.oneShotDetector?.getActivityAt?.(agentId));
  if (progress.latestActivityMs > recordedMs && progress.latestActivityMs <= now + 5000) {
    try {
      agentManager?.oneShotDetector?.recordActivityAt?.(agentId, new Date(progress.latestActivityMs).toISOString());
    } catch {}
  }

  if (progress.isRecovering) {
    try {
      agentManager?.oneShotDetector?.recordActivityAt?.(agentId, new Date(now).toISOString());
    } catch {}
    return {
      suppress: true,
      reason: 'transient_recovery_active',
      elapsedMs: 0,
      thresholdMs: RUNNING_STALL_THRESHOLD_MS,
      ...progress,
    };
  }

  const isWaitingInput = sessionStatus === 'waiting_input';

  // Persistent (non-oneShot) agents explicitly marked idle after turn_complete are waiting for parent work, not stalled.
  if (isWaitingInput && !agent?.oneShot && agentManager?.agentIdleFlags?.get?.(agentId) === true) {
    return {
      suppress: true,
      reason: 'persistent_agent_idle',
      elapsedMs: progress.latestActivityMs ? Math.max(0, now - progress.latestActivityMs) : 0,
      thresholdMs: WAITING_INPUT_STALL_THRESHOLD_MS,
      ...progress,
    };
  }

  const hasRecordedOutput = toFiniteMs(agentManager?.oneShotDetector?.getOutputAt?.(agentId)) > 0;
  const zeroProgressWaiting = Boolean(
    isWaitingInput
    && agent?.oneShot
    && !progress.hasInFlightTool
    && !hasRecordedOutput
  );

  const thresholdMs = isWaitingInput
    ? (zeroProgressWaiting
      ? (options.zeroProgressWaitingThresholdMs ?? Math.min(options.waitingInputThresholdMs ?? WAITING_INPUT_STALL_THRESHOLD_MS, ZERO_PROGRESS_WAITING_STALL_MS))
      : (options.waitingInputThresholdMs ?? WAITING_INPUT_STALL_THRESHOLD_MS))
    : (progress.hasInFlightTool
      ? (options.inFlightToolThresholdMs ?? INFLIGHT_TOOL_STALL_THRESHOLD_MS)
      : (options.runningThresholdMs ?? RUNNING_STALL_THRESHOLD_MS));

  if (!progress.latestActivityMs) {
    return {
      suppress: true,
      reason: 'no_timestamp',
      elapsedMs: 0,
      thresholdMs,
      ...progress,
    };
  }

  const elapsedMs = Math.max(0, now - progress.latestActivityMs);
  if (elapsedMs < thresholdMs) {
    return {
      suppress: true,
      reason: progress.hasInFlightTool ? 'in_flight_tool_running' : 'below_threshold',
      elapsedMs,
      thresholdMs,
      ...progress,
    };
  }

  return {
    suppress: false,
    reason: 'stalled',
    zeroProgress: zeroProgressWaiting,
    elapsedMs,
    thresholdMs,
    ...progress,
  };
}

module.exports = {
  RUNNING_STALL_THRESHOLD_MS,
  INFLIGHT_TOOL_STALL_THRESHOLD_MS,
  WAITING_INPUT_STALL_THRESHOLD_MS,
  ZERO_PROGRESS_WAITING_STALL_MS,
  installChildProgressListeners,
  inspectChildRuntimeProgress,
  evaluateAgentStall,
};
