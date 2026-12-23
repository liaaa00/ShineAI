import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { patchBackendV2Main } from '../scripts/patch-backend-v2.mjs';
import { persistBrowserScreenshot } from '../resources/builtin-mcps/shineai-claw/dist/computer-use/providers/browser/tools.js';
import { CdpSession } from '../resources/builtin-mcps/shineai-claw/dist/computer-use/providers/browser/cdp-client.js';
import { BrowserDomCdpProvider } from '../resources/builtin-mcps/shineai-claw/dist/computer-use/providers/browser/provider.js';

const require = createRequire(import.meta.url);
const ho = require('../src/main/extensions/harness-optimization.cjs');
const sr = require('../src/main/extensions/openai-stream-recovery.cjs');
const { ClaudeSseRepairProxy } = require('../src/main/extensions/claude-sse-proxy.cjs');
const bashGuard = require('../src/main/extensions/bash-command-guard.cjs');
const toolGate = require('../src/main/extensions/tool-gate-policy.cjs');
const execPolicy = require('../src/main/extensions/execution-policy.cjs');
const { DoomLoopGuard } = require('../src/main/extensions/doom-loop-guard.cjs');
const { resolveSubagentRoleProfile } = require('../src/main/extensions/subagent-roles.cjs');
const { inspectChildRuntimeProgress } = require('../src/main/extensions/agent-stall-guard.cjs');
const { resolveSpawnRoute } = require('../src/main/extensions/agent-dispatch-pool.cjs');
const shadowCp = require('../src/main/extensions/shadow-checkpoint.cjs');

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

test('patch-backend-v2 is applied to main bundle and idempotent', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.equal(patchBackendV2Main(mainSrc).changed, false, 'backend-v2 patch must be idempotent');
  for (const marker of [
    '/* shine-be-v2-xy-responses-cache */',
    '/* shine-be-v2-ije-oai-cache */',
    '/* shine-be-v2-claude-live-cache */',
    '/* shine-be-v2-loop-round-usage */',
    '/* shine-be-v2-openai-live-cache */',
    '/* shine-be-v2-kv-transient-a08 */',
    '/* shine-be-v2-kv-no-sys-mutate */',
    '/* shine-be-v2-lv-coalesce */',
    '/* shine-be-v2-responses-sse-errors */',
    '/* shine-be-v2-glob-batch-hint */',
  ]) {
    assert.ok(mainSrc.includes(marker), `main bundle missing marker ${marker}`);
  }
});

test('KV-cache Round-1 commit: compressToolResultsSmart sets shouldCommitCheckpoint whenever stale pruning occurs (even below 32KB)', () => {
  const big = (tag) => `${tag}_` + 'a'.repeat(3000);
  const msgs = [
    { role: 'user', content: 'fix bug' },
    { role: 'assistant', content: '', tool_calls: [{ id: 't0', function: { name: 'read_file', arguments: '{"file_path":"D:/p/foo.js"}' } }] },
    { role: 'tool', tool_call_id: 't0', content: big('OLD_READ') },
    { role: 'assistant', content: '', tool_calls: [{ id: 't1', function: { name: 'apply_patch', arguments: JSON.stringify({ patch: '*** Begin Patch\n*** Update File: D:/p/foo.js\n@@\n-a\n+b\n*** End Patch' }) } }] },
    { role: 'tool', tool_call_id: 't1', content: 'Patch applied' },
    { role: 'assistant', content: '', tool_calls: [{ id: 't2', function: { name: 'read_file', arguments: '{"file_path":"D:/p/b.js"}' } }] },
    { role: 'tool', tool_call_id: 't2', content: 'short' },
    { role: 'assistant', content: '', tool_calls: [{ id: 't3', function: { name: 'read_file', arguments: '{"file_path":"D:/p/c.js"}' } }] },
    { role: 'tool', tool_call_id: 't3', content: 'short' },
    { role: 'assistant', content: '', tool_calls: [{ id: 't4', function: { name: 'read_file', arguments: '{"file_path":"D:/p/d.js"}' } }] },
    { role: 'tool', tool_call_id: 't4', content: 'short' },
  ];
  const r1 = ho.compressToolResultsSmart(msgs, { freezePrefix: false });
  assert.equal(r1.changed, true);
  assert.equal(r1.stalePrunedCount, 1, 'apply_patch must mark earlier read_file as superseded');
  assert.equal(r1.shouldCommitCheckpoint, true, 'Round 1 stale prune MUST commit checkpoint so Round 2 keeps KV-cache');
});

test('openai-stream-recovery coalesces adjacent plain assistant turns and routes transient prompts without mutating system message', () => {
  const sys = { role: 'system', content: 'IMMUTABLE_SYS' };
  const msgs = [
    sys,
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'part 1' },
    { role: 'assistant', content: 'part 2' },
  ];
  const loop = {
    _shineNeedsContinuationUserMsg: true,
    _shineTransientUserPrompt: '请继续执行工具',
    _shineTransientPausedNotice: '本轮已暂停 toolA',
  };
  const out = sr.appendContinuationIfNeeded(loop, msgs);
  assert.equal(out[0].content, 'IMMUTABLE_SYS', 'system prompt must never be mutated');
  assert.equal(out.length, 4, 'two consecutive assistant messages coalesce to one, plus one tail user prompt');
  assert.equal(out[2].role, 'assistant');
  assert.equal(out[2].content, 'part 1\npart 2');
  assert.equal(out[3].role, 'user');
  assert.match(out[3].content, /请继续执行工具/);
  assert.match(out[3].content, /本轮已暂停 toolA/);
  assert.equal(loop._shineTransientUserPrompt, '');
  assert.equal(loop._shineNeedsContinuationUserMsg, false);
});

test('claude-sse-proxy destroys downstream response on upstream mid-stream socket abort instead of flushing truncated tool JSON as clean EOF', async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: message_start\ndata: {"type":"message_start","message":{"id":"m1"}}\n\n');
    res.write('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tu1","name":"Write","input":{}}}\n\n');
    res.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"file_path\\":\\"a.js\\",\\"content\\":\\"trun"}}\n\n');
    // Simulate abrupt mid-stream TCP drop without sending message_stop / clean EOF!
    setTimeout(() => res.socket.destroy(), 30);
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upPort = upstream.address().port;

  const proxy = new ClaudeSseRepairProxy({ keepaliveMs: 0, upstreamIdleTimeoutMs: 5000, logger: { info() {}, warn() {}, error() {} } });
  await proxy.ensureStarted();
  t.after(async () => {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
  });

  const routeUrl = proxy.registerUpstream(`http://127.0.0.1:${upPort}`);
  let sawErrorOrPrematureClose = false;
  let receivedText = '';
  await new Promise((resolve) => {
    const req = http.request(`${routeUrl}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      res.on('data', (c) => { receivedText += c.toString('utf8'); });
      res.on('error', () => { sawErrorOrPrematureClose = true; resolve(); });
      res.on('aborted', () => { sawErrorOrPrematureClose = true; resolve(); });
      res.on('close', () => {
        if (!res.complete) sawErrorOrPrematureClose = true;
        resolve();
      });
      res.on('end', () => resolve());
    });
    req.on('error', () => { sawErrorOrPrematureClose = true; resolve(); });
    req.end('{}');
  });

  assert.equal(sawErrorOrPrematureClose, true, 'downstream client must observe abrupt stream termination');
  assert.ok(!receivedText.includes('"content":"trun'), 'truncated buffered tool JSON must not be flushed cleanly on abort');
});

test('bash-command-guard and tool-gate-policy block bypasses and eliminate false denials', async () => {
  const HOST_PIDS = [10616, 4000];

  // Windows trailing backslash must NOT swallow `;` before taskkill
  assert.throws(
    () => bashGuard.assertSafeBashCommand('cd C:\\Users\\foo\\; taskkill /F /IM ShineAI.exe', { hostPids: HOST_PIDS }),
    /禁止 kill ShineAI/,
  );
  assert.throws(
    () => bashGuard.assertSafeBashCommand('echo "C:\\dir\\" && taskkill /F /IM electron.exe', { hostPids: HOST_PIDS }),
    /禁止 kill ShineAI/,
  );
  // PowerShell positional Stop-Process / spps must be blocked
  assert.throws(() => bashGuard.assertSafeBashCommand('Stop-Process 10616', { hostPids: HOST_PIDS }), /禁止 kill ShineAI/);
  assert.throws(() => bashGuard.assertSafeBashCommand('spps shineai', { hostPids: HOST_PIDS }), /禁止 kill ShineAI/);

  // Quoted shutdown/reboot in git commit or grep must NOT be falsely blocked!
  assert.doesNotThrow(() => bashGuard.assertSafeBashCommand('git commit -m "fix graceful shutdown and reboot handling"', { hostPids: HOST_PIDS }));
  assert.equal(toolGate.checkSystemDestructive('Bash', { command: 'rg "shutdown|reboot" src/' }), null);
  assert.equal(toolGate.ruleDecision('Bash', { command: 'rg "shutdown" src/' }).decision, 'allow');
  // Actual shutdown / sudo reboot command IS denied
  assert.equal(toolGate.checkSystemDestructive('Bash', { command: 'sudo reboot' })?.decision, 'deny');
  assert.equal(toolGate.ruleDecision('Bash', { command: 'shutdown /r /t 0' }).decision, 'deny');

  // `env` wrapper must unwrap to inner command instead of blindly allowing `env rm -rf /tmp/x` or `env node -e ...`
  assert.equal(toolGate.ruleDecision('Bash', { command: 'env' }).decision, 'allow');
  assert.equal(toolGate.ruleDecision('Bash', { command: 'env FOO=1 ls -la' }).decision, 'allow');
  assert.equal(toolGate.ruleDecision('Bash', { command: 'env node -e "process.exit(1)"' }).decision, 'ask');
  assert.equal(toolGate.ruleDecision('Bash', { command: 'env rm -rf build' }).decision, 'ask');

  // Tightened sed/awk
  assert.equal(toolGate.ruleDecision('Bash', { command: 'sed --in-place "s/a/b/" f.txt' }).decision, 'ask');
  assert.equal(toolGate.ruleDecision('Bash', { command: 'awk \'{print > "out.txt"}\' f.txt' }).decision, 'ask');

  // Newly registered META / READ_ONLY / WRITE tools
  assert.equal(toolGate.ruleDecision('TaskCreate', {}).decision, 'allow');
  assert.equal(toolGate.ruleDecision('TaskUpdate', {}).decision, 'allow');
  assert.equal(toolGate.ruleDecision('view_image', {}).decision, 'allow');
  assert.equal(toolGate.ruleDecision('repo_map', {}).decision, 'allow');
  assert.equal(toolGate.ruleDecision('apply_patch', { patch: '*** Begin Patch' }).decision, 'ask');

  // execution-policy full_auto STILL blocks host-kill and system-destructive commands!
  const fakeAdapter = {
    createPermissionHandler: () => async () => ({ behavior: 'allow' }),
    sessionConfigs: new Map([['s1', { permissionMode: 'full_auto', autoAccept: true, workingDirectory: root }]]),
  };
  const hook = execPolicy.permissionHook(fakeAdapter, 's1', { permissionMode: 'full_auto', autoAccept: true }).hooks[0];
  const deniedKill = await hook({ tool_name: 'Bash', tool_input: { command: 'taskkill /F /IM ShineAI.exe' } });
  assert.equal(deniedKill.hookSpecificOutput.permissionDecision, 'deny');
  const deniedFormat = await hook({ tool_name: 'Bash', tool_input: { command: 'diskpart' } });
  assert.equal(deniedFormat.hookSpecificOutput.permissionDecision, 'deny');
});

test('DoomLoopGuard breaks on repeated pre-blocked read loops and tracks apply_patch target files', () => {
  const guard = new DoomLoopGuard({ identicalWarnAt: 2, identicalBreakAt: 3, editThrashWarnAt: 2, editThrashBreakAt: 3 });
  const readArgs = JSON.stringify({ file_path: 'src/app.js' });
  const makeItem = (name, args, isError, result) => ({
    toolName: name,
    toolCall: { id: 'c1', function: { arguments: args } },
    isError,
    toolResult: result,
  });

  guard.observeBatch([makeItem('read_file', readArgs, false, 'same text')]);
  guard.observeBatch([makeItem('read_file', readArgs, false, 'same text')]);
  const preReason = guard.getPreBlockReason('read_file', readArgs);
  assert.ok(preReason, 'read_file should be pre-blocked after repeated identical reads');

  // 1st pre-blocked retry -> warning only, 2nd pre-blocked retry -> shouldStop=true!
  const b1 = guard.observeBatch([makeItem('read_file', readArgs, true, preReason)]);
  assert.equal(b1.shouldStop, false);
  const b2 = guard.observeBatch([makeItem('read_file', readArgs, true, preReason)]);
  assert.equal(b2.shouldStop, true);

  // apply_patch failure streak triggers same-file edit thrash detection
  const g2 = new DoomLoopGuard({ editThrashWarnAt: 2, editThrashBreakAt: 3 });
  const patchArgs = (n) => JSON.stringify({ patch: `*** Begin Patch\n*** Update File: src/scene.js\n@@\n-x${n}\n+y${n}\n*** End Patch` });
  g2.observeBatch([makeItem('apply_patch', patchArgs(1), true, 'Patch hunk failed')]);
  const p2 = g2.observeBatch([makeItem('apply_patch', patchArgs(2), true, 'Patch hunk failed')]);
  assert.ok(p2.hints.size > 0, '2nd apply_patch failure on same file must emit thrash hint');
  const p3 = g2.observeBatch([makeItem('apply_patch', patchArgs(3), true, 'Patch hunk failed')]);
  assert.equal(p3.shouldStop, true, '3rd apply_patch failure on same file must stop loop');
});

test('browser CDP client reassembles RFC 6455 fragmented frames, provider refuses wrong-tab fallback, and screenshot enforces savePath boundary', async () => {
  // 1. RFC 6455 fragmented frame reassembly
  const sess = new CdpSession('ws://127.0.0.1:9222/devtools/page/1');
  let resolvedValue = null;
  sess.pending.set(1, {
    resolve: (v) => { resolvedValue = v; },
    reject: (e) => { throw e; },
    timeout: setTimeout(() => {}, 10000),
  });
  const payload = Buffer.from(JSON.stringify({ id: 1, result: { ok: true, big: 'hello-world' } }), 'utf8');
  const part1 = payload.subarray(0, 12);
  const part2 = payload.subarray(12);
  const frame1 = Buffer.concat([Buffer.from([0x01, part1.length]), part1]); // FIN=0, opcode=0x1
  const frame2 = Buffer.concat([Buffer.from([0x80, part2.length]), part2]); // FIN=1, opcode=0x0
  sess.handleData(frame1);
  assert.equal(resolvedValue, null, 'incomplete fragment must not dispatch yet');
  sess.handleData(frame2);
  assert.deepEqual(resolvedValue, { ok: true, big: 'hello-world' });
  clearTimeout(sess.pending.get(1)?.timeout);

  // 2. Provider refuses silent wrong-tab fallback on explicit filter mismatch
  const provider = new BrowserDomCdpProvider({});
  provider.waitForPageTargets = async () => [
    { targetId: 'tab-A', url: 'https://example.com', title: 'Example', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/a' },
  ];
  await assert.rejects(
    () => provider.resolveTarget({ urlIncludes: 'other-site.test' }),
    (err) => err?.code === 'target_not_found',
  );
  // Without explicit filter, selects first attachable non-app tab normally
  const okTab = await provider.resolveTarget({});
  assert.equal(okTab.targetId, 'tab-A');

  // 3. persistBrowserScreenshot rejects escape paths outside workspace/tmpdir
  const dummyPng = { ok: true, provider: 'browser', method: 'cdp', url: 'https://a', title: 'A', targetId: '1', mimeType: 'image/png', byteLength: 4, requiresForeground: false, data: Buffer.from('test').toString('base64') };
  const outsidePath = path.join(os.homedir(), 'definitely-outside-shineai-test-dir', 'evil.png');
  await assert.rejects(
    () => persistBrowserScreenshot(dummyPng, outsidePath),
    /Refused to save screenshot outside allowed workspace or temp directory/,
  );
  const safeTmp = path.join(os.tmpdir(), `shineai_test_safe_${Date.now()}.png`);
  try {
    const saved = await persistBrowserScreenshot(dummyPng, safeTmp);
    assert.equal(fs.existsSync(saved.path), true);
  } finally {
    try { fs.unlinkSync(safeTmp); } catch {}
  }
});

test('subagent role profile skips MCP bridge for default coder, stall guard ignores lastServerEventAt, and dispatch pool probes lazily', async () => {
  const defaultCoder = resolveSubagentRoleProfile({ role: 'coder' }, { canRecurse: false });
  assert.equal(defaultCoder.skipOpenAiMcpBridge, true);
  const mcpCoder = resolveSubagentRoleProfile({ role: 'coder', mcpBindings: ['my-mcp'] }, { canRecurse: false });
  assert.equal(mcpCoder.skipOpenAiMcpBridge, false);

  // Stall guard ignores lastServerEventAt (Codex keepalives)
  const fakeMgr = {
    oneShotDetector: { getActivityAt: () => '2026-01-01T00:00:00.000Z' },
    sessionManager: {
      getSession: () => ({ provider: 'codex' }),
      resolveAdapter: () => ({
        sessions: new Map([['c1', {
          lastSubstantiveEventAt: Date.parse('2026-01-01T00:01:00.000Z'),
          lastServerEventAt: Date.parse('2026-01-01T00:10:00.000Z'),
        }]]),
      }),
    },
  };
  const prog = inspectChildRuntimeProgress(fakeMgr, 'a1', { childSessionId: 'c1', info: { createdAt: '2026-01-01T00:00:00.000Z' } });
  assert.equal(prog.latestActivityMs, Date.parse('2026-01-01T00:01:00.000Z'), 'lastServerEventAt keepalive must not advance activity timestamp');

  // Dispatch pool returns immediately when primary is usable without blocking on a slow fallback provider
  const startedAt = Date.now();
  const res = await resolveSpawnRoute({
    pool: { restricted: true, allowedAgentProviders: ['p1', 'p2', 'p3'], allowedAgentModels: {} },
    parentProviderId: 'p1',
    modelTier: 'default',
    getProvider: (id) => ({ id, enabled: true, defaultModel: `${id}-m` }),
    isAvailable: async (provider) => {
      if (provider.id === 'p1') return true;
      await new Promise((r) => { const t = setTimeout(r, 800); t.unref?.(); });
      return true;
    },
  });
  const elapsedMs = Date.now() - startedAt;
  assert.equal(res.ok, true);
  assert.equal(res.providerId, 'p1');
  assert.ok(elapsedMs < 250, `healthy primary must return immediately without waiting for slow fallback (took ${elapsedMs}ms)`);
});

test('shadow-checkpoint restoreCheckpoint resolves target BEFORE creating safety backup at capacity limit', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-cp-cap-'));
  const ws = path.join(tmpBase, 'ws');
  const dataDir = path.join(tmpBase, 'data');
  fs.mkdirSync(ws, { recursive: true });
  try {
    fs.writeFileSync(path.join(ws, 'f.txt'), 'v0\n', 'utf8');
    const cp0 = await shadowCp.createCheckpoint({ sessionId: 's', workspaceRoot: ws, label: 'v0', userDataDir: dataDir });
    assert.equal(cp0.ok, true);

    // Pad manifest up to 40 entries with cp0 at index 0 (about to be evicted on next push!)
    const { manifestPath } = (() => {
      const rootDir = shadowCp.getCheckpointsRoot(dataDir);
      const sub = fs.readdirSync(rootDir)[0];
      return { manifestPath: path.join(rootDir, sub, 'manifest.json') };
    })();
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    while (manifest.checkpoints.length < 40) {
      manifest.checkpoints.push({ ...cp0.checkpoint, id: `cp-pad-${manifest.checkpoints.length}`, label: 'pad' });
    }
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    // Mutate file, then restore cp0 (which is at index 0 and WOULD be evicted by safety backup if resolved after!)
    fs.writeFileSync(path.join(ws, 'f.txt'), 'v1\n', 'utf8');
    const res = await shadowCp.restoreCheckpoint({
      sessionId: 's',
      workspaceRoot: ws,
      checkpointId: cp0.checkpoint.id,
      createSafetyBackup: true,
      userDataDir: dataDir,
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(fs.readFileSync(path.join(ws, 'f.txt'), 'utf8'), 'v0\n');
    assert.ok(res.safetyCheckpointId);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
