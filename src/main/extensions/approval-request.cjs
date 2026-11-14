'use strict';

// User-confirmation channel for tool decisions the gate marks as "ask".
// One event channel plus one pending table: the caller emits a request and
// awaits an answer; a main-side consumer (setConsumer) or a renderer listening
// on CHANNEL answers through respond(id, decision).
//
// There is deliberately no path from "ask" to "allow" without an explicit
// allow-once / allow-session-tool reply. A missing consumer, a timeout, a
// cancellation or a throw all come back as deny.
//
// Waiting is opt-in. A live webContents proves nothing (in the real app it
// always exists), so it is never used as the signal that somebody may answer:
// the UI has to declare itself via setUiConnected(true) — normally from the
// renderer's subscription to CHANNEL — or a main-side hook via setConsumer.
// Without that declaration the ask is denied immediately, which is exactly the
// behaviour that existed before this channel was introduced.
// ponytail: no renderer wiring here in this round; the later UI calls
// setUiConnected(true) once it listens on CHANNEL.
const crypto = require('crypto');

const CHANNEL = 'execution:approval-request';
const DECISIONS = new Set(['allow-once', 'allow-session-tool', 'deny']);
const DEFAULT_TIMEOUT_MS = 60000;
const NOT_CONNECTED = 'approval ui not connected';

const pending = new Map();
const grants = new Map();
let consumer = null;
let uiConnected = false;
let timeoutMs = envTimeout();

function envTimeout() {
  const value = Number(process.env.SHINEAI_APPROVAL_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
}

function configure(options = {}) {
  if (Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) timeoutMs = options.timeoutMs;
  return { timeoutMs, channel: CHANNEL };
}

// Main-side UI hook. Returning a decision string (or {decision, reason}) answers
// the request; returning undefined leaves it to the renderer, then the clock.
function setConsumer(fn) {
  consumer = typeof fn === 'function' ? fn : null;
  return consumer !== null;
}

// Explicit "somebody can answer" declaration, made by the UI once it actually
// subscribes to CHANNEL. Never inferred from webContents: awaiting a window that
// does not listen would stall every ask until the timeout.
function setUiConnected(value) {
  uiConnected = value === true;
  return uiConnected;
}

function isUiConnected() {
  return uiConnected || consumer !== null;
}

function keyOf(value) {
  return typeof value === 'string' && value ? value : undefined;
}

function grant(sessionKey, toolName) {
  const session = keyOf(sessionKey);
  if (!session || !toolName) return false;
  const tools = grants.get(session) || new Set();
  tools.add(String(toolName));
  grants.set(session, tools);
  return true;
}

function granted(sessionKey, toolName) {
  const session = keyOf(sessionKey);
  if (!session || !toolName) return false;
  return !!grants.get(session)?.has(String(toolName));
}

function revokeSession(sessionKey) {
  const session = keyOf(sessionKey);
  return session ? grants.delete(session) : false;
}

// Accepts a webContents, a window-like {webContents}, or nothing at all.
function contentsOf(input) {
  if (!input) return null;
  if (typeof input.send === 'function' && typeof input.isDestroyed === 'function') return input;
  const nested = typeof input.webContents === 'function' ? input.webContents() : input.webContents;
  return nested && typeof nested.send === 'function' ? nested : null;
}

function alive(target) {
  if (!target) return false;
  try { return !(typeof target.isDestroyed === 'function' && target.isDestroyed()); } catch { return false; }
}

// Real main process fallback: the first live window, so a renderer that
// subscribes to CHANNEL receives the request without index.js passing one in.
function renderer() {
  try {
    for (const window of require('electron').BrowserWindow.getAllWindows()) {
      const contents = window && !window.isDestroyed() ? window.webContents : null;
      if (alive(contents)) return contents;
    }
  } catch { /* not running inside the main process */ }
  return null;
}

function emit(input, request = {}) {
  const id = crypto.randomUUID();
  const toolName = String(request.toolName || '');
  const sessionKey = keyOf(request.sessionKey);
  const payload = {
    id,
    toolName,
    toolInput: request.toolInput || {},
    decision: request.decision || 'ask',
    reason: request.reason,
    sessionKey,
    createdAt: new Date().toISOString()
  };
  return new Promise(resolve => {
    let done = false;
    const settle = (decision, reason) => {
      if (done) return false;
      done = true;
      const entry = pending.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        pending.delete(id);
      }
      const picked = DECISIONS.has(decision) ? decision : 'deny';
      // A session-wide grant is recorded wherever the reply came from.
      if (picked === 'allow-session-tool') grant(sessionKey, toolName);
      resolve({ id, decision: picked, ...(picked === 'deny' ? { reason: reason || 'approval denied' } : reason ? { reason } : {}) });
      return true;
    };
    // Nobody declared itself able to answer: deny at once, publish nothing.
    // This keeps the pre-channel behaviour (ask → deny) instead of burning the
    // timeout on a window that has no listener.
    if (!isUiConnected()) return settle('deny', NOT_CONNECTED);

    const target = alive(contentsOf(input)) ? contentsOf(input) : renderer();
    // A connected UI that vanished is a closed channel, not an approval.
    if (!consumer && !alive(target)) return settle('deny', 'approval channel unavailable');

    const entry = { id, toolName, sessionKey, timer: null, settle };
    pending.set(id, entry);
    entry.timer = setTimeout(() => settle('deny', 'approval request timed out'), timeoutMs);

    if (alive(target)) {
      try { target.send(CHANNEL, payload); }
      // A dying window is a missing consumer, not an approval.
      catch { if (!consumer) return settle('deny', 'approval channel unavailable'); }
    }
    if (consumer) {
      Promise.resolve()
        .then(() => consumer(payload))
        .then(out => {
          const decision = typeof out === 'string' ? out : out && out.decision;
          if (DECISIONS.has(decision)) return settle(decision, typeof out === 'string' ? undefined : out.reason);
          if (out === undefined || out === null) return; // no opinion yet: the renderer or the clock decides
          settle('deny', 'unrecognized approval response: ' + String(decision));
        })
        .catch(error => settle('deny', 'approval consumer failed: ' + ((error && error.message) || String(error))));
    }
  });
}

// An unknown id or a second answer is a no-op, so a request can only settle once.
function respond(id, decision, reason) {
  const entry = pending.get(id);
  if (!entry) return false;
  return entry.settle(DECISIONS.has(decision) ? decision : 'deny', reason);
}

function cancel(id, reason = 'approval request cancelled') {
  const entry = pending.get(id);
  return entry ? entry.settle('deny', reason) : false;
}

function pendingIds() {
  return [...pending.keys()];
}

function pendingCount() {
  return pending.size;
}

function reset() {
  for (const id of pendingIds()) cancel(id, 'approval requests reset');
  grants.clear();
  consumer = null;
  uiConnected = false;
  timeoutMs = envTimeout();
}

module.exports = {
  CHANNEL,
  DECISIONS,
  DEFAULT_TIMEOUT_MS,
  NOT_CONNECTED,
  configure,
  setConsumer,
  setUiConnected,
  isUiConnected,
  grant,
  granted,
  revokeSession,
  emit,
  respond,
  cancel,
  pendingIds,
  pendingCount,
  reset
};
