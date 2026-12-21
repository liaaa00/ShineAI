'use strict';

// Per-launch capability token + Origin guard for ShineAI's localhost AgentBridge
// WebSocket server (`127.0.0.1:<port>`). Prevents local unauthorized processes
// and cross-site WebSocket hijacking (CSWSH) from invoking privileged bridge RPCs
// (`spawn_agent`, `shineai_write_file`, `call_mcp_tool`, etc.).

const crypto = require('node:crypto');

let cachedToken = null;

function getBridgeToken() {
  if (!cachedToken) {
    const preset = typeof process.env.SHINEAI_INTERNAL_BRIDGE_TOKEN === 'string'
      ? process.env.SHINEAI_INTERNAL_BRIDGE_TOKEN.trim()
      : '';
    cachedToken = preset || crypto.randomBytes(32).toString('hex');
  }
  return cachedToken;
}

function constantTimeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractTokenFromRequest(req) {
  const headerToken = req?.headers?.['x-shineai-bridge-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  if (Array.isArray(headerToken) && typeof headerToken[0] === 'string' && headerToken[0].trim()) {
    return headerToken[0].trim();
  }
  try {
    const rawUrl = String(req?.url || '/');
    const parsed = new URL(rawUrl, 'http://127.0.0.1');
    const q = parsed.searchParams.get('token');
    if (q && q.trim()) return q.trim();
  } catch {}
  return '';
}

/**
 * `ws.WebSocketServer` `verifyClient` callback.
 * - Rejects any browser-originated request (`Origin` header present).
 * - Requires exact 32-byte per-launch token in `x-shineai-bridge-token` or `?token=`.
 */
function verifyBridgeClient(info) {
  const req = info?.req;
  const origin = req?.headers?.origin;
  if (typeof origin === 'string' && origin.trim().length > 0) {
    return false;
  }
  const provided = extractTokenFromRequest(req);
  return constantTimeEquals(provided, getBridgeToken());
}

function attachBridgeTokenEnv(env = {}) {
  return {
    ...(env && typeof env === 'object' ? env : {}),
    CLAUDEOPS_BRIDGE_TOKEN: getBridgeToken(),
  };
}

function resetBridgeTokenForTests(nextToken = null) {
  cachedToken = typeof nextToken === 'string' && nextToken ? nextToken : null;
}

module.exports = {
  getBridgeToken,
  constantTimeEquals,
  extractTokenFromRequest,
  verifyBridgeClient,
  attachBridgeTokenEnv,
  resetBridgeTokenForTests,
};
