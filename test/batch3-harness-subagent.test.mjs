import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { patchHarnessV2Main, patchBrowserPreviewUxRenderer } from '../scripts/patch-harness-v2.mjs';
import { collectBrowserDiagnostics, setBrowserViewport } from '../src/main/runtime/browser-diagnostics.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const { VIEW_IMAGE_TOOL_DEF, executeViewImage, sniffImageMime, readImageDimensions } = require('../src/main/extensions/openai-view-image.cjs');
const { ClaudeToolLoopGuard } = require('../src/main/extensions/claude-tool-loop-guard.cjs');
const harness = require('../src/main/extensions/harness-optimization.cjs');
const recovery = require('../src/main/extensions/transient-stream-recovery.cjs');
const modeSync = require('../src/main/extensions/session-mode-sync.cjs');
const { WebLlmAdapter } = require('../src/main/extensions/web-llm-adapter.cjs');
const streamRecovery = require('../src/main/extensions/openai-stream-recovery.cjs');
const hygiene = require('../src/main/extensions/system-prompt-hygiene.cjs');
const dispatchPool = require('../src/main/extensions/agent-dispatch-pool.cjs');
const stallGuard = require('../src/main/extensions/agent-stall-guard.cjs');

// 1x1 valid PNG (67 bytes)
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

test('Batch 3 patches are applied and idempotent across main, renderer and shineai-claw', () => {
  const main = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.equal(patchHarnessV2Main(main).changed, false);
  assert.ok(main.includes('/* shine-view-image-exec */'));
  assert.ok(main.includes('/* shine-early-tool-images-start */'));
  assert.ok(main.includes('/* shine-modern-model-ctx-v2 */'));

  const renderer = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.equal(patchBrowserPreviewUxRenderer(renderer).changed, false);
  assert.ok(renderer.includes('/* shine-html-preview-filepath */'));
  assert.ok(renderer.includes('/* shine-browser-occlude-bbox */'));

  const clawTools = fs.readFileSync(path.join(root, 'resources/builtin-mcps/shineai-claw/dist/computer-use/providers/browser/tools.js'), 'utf8');
  assert.ok(clawTools.includes("registerTool('browser_get_diagnostics'"));
  assert.ok(clawTools.includes("registerTool('browser_set_viewport'"));
});

test('openai-view-image reads PNG via pathGuard, emits base64 to onToolImages, and blocks SVG/oversized', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-view-img-'));
  try {
    const pngPath = path.join(dir, 'shot.png');
    const svgPath = path.join(dir, 'icon.svg');
    fs.writeFileSync(pngPath, TINY_PNG);
    fs.writeFileSync(svgPath, '<svg></svg>');

    assert.equal(VIEW_IMAGE_TOOL_DEF.name, 'view_image');
    assert.equal(sniffImageMime(TINY_PNG, '.png'), 'image/png');
    assert.deepEqual(readImageDimensions(TINY_PNG, 'image/png'), { width: 1, height: 1 });

    const attached = [];
    const pathGuard = { assertPathAllowed: async (p) => path.resolve(p) };
    const text = await executeViewImage(pathGuard, { file_path: pngPath }, {
      onToolImages: (imgs) => attached.push(...imgs),
    });
    assert.equal(attached.length, 1);
    assert.equal(attached[0].mimeType, 'image/png');
    assert.equal(Buffer.from(attached[0].data, 'base64').equals(TINY_PNG), true);
    assert.match(text, /shot\.png.*image\/png.*1x1/);

    await assert.rejects(() => executeViewImage(pathGuard, { file_path: svgPath }), /read_file/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ClaudeToolLoopGuard trips on repeated No such tool available and missing required parameter loops', () => {
  const guard = new ClaudeToolLoopGuard(3);
  assert.equal(guard.observeToolResult('s1', { isError: true, resultText: 'No such tool available: tool' }).tripped, false);
  assert.equal(guard.observeToolResult('s1', { isError: true, resultText: 'No such tool available: tool' }).tripped, false);
  const res1 = guard.observeToolResult('s1', { isError: true, resultText: 'No such tool available: tool' });
  assert.equal(res1.tripped, true);
  assert.equal(res1.kind, 'missing_tool');

  assert.equal(guard.observeToolResult('s2', { isError: true, resultText: 'InputValidationError: ToolSearch failed. The required parameter `query` is missing' }).tripped, false);
  assert.equal(guard.observeToolResult('s2', { isError: true, resultText: 'InputValidationError: ToolSearch failed. The required parameter `query` is missing' }).tripped, false);
  const res2 = guard.observeToolResult('s2', { isError: true, resultText: 'InputValidationError: ToolSearch failed. The required parameter `query` is missing' });
  assert.equal(res2.tripped, true);
  assert.equal(res2.kind, 'missing_required_param');
});

test('harness-optimization resolves modern context windows and relative workingDirectory paths', () => {
  assert.equal(harness.resolveModelContextWindow('gemini-2.5-pro'), 1_000_000);
  assert.equal(harness.resolveModelContextWindow('gemini-3-flash'), 1_000_000);
  assert.equal(harness.resolveModelContextWindow('gpt-5'), 400_000);
  assert.equal(harness.resolveModelContextWindow('minimax-m4'), 200_000);
  assert.equal(harness.resolveModelContextWindow('deepseek-reasoner'), 131_072);
  assert.equal(harness.resolveModelContextWindow('unknown-custom-model'), null);

  // Relative write + absolute write to same file under workingDirectory must NOT run in the same parallel wave
  const dir = path.resolve(os.tmpdir(), 'shine-wd-wave');
  const waves = harness.planToolExecutionWaves([
    { id: '1', function: { name: 'write_file', arguments: JSON.stringify({ file_path: 'src/app.js' }) } },
    { id: '2', function: { name: 'edit_file', arguments: JSON.stringify({ file_path: path.join(dir, 'src/app.js') }) } },
  ], dir);
  assert.equal(waves.length, 2, 'same file via relative and absolute paths must serialize across waves');
});

test('transient-stream-recovery anchors 4xx codes and enforces Claude watchdog timeout', async () => {
  // Error mentioning port/line 404 inside a real 502 error should still be treated as transient 502!
  const transient = recovery.classifyTransientStreamError('API Error: 502 Bad Gateway (upstream port 4040 failed)');
  assert.ok(transient && transient.transient && transient.code === '502');

  // Real HTTP 404 must still be non-retryable
  assert.equal(recovery.classifyTransientStreamError('API Error: 404 model not found'), null);

  // Claude response watchdog fires and transitions to waiting_input when recovery gets no response
  const timers = [];
  const emitted = [];
  const ctrl = recovery.createRecoveryController({
    maxAttempts: 2,
    delays: [5],
    claudeResponseTimeoutMs: 50,
    setTimeout: (fn, ms) => { const h = { fn, ms, cancelled: false }; timers.push(h); return h; },
    clearTimeout: (h) => { if (h) h.cancelled = true; },
  });
  const sessionObj = { status: 'running', messages: [] };
  const ctx = {
    sessions: new Map([['s-wd', sessionObj]]),
    inputStreams: new Map([['s-wd', { enqueue: () => true }]]),
    softAbortSessions: new Set(),
    emit: (type, id, payload) => emitted.push({ type, id, payload }),
  };
  assert.equal(ctrl.handleClaudeResult(ctx, 's-wd', sessionObj, { is_error: true, result: 'API Error: 503 Service Unavailable' }), 'scheduled');
  assert.equal(timers.length, 1);
  await timers[0].fn(); // dispatches prompt & arms responseTimer
  assert.equal(timers.length, 2);
  assert.equal(timers[1].ms, 50);
  timers[1].fn(); // watchdog trips
  assert.equal(ctrl.snapshot('s-wd').exhausted, true);
  assert.equal(sessionObj.status, 'waiting_input');
});

test('multi-adapter parity: web-llm not in MUTABLE_PROMPT_ADAPTERS, emits turn_complete, forwards AbortSignal, multimodal hasVisibleAssistantText', async () => {
  assert.equal(modeSync.hasMutableSystemPromptAdapter('web-llm'), false);
  assert.equal(streamRecovery.hasVisibleAssistantText([{ type: 'text', text: 'hello' }]), true);
  assert.equal(streamRecovery.hasVisibleAssistantText([{ type: 'thinking', text: 'hmm' }]), false);

  // AbortSignal immediately terminates createGuardedIncomingReadableStream
  const fakeRes = new EventEmitter();
  let destroyed = false;
  fakeRes.destroy = () => { destroyed = true; };
  const ac = new AbortController();
  const rs = streamRecovery.createGuardedIncomingReadableStream({ res: fakeRes, signal: ac.signal, streamIdleMs: 60000 });
  const reader = rs.getReader();
  const readPromise = reader.read();
  ac.abort();
  await assert.rejects(() => readPromise, (err) => err?.name === 'AbortError');
  assert.equal(destroyed, true);

  // WebLlmAdapter forwards signal and emits turn_complete
  let receivedSignal = null;
  const events = [];
  const adapter = new WebLlmAdapter({
    getRuntime: () => ({
      storePath: 'dummy.json',
      ensurePort: async () => 9222,
      presets: {
        DEFAULT_MAX_CHARS: 50000,
        readStore: () => ({
          enabled: true,
          riskAcknowledgedAt: '2026-01-01T00:00:00Z',
          sites: [{ id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app', enabled: true, isDefault: true }],
        }),
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, s) => s,
        assertLength: () => {},
        askSite: async (_site, opts) => {
          receivedSignal = opts.signal;
          return { text: 'done', conversationUrl: 'https://gemini.google.com/app/c1' };
        },
      },
    }),
  });
  adapter.on('event', (ev) => events.push(ev));
  await adapter.startSession('w1', { model: 'gemini', initialPrompt: 'hi' });
  assert.ok(receivedSignal instanceof AbortSignal);
  assert.ok(events.some((e) => e.type === 'turn_complete'));
});

test('sub-agent acceleration: Lead+Executor supervisor prompt, child drops mcp_first_prompt, parallel pool probing, and 45s zero-progress fast-fail', async () => {
  // 1. Child drops mcp_first_prompt and forbids cold-start discovery
  const childKeys = hygiene.selectPromptKeysForHost('child', { adapterType: 'openai-api' }, ['role_prompt', 'mcp_first_prompt', 'skill_catalog_prompt', 'caller_append']);
  assert.equal(childKeys.includes('mcp_first_prompt'), false);
  const childId = hygiene.buildCompactIdentityPrompt({ isChild: true, language: 'zh' });
  assert.match(childId, /跳过冷启动/);
  assert.ok(childId.length < 600);

  // 2. Supervisor prompt allows direct quick fixes while remaining 100% strippable by session-mode-sync
  const sup = hygiene.buildCompactSupervisorPrompt({ language: 'zh' });
  assert.match(sup, /直接执行/);
  assert.equal(modeSync.hasSupervisorPromptText(sup), true);
  assert.equal(modeSync.hasSupervisorPromptText(modeSync.stripExactSnippets(sup, [])), false);

  // 3. Dispatch pool probes providers in parallel (3 x 60ms finishes well under 150ms)
  const providers = new Map([
    ['p1', { id: 'p1' }],
    ['p2', { id: 'p2' }],
    ['p3', { id: 'p3' }],
  ]);
  const started = Date.now();
  const route = await dispatchPool.resolveSpawnRoute({
    explicitProvider: false,
    pool: { restricted: true, allowedAgentProviders: ['p1', 'p2', 'p3'], allowedAgentModels: null },
    getProvider: (id) => providers.get(id),
    isAvailable: async (p) => {
      await new Promise((r) => setTimeout(r, 60));
      return p.id === 'p3';
    },
  });
  const elapsed = Date.now() - started;
  assert.equal(route.ok, true);
  assert.equal(route.providerId, 'p3');
  assert.ok(elapsed < 150, `parallel probing should finish in ~60ms, got ${elapsed}ms`);

  // 4. Zero-progress oneShot child in waiting_input stalls at 45s instead of 120s+
  const now = 1_000_000;
  const fakeMgr = {
    oneShotDetector: {
      getActivityAt: () => new Date(now - 50_000).toISOString(),
      getOutputAt: () => null,
    },
  };
  const stallZero = stallGuard.evaluateAgentStall(fakeMgr, 'a1', { oneShot: true, info: { createdAt: new Date(now - 50_000).toISOString() } }, 'waiting_input', { now });
  assert.equal(stallZero.suppress, false);
  assert.equal(stallZero.reason, 'stalled');
  assert.equal(stallZero.zeroProgress, true);

  // With recorded output, normal waiting_input keeps 120s grace
  const fakeMgrWithOut = {
    oneShotDetector: {
      getActivityAt: () => new Date(now - 50_000).toISOString(),
      getOutputAt: () => new Date(now - 50_000).toISOString(),
    },
  };
  const stallActive = stallGuard.evaluateAgentStall(fakeMgrWithOut, 'a2', { oneShot: true, info: { createdAt: new Date(now - 50_000).toISOString() } }, 'waiting_input', { now });
  assert.equal(stallActive.suppress, true);
});

test('browser-diagnostics collects console/exception/network errors and sets viewport via mock CdpSession', async () => {
  const sent = [];
  class FakeCdpSession {
    constructor() { this.closed = false; }
    async send(method, params) {
      sent.push({ method, params });
      if (method === 'Runtime.enable') {
        this.onEvent?.('Runtime.consoleAPICalled', { type: 'error', args: [{ value: 'Uncaught ReferenceError' }] });
        this.onEvent?.('Runtime.exceptionThrown', { exceptionDetails: { text: 'Boom', lineNumber: 9, columnNumber: 4 } });
        this.onEvent?.('Network.responseReceived', { type: 'Script', response: { status: 404, statusText: 'Not Found', url: 'http://127.0.0.1/missing.js' } });
      }
      if (method === 'Runtime.evaluate') {
        return { result: { value: { url: 'http://127.0.0.1/', title: 'Demo', readyState: 'complete', viewport: { width: 1280, height: 800 }, documentSize: { width: 1400, height: 900 }, hasHorizontalOverflow: true, counts: { images: 2, brokenImages: 1, canvases: 1, svgs: 0 }, brokenImageSrcs: ['/bad.png'] } } };
      }
      return {};
    }
    close() { this.closed = true; }
  }
  const fakeProvider = {
    defaultTimeoutMs: 3000,
    resolveTarget: async () => ({ targetId: 't1', url: 'http://127.0.0.1/', title: 'Demo', webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/page/t1' }),
  };

  const diag = await collectBrowserDiagnostics(fakeProvider, { waitMs: 50 }, undefined, FakeCdpSession);
  assert.equal(diag.ok, true);
  assert.equal(diag.summary.errors, 2);
  assert.equal(diag.summary.exceptions, 1);
  assert.equal(diag.summary.failedRequests, 1);
  assert.equal(diag.summary.brokenImages, 1);
  assert.equal(diag.summary.hasHorizontalOverflow, true);

  const vp = await setBrowserViewport(fakeProvider, { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, undefined, FakeCdpSession);
  assert.equal(vp.ok, true);
  assert.deepEqual(vp.viewport, { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  assert.ok(sent.some((s) => s.method === 'Emulation.setDeviceMetricsOverride'));
});
