import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { patchCodexErrorGuardMain, patchCodexErrorGuardRenderer } from '../scripts/patch-codex-error-guard.mjs';
import { isTransientExhaustedMessage, formatTransientRecoveryLabel } from '../src/renderer/assets/dev-stream-recovery.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const guard = require('../src/main/extensions/codex-error-guard.cjs');
const recovery = require('../src/main/extensions/transient-stream-recovery.cjs');
const hygiene = require('../src/main/extensions/system-prompt-hygiene.cjs');

test('shouldFinalizeCodexReconnect waits for attempt 5/5 to finish and records internal retry count', () => {
  const session = {};
  for (let i = 1; i <= 5; i += 1) {
    assert.equal(
      guard.shouldFinalizeCodexReconnect(session, { attempt: i, maxAttempts: 5, willRetry: true }),
      false,
      `attempt ${i}/5 with willRetry=true must not prematurely fail the turn`,
    );
  }
  assert.equal(session._codexReconnectAttempts, 5);

  // Without explicit willRetry, attempt === maxAttempts (5/5) still means attempt 5 is starting
  const legacySession = {};
  assert.equal(guard.shouldFinalizeCodexReconnect(legacySession, { attempt: 5, maxAttempts: 5 }), false);
  assert.equal(legacySession._codexReconnectAttempts, 5);
  assert.equal(guard.shouldFinalizeCodexReconnect(legacySession, { attempt: 6, maxAttempts: 5 }), true);

  // Explicit willRetry=false finalizes immediately
  assert.equal(guard.shouldFinalizeCodexReconnect(session, { attempt: 5, maxAttempts: 5, willRetry: false }), true);

  guard.resetCodexTurnErrorState(session);
  assert.equal(session._codexReconnectAttempts, 0);
});

test('shouldSuppressDuplicateCodexError collapses identical errors across onCodexError and turn/completed(failed)', () => {
  const session = {};
  const t0 = 1_700_000_000_000;
  const raw = 'stream disconnected before completion: idle timeout waiting for SSE';

  assert.equal(guard.shouldSuppressDuplicateCodexError(session, `Codex 错误: ${raw}`, t0), false);
  // 34ms later from turn/completed(failed) with a different prefix -> suppressed
  assert.equal(guard.shouldSuppressDuplicateCodexError(session, `⚠️ Codex 请求失败: ${raw}`, t0 + 34), true);
  // Exact same error again from legacy notification -> suppressed
  assert.equal(guard.shouldSuppressDuplicateCodexError(session, raw, t0 + 500), true);

  // Different error message is NOT suppressed
  assert.equal(guard.shouldSuppressDuplicateCodexError(session, '401 Unauthorized', t0 + 600), false);

  // Fresh user turn resets dedup window
  guard.resetCodexTurnErrorState(session);
  assert.equal(guard.shouldSuppressDuplicateCodexError(session, raw, t0 + 700), false);

  // Outside dedup window is NOT suppressed
  assert.equal(guard.shouldSuppressDuplicateCodexError(session, raw, t0 + 20_000), false);
});

test('transient-stream-recovery classifies Codex disconnect and SSE idle timeout cleanly without infinite retry loops', async () => {
  const closedInfo = recovery.classifyTransientStreamError(
    'stream disconnected before completion: stream closed before response.completed',
  );
  assert.ok(closedInfo && closedInfo.transient);
  assert.equal(closedInfo.code, 'network');
  assert.equal(closedInfo.sseIdleTimeout, false);

  const sseInfo = recovery.classifyTransientStreamError(
    'stream disconnected before completion: idle timeout waiting for SSE',
  );
  assert.ok(sseInfo && sseInfo.transient);
  assert.equal(sseInfo.code, 'sse_timeout');
  assert.equal(sseInfo.sseIdleTimeout, true);
  assert.equal(
    formatTransientRecoveryLabel({ active: true, attempt: 1, maxAttempts: 3, code: sseInfo.code, zhReason: sseInfo.zhReason }, true),
    '上游流式响应空闲超时，正在自动续接 (1/3)',
  );

  // Scenario A: Codex already ran 5 internal reconnects then hit SSE idle timeout ->
  // emit ONE clean exhausted recovery card with one-click continue, zero extra loop,
  // and suppress the follow-up turn/completed(failed) 34ms later.
  const timers = [];
  const emitted = [];
  let finalized = 0;
  const ctrl = recovery.createRecoveryController({
    maxAttempts: 3,
    delays: [10],
    setTimeout: (fn, ms) => { const h = { fn, ms }; timers.push(h); return h; },
    clearTimeout: () => {},
  });
  const codexSession = {
    activeTurnId: 'turn-1',
    _codexReconnectAttempts: 5,
    adapter: { status: 'running', messages: [] },
  };
  const adapter = {
    sessions: new Map([['s-sse', codexSession]]),
    _userAbortedSessions: new Set(),
    _terminatedSessions: new Set(),
    resetTurnState: (_id, s) => { s.activeTurnId = undefined; },
    finalizeTurn: () => { finalized += 1; codexSession.adapter.status = 'waiting_input'; },
    emit: (...args) => emitted.push(args),
  };

  assert.equal(
    ctrl.handleCodexTurnFailed(adapter, 's-sse', codexSession, '2026-12-24T06:27:08.768Z', {
      message: 'stream disconnected before completion: idle timeout waiting for SSE',
    }),
    true,
  );
  assert.equal(timers.length, 0, 'must not schedule another blind auto-retry after 5 internal SSE timeouts');
  assert.equal(ctrl.snapshot('s-sse').exhausted, true);
  assert.equal(finalized, 1);
  assert.equal(codexSession.adapter.messages.length, 1);
  assert.equal(isTransientExhaustedMessage(codexSession.adapter.messages[0]), true);
  assert.match(codexSession.adapter.messages[0].content, /Codex 内部已自动重连 5 次/);
  assert.match(codexSession.adapter.messages[0].content, /继续执行/);

  // 34ms later: turn/completed(failed) arrives with the same error -> silently swallowed, no 2nd bubble!
  assert.equal(
    ctrl.handleCodexTurnFailed(adapter, 's-sse', codexSession, '2026-12-24T06:27:08.802Z', {
      message: 'stream disconnected before completion: idle timeout waiting for SSE',
    }),
    true,
  );
  assert.equal(codexSession.adapter.messages.length, 1);
  assert.equal(emitted.filter(([ev]) => ev === 'conversation-message').length, 1);

  // Scenario B: Short stream closed before response.completed without exhausted SSE loop -> auto-resumes!
  const sent = [];
  const shortSession = { activeTurnId: 't-2', _codexReconnectAttempts: 1, adapter: { status: 'running', messages: [] } };
  const shortAdapter = {
    sessions: new Map([['s-short', shortSession]]),
    _userAbortedSessions: new Set(),
    _terminatedSessions: new Set(),
    resetTurnState: (_id, s) => { s.activeTurnId = undefined; },
    sendMessage: async (_id, prompt, opts) => sent.push({ prompt, opts }),
    emit: () => {},
  };
  assert.equal(
    ctrl.handleCodexTurnFailed(shortAdapter, 's-short', shortSession, '', {
      message: 'stream disconnected before completion: stream closed before response.completed',
    }),
    true,
  );
  assert.equal(timers.length, 1);
  await timers[0].fn();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].opts?.syntheticMeta?.source, 'transient_stream_recovery');
});

test('host identity prompt explicitly prioritizes user opt-outs for skills, MCP, and testing', () => {
  const zh = hygiene.buildCompactIdentityPrompt({ toolPrefix: 'mcp__shineai-agent__', language: 'zh', isChild: false });
  const en = hygiene.buildCompactIdentityPrompt({ toolPrefix: 'mcp__shineai-agent__', language: 'en', isChild: false });
  assert.match(zh, /用户限制优先/);
  assert.match(zh, /不用 skill/);
  assert.match(zh, /禁止测试/);
  assert.match(zh, /30KB\+/);
  assert.match(en, /user constraints first/i);
  assert.match(en, /explicitly forbids skills/i);
  assert.match(en, /explicitly forbids testing/i);
  assert.match(en, /30KB\+/);
});

test('observeCodexProgress counts non-empty completed Reasoning items and summaryPartAdded as live progress', () => {
  const ctrl = recovery.createRecoveryController({ setTimeout: () => ({}), clearTimeout: () => {} });
  const session = { threadId: 't-main', activeTurnId: 'turn-1', lastSubstantiveEventAt: 100 };

  // Empty/hollow Reasoning item without encrypted_content or summary must NOT refresh timestamp
  ctrl.observeCodexProgress('s-r', session, 'item/completed', {
    threadId: 't-main',
    turnId: 'turn-1',
    item: { type: 'Reasoning', summary: [] },
  });
  assert.equal(session.lastSubstantiveEventAt, 100);

  // Foreign thread Reasoning item must NOT refresh timestamp
  ctrl.observeCodexProgress('s-r', session, 'codex/event/item_completed', {
    msg: { thread_id: 't-child', turn_id: 'turn-1', item: { type: 'Reasoning', encrypted_content: 'abc' } },
  });
  assert.equal(session.lastSubstantiveEventAt, 100);

  // Real current-turn encrypted Reasoning item (like right after Codex reconnects) refreshes lastSubstantiveEventAt
  ctrl.observeCodexProgress('s-r', session, 'codex/event/item_completed', {
    msg: { thread_id: 't-main', turn_id: 'turn-1', item: { type: 'Reasoning', encrypted_content: 'x'.repeat(200), summary: [] } },
  });
  assert.ok(session.lastSubstantiveEventAt > 100, 'non-empty Reasoning item must refresh lastSubstantiveEventAt');

  // summaryPartAdded also refreshes lastSubstantiveEventAt
  session.lastSubstantiveEventAt = 200;
  ctrl.observeCodexProgress('s-r', session, 'item/reasoning/summaryPartAdded', { threadId: 't-main', turnId: 'turn-1' });
  assert.ok(session.lastSubstantiveEventAt > 200, 'summaryPartAdded must refresh lastSubstantiveEventAt');
});

test('patchCodexErrorGuardMain is applied with all markers and idempotent in src/main/index.js', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src', 'main', 'index.js'), 'utf8');
  for (const marker of [
    '/* shine-codex-reconnect-guard */',
    '/* shine-codex-reconnect-emitted */',
    '/* shine-codex-error-dedup */',
    '/* shine-codex-turn-err-dedup */',
    '/* shine-codex-user-reset-err */',
    '/* shine-codex-sm-err-dedup */',
  ]) {
    assert.ok(mainSrc.includes(marker), `missing codex error guard marker: ${marker}`);
  }
  assert.equal(patchCodexErrorGuardMain(mainSrc).changed, false, 'patchCodexErrorGuardMain must be idempotent');

  const rendSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'assets', 'index-0LVJEr5c.js'), 'utf8');
  for (const marker of [
    '/* shine-clear-pending-thinking-deltas */',
    '/* shine-drop-late-thinking-delta */',
    '/* shine-debounce-clear-thinking */',
    '/* shine-settled-no-stale-stream */',
  ]) {
    assert.ok(rendSrc.includes(marker), `missing renderer late-thinking cleanup marker: ${marker}`);
  }
  assert.equal(patchCodexErrorGuardRenderer(rendSrc).changed, false, 'patchCodexErrorGuardRenderer must be idempotent');
});

test('transient-stream-recovery classifies model temporarily at capacity as retryable HTTP 529', () => {
  const cap = recovery.classifyTransientStreamError(
    'The selected model is temporarily at capacity. Please try again shortly or select a different model.',
  );
  assert.ok(cap && cap.transient);
  assert.equal(cap.code, '529');
  assert.equal(cap.httpStatus, 529);
  assert.equal(cap.zhReason, '上游模型暂时满载');
  assert.equal(
    formatTransientRecoveryLabel({ active: true, attempt: 1, maxAttempts: 3, code: cap.code, zhReason: cap.zhReason }, true),
    '上游模型暂时满载 (529)，正在自动续接 (1/3)',
  );
});
