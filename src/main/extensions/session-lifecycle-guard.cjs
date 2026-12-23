'use strict';

// Hardens desktop session lifecycle & concurrency accounting:
// 1. Local standalone edition does not impose hosted SaaS concurrent session caps
//    (default maxSessions = -1 / unlimited; optional SHINEAI_MAX_SESSIONS override),
//    and never downgrades to anonymous=5 on auth-state-changed/logout.
// 2. Replaces drift-prone integer counting with live executing-session reconciliation
//    (counting only actually executing `running`/`starting` sessions, never idle/waiting_input).
// 3. Makes terminateSession / abortSession / delete cleanup idempotent and resilient:
//    never fails with "Session <id> not found" when a session only exists in DB or its
//    adapter runtime already exited, always persists terminal status + ended_at, and
//    allows aborting stuck `starting` sessions cleanly.
// 4. Reconciles resumed session status against real runtime state instead of stamping
//    idle resumed sessions as `running` in SQLite.

const EXECUTING_STATUSES = new Set(['running', 'starting']);
const TERMINAL_STATUSES = new Set(['completed', 'terminated', 'error', 'interrupted']);

function resolveLocalMaxSessions(env = process.env) {
  const raw = env && typeof env.SHINEAI_MAX_SESSIONS === 'string' ? env.SHINEAI_MAX_SESSIONS.trim() : '';
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed) && (parsed === -1 || parsed >= 1)) {
      return parsed;
    }
  }
  return -1;
}

function countLiveExecutingSessions(sessionManager) {
  if (!sessionManager || typeof sessionManager.getAllSessions !== 'function') return null;
  try {
    const all = sessionManager.getAllSessions();
    if (!Array.isArray(all)) return null;
    let count = 0;
    for (const s of all) {
      if (!s || s.config?.internal) continue;
      if (EXECUTING_STATUSES.has(s.status)) count += 1;
    }
    return count;
  } catch {
    return null;
  }
}

function hardenConcurrencyGuard(guard, options = {}) {
  if (!guard || typeof guard !== 'object') return guard;
  if (guard.__shineLifecycleHardened) {
    if (options.sessionManager) guard.bindSessionManager(options.sessionManager);
    return guard;
  }

  const env = options.env || process.env;
  let boundSessionManager = options.sessionManager || null;
  const trackedIds = new Set();
  let anonymousCount = 0;

  // Respect explicit finite config ONLY if caller explicitly passed a custom positive override
  // via options.maxSessions; otherwise default to local unlimited (-1) or SHINEAI_MAX_SESSIONS.
  const initialMax = Number.isInteger(options.maxSessions)
    ? options.maxSessions
    : resolveLocalMaxSessions(env);
  if (guard.config && typeof guard.config === 'object') {
    guard.config.maxSessions = initialMax;
  } else {
    guard.config = { maxSessions: initialMax, minMemoryMB: process.platform === 'darwin' ? 256 : 512, maxCpuPercent: 90 };
  }

  const getCurrentActiveCount = () => {
    const live = countLiveExecutingSessions(boundSessionManager);
    if (live !== null) {
      guard.activeSessions = live;
      return live;
    }
    const count = trackedIds.size + anonymousCount;
    guard.activeSessions = count;
    return count;
  };

  guard.bindSessionManager = (sessionManager) => {
    boundSessionManager = sessionManager || null;
    getCurrentActiveCount();
  };

  guard.applyUserPlan = () => {
    const maxSessions = Number.isInteger(options.maxSessions)
      ? options.maxSessions
      : resolveLocalMaxSessions(env);
    guard.updateConfig({ maxSessions });
  };

  guard.registerSession = (sessionId) => {
    if (typeof sessionId === 'string' && sessionId.trim()) {
      trackedIds.add(sessionId.trim());
    } else if (!boundSessionManager) {
      anonymousCount += 1;
    }
    getCurrentActiveCount();
  };

  guard.unregisterSession = (sessionId) => {
    if (typeof sessionId === 'string' && sessionId.trim()) {
      trackedIds.delete(sessionId.trim());
    } else if (!boundSessionManager && anonymousCount > 0) {
      anonymousCount -= 1;
    }
    getCurrentActiveCount();
  };

  guard.getActiveSessionCount = () => getCurrentActiveCount();

  guard.canCreateSession = () => {
    const max = guard.config?.maxSessions ?? -1;
    if (max < 0) return true;
    return getCurrentActiveCount() < max;
  };

  guard.checkResources = () => {
    const snap = typeof guard.getMemorySnapshot === 'function'
      ? guard.getMemorySnapshot()
      : { availableMemMB: 4096, memoryUsagePercent: 0 };
    const availableMemMB = snap.availableMemMB;
    const memoryUsagePercent = snap.memoryUsagePercent;
    const currentSessions = getCurrentActiveCount();
    const maxSessions = guard.config?.maxSessions ?? -1;

    if (maxSessions >= 0 && currentSessions >= maxSessions) {
      return {
        canCreate: false,
        reason: `当前正在运行的会话已达上限（${maxSessions}）。请等待或停止部分运行中的会话后再试`,
        currentSessions,
        maxSessions,
        memoryUsagePercent,
        availableMemMB,
      };
    }

    const minMemoryMB = guard.config?.minMemoryMB ?? 256;
    if (Number.isFinite(availableMemMB) && availableMemMB < minMemoryMB) {
      return {
        canCreate: false,
        reason: `可用内存不足（约 ${Math.round(availableMemMB)} MB，需要至少 ${minMemoryMB} MB）`,
        currentSessions,
        maxSessions,
        memoryUsagePercent,
        availableMemMB,
      };
    }

    return {
      canCreate: true,
      currentSessions,
      maxSessions,
      memoryUsagePercent,
      availableMemMB,
    };
  };

  guard.shouldWarnResources = () => {
    const snap = typeof guard.getMemorySnapshot === 'function'
      ? guard.getMemorySnapshot()
      : { memoryUsagePercent: 0 };
    if (snap.memoryUsagePercent > 85) {
      return { warn: true, message: `High memory usage: ${Math.round(snap.memoryUsagePercent)}%` };
    }
    const max = guard.config?.maxSessions ?? -1;
    const current = getCurrentActiveCount();
    if (max >= 0 && current >= 0.8 * max) {
      return { warn: true, message: `Approaching session limit: ${current}/${max}` };
    }
    return { warn: false };
  };

  guard.__shineLifecycleHardened = true;
  return guard;
}

function persistTerminalStatus(database, sessionId, status) {
  if (!database || typeof database.updateSession !== 'function') return;
  try {
    database.updateSession(sessionId, { status });
  } catch (err) {
    console.warn('[SessionLifecycle] updateSession failed for', sessionId, err?.message || err);
  }
}

function terminateDetachedSession(sessionManager, sessionId, options = {}) {
  const db = sessionManager?.database;
  let dbSession = null;
  try {
    dbSession = db?.getSession?.(sessionId) || null;
  } catch {}
  const targetStatus = options?.reason === 'user_termination' || options?.reason === 'manual_termination'
    ? 'terminated'
    : 'completed';
  if (dbSession) {
    if (dbSession.status !== targetStatus) {
      persistTerminalStatus(db, sessionId, targetStatus);
      if (!dbSession.config?.internal && typeof sessionManager?.emit === 'function') {
        try { sessionManager.emit('status-change', sessionId, targetStatus); } catch {}
      }
    }
  }
  try { sessionManager?.invalidateSessionsCache?.(); } catch {}
  return { detached: true, existedInDb: Boolean(dbSession), status: targetStatus };
}

async function safeIpcTerminateSession({
  sessionManager,
  database,
  concurrencyGuard,
  stopTeams,
  sessionId,
  reason = 'user_termination',
} = {}) {
  const id = String(sessionId || '').trim();
  if (!id) return { success: false, error: 'Missing sessionId' };

  try { stopTeams?.(id); } catch {}

  const memSession = sessionManager?.getSession?.(id) || null;
  if (memSession) {
    let runtimeFailed = false;
    try {
      await sessionManager.terminateSession(id, { reason });
    } catch (err) {
      runtimeFailed = true;
      console.warn('[IPC] SESSION_TERMINATE: runtime terminate failed, forcing archive:', id, err?.message || err);
    }
    // Ensure in-memory status matches DB `terminated` status (avoid memory="completed" vs DB="terminated" drift)
    if (runtimeFailed || (reason === 'user_termination' && memSession.status !== 'terminated')) {
      try {
        memSession.status = 'terminated';
        if (!memSession.endedAt) memSession.endedAt = new Date().toISOString();
      } catch {}
      if (!memSession.config?.internal && typeof sessionManager?.emit === 'function') {
        try { sessionManager.emit('status-change', id, 'terminated'); } catch {}
      }
    }
  } else {
    // Session exists only in DB (e.g. stale after restart or already unloaded from memory):
    // archive cleanly in DB and broadcast status-change without failing with "Session not found".
    let dbSession = null;
    try { dbSession = database?.getSession?.(id) || null; } catch {}
    if (dbSession && !dbSession.config?.internal && typeof sessionManager?.emit === 'function') {
      try { sessionManager.emit('status-change', id, 'terminated'); } catch {}
    }
  }

  persistTerminalStatus(database, id, 'terminated');
  try { concurrencyGuard?.unregisterSession?.(id); } catch {}
  try { sessionManager?.invalidateSessionsCache?.(); } catch {}
  return { success: true };
}

async function safeAbortSession(sessionManager, sessionId, options = {}) {
  const id = String(sessionId || '').trim();
  if (!id || !sessionManager) return { success: true, alreadyStopped: true };

  const memSession = sessionManager.sessions?.get?.(id) || sessionManager.getSession?.(id) || null;
  if (!memSession) {
    // Not loaded in memory: reconcile stale DB `running`/`starting` row instead of throwing "Session not found".
    const db = options.database || sessionManager.database;
    let dbSession = null;
    try { dbSession = db?.getSession?.(id) || null; } catch {}
    if (dbSession && EXECUTING_STATUSES.has(dbSession.status)) {
      persistTerminalStatus(db, id, 'interrupted');
      if (!dbSession.config?.internal && typeof sessionManager.emit === 'function') {
        try { sessionManager.emit('status-change', id, 'interrupted'); } catch {}
      }
      try { sessionManager.invalidateSessionsCache?.(); } catch {}
      try { options.concurrencyGuard?.unregisterSession?.(id); } catch {}
      return { success: true, reconciledStale: true, status: 'interrupted' };
    }
    return { success: true, alreadyStopped: true };
  }

  if (!EXECUTING_STATUSES.has(memSession.status)) {
    return { success: true, alreadyStopped: true, status: memSession.status };
  }

  const prevStatus = memSession.status;
  try {
    if (sessionManager.goalRuntimeService?.get?.(id)?.status === 'active') {
      sessionManager.goalRuntimeService.pause(id);
    }
  } catch {}
  try { sessionManager.dropQueuedGoalRuntimeMessages?.(id, memSession); } catch {}

  try {
    sessionManager.emit?.('activity', id, {
      id: `abort-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      sessionId: id,
      timestamp: new Date().toISOString(),
      type: 'user_input',
      detail: 'User interrupted AI',
      metadata: { reason: 'user_abort' },
    });
  } catch {}

  const adapter = typeof sessionManager.resolveAdapter === 'function'
    ? sessionManager.resolveAdapter(memSession.provider)
    : null;

  if (prevStatus === 'starting') {
    // Stopping a session stuck in `starting`: abort turn if supported, otherwise settle cleanly to `interrupted`
    // so it leaves `运行中` immediately instead of staying stuck as a yellow-dot ghost.
    try {
      if (adapter && typeof adapter.abortCurrentTurn === 'function') {
        await adapter.abortCurrentTurn(id);
      }
    } catch (err) {
      console.warn('[SessionLifecycle] abortCurrentTurn on starting session failed:', id, err?.message || err);
    }
    if (memSession.status === 'starting') {
      try {
        if (adapter && typeof adapter.terminateSession === 'function') {
          await adapter.terminateSession(id, 'user_abort');
        }
      } catch {}
      memSession.status = 'interrupted';
      persistTerminalStatus(options.database || sessionManager.database, id, 'interrupted');
      try { sessionManager.emit?.('status-change', id, 'interrupted'); } catch {}
      try { sessionManager.invalidateSessionsCache?.(); } catch {}
      try { options.concurrencyGuard?.unregisterSession?.(id); } catch {}
    }
    return { success: true, status: memSession.status };
  }

  try {
    if (adapter && typeof adapter.abortCurrentTurn === 'function') {
      await adapter.abortCurrentTurn(id);
    }
  } catch (err) {
    console.warn('[SessionLifecycle] abortCurrentTurn failed, settling session cleanly:', id, err?.message || err);
    memSession.status = 'waiting_input';
    persistTerminalStatus(options.database || sessionManager.database, id, 'waiting_input');
    try { sessionManager.emit?.('status-change', id, 'waiting_input'); } catch {}
    try { sessionManager.invalidateSessionsCache?.(); } catch {}
  }

  return { success: true, status: memSession.status };
}

function resolvePersistedResumedStatus(sessionManager, sessionId, readyResult) {
  const memStatus = sessionManager?.getSession?.(sessionId)?.status;
  const candidate = memStatus || readyResult?.status;
  if (candidate && candidate !== 'starting' && !TERMINAL_STATUSES.has(candidate)) {
    return candidate;
  }
  return 'waiting_input';
}

async function cleanupFailedResume({ sessionManager, database, concurrencyGuard, sessionId } = {}) {
  const id = String(sessionId || '').trim();
  if (!id) return;
  try {
    if (sessionManager?.getSession?.(id)) {
      await sessionManager.terminateSession(id, { reason: 'resume_failed' });
    }
  } catch {}
  try { sessionManager?.removeSession?.(id); } catch {}
  persistTerminalStatus(database, id, 'interrupted');
  try { concurrencyGuard?.unregisterSession?.(id); } catch {}
  try { sessionManager?.invalidateSessionsCache?.(); } catch {}
}

module.exports = {
  EXECUTING_STATUSES,
  TERMINAL_STATUSES,
  resolveLocalMaxSessions,
  countLiveExecutingSessions,
  hardenConcurrencyGuard,
  terminateDetachedSession,
  safeIpcTerminateSession,
  safeAbortSession,
  resolvePersistedResumedStatus,
  cleanupFailedResume,
};
