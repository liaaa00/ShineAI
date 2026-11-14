'use strict';

// The Claude PreToolUse hook is the only point where ShineAI sees a tool name
// and its arguments before execution. This module is the typed decision layer
// in front of it: a named vocabulary (borrowed from dsh's tool decisions, not
// its code), deny-precedence aggregation across policy sources, and a bounded
// single-line reason. "ask" has no renderer channel yet, so it denies instead
// of silently becoming an allow. ponytail: pure functions only; per-source
// wiring (session mode, disabled skills) stays in its existing modules until a
// source actually needs to feed the gate.
const MAX_REASON = 200;
const VOCABULARY = new Set(['allow', 'allowed-once', 'ask', 'deny']);
const GRANTS = new Set(['allow', 'allowed-once']);
// Deny beats ask beats a grant; a malformed decision is treated as deny.
const PRECEDENCE = ['deny', 'ask', 'allowed-once', 'allow'];
const DEFAULT_REASON = { deny: 'denied by permission policy', ask: 'requires user confirmation' };

function reason(value) {
  if (typeof value !== 'string') return;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return;
  return text.length > MAX_REASON ? text.slice(0, MAX_REASON - 1) + '…' : text;
}

// Accepts a decision name or an SDK-style {behavior, message} object.
function normalize(value) {
  const raw = typeof value === 'string' ? value : value?.behavior;
  const known = VOCABULARY.has(raw);
  const decision = known ? raw : 'deny';
  const message = typeof value === 'string' ? undefined : reason(value?.message);
  const fallback = known ? DEFAULT_REASON[decision]
    : raw === undefined || raw === null ? DEFAULT_REASON.deny
      : 'unrecognized permission decision: ' + String(raw);
  return { decision, reason: message || fallback };
}

function aggregate(sources = []) {
  const decisions = sources.filter(Boolean).map(normalize);
  for (const name of PRECEDENCE) {
    const hit = decisions.find(item => item.decision === name);
    if (hit) return hit;
  }
  // No source at all is not permission.
  return { decision: 'deny', reason: DEFAULT_REASON.deny };
}

function decide(result) {
  const picked = aggregate([result]);
  return { allow: GRANTS.has(picked.decision), decision: picked.decision, reason: picked.reason };
}

function failed(error) {
  const detail = reason(error?.message);
  return { allow: false, decision: 'deny', reason: detail ? 'permission check failed: ' + detail : 'permission check failed' };
}

async function evaluate(check) {
  try { return decide(await check()); }
  catch (error) { return failed(error); }
}

module.exports = { MAX_REASON, VOCABULARY, PRECEDENCE, reason, normalize, aggregate, decide, failed, evaluate };
