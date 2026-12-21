'use strict';

// Circuit-breaker for ClaudeSdkAdapter when a model/proxy gets stuck in a loop
// emitting unparseable tool JSON, hallucinating non-existent tool names
// (`No such tool available: ...`), or repeatedly omitting required tool args.
const INVALID_TOOL_JSON_RE = /InputValidationError:\s*(?:\S+\s+)?was called with input that could not be parsed as JSON/i;
const MISSING_TOOL_RE = /No such tool available:\s*\S+/i;
const MISSING_REQUIRED_PARAM_RE = /InputValidationError:\s*(?:[^\n.]+\.)?\s*(?:The required parameter\s+`?[^\s`]+`?\s+is missing|Missing required arguments)/i;
const LOOP_ERROR_RE = new RegExp(
  `${INVALID_TOOL_JSON_RE.source}|${MISSING_TOOL_RE.source}|${MISSING_REQUIRED_PARAM_RE.source}`,
  'i'
);
const DEFAULT_THRESHOLD = 4;

function classifyLoopError(resultText) {
  const text = String(resultText || '');
  if (INVALID_TOOL_JSON_RE.test(text)) return 'invalid_json';
  if (MISSING_TOOL_RE.test(text)) return 'missing_tool';
  if (MISSING_REQUIRED_PARAM_RE.test(text)) return 'missing_required_param';
  return null;
}

class ClaudeToolLoopGuard {
  constructor(threshold = DEFAULT_THRESHOLD) {
    this.threshold = threshold;
    this.consecutiveBySession = new Map();
  }

  reset(sessionId) {
    if (sessionId) this.consecutiveBySession.delete(sessionId);
  }

  observeToolResult(sessionId, { isError, resultText } = {}) {
    if (!sessionId) return { tripped: false, count: 0, kind: null };
    if (!isError) {
      this.consecutiveBySession.delete(sessionId);
      return { tripped: false, count: 0, kind: null };
    }
    const kind = classifyLoopError(resultText);
    if (!kind) {
      return { tripped: false, count: this.consecutiveBySession.get(sessionId) || 0, kind: null };
    }
    const next = (this.consecutiveBySession.get(sessionId) || 0) + 1;
    this.consecutiveBySession.set(sessionId, next);
    if (next >= this.threshold) {
      this.consecutiveBySession.delete(sessionId);
      return { tripped: true, count: next, kind };
    }
    return { tripped: false, count: next, kind };
  }
}

module.exports = {
  ClaudeToolLoopGuard,
  INVALID_TOOL_JSON_RE,
  MISSING_TOOL_RE,
  MISSING_REQUIRED_PARAM_RE,
  LOOP_ERROR_RE,
  classifyLoopError,
};
