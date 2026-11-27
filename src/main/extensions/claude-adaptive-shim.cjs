'use strict';

// Preloaded into the bundled @anthropic-ai/claude-agent-sdk Node child process.
// Normalizes deprecated `thinking: { type: "enabled", budget_tokens }` payloads to
// `{ type: "adaptive" }` only for newer Claude 5.x / 4.8+ models that the bundled
// CLI allowlist does not recognize yet, without touching Haiku/older models.
const ADAPTIVE_MODEL_RE = /\bclaude-(?:opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?/;

function needsAdaptiveThinking(model) {
  if (typeof model !== 'string') return false;
  const match = model.trim().toLowerCase().match(ADAPTIVE_MODEL_RE);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = match[2] ? Number(match[2]) : 0;
  return major >= 5 || (major === 4 && minor >= 8);
}

function isTruthy(value) {
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}

function rewriteMessagesBody(rawBody) {
  if (typeof rawBody !== 'string' || !rawBody.includes('"thinking"')) return rawBody;
  if (isTruthy(process.env.CLAUDE_CODE_DISABLE_THINKING) || isTruthy(process.env.CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING)) {
    return rawBody;
  }
  let parsed;
  try { parsed = JSON.parse(rawBody); } catch { return rawBody; }
  if (!parsed || typeof parsed !== 'object' || !needsAdaptiveThinking(parsed.model)) return rawBody;
  if (parsed.thinking?.type !== 'enabled') return rawBody;
  const nextThinking = { type: 'adaptive' };
  if (parsed.thinking.display) nextThinking.display = parsed.thinking.display;
  parsed.thinking = nextThinking;
  return JSON.stringify(parsed);
}

function isMessagesUrl(input) {
  try {
    const raw = typeof input === 'string' ? input : input?.url;
    if (!raw) return false;
    return /\/v1\/messages$/i.test(new URL(raw).pathname);
  } catch {
    return false;
  }
}

function installFetchShim(host = globalThis) {
  const originalFetch = host.fetch;
  if (typeof originalFetch !== 'function' || originalFetch.__shineAdaptiveThinkingPatched) return;
  const wrapped = function shineAdaptiveThinkingFetch(input, init) {
    try {
      if (init && typeof init.body === 'string' && isMessagesUrl(input)) {
        const rewritten = rewriteMessagesBody(init.body);
        if (rewritten !== init.body) {
          return originalFetch.call(this, input, { ...init, body: rewritten });
        }
      }
    } catch {
      // Never break requests if inspection fails; fall through to the original payload.
    }
    return originalFetch.apply(this, arguments);
  };
  wrapped.__shineAdaptiveThinkingPatched = true;
  host.fetch = wrapped;
}

if (typeof globalThis.fetch === 'function') installFetchShim(globalThis);

module.exports = { needsAdaptiveThinking, rewriteMessagesBody, installFetchShim };
