'use strict';

const DEFAULT_MAX_MCP_TIMEOUT_MS = 660000;
const MIN_MCP_TIMEOUT_MS = 5000;
const SECONDS_ASSUMPTION_THRESHOLD_MS = 1000;

/**
 * Normalize caller-supplied MCP/bridge timeout values into safe milliseconds.
 * Models sometimes pass seconds (e.g. 110 meaning 110s) to a ms-based schema;
 * positive values < 1000 are promoted to seconds, and all values are clamped
 * to [minMs, maxMs] so sub-second timeouts never abort external MCP calls.
 */
function normalizeMcpTimeoutMs(raw, options = {}) {
  const minMs = Number.isFinite(options.minMs) && options.minMs > 0 ? options.minMs : MIN_MCP_TIMEOUT_MS;
  const maxMs = Number.isFinite(options.maxMs) && options.maxMs >= minMs ? options.maxMs : DEFAULT_MAX_MCP_TIMEOUT_MS;
  let num;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    num = Number(raw.trim());
  } else {
    return undefined;
  }
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const ms = num < SECONDS_ASSUMPTION_THRESHOLD_MS ? num * 1000 : num;
  return Math.min(Math.max(Math.round(ms), minMs), maxMs);
}

module.exports = {
  DEFAULT_MAX_MCP_TIMEOUT_MS,
  MIN_MCP_TIMEOUT_MS,
  SECONDS_ASSUMPTION_THRESHOLD_MS,
  normalizeMcpTimeoutMs,
};
