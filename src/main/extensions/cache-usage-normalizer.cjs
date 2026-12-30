'use strict';

/**
 * Shared prompt-cache usage normalization & telemetry helpers for Codex,
 * Claude SDK, OpenAI-API adapters, and SessionManagerV2 context persistence.
 *
 * Canonical ShineAI usage contract (all adapters + SessionManagerV2 + UI):
 *   - `inputTokens`: UN-CACHED prompt input tokens only
 *   - `cacheReadTokens`: prompt tokens served from KV/prompt cache
 *   - `cacheCreationTokens`: prompt tokens written to populate prompt cache
 *   - `outputTokens`: completion / output tokens
 *   => Total prompt tokens = inputTokens + cacheReadTokens + cacheCreationTokens
 *   => Total billed/activity tokens = inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens
 */

function defaultNormalizeToken(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function hasAnyUsageTokens(usage) {
  if (!usage || typeof usage !== 'object') return false;
  return (
    defaultNormalizeToken(usage.inputTokens) +
    defaultNormalizeToken(usage.outputTokens) +
    defaultNormalizeToken(usage.cacheCreationTokens) +
    defaultNormalizeToken(usage.cacheReadTokens)
  ) > 0;
}

/**
 * Normalize a Codex AppServer usage object (`tokenUsage.total` / `tokenUsage.last`)
 * OR an already-normalized ShineAI snapshot into canonical ShineAI fields.
 *
 * Strictly idempotent: `normalizeCodexUsageSnapshot(normalizeCodexUsageSnapshot(x))`
 * always produces the exact same values (never double-subtracts cached tokens).
 */
function normalizeCodexUsageSnapshot(raw, normalizeTokenFn) {
  const norm = typeof normalizeTokenFn === 'function' ? normalizeTokenFn : defaultNormalizeToken;
  if (!raw || typeof raw !== 'object') {
    return { inputTokens: 0, outputTokens: 0 };
  }

  const outputTokens = norm(raw.outputTokens ?? raw.output_tokens ?? raw.completion_tokens);
  const rawInput = norm(raw.inputTokens ?? raw.input_tokens ?? raw.prompt_tokens);
  const rawTotal = norm(raw.totalTokens ?? raw.total_tokens);

  const hasNormalizedRead = raw.cacheReadTokens != null;
  const hasRawCodexCacheField = !hasNormalizedRead && (
    raw.cachedInputTokens != null ||
    raw.cached_input_tokens != null ||
    raw.inputTokensDetails?.cachedTokens != null ||
    raw.input_tokens_details?.cached_tokens != null ||
    raw.prompt_tokens_details?.cached_tokens != null ||
    raw.prompt_cache_hit_tokens != null
  );

  const cacheReadTokens = hasNormalizedRead
    ? norm(raw.cacheReadTokens)
    : norm(
      raw.cachedInputTokens ??
      raw.cached_input_tokens ??
      raw.inputTokensDetails?.cachedTokens ??
      raw.input_tokens_details?.cached_tokens ??
      raw.prompt_tokens_details?.cached_tokens ??
      raw.prompt_cache_hit_tokens,
    );

  const hasNormalizedWrite = raw.cacheCreationTokens != null;
  const cacheCreationTokens = hasNormalizedWrite
    ? norm(raw.cacheCreationTokens)
    : norm(
      raw.cacheWriteInputTokens ??
      raw.cache_write_input_tokens ??
      raw.cache_creation_input_tokens,
    );

  let inputTokens = rawInput;
  if (!hasNormalizedRead) {
    if (raw.netNewInputTokens != null || raw.net_new_input_tokens != null) {
      inputTokens = norm(raw.netNewInputTokens ?? raw.net_new_input_tokens);
    } else if (hasRawCodexCacheField && cacheReadTokens > 0) {
      // OpenAI / Codex AppServer `inputTokens` includes `cachedInputTokens`.
      // Guard: if `rawInput < cacheReadTokens`, upstream already split uncached input.
      if (rawInput >= cacheReadTokens) {
        const includesWriteToo = (
          cacheCreationTokens > 0 &&
          rawTotal > 0 &&
          Math.abs((rawInput + outputTokens) - rawTotal) <= 2 &&
          rawInput >= cacheReadTokens + cacheCreationTokens
        );
        inputTokens = includesWriteToo
          ? rawInput - cacheReadTokens - cacheCreationTokens
          : rawInput - cacheReadTokens;
      }
    }
  }

  const out = { inputTokens, outputTokens };
  if (cacheCreationTokens > 0) out.cacheCreationTokens = cacheCreationTokens;
  if (cacheReadTokens > 0) out.cacheReadTokens = cacheReadTokens;
  return out;
}

/**
 * Resolve the latest single-request / turn delta for Codex AppServer.
 *
 * Priority:
 *   1. `rawLast` (`params.tokenUsage.last` emitted directly by codex.exe) — exact
 *      latest single-API-call prompt & cache telemetry on Turn 1 AND Turn 2+.
 *   2. Cumulative diff (`current - prev`) when `prev` exists and didn't regress.
 *   3. `current` itself on the first snapshot of a fresh session (`prev == null`),
 *      so Turn 1 no longer drops `lastTurnUsageDelta`.
 */
function resolveCodexLastTurnDelta(prevCumulative, currentCumulative, rawLast, normalizeTokenFn) {
  const norm = typeof normalizeTokenFn === 'function' ? normalizeTokenFn : defaultNormalizeToken;
  if (rawLast && typeof rawLast === 'object') {
    const normalizedLast = normalizeCodexUsageSnapshot(rawLast, norm);
    const promptTotal = normalizedLast.inputTokens +
      (normalizedLast.cacheReadTokens || 0) +
      (normalizedLast.cacheCreationTokens || 0);
    if (promptTotal > 0) {
      return {
        inputTokens: normalizedLast.inputTokens,
        outputTokens: normalizedLast.outputTokens,
        cacheCreationTokens: normalizedLast.cacheCreationTokens || 0,
        cacheReadTokens: normalizedLast.cacheReadTokens || 0,
      };
    }
  }

  if (!currentCumulative || typeof currentCumulative !== 'object') return null;
  const curInput = norm(currentCumulative.inputTokens);
  const curOutput = norm(currentCumulative.outputTokens);
  const curWrite = norm(currentCumulative.cacheCreationTokens);
  const curRead = norm(currentCumulative.cacheReadTokens);

  if (prevCumulative && typeof prevCumulative === 'object') {
    const prevInput = norm(prevCumulative.inputTokens);
    const prevOutput = norm(prevCumulative.outputTokens);
    const prevWrite = norm(prevCumulative.cacheCreationTokens);
    const prevRead = norm(prevCumulative.cacheReadTokens);
    const regressed = (
      curInput < prevInput ||
      curOutput < prevOutput ||
      curWrite < prevWrite ||
      curRead < prevRead
    );
    if (regressed) return null;
    const delta = {
      inputTokens: Math.max(0, curInput - prevInput),
      outputTokens: Math.max(0, curOutput - prevOutput),
      cacheCreationTokens: Math.max(0, curWrite - prevWrite),
      cacheReadTokens: Math.max(0, curRead - prevRead),
    };
    return (delta.inputTokens + delta.cacheReadTokens + delta.cacheCreationTokens) > 0 ? delta : null;
  }

  if ((curInput + curRead + curWrite) > 0) {
    return {
      inputTokens: curInput,
      outputTokens: curOutput,
      cacheCreationTokens: curWrite,
      cacheReadTokens: curRead,
    };
  }
  return null;
}

/**
 * Track per-step Claude SDK `assistant` usage within the active turn, deduplicating
 * multiple assistant stream blocks emitted for the same `message.id`.
 */
function recordClaudeAssistantStepUsage(sessionState, claudeUsage, messageId) {
  const inputTokens = defaultNormalizeToken(claudeUsage?.inputTokens);
  const cacheReadTokens = defaultNormalizeToken(claudeUsage?.cacheReadTokens);
  const cacheCreationTokens = defaultNormalizeToken(claudeUsage?.cacheCreationTokens);
  const msgId = typeof messageId === 'string' && messageId.trim() ? messageId.trim() : null;

  if (!sessionState || typeof sessionState !== 'object') {
    return {
      lastRoundInputTokens: inputTokens,
      lastRoundCacheReadTokens: cacheReadTokens,
      lastRoundCacheCreationTokens: cacheCreationTokens,
      turnInputTokens: inputTokens,
      turnCacheReadTokens: cacheReadTokens,
      turnCacheCreationTokens: cacheCreationTokens,
      turnInFlight: true,
      roundCount: 1,
    };
  }

  const turn = sessionState._shineInFlightTurnUsage && typeof sessionState._shineInFlightTurnUsage === 'object'
    ? sessionState._shineInFlightTurnUsage
    : { inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };

  const sameMsg = Boolean(msgId && sessionState._shineLastUsageMsgId === msgId);
  if (sameMsg && sessionState._shineLastUsageMsgSnapshot) {
    const prev = sessionState._shineLastUsageMsgSnapshot;
    turn.inputTokens = Math.max(0, turn.inputTokens - prev.inputTokens) + inputTokens;
    turn.cacheReadTokens = Math.max(0, turn.cacheReadTokens - prev.cacheReadTokens) + cacheReadTokens;
    turn.cacheCreationTokens = Math.max(0, turn.cacheCreationTokens - prev.cacheCreationTokens) + cacheCreationTokens;
  } else {
    sessionState._shineUsageRoundCount = defaultNormalizeToken(sessionState._shineUsageRoundCount) + 1;
    turn.inputTokens += inputTokens;
    turn.cacheReadTokens += cacheReadTokens;
    turn.cacheCreationTokens += cacheCreationTokens;
  }

  sessionState._shineLastUsageMsgId = msgId;
  sessionState._shineLastUsageMsgSnapshot = { inputTokens, cacheReadTokens, cacheCreationTokens };
  sessionState._shineInFlightTurnUsage = turn;
  sessionState._shineLastRoundUsage = {
    inputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    roundCount: sessionState._shineUsageRoundCount,
  };

  return {
    lastRoundInputTokens: inputTokens,
    lastRoundCacheReadTokens: cacheReadTokens,
    lastRoundCacheCreationTokens: cacheCreationTokens,
    turnInputTokens: turn.inputTokens,
    turnCacheReadTokens: turn.cacheReadTokens,
    turnCacheCreationTokens: turn.cacheCreationTokens,
    turnInFlight: true,
    roundCount: sessionState._shineUsageRoundCount,
  };
}

function resetClaudeTurnUsageState(sessionState) {
  if (!sessionState || typeof sessionState !== 'object') return;
  sessionState._shineLastRoundUsage = null;
  sessionState._shineInFlightTurnUsage = null;
  sessionState._shineUsageRoundCount = 0;
  sessionState._shineLastUsageMsgId = null;
  sessionState._shineLastUsageMsgSnapshot = null;
}

/**
 * Snapshot and reset per-turn Claude assistant tracking state atomically at `result`.
 */
function consumeClaudeTurnUsageState(sessionState) {
  if (!sessionState || typeof sessionState !== 'object') {
    return { lastRound: null, inFlightTurn: null };
  }
  const lastRound = sessionState._shineLastRoundUsage
    ? { ...sessionState._shineLastRoundUsage }
    : null;
  const inFlightTurn = sessionState._shineInFlightTurnUsage
    ? { ...sessionState._shineInFlightTurnUsage }
    : null;
  resetClaudeTurnUsageState(sessionState);
  return { lastRound, inFlightTurn };
}

/**
 * Build Claude SDK `result` `context-update` `metadata.tokenUsage`.
 *
 * Handles both standard Anthropic streams (where `assistant.message.usage` already
 * reports per-step cache tokens) AND third-party relays (e.g. Gemini via Anthropic
 * SSE where `message_start` has `cache_read_input_tokens: 0` and real cache counts
 * only arrive in `message_delta` / `result.usage`):
 *
 *  - Single-step turn (`roundCount <= 1`): `result.usage` IS that single API call's
 *    authoritative final usage, so always prefer `resultUsage` for `lastRound*`.
 *  - Multi-step turn (`roundCount > 1`) where `assistant` saw cache telemetry (or
 *    `result.usage` also has 0 cache): preserve final step's `lastRound*` so UI does
 *    not jump to the multi-step sum.
 *  - Multi-step turn (`roundCount > 1`) where `assistant` saw 0 cache YET `result.usage`
 *    has cache hits/writes: omit stale `lastRound*` (`lastRoundTelemetryIncomplete: true`)
 *    so UI shows the truthful turn/session hit rate instead of lying `0%`.
 */
function buildClaudeResultTokenUsage(baseTokenUsage, resultUsage, lastRoundUsage, inFlightTurnUsage) {
  const base = baseTokenUsage && typeof baseTokenUsage === 'object' ? { ...baseTokenUsage } : {};
  const turnInput = defaultNormalizeToken(resultUsage?.inputTokens ?? base.inputTokens);
  const turnRead = defaultNormalizeToken(resultUsage?.cacheReadTokens ?? base.cacheReadTokens);
  const turnWrite = defaultNormalizeToken(resultUsage?.cacheCreationTokens ?? base.cacheCreationTokens);

  const hasSavedRound = Boolean(
    lastRoundUsage &&
    typeof lastRoundUsage === 'object' &&
    (
      defaultNormalizeToken(lastRoundUsage.inputTokens) +
      defaultNormalizeToken(lastRoundUsage.cacheReadTokens) +
      defaultNormalizeToken(lastRoundUsage.cacheCreationTokens)
    ) > 0,
  );
  const roundCount = hasSavedRound ? Math.max(1, defaultNormalizeToken(lastRoundUsage.roundCount)) : 1;

  // Case 1: Single-step turn (or no per-step assistant usage observed) — result.usage is authoritative.
  if (!hasSavedRound || roundCount <= 1) {
    return {
      ...base,
      lastRoundInputTokens: turnInput,
      lastRoundCacheReadTokens: turnRead,
      lastRoundCacheCreationTokens: turnWrite,
      roundCount: 1,
      turnInputTokens: turnInput,
      turnCacheReadTokens: turnRead,
      turnCacheCreationTokens: turnWrite,
      turnInFlight: false,
    };
  }

  // Detect relays that defer cache reporting from `message_start` (`assistant`) to `message_delta` (`result`).
  const inFlightCache = inFlightTurnUsage && typeof inFlightTurnUsage === 'object'
    ? defaultNormalizeToken(inFlightTurnUsage.cacheReadTokens) + defaultNormalizeToken(inFlightTurnUsage.cacheCreationTokens)
    : defaultNormalizeToken(lastRoundUsage.cacheReadTokens) + defaultNormalizeToken(lastRoundUsage.cacheCreationTokens);
  const resultHasCache = (turnRead + turnWrite) > 0;

  // Case 3: Multi-step turn with deferred cache reporting — do NOT emit stale `lastRoundCacheReadTokens: 0`.
  if (inFlightCache === 0 && resultHasCache) {
    return {
      ...base,
      roundCount,
      turnInputTokens: turnInput,
      turnCacheReadTokens: turnRead,
      turnCacheCreationTokens: turnWrite,
      turnInFlight: false,
      lastRoundTelemetryIncomplete: true,
    };
  }

  // Case 2: Standard multi-step turn — preserve exact final API call usage.
  return {
    ...base,
    lastRoundInputTokens: defaultNormalizeToken(lastRoundUsage.inputTokens),
    lastRoundCacheReadTokens: defaultNormalizeToken(lastRoundUsage.cacheReadTokens),
    lastRoundCacheCreationTokens: defaultNormalizeToken(lastRoundUsage.cacheCreationTokens),
    roundCount,
    turnInputTokens: turnInput,
    turnCacheReadTokens: turnRead,
    turnCacheCreationTokens: turnWrite,
    turnInFlight: false,
  };
}

/**
 * Ensure shallow context merges in `SessionManagerV2.mergeSessionContextUpdate`
 * never clobber persisted `metadata.lifetimeUsage` when a `context-update` fires
 * right after `turn_complete` (OpenAI-API & Codex) or during later turns.
 */
function preserveLifetimeUsageInMergedContext(prevContext, mergedContext, sessionLifetimeUsage) {
  if (!mergedContext || typeof mergedContext !== 'object') return mergedContext;
  const candidate = hasAnyUsageTokens(sessionLifetimeUsage)
    ? sessionLifetimeUsage
    : (hasAnyUsageTokens(prevContext?.metadata?.lifetimeUsage) ? prevContext.metadata.lifetimeUsage : null);
  if (!candidate) return mergedContext;

  const meta = mergedContext.metadata;
  if (meta && typeof meta === 'object') {
    if (!hasAnyUsageTokens(meta.lifetimeUsage)) {
      mergedContext.metadata = { ...meta, lifetimeUsage: { ...candidate } };
    }
  } else {
    mergedContext.metadata = { lifetimeUsage: { ...candidate } };
  }
  return mergedContext;
}

module.exports = {
  normalizeCodexUsageSnapshot,
  resolveCodexLastTurnDelta,
  recordClaudeAssistantStepUsage,
  resetClaudeTurnUsageState,
  consumeClaudeTurnUsageState,
  buildClaudeResultTokenUsage,
  preserveLifetimeUsageInMergedContext,
};
