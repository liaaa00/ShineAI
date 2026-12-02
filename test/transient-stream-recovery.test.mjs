import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  isTransientExhaustedMessage,
  formatTransientRecoveryLabel,
  formatTransientRecoveryHint,
} from '../src/renderer/assets/dev-stream-recovery.mjs';
import { isTurnErrorMessage, displayRuntimeActivity } from '../src/renderer/assets/dev-task-progress.mjs';

const require = createRequire(import.meta.url);
const recovery = require('../src/main/extensions/transient-stream-recovery.cjs');

test('classifies transient upstream/gateway interruptions and rejects permanent errors', () => {
  const positives = [
    'API Error: 499 status code (no body)',
    'API Error: 502 Bad Gateway',
    'API Error: 503 Service Unavailable',
    'API Error: 504 Gateway Timeout',
    'HTTP 524 origin timed out',
    'Error: 429 Too Many Requests',
    'API Error: 529 overloaded_error',
    'Error: read ECONNRESET',
    'FetchError: socket hang up',
    'Error: premature close',
  ];
  for (const sample of positives) {
    const res = recovery.classifyTransientStreamError(sample);
    assert.ok(res && res.transient, `Expected transient match for: ${sample}`);
  }

  const negatives = [
    'API Error: 400 {"error":{"message":"claude-opus-5-5 requires adaptive thinking","type":"invalid_request_error"}}',
    'API Error: 401 unauthorized invalid api key',
    'API Error: 403 forbidden',
    'API Error: 404 model not found',
    'API Error: 402 payment required insufficient_quota',
    'billing_error: credit balance too low',
    'prompt is too long: context_length_exceeded',
    'assistant history corrupted (thinking block)',
    'AbortError: user_abort',
    'ENOENT: codex.exe not found',
    'failed to read CODEX_HOME: 拒绝访问 (os error 5)',
    '这是一段正常的中文技术解释，提到了 499 通常是 Nginx 客户端主动断连状态码。' + '补充说明。'.repeat(160),
  ];
  for (const sample of negatives) {
    const res = recovery.classifyTransientStreamError(sample);
    assert.equal(res, null, `Expected non-transient for: ${sample}`);
  }
});

test('Claude transient 499 suppresses raw error bubble, schedules hidden auto-continue, and resets on progress', async () => {
  const timers = [];
  const emitted = [];
  const stateUpdates = [];
  const controller = recovery.createRecoveryController({
    maxAttempts: 3,
    delays: [10, 20, 30],
    setTimeout: (fn, delay) => {
      const handle = { fn, delay, cancelled: false };
      timers.push(handle);
      return handle;
    },
    clearTimeout: handle => { if (handle) handle.cancelled = true; },
    onChanged: state => stateUpdates.push(state),
  });

  const enqueued = [];
  const sessionObj = { status: 'running', messages: [] };
  const ctx = {
    sessions: new Map([['s-499', sessionObj]]),
    inputStreams: new Map([['s-499', { enqueue: msg => { enqueued.push(msg); return true; } }]]),
    softAbortSessions: new Set(),
    emit: (type, id, payload) => emitted.push({ type, id, payload }),
  };

  // 1. Assistant message carrying raw 499 error is intercepted instead of emitted to chat
  const intercepted = controller.interceptClaudeAssistantError(
    ctx,
    's-499',
    sessionObj,
    { isApiErrorMessage: true },
    'API Error: 499 status code (no body)',
    []
  );
  assert.equal(intercepted, true);
  assert.equal(emitted.length, 0);

  // 2. Result event schedules backoff retry #1
  const outcome = controller.handleClaudeResult(ctx, 's-499', sessionObj, {
    subtype: 'error_during_execution',
    is_error: true,
    result: 'API Error: 499 status code (no body)',
  });
  assert.equal(outcome, 'scheduled');
  assert.equal(controller.snapshot('s-499').active, true);
  assert.equal(controller.snapshot('s-499').attempt, 1);
  assert.equal(controller.snapshot('s-499').code, '499');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 10);

  // Run backoff timer -> enqueues hidden recovery prompt into active stream
  await timers[0].fn();
  assert.equal(enqueued.length, 1);
  assert.match(enqueued[0].message.content[0].text, /TRANSIENT_STREAM_RECOVERY/);
  assert.match(enqueued[0].message.content[0].text, /HTTP 499/);
  assert.equal(sessionObj.messages.length, 0);

  // 3. Real progress clears retry counter & active status
  controller.markProgress('s-499');
  assert.equal(controller.snapshot('s-499').active, false);
  assert.equal(controller.snapshot('s-499').attempt, 0);
  assert.ok(stateUpdates.some(s => s.active && s.attempt === 1));
  assert.equal(stateUpdates.at(-1).active, false);
});

test('Claude transient recovery falls back to sendInternalAutoContinue when inputStream is closed and trips circuit breaker after max attempts', async () => {
  const timers = [];
  const emitted = [];
  const fallbackPrompts = [];
  let turnCompletedCount = 0;

  const controller = recovery.createRecoveryController({
    maxAttempts: 2,
    delays: [5, 10],
    setTimeout: (fn, delay) => {
      const handle = { fn, delay, cancelled: false };
      timers.push(handle);
      return handle;
    },
    clearTimeout: handle => { if (handle) handle.cancelled = true; },
  });

  const sessionObj = { status: 'running', messages: [] };
  const ctx = {
    sessions: new Map([['s-breaker', sessionObj]]),
    inputStreams: new Map([['s-breaker', { enqueue: () => false }]]),
    softAbortSessions: new Set(),
    sendInternalAutoContinue: async (_id, prompt) => { fallbackPrompts.push(prompt); },
    emit: (type, id, payload) => emitted.push({ type, id, payload }),
  };

  // Attempt 1
  assert.equal(controller.handleClaudeResult(ctx, 's-breaker', sessionObj, { subtype: 'error', is_error: true, result: 'API Error: 499 status code (no body)' }), 'scheduled');
  await timers[0].fn();
  assert.equal(fallbackPrompts.length, 1);

  // Attempt 2
  assert.equal(controller.handleClaudeResult(ctx, 's-breaker', sessionObj, { subtype: 'error', is_error: true, result: 'API Error: 502 Bad Gateway' }), 'scheduled');
  await timers[1].fn();
  assert.equal(fallbackPrompts.length, 2);

  // Attempt 3 -> circuit breaker trips
  const outcome = controller.handleClaudeResult(
    ctx,
    's-breaker',
    sessionObj,
    { subtype: 'error', is_error: true, result: 'API Error: 499 status code (no body)' },
    { emitTurnComplete: () => { turnCompletedCount += 1; } }
  );
  assert.equal(outcome, 'exhausted');
  assert.equal(turnCompletedCount, 1);
  assert.equal(sessionObj.status, 'waiting_input');
  assert.equal(controller.snapshot('s-breaker').active, false);
  assert.equal(controller.snapshot('s-breaker').exhausted, true);
  assert.equal(sessionObj.messages.length, 1);
  assert.equal(isTransientExhaustedMessage(sessionObj.messages[0]), true);
  assert.equal(isTurnErrorMessage(sessionObj.messages[0]), true);
  assert.match(sessionObj.messages[0].content, /已自动重试 2 次/);
  assert.match(displayRuntimeActivity('Turn completed (waiting for next input)', true, { messages: sessionObj.messages }), /请求失败/);
});

test('User soft abort cancels scheduled recovery and prevents hidden retry', async () => {
  const timers = [];
  const enqueued = [];
  const controller = recovery.createRecoveryController({
    maxAttempts: 3,
    delays: [50],
    setTimeout: (fn, delay) => {
      const handle = { fn, delay, cancelled: false };
      timers.push(handle);
      return handle;
    },
    clearTimeout: handle => { if (handle) handle.cancelled = true; },
  });

  const sessionObj = { status: 'running', messages: [] };
  const ctx = {
    sessions: new Map([['s-abort', sessionObj]]),
    inputStreams: new Map([['s-abort', { enqueue: msg => { enqueued.push(msg); return true; } }]]),
    softAbortSessions: new Set(),
    emit: () => {},
  };

  assert.equal(controller.handleClaudeResult(ctx, 's-abort', sessionObj, { subtype: 'error', is_error: true, result: 'API Error: 499 status code (no body)' }), 'scheduled');
  ctx.softAbortSessions.add('s-abort');
  controller.cancelSession('s-abort');
  assert.equal(timers[0].cancelled, true);
  await timers[0].fn();
  assert.equal(enqueued.length, 0);
  assert.equal(controller.snapshot('s-abort').active, false);
});

test('Codex transient turn/completed failure auto-resumes via syntheticMeta and supports one-click manual continue', async () => {
  const timers = [];
  const codexSent = [];
  const controller = recovery.createRecoveryController({
    maxAttempts: 2,
    delays: [15, 25],
    setTimeout: (fn, delay) => {
      const handle = { fn, delay, cancelled: false };
      timers.push(handle);
      return handle;
    },
    clearTimeout: handle => { if (handle) handle.cancelled = true; },
  });

  const codexSession = {
    activeTurnId: 't-1',
    lastUpstreamError: 'HTTP 499 Client Closed Request',
    adapter: { status: 'running', messages: [] },
  };
  const codexAdapter = {
    providerId: 'codex',
    sessions: new Map([['s-codex', codexSession]]),
    _userAbortedSessions: new Set(),
    _terminatedSessions: new Set(),
    resetTurnState: (_id, s) => { s.activeTurnId = undefined; },
    sendMessage: async (_id, prompt, opts) => { codexSent.push({ prompt, opts }); },
    emit: () => {},
  };

  const handled = controller.handleCodexTurnFailed(codexAdapter, 's-codex', codexSession, new Date().toISOString(), {
    message: 'API Error: 499 status code (no body)',
  });
  assert.equal(handled, true);
  assert.equal(codexSession.activeTurnId, undefined);
  assert.equal(controller.snapshot('s-codex').active, true);
  await timers[0].fn();
  assert.equal(codexSent.length, 1);
  assert.equal(codexSent[0].opts?.syntheticMeta?.source, 'transient_stream_recovery');

  // Manual continue through installed manager uses hidden syntheticMeta send
  controller.installManager({
    sessions: new Map([['s-codex', { id: 's-codex', provider: 'codex', status: 'waiting_input' }]]),
    resolveAdapter: () => codexAdapter,
  });
  const manual = await controller.continueInterruptedSession('s-codex');
  assert.equal(manual.success, true);
  assert.equal(manual.mode, 'codex-hidden-continue');
  assert.equal(codexSent.length, 2);
  assert.equal(codexSent[1].opts?.syntheticMeta?.source, 'transient_stream_recovery_manual');
});

test('Renderer recovery banner formatters produce clear Chinese and English labels', () => {
  const active = {
    active: true,
    attempt: 2,
    maxAttempts: 3,
    code: '499',
    zhReason: '上游连接瞬时中断',
    enReason: 'Upstream connection closed',
  };
  assert.equal(formatTransientRecoveryLabel(active, true), '上游连接瞬时中断 (499)，正在自动续接 (2/3)');
  assert.equal(formatTransientRecoveryLabel(active, false), 'Upstream connection closed (499), auto-resuming (2/3)');
  assert.match(formatTransientRecoveryHint(active, true), /自动继续/);
  assert.match(formatTransientRecoveryHint(active, false), /Context preserved/);
});

test('cancel persists after adapter cleanup and ignores late errors until a fresh user turn', async () => {
  const timers=[];const c=recovery.createRecoveryController({setTimeout:fn=>{timers.push(fn);return fn;},clearTimeout:()=>{}});
  const s={status:'running',messages:[]};const ctx={sessions:new Map([['late',s]]),softAbortSessions:new Set(),emit(){}};
  c.cancelSession('late');
  assert.equal(c.handleClaudeResult(ctx,'late',s,{is_error:true,result:'API Error: 499 status code (no body)'}),null);
  c.markProgress('late');
  assert.equal(c.scheduleClaudeRecovery(ctx,'late',s,c.classifyTransientStreamError('HTTP 502')),'aborted');
  assert.equal(timers.length,0);
  c.resetSession('late');
  assert.equal(c.handleClaudeResult(ctx,'late',s,{is_error:true,result:'API Error: 499 status code (no body)'}),'scheduled');
  assert.equal(timers.length,1);c.cancelSession('late');
});
