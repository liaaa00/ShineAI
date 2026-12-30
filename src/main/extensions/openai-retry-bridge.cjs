'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

const retryContextStorage = new AsyncLocalStorage();

function classifyApiClientRetryError(error) {
  const statusCode = Number(error?.statusCode ?? error?.status ?? 0) || null;
  const raw = String(error?.message || error || '').trim();
  const lower = raw.toLowerCase();

  if (
    statusCode === 408
    || statusCode === 504
    || statusCode === 522
    || statusCode === 524
    || /\b(?:request\s+timed\s+out|timed?\s*out|etimedout|headers_timeout|body_timeout|connect_timeout)\b/i.test(lower)
  ) {
    return {
      code: statusCode ? String(statusCode) : 'timeout',
      httpStatus: statusCode,
      label: statusCode ? `HTTP ${statusCode}` : '请求超时',
      zhReason: statusCode === 504 ? '上游网关超时' : '上游 API 响应超时',
      enReason: statusCode === 504 ? 'Upstream gateway timeout' : 'Upstream API request timed out',
      raw: raw.slice(0, 240),
    };
  }

  if (statusCode === 429 || /\brate\s*limit|too\s+many\s+requests\b/i.test(lower)) {
    return {
      code: '429',
      httpStatus: 429,
      label: 'HTTP 429',
      zhReason: '上游短暂限流',
      enReason: 'Upstream rate limited briefly',
      raw: raw.slice(0, 240),
    };
  }

  if (statusCode === 529 || /\boverloaded|at\s+capacity\b/i.test(lower)) {
    return {
      code: '529',
      httpStatus: 529,
      label: 'HTTP 529',
      zhReason: '上游服务暂时过载',
      enReason: 'Upstream temporarily overloaded',
      raw: raw.slice(0, 240),
    };
  }

  if (statusCode && statusCode >= 500) {
    const map = {
      502: ['上游网关错误', 'Upstream bad gateway'],
      503: ['上游服务暂不可用', 'Upstream temporarily unavailable'],
    };
    const pair = map[statusCode] || ['上游服务短暂异常', `Upstream HTTP ${statusCode}`];
    return {
      code: String(statusCode),
      httpStatus: statusCode,
      label: `HTTP ${statusCode}`,
      zhReason: pair[0],
      enReason: pair[1],
      raw: raw.slice(0, 240),
    };
  }

  if (statusCode === 401 || statusCode === 403) {
    return {
      code: String(statusCode),
      httpStatus: statusCode,
      label: `HTTP ${statusCode}`,
      zhReason: '上游临时鉴权波动',
      enReason: 'Transient upstream auth error',
      raw: raw.slice(0, 240),
    };
  }

  return {
    code: 'network',
    httpStatus: statusCode,
    label: statusCode ? `HTTP ${statusCode}` : '网络中断',
    zhReason: '上游连接瞬时中断',
    enReason: 'Upstream connection interrupted',
    raw: raw.slice(0, 240),
  };
}

function notifyApiClientRetry({ attempt, maxRetries, delayMs, error } = {}) {
  const ctx = retryContextStorage.getStore();
  if (!ctx || typeof ctx.onRetry !== 'function') return false;
  const info = classifyApiClientRetryError(error);
  try {
    ctx.onRetry({
      attempt: Math.max(1, Number(attempt) || 1),
      maxRetries: Math.max(1, Number(maxRetries) || 3),
      delayMs: Math.max(0, Number(delayMs) || 0),
      error,
      info,
    });
    return true;
  } catch {
    return false;
  }
}

function runWithOpenAiRequestTracking(options, fn) {
  const sessionId = options?.sessionId;
  const adapter = options?.adapter;
  const recovery = options?.recoveryController || null;
  const heartbeatIntervalMs = Number.isFinite(options?.heartbeatIntervalMs) && options.heartbeatIntervalMs > 0
    ? options.heartbeatIntervalMs
    : 30000;
  const setIntervalFn = options?.setInterval || setInterval;
  const clearIntervalFn = options?.clearInterval || clearInterval;

  if (!sessionId || typeof fn !== 'function') {
    return typeof fn === 'function' ? fn() : undefined;
  }

  const startedAt = Date.now();
  let activeRetry = null;

  const emitHeartbeat = (descriptionOverride) => {
    if (!adapter || typeof adapter.emitEvent !== 'function') return;
    const waitSeconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    const statusDescription = descriptionOverride || (activeRetry
      ? `${activeRetry.info.zhReason}，正在重试 (${activeRetry.attempt}/${activeRetry.maxRetries})，已等待 ${waitSeconds}s`
      : `模型正在处理中，已等待 ${waitSeconds}s`);
    try {
      adapter.emitEvent(sessionId, {
        type: 'heartbeat',
        sessionId,
        timestamp: new Date().toISOString(),
        data: { waitSeconds, statusDescription },
      });
    } catch {}
  };

  const timer = setIntervalFn(() => emitHeartbeat(), heartbeatIntervalMs);
  timer?.unref?.();

  const onRetry = ({ attempt, maxRetries, delayMs, error, info }) => {
    activeRetry = { attempt, maxRetries, delayMs, info };
    try {
      recovery?.reportInFlightRetry?.(sessionId, {
        attempt,
        maxAttempts: maxRetries,
        delayMs,
        error,
        info,
      });
    } catch {}
    const waitSeconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    emitHeartbeat(`${info.zhReason}，正在重试 (${attempt}/${maxRetries})，已等待 ${waitSeconds}s`);
  };

  const cleanup = () => {
    try { clearIntervalFn(timer); } catch {}
    activeRetry = null;
    try { recovery?.clearInFlightRetry?.(sessionId); } catch {}
  };

  return retryContextStorage.run({ sessionId, onRetry }, () => {
    try {
      const result = fn();
      if (result && typeof result.finally === 'function') {
        return result.finally(cleanup);
      }
      cleanup();
      return result;
    } catch (err) {
      cleanup();
      throw err;
    }
  });
}

module.exports = {
  classifyApiClientRetryError,
  notifyApiClientRetry,
  runWithOpenAiRequestTracking,
};
