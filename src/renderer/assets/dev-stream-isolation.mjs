/**
 * Multi-window / multi-session streaming isolation helpers for renderer stores
 * and Markdown rendering.
 */

const STREAMING_SINGLE_DELAY_MS = 60;
const STREAMING_MULTI_DELAY_MS = 110;
const STREAMING_HIDDEN_DELAY_MS = 180;
const STANDALONE_WINDOW_PREFIX = '#/session-chat-window';

/**
 * Extract scoped sessionId when running inside a standalone SessionChatWindow
 * (`#/session-chat-window?sessionId=...`), or null in the main workspace window.
 *
 * @param {string} [hash]
 * @returns {string | null}
 */
export function getScopedWindowSessionId(hash) {
  const rawHash = typeof hash === 'string'
    ? hash
    : (typeof window !== 'undefined' ? window.location?.hash || '' : '');
  if (!rawHash || !rawHash.startsWith(STANDALONE_WINDOW_PREFIX)) return null;
  const queryIndex = rawHash.indexOf('?');
  if (queryIndex < 0) return null;
  const params = new URLSearchParams(rawHash.slice(queryIndex + 1));
  const sessionId = params.get('sessionId');
  return sessionId ? sessionId.trim() || null : null;
}

/**
 * Decide whether the current renderer window should process a session-scoped
 * IPC event. Standalone session windows drop events for unrelated sessions
 * before any markdown/store work executes.
 *
 * @param {string | null | undefined} eventSessionId
 * @param {string | null} [scopedSessionId]
 * @returns {boolean}
 */
export function shouldAcceptSessionEvent(eventSessionId, scopedSessionId) {
  const scope = scopedSessionId === undefined ? getScopedWindowSessionId() : scopedSessionId;
  if (!scope) return true;
  if (!eventSessionId) return false;
  return eventSessionId === scope;
}

/**
 * Compute adaptive delta batching flush delay so concurrent streams coalesce
 * aggressively without choking frame budgets.
 *
 * @param {object} [options]
 * @param {number} [options.activeStreamCount=1]
 * @param {boolean} [options.isHidden=false]
 * @param {number} [options.singleMs=60]
 * @param {number} [options.multiMs=110]
 * @param {number} [options.hiddenMs=180]
 * @returns {number}
 */
export function resolveAdaptiveDeltaFlushDelay({
  activeStreamCount = 1,
  isHidden = false,
  singleMs = STREAMING_SINGLE_DELAY_MS,
  multiMs = STREAMING_MULTI_DELAY_MS,
  hiddenMs = STREAMING_HIDDEN_DELAY_MS
} = {}) {
  if (isHidden) return hiddenMs;
  if (activeStreamCount >= 2) return multiMs;
  return singleMs;
}
