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

function codexRecoveryFixture(options = {}) {
  const timers = [], sent = [], queued = [], events = [];
  const controller = recovery.createRecoveryController({ delays: [1], maxAttempts: 3,
    setTimeout(fn, delay) { const timer = { fn, delay }; timers.push(timer); return timer; },
    clearTimeout(timer) { timer.cancelled = true; }, ...options });
  const session = { threadId: 'main', activeTurnId: 'old', lastServerEventAt: Date.now(),
    adapter: { status: 'running', messages: [] } };
  const adapter = { sessions: new Map([['s', session]]), _userAbortedSessions: new Set(),
    resetTurnState(id, s) { s.activeTurnId = undefined; },
    async sendMessage(id, prompt, opts) {
      // Same gate as the production Codex adapter: running + no turn queues input.
      if (session.adapter.status === 'running' && !session.activeTurnId) { queued.push(prompt); return; }
      sent.push({ prompt, opts }); session.adapter.status = 'running'; session.activeTurnId = 'retry';
    },
    abortCurrentTurn() { controller.cancelSession('s'); session.activeTurnId = undefined; },
    emit(...args) { events.push(args); },
    finalizeTurn() { session.adapter.status = 'waiting_input'; }
  };
  return { controller, timers, session, adapter, sent, queued, events };
}
test('Codex retry bypasses the running-without-turn queue and reaches the transport', async () => {
  const f = codexRecoveryFixture();
  f.controller.handleCodexTurnFailed(f.adapter, 's', f.session, '', { message: 'HTTP 502 Bad Gateway' });
  await f.timers[0].fn();
  assert.equal(f.sent.length, 1); assert.equal(f.queued.length, 0);
  assert.equal(f.sent[0].opts.syntheticMeta.source, 'transient_stream_recovery');
  f.controller.markProgress('s'); assert.equal(f.controller.snapshot('s').active, false);
});
test('Codex dispatch rejection retries transient errors with bounded attempts', async () => {
  const f = codexRecoveryFixture(); let calls = 0;
  f.adapter.sendMessage = async () => { calls++; throw Error('HTTP 503 Service Unavailable'); };
  f.controller.handleCodexTurnFailed(f.adapter, 's', f.session, '', { message: 'HTTP 502' });
  for (let i = 0; i < 3; i++) {
    const next = f.timers.find(t => t.delay === 1 && !t.ran && !t.cancelled);
    assert.ok(next); next.ran = true; await next.fn();
  }
  assert.equal(calls, 3); assert.equal(f.controller.snapshot('s').exhausted, true);
  assert.equal(f.session.adapter.status, 'waiting_input');
});
test('Codex retry without progress ends visibly instead of spinning forever', async () => {
  const f = codexRecoveryFixture({ codexResponseTimeoutMs: 25 });
  f.controller.handleCodexTurnFailed(f.adapter, 's', f.session, '', { message: 'HTTP 502' });
  await f.timers[0].fn();
  const deadline = f.timers.find(t => t.delay === 25); assert.ok(deadline);
  await deadline.fn();
  assert.equal(f.controller.snapshot('s').active, false);
  assert.equal(f.controller.snapshot('s').exhausted, true);
  assert.equal(f.session.adapter.status, 'waiting_input');
  assert.match(f.session.adapter.messages.at(-1).content, /未收到有效响应/);
});
test('late Codex dispatch failure cannot overwrite a fresh user turn', async () => {
  const f = codexRecoveryFixture(); let reject;
  f.adapter.sendMessage = () => new Promise((_, fail) => { reject = fail; });
  f.controller.handleCodexTurnFailed(f.adapter, 's', f.session, '', { message: 'HTTP 502' });
  const pending = f.timers[0].fn(); f.controller.resetSession('s');
  reject(Error('HTTP 503')); await pending;
  assert.equal(f.controller.snapshot('s').exhausted, false);
  assert.equal(f.session.adapter.messages.length, 0);
});

test('Codex progress ignores transport noise and foreign turns, and clears its deadline on output', async () => {
  const f = codexRecoveryFixture({ codexResponseTimeoutMs: 25 });
  f.controller.handleCodexTurnFailed(f.adapter, 's', f.session, '', { message: 'HTTP 502' });
  await f.timers[0].fn();
  const observe = (method, params) => f.controller.observeCodexProgress('s', f.session, method, params);
  observe('error', { message: 'Reconnecting 1/5' });
  observe('keepalive', {});
  observe('item/agentMessage/delta', { threadId: 'child', delta: 'foreign' });
  observe('item/agentMessage/delta', { threadId: 'main', turnId: 'old', delta: 'stale' });
  assert.equal(f.controller.snapshot('s').active, true);
  observe('item/agentMessage/delta', { threadId: 'main', turnId: 'retry', delta: 'recovered' });
  assert.equal(f.controller.snapshot('s').active, false);
  assert.equal(f.timers.find(t => t.delay === 25).cancelled, true);
});
test('Codex stopping after dispatch cancels the response deadline', async () => {
  const f = codexRecoveryFixture({ codexResponseTimeoutMs: 25 });
  f.controller.handleCodexTurnFailed(f.adapter, 's', f.session, '', { message: 'HTTP 502' });
  await f.timers[0].fn(); f.controller.cancelSession('s');
  await f.timers.find(t => t.delay === 25).fn();
  assert.equal(f.controller.snapshot('s').exhausted, false);
  assert.equal(f.session.adapter.messages.length, 0);
});
test('Codex recovery rebuild patch is idempotent and removes chat heartbeat/fallback claims', async () => {
  const { readFile } = await import('node:fs/promises');
  const { patchTransientRecoveryMain } = await import('../scripts/patch-transient-recovery.mjs');
  const source = await readFile(new URL('../src/main/index.js', import.meta.url), 'utf8');
  assert.equal(patchTransientRecoveryMain(source), source);
  assert.ok(source.includes('observeCodexProgress(a02,a05,a03,a04)'));
  assert.ok(!source.includes('Codex 仍在工作中……'));
  assert.ok(!source.includes('Codex WebSocket 连接受限，正在自动切换为 HTTP 协议'));
});

test('Claude 502 hang regression: second assistant error cannot neuter watchdog, dead streams rebuild instead of zombie-enqueuing, and post-dispatch stream death advances attempt', async () => {
  // 1. Second interceptClaudeAssistantError must NOT kill active responseTimer
  {
    const timers = [];
    const aborted = [];
    const ctrl = recovery.createRecoveryController({
      maxAttempts: 3,
      delays: [5, 10, 15],
      claudeResponseTimeoutMs: 50,
      setTimeout: (fn, delay) => { const h = { fn, delay, cancelled: false }; timers.push(h); return h; },
      clearTimeout: (h) => { if (h) h.cancelled = true; },
    });
    const sessionObj = { status: 'running', messages: [] };
    const ctx = {
      sessions: new Map([['s-wd-live', sessionObj]]),
      inputStreams: new Map([['s-wd-live', { enqueue: () => true, close: () => {} }]]),
      sdkQueries: new Map([['s-wd-live', { close: () => {} }]]),
      softAbortSessions: new Set(),
      abortHungRecovery: (id) => { aborted.push(id); ctx.inputStreams.delete(id); ctx.sdkQueries.delete(id); },
      sendInternalAutoContinue: async () => {},
      emit: () => {},
    };
    assert.equal(ctrl.handleClaudeResult(ctx, 's-wd-live', sessionObj, { is_error: true, result: 'API Error: 502 Bad Gateway' }), 'scheduled');
    await timers[0].fn(); // dispatches attempt 1 and arms 50ms responseTimer
    assert.equal(timers[1].delay, 50);

    // Another 502 assistant error arrives (bumps UI version) and CLI stalls without emitting result
    assert.equal(
      ctrl.interceptClaudeAssistantError(ctx, 's-wd-live', sessionObj, { isApiErrorMessage: true }, 'API Error: 502 Bad Gateway', []),
      true,
    );
    // Watchdog MUST still fire and advance to attempt 2/3 instead of freezing at 1/3 forever!
    timers[1].fn();
    assert.equal(aborted.length, 1);
    assert.equal(ctrl.snapshot('s-wd-live').attempt, 2);
  }

  // 2. Premature close BEFORE 1.5s backoff timer closes dead inputStream so timer rebuilds via sendInternalAutoContinue
  {
    const timers = [];
    const enqueued = [];
    const rebuilt = [];
    const closed = [];
    const ctrl = recovery.createRecoveryController({
      maxAttempts: 3,
      delays: [5, 10, 15],
      claudeResponseTimeoutMs: 50,
      setTimeout: (fn, delay) => { const h = { fn, delay, cancelled: false }; timers.push(h); return h; },
      clearTimeout: (h) => { if (h) h.cancelled = true; },
    });
    const sessionObj = { status: 'running', messages: [] };
    const ctx = {
      sessions: new Map([['s-dead-pre', sessionObj]]),
      inputStreams: new Map([['s-dead-pre', { enqueue: () => { enqueued.push(1); return true; }, close: () => closed.push('stream') }]]),
      sdkQueries: new Map([['s-dead-pre', { close: () => closed.push('query') }]]),
      softAbortSessions: new Set(),
      sendInternalAutoContinue: async (_id, prompt) => { rebuilt.push(prompt); },
      emit: () => {},
    };
    assert.equal(ctrl.handleClaudeResult(ctx, 's-dead-pre', sessionObj, { is_error: true, result: 'API Error: 502 Bad Gateway' }), 'scheduled');
    // CLI exits right before backoff timer runs
    assert.equal(ctrl.handleClaudePrematureClose(ctx, 's-dead-pre', sessionObj), true);
    assert.deepEqual(closed, ['stream', 'query']);
    assert.equal(ctx.inputStreams.has('s-dead-pre'), false);
    // Backoff timer runs -> must rebuild instead of zombie-enqueuing!
    await timers[0].fn();
    assert.equal(enqueued.length, 0);
    assert.equal(rebuilt.length, 1);
  }

  // 3. Stream exception or premature close AFTER Attempt 1 dispatch advances to Attempt 2 immediately (never swallowed)
  {
    const timers = [];
    const rebuilt = [];
    const ctrl = recovery.createRecoveryController({
      maxAttempts: 3,
      delays: [5, 10, 15],
      claudeResponseTimeoutMs: 50,
      setTimeout: (fn, delay) => { const h = { fn, delay, cancelled: false }; timers.push(h); return h; },
      clearTimeout: (h) => { if (h) h.cancelled = true; },
    });
    const sessionObj = { status: 'running', messages: [] };
    const ctx = {
      sessions: new Map([['s-post-death', sessionObj]]),
      inputStreams: new Map([['s-post-death', { enqueue: () => true, close: () => {} }]]),
      sdkQueries: new Map([['s-post-death', { close: () => {} }]]),
      softAbortSessions: new Set(),
      sendInternalAutoContinue: async (_id, prompt) => { rebuilt.push(prompt); },
      emit: () => {},
    };
    assert.equal(ctrl.handleClaudeResult(ctx, 's-post-death', sessionObj, { is_error: true, result: 'API Error: 502 Bad Gateway' }), 'scheduled');
    await timers[0].fn(); // Attempt 1 dispatched; entry.active=true, entry.timer=null
    assert.equal(ctrl.snapshot('s-post-death').attempt, 1);

    // Now CLI crashes with generic exit code 1 -> must NOT be swallowed as 'already_scheduled'; must advance to Attempt 2!
    assert.equal(
      ctrl.handleClaudeStreamException(ctx, 's-post-death', sessionObj, new Error('Claude Code process exited with code 1'), ''),
      'scheduled',
    );
    assert.equal(ctrl.snapshot('s-post-death').attempt, 2);
    const attempt2Timer = timers.find(t => t.delay === 10 && !t.cancelled);
    assert.ok(attempt2Timer);
    await attempt2Timer.fn();
    assert.equal(rebuilt.length, 1);
  }

  // 4. Hung sendInternalAutoContinue still trips watchdog, and observeClaudeStreamEvent ignores API Error deltas while clearing on real thinking/tool/text
  {
    const timers = [];
    const aborted = [];
    const ctrl = recovery.createRecoveryController({
      maxAttempts: 2,
      delays: [5, 10],
      claudeResponseTimeoutMs: 50,
      setTimeout: (fn, delay) => { const h = { fn, delay, cancelled: false }; timers.push(h); return h; },
      clearTimeout: (h) => { if (h) h.cancelled = true; },
    });
    const sessionObj = { status: 'running', messages: [] };
    const ctx = {
      sessions: new Map([['s-hung-send', sessionObj]]),
      inputStreams: new Map(),
      sdkQueries: new Map(),
      softAbortSessions: new Set(),
      abortHungRecovery: (id) => { aborted.push(id); },
      sendInternalAutoContinue: () => new Promise(() => {}), // hangs forever
      emit: () => {},
    };
    assert.equal(ctrl.handleClaudeResult(ctx, 's-hung-send', sessionObj, { is_error: true, result: 'API Error: 502 Bad Gateway' }), 'scheduled');
    const hungCall = timers[0].fn();
    const wd = timers.find(t => t.delay === 50 && !t.cancelled);
    assert.ok(wd, 'watchdog must be armed BEFORE awaiting sendInternalAutoContinue');
    wd.fn();
    assert.equal(aborted.length, 1);
    assert.equal(ctrl.snapshot('s-hung-send').attempt, 2);
    void hungCall;

    // observeClaudeStreamEvent ignores API Error text_delta but clears active state on thinking_delta / tool_use
    const ctrl2 = recovery.createRecoveryController({
      maxAttempts: 3,
      delays: [5],
      claudeResponseTimeoutMs: 50,
      setTimeout: (fn, delay) => { const h = { fn, delay, cancelled: false }; timers.push(h); return h; },
      clearTimeout: (h) => { if (h) h.cancelled = true; },
    });
    const s2 = { status: 'running', messages: [] };
    const ctx2 = {
      sessions: new Map([['s-evt', s2]]),
      inputStreams: new Map([['s-evt', { enqueue: () => true }]]),
      softAbortSessions: new Set(),
      emit: () => {},
    };
    ctrl2.handleClaudeResult(ctx2, 's-evt', s2, { is_error: true, result: 'API Error: 502 Bad Gateway' });
    await timers.at(-1).fn();
    assert.equal(ctrl2.snapshot('s-evt').active, true);
    ctrl2.observeClaudeStreamEvent('s-evt', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'API Error: 502 Bad Gateway (upstream failed)' } }, 'API Error: 502 Bad Gateway (upstream failed)');
    assert.equal(ctrl2.snapshot('s-evt').active, true, 'streamed API Error text must not falsely clear recovery');
    ctrl2.observeClaudeStreamEvent('s-evt', { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '继续处理第 22 集' } }, '');
    assert.equal(ctrl2.snapshot('s-evt').active, false, 'real thinking_delta clears recovery promptly');
  }
});
