/**
 * Per-session delta coalescing helpers for main-process IPC streaming.
 *
 * Groups high-frequency token chunks (assistant text, thinking deltas, tool
 * results) so two or more concurrent sessions do not flood Electron IPC.
 */

const DEFAULT_DELTA_DELAY_MS = 32;

const SCOPED_SESSION_CHANNELS = new Set([
  'session:activity',
  'session:intervention',
  'session:conversation-message',
  'session:tool-status',
  'session:token-update',
  'session:context-update',
  'session:todos-update',
  'session:init-data'
]);

/**
 * Filter high-frequency session-scoped broadcasts for standalone SessionChatWindows
 * so an active stream in session A never wakes or floods window B.
 *
 * @param {string} channel
 * @param {unknown[]} args
 * @param {string | null | undefined} scopedSessionId
 * @returns {boolean}
 */
function shouldDeliverSessionBroadcast(channel, args, scopedSessionId) {
  if (!scopedSessionId || !SCOPED_SESSION_CHANNELS.has(channel)) return true;
  return Boolean(args && args[0] === scopedSessionId);
}

function appendText(previous, addition) {
  const chunk = typeof addition === 'string' ? addition : addition == null ? '' : String(addition);
  return (previous || '') + chunk;
}

/**
 * Create a single-channel per-session delta buffer and flush scheduler.
 *
 * @param {object} options
 * @param {number} [options.delayMs=32]
 * @param {(sessionId: string, payload: object) => void} options.onFlush
 */
function createChannelCoalescer({ delayMs = DEFAULT_DELTA_DELAY_MS, onFlush }) {
  const buffers = new Map();
  const timers = new Map();

  function cancelTimer(sessionId) {
    const timer = timers.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(sessionId);
    }
  }

  function flush(sessionId) {
    cancelTimer(sessionId);
    const entry = buffers.get(sessionId);
    if (!entry) return false;
    buffers.delete(sessionId);
    const payload = {
      ...entry.lastMsg,
      content: entry.text
    };
    if (entry.hasToolResult) {
      payload.toolResult = entry.toolResult;
    }
    onFlush(sessionId, payload);
    return true;
  }

  function queue(sessionId, msg) {
    if (!sessionId || !msg) return;
    const existing = buffers.get(sessionId);
    const hasToolResult = Object.prototype.hasOwnProperty.call(msg, 'toolResult');
    if (existing) {
      existing.text = appendText(existing.text, msg.content);
      if (hasToolResult || existing.hasToolResult) {
        existing.toolResult = appendText(existing.toolResult, msg.toolResult);
        existing.hasToolResult = true;
      }
      existing.lastMsg = msg;
    } else {
      buffers.set(sessionId, {
        text: appendText('', msg.content),
        toolResult: hasToolResult ? appendText('', msg.toolResult) : '',
        hasToolResult,
        lastMsg: msg
      });
    }
    if (!timers.has(sessionId)) {
      const timer = setTimeout(() => flush(sessionId), delayMs);
      if (typeof timer.unref === 'function') timer.unref();
      timers.set(sessionId, timer);
    }
  }

  function clear(sessionId) {
    cancelTimer(sessionId);
    buffers.delete(sessionId);
  }

  function clearAll() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    buffers.clear();
  }

  function pendingCount() {
    return buffers.size;
  }

  return { queue, flush, clear, clearAll, pendingCount };
}

module.exports = {
  DEFAULT_DELTA_DELAY_MS,
  SCOPED_SESSION_CHANNELS,
  createChannelCoalescer,
  shouldDeliverSessionBroadcast
};
