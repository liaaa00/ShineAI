'use strict';

// Clean mid-stream disconnect detection & auto-recovery for OpenAI-compatible
// (Chat Completions & Responses API) streaming requests.
// Fixes:
// 1. Silent socket closures (IncomingMessage 'close' with !res.complete or
//    'aborted' without 'end'/'error') hanging for 5 minutes until streamIdleTimeout.
// 2. Thinking-only / empty partial aborts being treated as visible user output,
//    pushing broken `{ role: 'assistant', content: '' }` into ContextManager.
// 3. Contradictory "API 连接中断，已保留部分响应内容，无法自动重发。请重试。)，正在自动重试 (1/2)……"
//    messages and broken retries sending a trailing `assistant` message or stale
//    `previous_response_id` to OpenAI/Codex APIs.

const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 180_000; // 3m (down from 5m)

const CONTINUATION_USER_MESSAGE = Object.freeze({
  role: 'user',
  content: '上一条回复因网络连接中断而被截断。请紧接已输出的末尾无缝继续完成剩余内容或未完成的工具调用，不要重复已输出的部分，也不要道歉或提及网络中断。',
});

const EXTRA_TRANSPORT_CODES = new Set([
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'ERR_STREAM_PREMATURE_CLOSE',
  'UND_ERR_SOCKET',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED',
  'ABORT_ERR',
]);

const EXTRA_TRANSPORT_MSG_RE = /econnreset|socket\s+hang\s+up|premature\s+close|other\s+side\s+closed|unexpected\s+eof|stream\s+stalled|connection\s+reset|aborted/i;

function isTransportAbortError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.name === 'AbortError') return true;
  const code = String(err.code || '');
  if (EXTRA_TRANSPORT_CODES.has(code)) return true;
  const msg = String(err.message || '');
  if (msg === 'aborted') return true;
  if (EXTRA_TRANSPORT_MSG_RE.test(msg)) return true;
  if (err.statusCode === 504 && /stalled|timeout|timed out/i.test(msg)) return true;
  return false;
}

function createDisconnectAbortError(message = 'API 连接中断') {
  return Object.assign(new Error(message), { name: 'AbortError', code: 'ECONNRESET' });
}

/**
 * Wraps a Node http.IncomingMessage inside a Web ReadableStream, ensuring
 * premature `'aborted'` and `'close'` (with `!res.complete`) immediately reject
 * the reader instead of stalling silently until streamIdleTimeout.
 */
function createGuardedIncomingReadableStream({ res, signal, streamIdleMs, onWarn, createStallError }) {
  let idleTimer = null;
  let ended = false;
  let settled = false;

  const clearIdle = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  let onSignalAbort = null;
  const detachAbort = () => {
    if (signal && onSignalAbort) {
      try { signal.removeEventListener('abort', onSignalAbort); } catch {}
      onSignalAbort = null;
    }
  };

  return new ReadableStream({
    start(controller) {
      const failOnce = err => {
        if (settled) return;
        settled = true;
        clearIdle();
        detachAbort();
        try { controller.error(err); } catch {}
      };
      const closeOnce = () => {
        if (settled) return;
        settled = true;
        ended = true;
        clearIdle();
        detachAbort();
        try { controller.close(); } catch {}
      };
      if (signal) {
        onSignalAbort = () => {
          try { res.destroy(); } catch {}
          failOnce(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        };
        if (signal.aborted) {
          onSignalAbort();
          return;
        }
        signal.addEventListener('abort', onSignalAbort, { once: true });
      }
      const armIdle = () => {
        if (!streamIdleMs || streamIdleMs <= 0 || settled) return;
        clearIdle();
        idleTimer = setTimeout(() => {
          idleTimer = null;
          if (settled) return;
          onWarn?.(`[ApiClient] Stream stalled: no data for ${streamIdleMs}ms, dropping connection for retry`);
          try { res.destroy(); } catch {}
          failOnce(
            typeof createStallError === 'function'
              ? createStallError(streamIdleMs)
              : Object.assign(new Error(`Stream stalled: no data received for ${streamIdleMs}ms`), { statusCode: 504, retryable: true })
          );
        }, streamIdleMs);
      };

      armIdle();

      res.on('data', chunk => {
        if (settled) return;
        armIdle();
        try {
          controller.enqueue(new Uint8Array(chunk));
        } catch (err) {
          failOnce(err);
        }
      });

      res.on('end', () => {
        closeOnce();
      });

      res.on('aborted', () => {
        if (settled) return;
        if (signal && signal.aborted) {
          failOnce(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        } else {
          failOnce(createDisconnectAbortError('API 连接中断'));
        }
      });

      res.on('close', () => {
        if (ended || settled) return;
        if (signal && signal.aborted) {
          failOnce(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        } else if (res.complete === false) {
          failOnce(createDisconnectAbortError('API 连接中断'));
        } else {
          closeOnce();
        }
      });

      res.on('error', err => {
        if (settled) return;
        if (isTransportAbortError(err) && !(signal && signal.aborted)) {
          failOnce(createDisconnectAbortError('API 连接中断'));
        } else {
          failOnce(err);
        }
      });
    },
    cancel() {
      settled = true;
      clearIdle();
      detachAbort();
      try { res.destroy(); } catch {}
    },
  });
}

function hasVisibleAssistantText(content) {
  if (typeof content === 'string') return content.trim().length > 0;
  if (Array.isArray(content)) {
    return content.some((part) => {
      if (typeof part === 'string') return part.trim().length > 0;
      if (!part || typeof part !== 'object') return false;
      if (part.type === 'thinking' || part.type === 'reasoning') return false;
      return typeof part.text === 'string' && part.text.trim().length > 0;
    });
  }
  return false;
}

/**
 * Strips contradictory "无法自动重发。请重试。" clauses before formatting an
 * automatic retry status notice.
 */
function sanitizeRetryReasonText(rawMessage) {
  let msg = String(rawMessage || '').trim();
  if (!msg) return 'API 连接中断';
  msg = msg
    .replace(/[，,]\s*无法自动重发[。.]?\s*请重试[。.]?/g, '')
    .replace(/无法自动重发[。.]?\s*请重试[。.]?/g, '')
    .replace(/[，,]\s*请检查网络或\s*API\s*服务状态后重试[。.]?/g, '')
    .replace(/[，,]\s*请重试[。.]?$/g, '')
    .replace(/请重试[。.]?$/g, '')
    .trim();
  return msg || 'API 连接中断';
}

function formatAutoRetryNotice(rawMessage, attempt, maxAttempts) {
  const clean = sanitizeRetryReasonText(rawMessage);
  return `⚠️ API 请求失败 (${clean})，正在自动重试 (${attempt}/${maxAttempts})……`;
}

/**
 * Prepares an OpenAI API session before `agentLoop.retryLastTurn()` runs:
 * - Resets Responses API continuation state so retries never reference a broken
 *   or half-closed `previous_response_id`.
 * - Drops any trailing empty/thinking-only `assistant` message left behind by a
 *   stream drop (which causes OpenAI/Codex endpoints to fail or hang).
 * - If the trailing message is a non-empty partial `assistant` message with no
 *   `tool_calls`, arms a transient outgoing continuation user message so the
 *   retry request ends with a valid `user` turn.
 */
function prepareSessionForRetry(session) {
  if (!session || typeof session !== 'object') return { droppedEmptyAssistant: false, armedContinuation: false };

  try {
    session.apiClient?.resetResponsesContinuationForCompact?.('openai_retry_reset');
  } catch {}

  let droppedEmptyAssistant = false;
  let armedContinuation = false;

  const cm = session.contextManager;
  const messages = Array.isArray(cm?.messages) ? cm.messages : null;
  if (messages && messages.length > 0) {
    while (messages.length > 0) {
      const last = messages[messages.length - 1];
      if (!last || last.role !== 'assistant') break;
      const hasTools = Array.isArray(last.tool_calls) && last.tool_calls.length > 0;
      if (hasTools) break;
      if (!hasVisibleAssistantText(last.content)) {
        messages.pop();
        droppedEmptyAssistant = true;
      } else {
        break;
      }
    }
    if (droppedEmptyAssistant) {
      try { cm.syncCompactArtifactMessages?.(); } catch {}
    }
    const tail = messages[messages.length - 1];
    if (tail && tail.role === 'assistant' && !(Array.isArray(tail.tool_calls) && tail.tool_calls.length > 0)) {
      if (session.agentLoop) {
        session.agentLoop._shineNeedsContinuationUserMsg = true;
        armedContinuation = true;
      }
    }
  }

  return { droppedEmptyAssistant, armedContinuation };
}

function isPlainAssistantMessage(msg) {
  return Boolean(
    msg &&
    msg.role === 'assistant' &&
    !(Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0),
  );
}

/**
 * Coalesces consecutive plain (non-tool) assistant messages into a single assistant
 * turn so strict OpenAI/DeepSeek/Anthropic-relay gateways never reject the request
 * with HTTP 400 after multi-part stream continuations or premature-stop retries.
 */
function coalesceAdjacentAssistantMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 2) return messages;
  let needsCoalesce = false;
  for (let i = 1; i < messages.length; i += 1) {
    if (isPlainAssistantMessage(messages[i - 1]) && isPlainAssistantMessage(messages[i])) {
      needsCoalesce = true;
      break;
    }
  }
  if (!needsCoalesce) return messages;

  const out = [];
  for (const msg of messages) {
    const prev = out.length > 0 ? out[out.length - 1] : null;
    if (isPlainAssistantMessage(prev) && isPlainAssistantMessage(msg)) {
      const prevText = typeof prev.content === 'string' ? prev.content : '';
      const nextText = typeof msg.content === 'string' ? msg.content : '';
      const joined = prevText && nextText ? `${prevText}\n${nextText}` : (prevText || nextText);
      const prevReasoning = typeof prev.reasoning_content === 'string' ? prev.reasoning_content : '';
      const nextReasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '';
      const merged = { ...prev, content: joined };
      if (prevReasoning || nextReasoning) {
        merged.reasoning_content = prevReasoning && nextReasoning
          ? `${prevReasoning}\n${nextReasoning}`
          : (prevReasoning || nextReasoning);
      }
      out[out.length - 1] = merged;
    } else {
      out.push(msg);
    }
  }
  return out;
}

/**
 * Appends a transient continuation/guidance user message to the outgoing request array
 * (without mutating persisted ContextManager history or the leading system prompt,
 * preserving KV-cache prefix hits!) and coalesces consecutive plain assistant turns.
 */
function appendContinuationIfNeeded(agentLoop, outgoingMessages) {
  if (!Array.isArray(outgoingMessages)) return outgoingMessages;

  let result = coalesceAdjacentAssistantMessages(outgoingMessages);
  const customPrompt = typeof agentLoop?._shineTransientUserPrompt === 'string'
    ? agentLoop._shineTransientUserPrompt.trim()
    : '';
  const pausedNotice = typeof agentLoop?._shineTransientPausedNotice === 'string'
    ? agentLoop._shineTransientPausedNotice.trim()
    : '';
  const needsCont = Boolean(agentLoop?._shineNeedsContinuationUserMsg);

  if (agentLoop) {
    agentLoop._shineNeedsContinuationUserMsg = false;
    agentLoop._shineTransientUserPrompt = '';
    agentLoop._shineTransientPausedNotice = '';
  }

  const tailParts = [];
  const last = result[result.length - 1];
  const endsWithPlainAssistant = isPlainAssistantMessage(last);
  if (needsCont && endsWithPlainAssistant) {
    tailParts.push(CONTINUATION_USER_MESSAGE.content);
  }
  if (customPrompt) {
    tailParts.push(customPrompt);
  }
  if (pausedNotice) {
    tailParts.push(pausedNotice);
  }

  if (tailParts.length > 0) {
    const content = tailParts.join('\n\n');
    if (last && last.role === 'user' && typeof last.content === 'string') {
      result = [...result.slice(0, -1), { ...last, content: `${last.content}\n\n${content}` }];
    } else {
      result = [...result, { role: 'user', content }];
    }
  }
  return result;
}

module.exports = {
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  CONTINUATION_USER_MESSAGE,
  isTransportAbortError,
  createDisconnectAbortError,
  createGuardedIncomingReadableStream,
  hasVisibleAssistantText,
  sanitizeRetryReasonText,
  formatAutoRetryNotice,
  prepareSessionForRetry,
  coalesceAdjacentAssistantMessages,
  appendContinuationIfNeeded,
};
