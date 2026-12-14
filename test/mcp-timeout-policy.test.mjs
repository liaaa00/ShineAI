import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  normalizeMcpTimeoutMs,
  MIN_MCP_TIMEOUT_MS,
  DEFAULT_MAX_MCP_TIMEOUT_MS,
} = require('../src/main/extensions/mcp-timeout-policy.cjs');
const guard = require('../src/main/chunks/AgentMCPServerPathGuard-B4oe9EWb.js');

test('normalizeMcpTimeoutMs promotes sub-1000 values from seconds and clamps bounds', () => {
  assert.equal(normalizeMcpTimeoutMs(110), 110000);
  assert.equal(normalizeMcpTimeoutMs('110'), 110000);
  assert.equal(normalizeMcpTimeoutMs(1), MIN_MCP_TIMEOUT_MS);
  assert.equal(normalizeMcpTimeoutMs(0.5), MIN_MCP_TIMEOUT_MS);
  assert.equal(normalizeMcpTimeoutMs(1200), MIN_MCP_TIMEOUT_MS);
  assert.equal(normalizeMcpTimeoutMs(30000), 30000);
  assert.equal(normalizeMcpTimeoutMs(900), DEFAULT_MAX_MCP_TIMEOUT_MS);
  assert.equal(normalizeMcpTimeoutMs(9999999), DEFAULT_MAX_MCP_TIMEOUT_MS);
  assert.equal(normalizeMcpTimeoutMs(0), undefined);
  assert.equal(normalizeMcpTimeoutMs(-10), undefined);
  assert.equal(normalizeMcpTimeoutMs(undefined), undefined);
  assert.equal(normalizeMcpTimeoutMs(null), undefined);
  assert.equal(normalizeMcpTimeoutMs('not-a-number'), undefined);
});

test('AgentMCPServerPathGuard applies safe timeout floor across bridge and deadline helpers', () => {
  assert.equal(guard.resolveBridgeRequestTimeoutMs('mcp:call_tool', 110), 110000);
  assert.equal(guard.resolveBridgeRequestTimeoutMs('mcp:call_tool', 2), 5000);
  assert.equal(guard.resolveBridgeRequestTimeoutMs('mcp:call_tool', undefined), 660000);
  assert.equal(guard.resolveCallToolBudgetMs('mcp:call_tool', { timeout: 110 }), 111000);
  assert.equal(guard.resolveCallToolBudgetMs('mcp:call_tool', { arguments: { timeout: 60 } }), 61000);
});
