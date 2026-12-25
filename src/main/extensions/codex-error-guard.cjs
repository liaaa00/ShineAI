'use strict';

// Guards CodexAdapter error & reconnect lifecycle:
// 1) Codex app-server sends `Reconnecting... 1/5` .. `5/5` when STARTING each
//    retry attempt (with `willRetry: true`), NOT after attempt 5 fails. Only
//    finalize reconnect failure when `willRetry === false` or `attempt > maxAttempts`.
// 2) Deduplicate identical system error messages emitted within a short window
//    across v2 `error`, legacy `codex/event/error`, and `turn/completed(failed)`
//    so one failed turn produces one clear message instead of 4-5 duplicates.

const DEFAULT_ERROR_DEDUP_WINDOW_MS = 15_000;

function normalizeCodexErrorKey(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';
  text = text
    .replace(/^(?:❌\s*Codex\s*重连失败[^。\n]*[。\n]*\s*(?:错误摘要[：:]\s*)?)/i, '')
    .replace(/^(?:⚠️\s*Codex\s*请求失败[：:]\s*)/i, '')
    .replace(/^(?:Codex\s*错误[：:]\s*)/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return text.slice(0, 300);
}

function shouldFinalizeCodexReconnect(session, { attempt = 0, maxAttempts = 5, willRetry } = {}) {
  const s = Number.isFinite(Number(attempt)) ? Number(attempt) : 0;
  const o = Number.isFinite(Number(maxAttempts)) && Number(maxAttempts) > 0 ? Number(maxAttempts) : 5;
  if (session && typeof session === 'object' && s > 0) {
    session._codexReconnectAttempts = Math.max(Number(session._codexReconnectAttempts) || 0, s);
    session._codexLastReconnectAt = Date.now();
  }
  if (willRetry === false) return true;
  if (willRetry === true) return false;
  // Without an explicit `willRetry` flag, `attempt === maxAttempts` (e.g. 5/5)
  // still represents the final retry attempt in progress; wait for Codex's
  // terminal `error` / `turn/completed(failed)` event unless attempt exceeds max.
  return s > o;
}

function shouldSuppressDuplicateCodexError(session, rawMessage, now = Date.now(), windowMs = DEFAULT_ERROR_DEDUP_WINDOW_MS) {
  if (!session || typeof session !== 'object') return false;
  const key = normalizeCodexErrorKey(rawMessage);
  if (!key) return false;
  const prev = session._lastCodexErrorNotice;
  if (prev && prev.key === key && now - prev.at >= 0 && now - prev.at <= windowMs) {
    return true;
  }
  session._lastCodexErrorNotice = { key, at: now };
  return false;
}

function resetCodexTurnErrorState(session) {
  if (!session || typeof session !== 'object') return;
  session._codexReconnectAttempts = 0;
  session._codexLastReconnectAt = 0;
  session._lastCodexErrorNotice = null;
}

module.exports = {
  DEFAULT_ERROR_DEDUP_WINDOW_MS,
  normalizeCodexErrorKey,
  shouldFinalizeCodexReconnect,
  shouldSuppressDuplicateCodexError,
  resetCodexTurnErrorState,
};
