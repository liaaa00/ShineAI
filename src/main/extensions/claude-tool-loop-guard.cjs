'use strict';

// Circuit-breaker for ClaudeSdkAdapter when a model/proxy gets stuck in a loop
// emitting unparseable tool JSON (`InputValidationError: ... could not be parsed as JSON`).
const INVALID_TOOL_JSON_RE = /InputValidationError:\s*(?:\S+\s+)?was called with input that could not be parsed as JSON/i;
const DEFAULT_THRESHOLD = 4;

class ClaudeToolLoopGuard {
  constructor(threshold = DEFAULT_THRESHOLD) {
    this.threshold = threshold;
    this.consecutiveBySession = new Map();
  }

  reset(sessionId) {
    if (sessionId) this.consecutiveBySession.delete(sessionId);
  }

  observeToolResult(sessionId, { isError, resultText } = {}) {
    if (!sessionId) return { tripped: false, count: 0 };
    if (!isError) {
      this.consecutiveBySession.delete(sessionId);
      return { tripped: false, count: 0 };
    }
    if (!INVALID_TOOL_JSON_RE.test(String(resultText || ''))) {
      return { tripped: false, count: this.consecutiveBySession.get(sessionId) || 0 };
    }
    const next = (this.consecutiveBySession.get(sessionId) || 0) + 1;
    this.consecutiveBySession.set(sessionId, next);
    if (next >= this.threshold) {
      this.consecutiveBySession.delete(sessionId);
      return { tripped: true, count: next };
    }
    return { tripped: false, count: next };
  }
}

module.exports = { ClaudeToolLoopGuard, INVALID_TOOL_JSON_RE };
