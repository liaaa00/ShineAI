'use strict';

// Seamless recovery for transient upstream/gateway stream interruptions
// (e.g. HTTP 499, 502, 503, 504, transient 429, overloaded, socket resets).
// Never suppresses real auth/billing/validation/context errors or user aborts.

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_DELAYS_MS = [1500, 3000, 6000];
const EXHAUSTED_PREFIX_ZH = '⚠️ 上游服务连接连续中断';
const EXHAUSTED_PREFIX_EN = '⚠️ Upstream connection interrupted repeatedly';

const NON_RETRYABLE_RE = [
  /(?:^|(?:HTTP|API\s+Error|status(?:\s+code)?|error|code)\s*[:=]?\s*)(?:400|401|402|403|404|405|409|410|413|415|422)\b/i,
  /\binvalid_request_error\b/i,
  /\bauthentication_error\b/i,
  /\bpermission_error\b/i,
  /\bbilling_error\b/i,
  /\binsufficient_quota\b/i,
  /\bquota\s*(?:exceeded|exhausted|limit)\b/i,
  /\bcredit\s*balance\b/i,
  /\bpayment\s*required\b/i,
  /\binvalid\s*api\s*key\b/i,
  /\bunauthorized\b/i,
  /\bforbidden\b/i,
  /\bnot\s*logged\s*in\b/i,
  /\brequires\s+adaptive\s+thinking\b/i,
  /\bcontext[_\s-]*(?:length|window)[_\s-]*exceeded\b/i,
  /\bprompt\s+is\s+too\s+long\b/i,
  /\bthinking\s+block\b/i,
  /\bassistant\s+history\s+corrupt/i,
  /\bUserAbort\b/i,
  /\bAbortError\b/i,
  /\buser_abort\b/i,
  /\bENOENT\b/,
  /\bEACCES\b/,
  /\bEPERM\b/,
  /拒绝访问|os error 5/i,
];

const HTTP_TRANSIENT_CODES = new Map([
  ['499', { zh: '上游连接瞬时中断', en: 'Upstream connection closed' }],
  ['408', { zh: '上游请求超时', en: 'Upstream request timed out' }],
  ['429', { zh: '上游短暂限流', en: 'Upstream rate limited briefly' }],
  ['500', { zh: '上游服务短暂异常', en: 'Upstream internal error' }],
  ['502', { zh: '上游网关错误', en: 'Upstream bad gateway' }],
  ['503', { zh: '上游服务暂不可用', en: 'Upstream temporarily unavailable' }],
  ['504', { zh: '上游网关超时', en: 'Upstream gateway timeout' }],
  ['520', { zh: '上游网关未知异常', en: 'Upstream gateway error' }],
  ['521', { zh: '上游源站暂不可达', en: 'Upstream origin unreachable' }],
  ['522', { zh: '上游连接超时', en: 'Upstream connection timed out' }],
  ['523', { zh: '上游源站不可达', en: 'Upstream origin unreachable' }],
  ['524', { zh: '上游响应超时', en: 'Upstream response timed out' }],
  ['529', { zh: '上游服务过载', en: 'Upstream overloaded' }],
]);

const NETWORK_TRANSIENT_PATTERNS = [
  { re: /\b(?:temporarily\s+at\s+capacity|model\s+is\s+(?:temporarily\s+)?at\s+capacity|server\s+(?:is\s+)?(?:temporarily\s+)?(?:overloaded|at\s+capacity))\b/i, code: '529', zh: '上游模型暂时满载', en: 'Selected model temporarily at capacity' },
  { re: /\boverloaded(?:_error)?\b/i, code: '529', zh: '上游服务暂时过载', en: 'Upstream temporarily overloaded' },
  { re: /\bbad\s*gateway\b/i, code: '502', zh: '上游网关错误', en: 'Upstream bad gateway' },
  { re: /\bservice\s+unavailable\b/i, code: '503', zh: '上游服务暂不可用', en: 'Upstream temporarily unavailable' },
  { re: /\bgateway\s+time[\s-]*out\b/i, code: '504', zh: '上游网关超时', en: 'Upstream gateway timeout' },
  { re: /\bclient\s+closed\s+request\b/i, code: '499', zh: '上游连接瞬时中断', en: 'Upstream connection closed' },
  { re: /\b(?:idle\s+timeout\s+waiting\s+for\s+SSE|stream\s+idle\s+timeout)\b/i, code: 'sse_timeout', zh: '上游流式响应空闲超时', en: 'Upstream SSE stream idle timeout', sseIdleTimeout: true },
  { re: /\b(?:stream\s+disconnected\s+before\s+completion|stream\s+closed\s+before\s+response\.completed|connection\s+closed\s+before\s+(?:message|response)\s+completed)\b/i, code: 'network', zh: '上游流式连接中断', en: 'Upstream stream disconnected before completion' },
  { re: /\b(?:ECONNRESET|ECONNABORTED|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)\b/i, code: 'network', zh: '上游网络连接中断', en: 'Upstream network interrupted' },
  { re: /\b(?:socket\s+hang\s+up|connection\s+reset|premature\s+close|stream\s+closed\s+prematurely|unexpected\s+eof|other\s+side\s+closed|terminated)\b/i, code: 'network', zh: '上游流式连接中断', en: 'Upstream stream interrupted' },
  { re: /\b(?:ETIMEDOUT|request\s+timed\s+out|timed\s+out|network\s+error|fetch\s+failed)\b/i, code: 'network', zh: '上游网络请求超时', en: 'Upstream network timed out' },
];

function extractErrorText(input) {
  if (!input) return '';
  if (typeof input === 'string') return input.trim();
  if (typeof input === 'object') {
    const parts = [];
    for (const key of ['message', 'result', 'error', 'additionalDetails', 'detail', 'code']) {
      const value = input[key];
      if (typeof value === 'string' && value.trim()) parts.push(value.trim());
      else if (value && typeof value === 'object' && typeof value.message === 'string') parts.push(value.message.trim());
    }
    if (input.httpStatus || input.status) parts.push(`HTTP ${input.httpStatus || input.status}`);
    return parts.join(' ').trim();
  }
  return String(input).trim();
}

function classifyTransientStreamError(input) {
  const text = extractErrorText(input);
  if (!text) return null;
  // Never match long normal assistant prose that happens to discuss HTTP status codes.
  if (text.length > 1200 && !/^(?:API Error:|Error:|⚠️|❌|Stream error)/i.test(text)) return null;

  for (const re of NON_RETRYABLE_RE) {
    if (re.test(text)) return null;
  }

  // Match explicit HTTP error contexts first (e.g. "API Error: 499 status code (no body)", "HTTP 502", "status code 504").
  const httpMatch = text.match(/(?:API\s+Error\s*:\s*|HTTP\s*|status(?:\s+code)?\s*[:=]?\s*|error\s*[:=]?\s*|code\s*[:=]?\s*)(408|429|499|500|502|503|504|520|521|522|523|524|529)\b/i)
    || text.match(/^\s*(408|429|499|500|502|503|504|520|521|522|523|524|529)\b/);
  if (httpMatch) {
    const code = httpMatch[1];
    const meta = HTTP_TRANSIENT_CODES.get(code);
    if (meta) {
      return {
        transient: true,
        code,
        httpStatus: Number(code),
        label: `HTTP ${code}`,
        zhReason: meta.zh,
        enReason: meta.en,
        raw: text.slice(0, 300),
      };
    }
  }

  // Only treat generic network keywords as transient errors when message looks like an error payload.
  const looksLikeError = /^(?:API\s+Error|Error|FetchError|TypeError|SystemError|Stream|⚠️|❌)/i.test(text)
    || /\b(?:error|failed|exception|timeout|timed out|reset|hang up|overloaded|at\s+capacity|unavailable|gateway|closed|eof|ECONN|ETIMEDOUT|EPIPE|UND_ERR)\b/i.test(text);
  if (!looksLikeError) return null;

  for (const entry of NETWORK_TRANSIENT_PATTERNS) {
    if (entry.re.test(text)) {
      return {
        transient: true,
        code: entry.code,
        httpStatus: /^\d{3}$/.test(entry.code) ? Number(entry.code) : null,
        sseIdleTimeout: Boolean(entry.sseIdleTimeout),
        label: /^\d{3}$/.test(entry.code) ? `HTTP ${entry.code}` : '网络中断',
        zhReason: entry.zh,
        enReason: entry.en,
        raw: text.slice(0, 300),
      };
    }
  }

  return null;
}

function buildRecoveryPrompt(info) {
  const codeTag = info?.httpStatus ? `HTTP ${info.httpStatus}` : (info?.code || 'network');
  return [
    '[TRANSIENT_STREAM_RECOVERY]',
    `The previous model response was interrupted by a transient upstream connection error (${codeTag}). This was NOT a tool error or a user cancellation.`,
    'Please check any partial work already saved on disk if needed and seamlessly continue the task from where it stopped. Do not skip the interrupted step, do not repeat already-completed work, and do not apologize for or mention this recovery notice.',
  ].join('\n');
}

function buildManualContinuePrompt() {
  return [
    '[TRANSIENT_STREAM_RECOVERY_MANUAL]',
    'The user requested to continue right after an upstream stream interruption. Please inspect any partial progress already saved and seamlessly continue the interrupted task from where it stopped without repeating finished steps.',
  ].join('\n');
}

function buildExhaustedNotice(info, attempts, zh = true, timeoutSec = null) {
  const codeText = info?.httpStatus ? `HTTP ${info.httpStatus}` : (info?.zhReason || '网络异常');
  if (zh) {
    if (timeoutSec) {
      return `${EXHAUSTED_PREFIX_ZH}（${codeText}，已自动重试 ${attempts} 次，最后一次在 ${timeoutSec} 秒内未收到有效响应），已停止自动等待，请稍后点击下方「继续执行」恢复。`;
    }
    return `${EXHAUSTED_PREFIX_ZH}（${codeText}，已自动重试 ${attempts} 次），请稍后点击下方「继续执行」恢复。`;
  }
  const enCode = info?.httpStatus ? `HTTP ${info.httpStatus}` : (info?.enReason || 'network error');
  if (timeoutSec) {
    return `${EXHAUSTED_PREFIX_EN} (${enCode}, retried ${attempts} times, no valid response within ${timeoutSec}s). Click "Continue" below to resume.`;
  }
  return `${EXHAUSTED_PREFIX_EN} (${enCode}, retried ${attempts} times). Click "Continue" below to resume.`;
}

function parseRuntimeOverrides() {
  const envMax = Number(process.env.SHINEAI_TRANSIENT_RECOVERY_MAX_ATTEMPTS);
  const maxAttempts = Number.isInteger(envMax) && envMax >= 0 && envMax <= 10 ? envMax : DEFAULT_MAX_ATTEMPTS;
  let delays = DEFAULT_DELAYS_MS;
  const rawDelays = process.env.SHINEAI_TRANSIENT_RECOVERY_DELAYS_MS;
  if (typeof rawDelays === 'string' && rawDelays.trim()) {
    const parsed = rawDelays.split(',').map(v => Number(v.trim())).filter(v => Number.isFinite(v) && v >= 0 && v <= 60000);
    if (parsed.length) delays = parsed;
  }
  return { maxAttempts, delays };
}

function createRecoveryController(options = {}) {
  const sessions = new Map();
  const cancelledSessions = new Set();
  const subscribers = new Set();
  const managers = new Map();
  const managerSet = new Set();
  const scheduleTimer = options.setTimeout || setTimeout;
  const cancelTimer = options.clearTimeout || clearTimeout;
  const scheduleWatchdog = options.setResponseTimeout || (options.claudeResponseTimeoutMs !== undefined ? scheduleTimer : setTimeout);
  const cancelWatchdog = options.clearResponseTimeout || (options.claudeResponseTimeoutMs !== undefined ? cancelTimer : clearTimeout);
  const MAX_RECOVERY_SESSIONS = 256;

  function pruneIdleSessions(exceptId) {
    if (sessions.size <= MAX_RECOVERY_SESSIONS) return;
    for (const [sid, entry] of sessions) {
      if (sid === exceptId) continue;
      if (!entry.active && !entry.timer && !entry.responseTimer && !entry.pendingDispatch) {
        sessions.delete(sid);
        cancelledSessions.delete(sid);
        if (sessions.size <= MAX_RECOVERY_SESSIONS) break;
      }
    }
  }

  function config() {
    const env = parseRuntimeOverrides();
    return {
      maxAttempts: Number.isInteger(options.maxAttempts) ? options.maxAttempts : env.maxAttempts,
      delays: Array.isArray(options.delays) && options.delays.length ? options.delays : env.delays,
    };
  }

  function ensure(sessionId) {
    let entry = sessions.get(sessionId);
    if (!entry) {
      entry = {
        sessionId,
        active: false,
        attempt: 0,
        maxAttempts: config().maxAttempts,
        code: null,
        label: null,
        zhReason: null,
        enReason: null,
        mode: null,
        inFlightOnly: false,
        retryAt: null,
        exhausted: false,
        version: 0,
        dispatchToken: 0,
        timer: null,
        responseTimer: null,
        suppressedError: null,
        pendingDispatch: false,
        lastUpdatedAt: null,
      };
      sessions.set(sessionId, entry);
      pruneIdleSessions(sessionId);
    }
    return entry;
  }

  function snapshot(sessionId) {
    const entry = sessions.get(sessionId);
    const maxAttempts = config().maxAttempts;
    if (!entry) {
      return {
        sessionId,
        active: false,
        attempt: 0,
        maxAttempts,
        code: null,
        label: null,
        zhReason: null,
        enReason: null,
        mode: 'resume',
        retryAt: null,
        exhausted: false,
        version: 0,
      };
    }
    return {
      sessionId: entry.sessionId,
      active: Boolean(entry.active),
      attempt: entry.attempt,
      maxAttempts: entry.maxAttempts,
      code: entry.code,
      label: entry.label,
      zhReason: entry.zhReason,
      enReason: entry.enReason,
      mode: entry.mode || 'resume',
      retryAt: entry.retryAt,
      exhausted: Boolean(entry.exhausted),
      version: entry.version,
    };
  }

  function broadcast(sessionId) {
    const state = snapshot(sessionId);
    if (typeof options.onChanged === 'function') {
      try { options.onChanged(state); } catch {}
    }
    for (const listener of subscribers) {
      try { listener(state); } catch {}
    }
    try {
      const electron = require('electron');
      const windows = electron?.BrowserWindow?.getAllWindows?.() || [];
      for (const win of windows) {
        if (!win.isDestroyed()) win.webContents.send('dev:stream-recovery:changed', state);
      }
    } catch {}
  }

  function clearScheduledTimer(entry) {
    if (entry.timer) {
      try { cancelTimer(entry.timer); } catch {}
      entry.timer = null;
    }
    if (entry.responseTimer) {
      try { cancelWatchdog(entry.responseTimer); } catch {}
      try { cancelTimer(entry.responseTimer); } catch {}
      entry.responseTimer = null;
    }
    entry.retryAt = null;
    entry.pendingDispatch = false;
  }

  function resetSession(sessionId, { preserveExhausted = false } = {}) {
    if (!sessionId) return;
    cancelledSessions.delete(sessionId);
    const entry = sessions.get(sessionId);
    if (!entry) return;
    const changed = entry.active || entry.attempt !== 0 || (!preserveExhausted && entry.exhausted) || entry.suppressedError !== null || entry.timer !== null;
    clearScheduledTimer(entry);
    entry.active = false;
    entry.attempt = 0;
    entry.code = null;
    entry.label = null;
    entry.zhReason = null;
    entry.enReason = null;
    entry.mode = null;
    entry.inFlightOnly = false;
    entry.suppressedError = null;
    if (!preserveExhausted) entry.exhausted = false;
    if (changed) {
      entry.dispatchToken += 1;
      entry.version += 1;
      entry.lastUpdatedAt = new Date().toISOString();
      broadcast(sessionId);
    }
  }

  function cancelSession(sessionId) {
    resetSession(sessionId, { preserveExhausted: false });
    cancelledSessions.add(sessionId);
  }

  function markProgress(sessionId) {
    if (!sessionId || cancelledSessions.has(sessionId)) return;
    const entry = sessions.get(sessionId);
    if (!entry) return;
    // Ignore while backoff timer has not fired yet (still waiting to dispatch).
    if (entry.timer) return;
    if (entry.active || entry.attempt > 0 || entry.exhausted || entry.suppressedError) {
      resetSession(sessionId, { preserveExhausted: false });
    }
  }

  function reportInFlightRetry(sessionId, { attempt = 1, maxAttempts = 3, delayMs = 0, error = null, info = null } = {}) {
    if (!sessionId || cancelledSessions.has(sessionId)) return false;
    const resolved = info || classifyTransientStreamError(error) || {
      code: 'network',
      httpStatus: null,
      label: '网络中断',
      zhReason: '上游连接瞬时中断',
      enReason: 'Upstream connection interrupted',
    };
    const entry = ensure(sessionId);
    // Do not clobber a Claude/Codex scheduled continuation timer if one is active.
    if (entry.timer || entry.pendingDispatch) return false;
    entry.active = true;
    entry.inFlightOnly = true;
    entry.mode = 'retry';
    entry.attempt = Math.max(1, Number(attempt) || 1);
    entry.maxAttempts = Math.max(entry.attempt, Number(maxAttempts) || config().maxAttempts || 3);
    entry.code = resolved.code || 'network';
    entry.label = resolved.label || null;
    entry.zhReason = resolved.zhReason || '上游连接瞬时中断';
    entry.enReason = resolved.enReason || 'Upstream connection interrupted';
    entry.retryAt = delayMs > 0 ? Date.now() + Number(delayMs) : null;
    entry.exhausted = false;
    entry.version += 1;
    entry.lastUpdatedAt = new Date().toISOString();
    broadcast(sessionId);
    return true;
  }

  function clearInFlightRetry(sessionId) {
    if (!sessionId) return;
    const entry = sessions.get(sessionId);
    if (!entry || !entry.inFlightOnly) return;
    resetSession(sessionId, { preserveExhausted: false });
  }

  function isRecoveryScheduled(sessionId) {
    const entry = sessions.get(sessionId);
    return Boolean(entry && (entry.timer || entry.pendingDispatch));
  }

  function isRecovering(sessionId) {
    const entry = sessions.get(sessionId);
    return Boolean(entry && (entry.active || entry.timer || entry.pendingDispatch));
  }

  function entryFallbackInfo(entry) {
    if (!entry || (!entry.code && !entry.zhReason && !entry.enReason)) return null;
    const code = entry.code || 'network';
    const httpStatus = /^\d{3}$/.test(String(code)) ? Number(code) : null;
    return {
      transient: true,
      code,
      httpStatus,
      label: entry.label || (httpStatus ? `HTTP ${httpStatus}` : '网络中断'),
      zhReason: entry.zhReason || '上游连接瞬时中断',
      enReason: entry.enReason || 'Upstream connection interrupted',
    };
  }

  function cleanupDeadClaudePipeline(ctx, sessionId) {
    const stream = ctx?.inputStreams?.get?.(sessionId);
    if (stream) {
      try { stream.close?.(); } catch {}
      try { ctx.inputStreams.delete?.(sessionId); } catch {}
    }
    const query = ctx?.sdkQueries?.get?.(sessionId);
    if (query) {
      try { query.close?.(); } catch {}
      try { ctx.sdkQueries.delete?.(sessionId); } catch {}
    }
  }

  function observeClaudeStreamEvent(sessionId, event, accumulatedText = '') {
    if (!sessionId || !event || typeof event !== 'object') return;
    if (cancelledSessions.has(sessionId)) return;
    const entry = sessions.get(sessionId);
    if (!entry || !entry.active || entry.timer || entry.pendingDispatch) return;

    if (event.type === 'content_block_start') {
      const block = event.content_block || event.contentBlock;
      if (block?.type === 'tool_use') {
        markProgress(sessionId);
      }
      return;
    }

    if (event.type === 'content_block_delta') {
      const delta = event.delta;
      if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking.trim().length > 0) {
        markProgress(sessionId);
        return;
      }
      if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
        const trimmed = String(accumulatedText || delta.text).trim();
        if (trimmed.length >= 24 && !/^(?:API\s+Error|Error)\s*:/i.test(trimmed)) {
          markProgress(sessionId);
        }
      }
    }
  }

  function consumeSuppressed(sessionId) {
    const entry = sessions.get(sessionId);
    if (!entry || !entry.suppressedError) return null;
    const err = entry.suppressedError;
    entry.suppressedError = null;
    return err;
  }

  function emitExhaustedSystemMessage(adapter, sessionId, sessionObj, info, attempts, helpers = {}) {
    const content = typeof helpers.customContent === 'string' && helpers.customContent
      ? helpers.customContent
      : buildExhaustedNotice(info, attempts, true, helpers.timeoutSec ?? null);
    const id = typeof helpers.createId === 'function' ? helpers.createId() : `transient-exhausted-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const message = {
      id,
      sessionId,
      role: 'system',
      content,
      timestamp: new Date().toISOString(),
      metadata: {
        transientRecoveryExhausted: true,
        code: info?.code || 'network',
        httpStatus: info?.httpStatus ?? null,
        attempts,
      },
    };
    if (typeof helpers.pushMessage === 'function') helpers.pushMessage(sessionObj, message);
    else if (Array.isArray(sessionObj?.messages)) sessionObj.messages.push(message);
    else if (Array.isArray(sessionObj?.adapter?.messages)) sessionObj.adapter.messages.push(message);
    adapter.emit?.('conversation-message', sessionId, message);
    return message;
  }

  function interceptClaudeAssistantError(ctx, sessionId, sessionObj, rawEvent, text, toolUses) {
    if (!sessionId || !text) return false;
    if (cancelledSessions.has(sessionId) || ctx?.softAbortSessions?.has?.(sessionId)) return false;
    if (Array.isArray(toolUses) && toolUses.length > 0) return false;
    // Only treat assistant message as a raw SDK API error when either SDK marked error/isApiErrorMessage or text starts with API Error/Error.
    const rawCandidate = rawEvent?.error ? `${rawEvent.error}: ${text}` : text;
    const isExplicitApiErr = Boolean(rawEvent?.isApiErrorMessage || rawEvent?.error || /^(?:API\s+Error:|Error:)/i.test(text.trim()));
    if (!isExplicitApiErr) return false;
    const info = classifyTransientStreamError(rawCandidate);
    if (!info) return false;

    const { maxAttempts } = config();
    const entry = ensure(sessionId);
    if (entry.exhausted) return true;
    entry.maxAttempts = maxAttempts;
    entry.suppressedError = info;
    entry.code = info.code;
    entry.label = info.label;
    entry.zhReason = info.zhReason;
    entry.enReason = info.enReason;

    if (entry.attempt < maxAttempts) {
      entry.active = true;
      entry.exhausted = false;
      entry.version += 1;
      entry.lastUpdatedAt = new Date().toISOString();
      broadcast(sessionId);
    }
    return true;
  }

  function scheduleClaudeRecovery(ctx, sessionId, sessionObj, info, helpers = {}) {
    if (!sessionId || !info) return 'not_transient';
    if (cancelledSessions.has(sessionId) || ctx?.softAbortSessions?.has?.(sessionId)) {
      cancelSession(sessionId);
      return 'aborted';
    }

    const { maxAttempts, delays } = config();
    const entry = ensure(sessionId);
    entry.maxAttempts = maxAttempts;
    entry.suppressedError = null;

    if (entry.exhausted) {
      return 'exhausted';
    }

    if (entry.timer || entry.pendingDispatch) {
      return 'already_scheduled';
    }

    if (entry.responseTimer) {
      try { cancelWatchdog(entry.responseTimer); } catch {}
      try { cancelTimer(entry.responseTimer); } catch {}
      entry.responseTimer = null;
    }

    if (entry.attempt >= maxAttempts) {
      clearScheduledTimer(entry);
      entry.active = false;
      entry.exhausted = true;
      entry.code = info.code;
      entry.label = info.label;
      entry.zhReason = info.zhReason;
      entry.enReason = info.enReason;
      entry.version += 1;
      entry.lastUpdatedAt = new Date().toISOString();
      broadcast(sessionId);
      emitExhaustedSystemMessage(ctx, sessionId, sessionObj, info, entry.attempt, helpers);
      if (sessionObj) sessionObj.status = 'waiting_input';
      ctx.emit?.('status-change', sessionId, 'waiting_input');
      if (typeof helpers.emitTurnComplete === 'function') helpers.emitTurnComplete();
      return 'exhausted';
    }

    entry.attempt += 1;
    const delayMs = delays[Math.min(entry.attempt - 1, delays.length - 1)] ?? 1500;
    entry.active = true;
    entry.exhausted = false;
    entry.code = info.code;
    entry.label = info.label;
    entry.zhReason = info.zhReason;
    entry.enReason = info.enReason;
    entry.retryAt = Date.now() + delayMs;
    entry.pendingDispatch = true;
    entry.dispatchToken += 1;
    entry.version += 1;
    entry.lastUpdatedAt = new Date().toISOString();
    if (sessionObj) sessionObj.status = 'running';
    ctx.emit?.('status-change', sessionId, 'running');
    broadcast(sessionId);

    const attemptNumber = entry.attempt;
    const token = entry.dispatchToken;
    entry.timer = scheduleTimer(async () => {
      if (entry.dispatchToken !== token) return;
      entry.timer = null;
      entry.retryAt = null;
      if (!entry.pendingDispatch) return;
      if (cancelledSessions.has(sessionId) || ctx?.softAbortSessions?.has?.(sessionId)) {
        cancelSession(sessionId);
        return;
      }
      const liveSession = ctx?.sessions?.get?.(sessionId) || sessionObj;
      if (!liveSession || ['terminated', 'completed'].includes(liveSession.status)) {
        cancelSession(sessionId);
        return;
      }

      const claudeTimeoutMs = options.claudeResponseTimeoutMs ?? 180000;
      const armWatchdog = () => {
        if (!(claudeTimeoutMs > 0) || !entry.active || entry.dispatchToken !== token) return;
        if (entry.responseTimer) {
          try { cancelWatchdog(entry.responseTimer); } catch {}
          try { cancelTimer(entry.responseTimer); } catch {}
          entry.responseTimer = null;
        }
        entry.responseTimer = scheduleWatchdog(() => {
          if (entry.dispatchToken !== token || !entry.active || cancelledSessions.has(sessionId)) return;
          entry.responseTimer = null;
          clearScheduledTimer(entry);
          const canCleanAbort = typeof ctx?.abortHungRecovery === 'function';
          if (canCleanAbort) {
            try { ctx.abortHungRecovery(sessionId); } catch {}
          } else {
            cleanupDeadClaudePipeline(ctx, sessionId);
          }
          if (canCleanAbort && attemptNumber < maxAttempts) {
            entry.attempt = attemptNumber;
            scheduleClaudeRecovery(ctx, sessionId, liveSession, info, helpers);
            return;
          }
          entry.active = false;
          entry.exhausted = true;
          entry.attempt = attemptNumber;
          entry.dispatchToken += 1;
          entry.version += 1;
          entry.lastUpdatedAt = new Date().toISOString();
          broadcast(sessionId);
          emitExhaustedSystemMessage(ctx, sessionId, liveSession, info, attemptNumber, {
            ...helpers,
            timeoutSec: Math.max(1, Math.round(claudeTimeoutMs / 1000)),
          });
          liveSession.status = 'waiting_input';
          ctx.emit?.('status-change', sessionId, 'waiting_input');
          if (typeof helpers.emitTurnComplete === 'function') helpers.emitTurnComplete();
        }, claudeTimeoutMs);
        entry.responseTimer?.unref?.();
      };

      const prompt = buildRecoveryPrompt(info);
      let dispatched = false;
      const hasLiveQuery = !ctx?.sdkQueries || Boolean(ctx.sdkQueries.get?.(sessionId));
      const stream = hasLiveQuery ? ctx?.inputStreams?.get?.(sessionId) : null;
      if (stream && typeof stream.enqueue === 'function') {
        try {
          dispatched = Boolean(stream.enqueue({
            type: 'user',
            message: { role: 'user', content: [{ type: 'text', text: prompt }] },
          }));
        } catch {
          dispatched = false;
        }
      }

      if (dispatched) {
        entry.pendingDispatch = false;
        armWatchdog();
        return;
      }

      if (typeof ctx?.sendInternalAutoContinue === 'function') {
        // Arm the watchdog BEFORE awaiting rebuild/send so even a hung
        // sendInternalAutoContinue call cannot freeze the UI indefinitely.
        armWatchdog();
        try {
          if (liveSession.status === 'error') liveSession.status = 'waiting_input';
          await ctx.sendInternalAutoContinue(sessionId, prompt);
          dispatched = true;
        } catch (err) {
          console.warn(`[TransientRecovery] Claude fallback auto-continue failed for ${sessionId} (attempt ${attemptNumber}/${maxAttempts}):`, err?.message || err);
          dispatched = false;
        }
      }

      if (cancelledSessions.has(sessionId) || entry.dispatchToken !== token) return;
      entry.pendingDispatch = false;

      if (!dispatched) {
        clearScheduledTimer(entry);
        entry.active = false;
        entry.exhausted = true;
        entry.dispatchToken += 1;
        entry.version += 1;
        entry.lastUpdatedAt = new Date().toISOString();
        broadcast(sessionId);
        emitExhaustedSystemMessage(ctx, sessionId, liveSession, info, attemptNumber, helpers);
        liveSession.status = 'waiting_input';
        ctx.emit?.('status-change', sessionId, 'waiting_input');
        if (typeof helpers.emitTurnComplete === 'function') helpers.emitTurnComplete();
      }
    }, delayMs);
    entry.timer?.unref?.();

    return 'scheduled';
  }

  function handleClaudeResult(ctx, sessionId, sessionObj, resultEvent, helpers = {}) {
    if (!sessionId) return null;
    if (cancelledSessions.has(sessionId) || ctx?.softAbortSessions?.has?.(sessionId)) {
      cancelSession(sessionId);
      return null;
    }
    const isSuccess = resultEvent?.subtype === 'success' && !resultEvent?.is_error;
    const suppressed = consumeSuppressed(sessionId);
    const resultInfo = !isSuccess ? classifyTransientStreamError(resultEvent?.result || resultEvent?.error || resultEvent) : null;
    const info = resultInfo || suppressed;

    if (!info) {
      if (isSuccess) markProgress(sessionId);
      return null;
    }

    return scheduleClaudeRecovery(ctx, sessionId, sessionObj, info, helpers);
  }

  function handleClaudeStreamException(ctx, sessionId, sessionObj, error, stderrText, helpers = {}) {
    if (!sessionId) return null;
    if (cancelledSessions.has(sessionId) || ctx?.softAbortSessions?.has?.(sessionId)) {
      cancelSession(sessionId);
      return null;
    }
    const entry = sessions.get(sessionId);
    const suppressed = consumeSuppressed(sessionId);
    const info = suppressed
      || classifyTransientStreamError(error)
      || classifyTransientStreamError(stderrText)
      || (entry?.active ? entryFallbackInfo(entry) : null);

    // Tear down dead stream handles whenever recovery is scheduled or active so
    // the next retry rebuilds a fresh CLI pipeline instead of enqueuing into a
    // closed/dead inputStream.
    if (isRecoveryScheduled(sessionId)) {
      cleanupDeadClaudePipeline(ctx, sessionId);
      return 'already_scheduled';
    }
    if (!info) return null;
    cleanupDeadClaudePipeline(ctx, sessionId);
    return scheduleClaudeRecovery(ctx, sessionId, sessionObj, info, helpers);
  }

  function handleClaudePrematureClose(ctx, sessionId, sessionObj, helpers = {}) {
    if (!sessionId) return false;
    if (cancelledSessions.has(sessionId) || ctx?.softAbortSessions?.has?.(sessionId)) {
      cancelSession(sessionId);
      return false;
    }
    const entry = sessions.get(sessionId);
    if (isRecoveryScheduled(sessionId)) {
      cleanupDeadClaudePipeline(ctx, sessionId);
      return true;
    }
    const suppressed = consumeSuppressed(sessionId);
    const info = suppressed || (entry?.active ? entryFallbackInfo(entry) : null);
    if (!info) return false;
    cleanupDeadClaudePipeline(ctx, sessionId);
    const outcome = scheduleClaudeRecovery(ctx, sessionId, sessionObj, info, helpers);
    return outcome === 'scheduled' || outcome === 'already_scheduled' || outcome === 'exhausted';
  }

  function handleCodexTurnFailed(adapter, sessionId, codexSession, timestamp, errorObj) {
    if (!sessionId || !codexSession) return false;
    if (cancelledSessions.has(sessionId) || adapter?._userAbortedSessions?.has?.(sessionId) || adapter?._terminatedSessions?.has?.(sessionId)) {
      cancelSession(sessionId);
      return false;
    }
    const rawText = extractErrorText(errorObj) || String(codexSession.lastUpstreamError || '');
    const info = classifyTransientStreamError(rawText);
    if (!info) return false;

    const { maxAttempts, delays } = config();
    const entry = ensure(sessionId);
    entry.maxAttempts = maxAttempts;

    if (entry.exhausted || entry.timer || entry.pendingDispatch) return true;
    if (entry.responseTimer) {
      try { cancelWatchdog(entry.responseTimer); } catch {}
      try { cancelTimer(entry.responseTimer); } catch {}
      entry.responseTimer = null;
    }

    // If Codex CLI itself already exhausted 3+ internal reconnect retries and still
    // ended with an SSE idle timeout (e.g. relay 180s/300s read timeout on long
    // reasoning/output), avoid trapping the user in another 20+ minute hidden loop;
    // surface one actionable recovery card with one-click "继续执行" right away.
    const codexInternalRetries = Number(codexSession._codexReconnectAttempts) || 0;
    if (info.sseIdleTimeout && codexInternalRetries >= 3) {
      clearScheduledTimer(entry);
      codexSession._codexReconnectAttempts = 0;
      entry.active = false;
      entry.exhausted = true;
      entry.code = info.code;
      entry.label = info.label;
      entry.zhReason = info.zhReason;
      entry.enReason = info.enReason;
      entry.version += 1;
      entry.lastUpdatedAt = new Date().toISOString();
      broadcast(sessionId);
      emitExhaustedSystemMessage(adapter, sessionId, codexSession, info, codexInternalRetries, {
        customContent: `${EXHAUSTED_PREFIX_ZH}（${info.zhReason}，Codex 内部已自动重连 ${codexInternalRetries} 次仍超时），已保留当前进度，请点击下方「继续执行」恢复；若持续出现，建议调低思考强度（如改用 high）或切换中转接口。`,
      });
      adapter.finalizeTurn?.(sessionId, codexSession, timestamp || new Date().toISOString());
      return true;
    }

    if (entry.attempt >= maxAttempts) {
      clearScheduledTimer(entry);
      entry.active = false;
      entry.exhausted = true;
      entry.code = info.code;
      entry.label = info.label;
      entry.zhReason = info.zhReason;
      entry.enReason = info.enReason;
      entry.version += 1;
      entry.lastUpdatedAt = new Date().toISOString();
      broadcast(sessionId);
      emitExhaustedSystemMessage(adapter, sessionId, codexSession, info, entry.attempt);
      adapter.finalizeTurn?.(sessionId, codexSession, timestamp || new Date().toISOString());
      return true;
    }

    entry.attempt += 1;
    const delayMs = delays[Math.min(entry.attempt - 1, delays.length - 1)] ?? 1500;
    entry.active = true;
    entry.exhausted = false;
    entry.code = info.code;
    entry.label = info.label;
    entry.zhReason = info.zhReason;
    entry.enReason = info.enReason;
    entry.retryAt = Date.now() + delayMs;
    entry.pendingDispatch = true;
    entry.version += 1;
    entry.lastUpdatedAt = new Date().toISOString();

    // Quarantine late notifications from the failed turn before starting another.
    if (codexSession.activeTurnId) {
      const retired = codexSession._recoveryRetiredTurns ??= new Set();
      retired.add(codexSession.activeTurnId);
      if (retired.size > 32) retired.delete(retired.values().next().value);
    }
    // Clear stuck activeTurnId without emitting waiting_input so UI stays live.
    if (typeof adapter.resetTurnState === 'function') {
      adapter.resetTurnState(sessionId, codexSession);
    } else {
      codexSession.activeTurnId = undefined;
    }
    if (codexSession.adapter) codexSession.adapter.status = 'running';
    adapter.emit?.('status-change', sessionId, 'running');
    broadcast(sessionId);

    const attemptNumber = entry.attempt;
    const generation = entry.version;
    entry.timer = scheduleTimer(async () => {
      if (entry.version !== generation) return;
      entry.timer = null;
      entry.retryAt = null;
      if (!entry.pendingDispatch) return;
      entry.pendingDispatch = false;
      if (cancelledSessions.has(sessionId) || adapter?._userAbortedSessions?.has?.(sessionId) || adapter?._terminatedSessions?.has?.(sessionId)) {
        cancelSession(sessionId);
        return;
      }
      const live = adapter.sessions?.get?.(sessionId);
      if (!live) {
        cancelSession(sessionId);
        return;
      }
      if (live !== codexSession) { cancelSession(sessionId); return; }
      // resetTurnState removed the old turn. Do not let sendMessage interpret
      // running + no activeTurnId as an in-flight start and enqueue forever.
      if (live.activeTurnId) { resetSession(sessionId); return; }
      if (live.adapter) live.adapter.status = 'waiting_input';
      const timeoutMs = options.codexResponseTimeoutMs ?? 120000;
      entry.responseTimer = scheduleTimer(() => {
        if (entry.version !== generation || !entry.active || cancelledSessions.has(sessionId)) return;
        entry.responseTimer = null;
        if (live.activeTurnId) (live._recoveryRetiredTurns ??= new Set()).add(live.activeTurnId);
        // Acceptance is ambiguous: interrupt, never blindly replay side effects.
        try { adapter.abortCurrentTurn?.(sessionId); } catch {}
        clearScheduledTimer(entry);
        entry.active = false;
        entry.exhausted = true;
        entry.attempt = attemptNumber;
        entry.code = info.code;
        entry.zhReason = info.zhReason;
        entry.version += 1;
        broadcast(sessionId);
        if (live.activeTurnId) (live._recoveryRetiredTurns ??= new Set()).add(live.activeTurnId);
        adapter.resetTurnState?.(sessionId, live);
        const message = emitExhaustedSystemMessage(adapter, sessionId, live, info, attemptNumber, {
          pushMessage(target, message) {
            message.content = `${EXHAUSTED_PREFIX_ZH}：续接请求在 ${Math.round(timeoutMs / 1000)} 秒内未收到有效响应，已停止自动等待。已有记录保留，请点击「继续执行」重试。`;
            target.adapter?.messages?.push(message);
          },
        });
        if (live.adapter) live.adapter.status = 'waiting_input';
        adapter.emit?.('status-change', sessionId, 'waiting_input');
        adapter.emitEvent?.(sessionId, { type: 'turn_complete', sessionId, timestamp: message.timestamp, data: { exitCode: 1, final: true } });
      }, timeoutMs);
      entry.responseTimer?.unref?.();
      try {
        await adapter.sendMessage(sessionId, buildRecoveryPrompt(info), {
          syntheticMeta: {
            source: 'transient_stream_recovery',
            attempt: attemptNumber,
            code: info.code,
          },
        });
      } catch (err) {
        if (cancelledSessions.has(sessionId) || entry.version !== generation || adapter.sessions?.get?.(sessionId) !== live) return;
        clearScheduledTimer(entry);
        if (classifyTransientStreamError(err)) {
          handleCodexTurnFailed(adapter, sessionId, live, new Date().toISOString(), err);
          return;
        }
        console.warn(`[TransientRecovery] Codex auto-continue failed for ${sessionId} (attempt ${attemptNumber}/${maxAttempts}):`, err?.message || err);
        entry.active = false;
        entry.exhausted = true;
        entry.version += 1;
        entry.lastUpdatedAt = new Date().toISOString();
        broadcast(sessionId);
        emitExhaustedSystemMessage(adapter, sessionId, live, info, attemptNumber);
        if (live.adapter) live.adapter.status = 'waiting_input';
        adapter.emit?.('status-change', sessionId, 'waiting_input');
      }
    }, delayMs);
    entry.timer?.unref?.();

    return true;
  }

  function observeCodexProgress(sessionId, session, method, params = {}) {
    const payload = params && typeof params.msg === 'object' && params.msg ? params.msg : params;
    const threadId = payload.threadId || payload.thread_id || params.threadId || params.thread_id || payload.thread?.id || params.thread?.id;
    const turnId = payload.turnId || payload.turn_id || params.turnId || params.turn_id;
    if (threadId && session.threadId && threadId !== session.threadId) return;
    if (turnId && session.activeTurnId && turnId !== session.activeTurnId) return;
    const delta = /^(item\/agentMessage\/delta|agent\/messageDelta|item\/reasoning\/(summaryTextDelta|textDelta))$/.test(method)
      && Boolean(payload.delta || payload.text || params.delta || params.text);
    const reasoningPart = method === 'item/reasoning/summaryPartAdded';
    const itemObj = payload.item || params.item;
    const itemType = String(itemObj?.type || '');
    const isCompleted = method === 'item/completed' || method === 'codex/event/item_completed';
    const isStarted = method === 'item/started' || method === 'codex/event/item_started';
    const hasReasoningBody = /^reasoning$/i.test(itemType) && Boolean(
      itemObj?.encrypted_content
      || itemObj?.encryptedContent
      || (Array.isArray(itemObj?.summary) && itemObj.summary.length > 0)
      || (Array.isArray(itemObj?.content) && itemObj.content.length > 0)
      || (typeof itemObj?.text === 'string' && itemObj.text.length > 0)
    );
    const item = (isStarted || isCompleted)
      && (['commandExecution', 'mcpToolCall', 'fileChange', 'webSearch', 'imageGeneration'].includes(itemType)
        || (isCompleted && itemType === 'agentMessage' && Boolean(itemObj?.text))
        || (isCompleted && hasReasoningBody));
    if (delta || reasoningPart || item) {
      session.lastSubstantiveEventAt = Date.now();
      markProgress(sessionId);
    }
  }

  function installManager(manager) {
    if (!manager || managerSet.has(manager)) return;
    managerSet.add(manager);
  }

  function findManager(sessionId) {
    const direct = managers.get(sessionId);
    if (direct?.sessions?.has?.(sessionId)) return direct;
    for (const manager of managerSet) {
      if (manager?.sessions?.has?.(sessionId)) {
        managers.set(sessionId, manager);
        return manager;
      }
    }
    return [...managerSet][0] || null;
  }

  async function continueInterruptedSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 200) {
      return { success: false, error: '无效的会话 ID' };
    }
    const manager = findManager(sessionId);
    if (!manager) return { success: false, error: '会话管理器尚未就绪' };

    let session = manager.sessions?.get?.(sessionId);
    if (!session && typeof manager.resumeSession === 'function') {
      try {
        await manager.resumeSession(sessionId);
        session = manager.sessions?.get?.(sessionId);
      } catch (err) {
        return { success: false, error: err?.message || '恢复会话失败' };
      }
    }
    if (!session) return { success: false, error: '找不到该会话' };

    resetSession(sessionId, { preserveExhausted: false });

    let adapter = null;
    try {
      adapter = typeof manager.resolveAdapter === 'function' ? manager.resolveAdapter(session.provider) : null;
    } catch {
      adapter = null;
    }

    const prompt = buildManualContinuePrompt();

    try {
      // Claude SDK adapter: send hidden auto-continue without creating a user bubble.
      if (adapter && typeof adapter.sendMessageInternal === 'function') {
        const native = adapter.sessions?.get?.(sessionId);
        if (native && native.status === 'error') native.status = 'waiting_input';
        if (session.status === 'error') session.status = 'waiting_input';
        await adapter.sendMessageInternal(sessionId, prompt, { source: 'system_internal' }, true);
        return { success: true, mode: 'claude-hidden-continue' };
      }
      // Codex adapter: send with syntheticMeta so no visible user bubble is inserted.
      if (adapter && adapter.providerId === 'codex' && typeof adapter.sendMessage === 'function') {
        const native = adapter.sessions?.get?.(sessionId);
        if (native?.adapter && native.adapter.status === 'error') native.adapter.status = 'waiting_input';
        await adapter.sendMessage(sessionId, prompt, {
          syntheticMeta: { source: 'transient_stream_recovery_manual' },
        });
        return { success: true, mode: 'codex-hidden-continue' };
      }
      // Fallback for other adapters.
      if (typeof manager.sendMessage === 'function') {
        await manager.sendMessage(sessionId, '继续', { source: 'user' });
        return { success: true, mode: 'manager-fallback' };
      }
      return { success: false, error: '当前适配器不支持自动续接' };
    } catch (err) {
      return { success: false, error: err?.message || '触发继续执行失败' };
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }

  function register(ipcMain) {
    if (!ipcMain || typeof ipcMain.handle !== 'function') return;
    ipcMain.handle('dev:stream-recovery:get', (_event, sessionId) => {
      if (typeof sessionId !== 'string' || !sessionId) return null;
      return snapshot(sessionId);
    });
    ipcMain.handle('dev:stream-recovery:continue', (_event, sessionId) => continueInterruptedSession(sessionId));
  }

  return {
    classifyTransientStreamError,
    buildRecoveryPrompt,
    buildManualContinuePrompt,
    buildExhaustedNotice,
    snapshot,
    resetSession,
    cancelSession,
    markProgress,
    reportInFlightRetry,
    clearInFlightRetry,
    isRecoveryScheduled,
    isRecovering,
    observeClaudeStreamEvent,
    consumeSuppressed,
    interceptClaudeAssistantError,
    scheduleClaudeRecovery,
    handleClaudeResult,
    handleClaudeStreamException,
    handleClaudePrematureClose,
    handleCodexTurnFailed,
    observeCodexProgress,
    installManager,
    continueInterruptedSession,
    subscribe,
    register,
  };
}

const defaultController = createRecoveryController();

module.exports = {
  EXHAUSTED_PREFIX_ZH,
  EXHAUSTED_PREFIX_EN,
  classifyTransientStreamError,
  buildRecoveryPrompt,
  buildManualContinuePrompt,
  buildExhaustedNotice,
  createRecoveryController,
  ...defaultController,
};
