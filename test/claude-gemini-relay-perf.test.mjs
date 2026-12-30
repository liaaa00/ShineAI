import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { scheduleSmoothDeltaFlush } from '../src/renderer/assets/dev-stream-smooth.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const promptArch = require('../src/main/extensions/prompt-architecture.cjs');
const { ClaudeSseRepairProxy } = require('../src/main/extensions/claude-sse-proxy.cjs');
const { AnthropicToolJsonSseRepairer } = require('../src/main/extensions/claude-tool-json-shim.cjs');
const prematureStop = require('../src/main/extensions/premature-stop-recovery.cjs');
const shadow = require('../src/main/extensions/shadow-checkpoint.cjs');
const executionPolicy = require('../src/main/extensions/execution-policy.cjs');

test('Claude SDK + third-party Gemini relay stays lean: no Hashline read_file hallucination, no duplicate CLAUDE.md, no dynamic instincts', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-claude-gemini-ws-'));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-claude-gemini-data-'));
  try {
    fs.writeFileSync(path.join(tmpWs, 'CLAUDE.md'), '# Native Claude Instructions\n- Keep fast\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'AGENTS.md'), '# Agents Instructions\n- Rule A\n', 'utf8');

    // Third-party relay (`custom-relay`) running Gemini (`gemini-4-neon`) inside Claude Code (`claude-sdk`)
    const claudeGeminiCode = promptArch.buildAdaptiveHarnessAugmentation({
      modelId: 'gemini-4-neon',
      providerId: 'custom-relay-1',
      adapterType: 'claude-sdk',
      language: 'zh',
      agentMode: 'code',
      sessionId: 'sess-cg-1',
      workspaceRoot: tmpWs,
      queryText: '修复报错',
      userDataDir: tmpData,
    });
    assert.equal(claudeGeminiCode.family, 'gemini');
    assert.equal(claudeGeminiCode.text, '', 'claude-sdk normal code mode must stay lean without extra prompt bloat or Hashline rules');

    // Built-in `claude-code` provider in SQLite has `adapter_type = NULL` (`adapterType: '' / undefined`)!
    // MUST STILL be treated as claude-sdk so built-in Claude Code + Gemini relay stays lean & never leaks Hashline.
    const builtinClaudeCode = promptArch.buildAdaptiveHarnessAugmentation({
      modelId: 'gemini-4-neon',
      providerId: 'claude-code',
      adapterType: '',
      language: 'zh',
      agentMode: 'code',
      sessionId: 'sess-cg-builtin-1',
      workspaceRoot: tmpWs,
      queryText: '修复报错',
      userDataDir: tmpData,
    });
    assert.equal(builtinClaudeCode.text, '', 'built-in claude-code with undefined/empty adapterType must still stay lean');

    const builtinClaudePlan = promptArch.buildAdaptiveHarnessAugmentation({
      modelId: 'gemini-4-neon',
      providerId: 'claude-code',
      adapterType: undefined,
      language: 'zh',
      agentMode: 'plan',
      sessionId: 'sess-cg-builtin-2',
      workspaceRoot: tmpWs,
      userDataDir: tmpData,
    });
    assert.match(builtinClaudePlan.text, /`Read`、`Grep`、`Glob`/);
    assert.doesNotMatch(builtinClaudePlan.text, /read_file|start_anchor|<model>/);

    // Explicit plan mode on claude-sdk still surfaces <mode> directive without leaking Hashline/CLAUDE.md
    const claudeGeminiPlan = promptArch.buildAdaptiveHarnessAugmentation({
      modelId: 'gemini-2.5-pro',
      providerId: 'custom-relay-1',
      adapterType: 'claude-sdk',
      language: 'zh',
      agentMode: 'plan',
      sessionId: 'sess-cg-2',
      workspaceRoot: tmpWs,
      userDataDir: tmpData,
    });
    assert.match(claudeGeminiPlan.text, /<mode>[\s\S]*规划模式[\s\S]*<\/mode>/);
    assert.doesNotMatch(claudeGeminiPlan.text, /Hashline|start_anchor|end_anchor|read_file|<project_context>|<model>/);

    // Non-Hashline model guidance helper never mentions read_file / start_anchor
    const geminiNoHashline = promptArch.buildModelFamilyGuidance('gemini', 'zh', { hasHashlineTools: false });
    assert.doesNotMatch(geminiNoHashline, /read_file|start_anchor|end_anchor|Hashline/);

    // OpenAI-API adapter with read_file + edit_file still gets Hashline guidance for Gemini
    const openaiGemini = promptArch.buildAdaptiveHarnessAugmentation({
      modelId: 'gemini-2.5-pro',
      providerId: 'custom-oai-1',
      adapterType: 'openai-api',
      language: 'zh',
      agentMode: 'code',
      sessionId: 'sess-oai-1',
      workspaceRoot: tmpWs,
      declaredTools: [{ name: 'read_file' }, { name: 'edit_file' }],
      userDataDir: tmpData,
    });
    assert.match(openaiGemini.text, /start_anchor/);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('ClaudeSseRepairProxy finishes cleanly when relay drops TCP right after message_stop, and still aborts mid-stream truncations', async () => {
  // 1. Default idle timeout relaxed to >= 300s for slow Gemini thinking relays
  const defaultProxy = new ClaudeSseRepairProxy({ keepaliveMs: 0, logger: { info() {}, warn() {} } });
  assert.ok(defaultProxy.upstreamIdleTimeoutMs >= 300000);

  // Unit check: repairer tracks message_stop completion cleanly
  const rep = new AnthropicToolJsonSseRepairer();
  assert.equal(rep.hasCompletedMessage(), false);
  rep.processEvent('message_start', JSON.stringify({ type: 'message_start', message: { id: 'm1' } }));
  assert.equal(rep.hasCompletedMessage(), false);
  rep.processEvent('message_stop', JSON.stringify({ type: 'message_stop' }));
  assert.equal(rep.hasCompletedMessage(), true);

  // Raw TCP mock relay to simulate buggy chunked relays that close without `0\r\n\r\n`
  let mode = 'drop-after-stop';
  const rawServer = net.createServer((socket) => {
    socket.once('data', () => {
      const completeSse = [
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_ok","role":"assistant"}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello gemini"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ].join('');

      const truncatedSse = [
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_cut","role":"assistant"}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_cut","name":"Write","input":{}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"file_path\\":\\"a.js\\",\\"content\\":\\"cut"}}\n\n',
      ].join('');

      const body = mode === 'drop-after-stop' ? completeSse : truncatedSse;
      const chunkHex = Buffer.byteLength(body, 'utf8').toString(16);
      const headers = [
        'HTTP/1.1 200 OK',
        'Content-Type: text/event-stream; charset=utf-8',
        'Transfer-Encoding: chunked',
        'Connection: close',
        '',
        '',
      ].join('\r\n');
      // Deliberately omit the terminating `0\r\n\r\n` chunk and drop TCP socket!
      socket.write(headers + `${chunkHex}\r\n${body}\r\n`, () => {
        setTimeout(() => socket.destroy(), 15);
      });
    });
  });

  await new Promise((resolve) => rawServer.listen(0, '127.0.0.1', resolve));
  const upPort = rawServer.address().port;
  const proxy = new ClaudeSseRepairProxy({ keepaliveMs: 0, logger: { info() {}, warn() {} } });

  try {
    await proxy.ensureStarted();
    const proxied = proxy.registerUpstream(`http://127.0.0.1:${upPort}`);

    // Case 1: TCP dropped right after `message_stop` -> MUST succeed cleanly without aborting downstream!
    mode = 'drop-after-stop';
    const okRes = await fetch(`${proxied}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-4-neon', stream: true }),
    });
    assert.equal(okRes.status, 200);
    const okText = await okRes.text();
    assert.match(okText, /hello gemini/);
    assert.match(okText, /"type":"message_stop"/);

    // Case 2: TCP dropped mid-stream BEFORE `message_stop` -> MUST abort downstream so SDK retries!
    mode = 'drop-mid-stream';
    let midStreamFailed = false;
    try {
      const cutRes = await fetch(`${proxied}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gemini-4-neon', stream: true }),
      });
      await cutRes.text();
    } catch {
      midStreamFailed = true;
    }
    assert.equal(midStreamFailed, true, 'genuine pre-message_stop stream truncation must still abort downstream');
  } finally {
    await proxy.close();
    await new Promise((resolve) => rawServer.close(resolve));
  }
});

test('premature-stop-recovery avoids false auto-continues on normal Markdown code/JSON explanations', () => {
  // Real leaked tool call still caught
  assert.equal(prematureStop.isPrematureIntentOnlyStop('<tool_call>{"name":"Bash"}</tool_call>', { hadToolCalls: false }), true);
  assert.equal(prematureStop.isPrematureIntentOnlyStop('```tool_call\n{"name":"Edit"}\n```', { hadToolCalls: false }), true);

  // Normal Markdown answer demonstrating JSON tool schema must NOT falsely auto-continue
  const docReply = [
    '已完成排查，以下是该工具的输入格式示例：',
    '',
    '```json',
    '{"name": "Edit", "file_path": "src/app.js"}',
    '```',
    '',
    '如需调整请告诉我。',
  ].join('\n');
  assert.equal(prematureStop.isPrematureIntentOnlyStop(docReply, { hadToolCalls: true }), false);

  // Multi-paragraph completed explanation mentioning <tool_call> in prose must NOT falsely auto-continue
  const proseExplain = [
    '已完成根因分析：',
    '1. 第三方中转站有时会在纯文本里泄漏 `<tool_call>` 标签。',
    '2. 我们已经在代理层做了清洗。',
    '3. 本地测试全部通过。',
    '4. 如无其他问题，可以直接验证。',
    '5. 相关日志保存在 logs 目录。',
    '6. 还有其他需要排查的吗？',
  ].join('\n');
  assert.equal(prematureStop.isPrematureIntentOnlyStop(proseExplain, { hadToolCalls: true }), false);
});

test('shadow-checkpoint slow-workspace timeout cooldown and lightweight listCheckpoints work cleanly', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-cp-perf-'));
  const ws = path.join(tmpBase, 'proj');
  const dataDir = path.join(tmpBase, 'data');
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, 'index.js'), 'console.log(1);\n', 'utf8');

  try {
    // 1ms budget forces immediate timeout -> aborts child & engages slow-workspace cooldown
    const timed = await shadow.captureBeforeMutation({
      sessionId: 'sess-slow',
      workspaceRoot: ws,
      turnKey: 'claude:1',
      toolNames: ['Write'],
      toolCalls: [{ name: 'Write', input: { file_path: path.join(ws, 'index.js') } }],
      userDataDir: dataDir,
      budgetMs: 1,
    });
    assert.equal(timed?.timedOut, true);

    // Subsequent turn in the same slow workspace immediately short-circuits without blocking PreToolUse!
    const t0 = Date.now();
    const skipped = await shadow.captureBeforeMutation({
      sessionId: 'sess-slow',
      workspaceRoot: ws,
      turnKey: 'claude:2',
      toolNames: ['Edit'],
      userDataDir: dataDir,
      budgetMs: 900,
    });
    assert.equal(skipped?.skippedSlowWorkspace, true);
    assert.ok(Date.now() - t0 < 200, 'cooled-down slow workspace must short-circuit instantaneously');

    // Lightweight listCheckpoints with includeFileDetails: false works cleanly
    const listed = await shadow.listCheckpoints({
      sessionId: 'sess-slow',
      workspaceRoot: ws,
      userDataDir: dataDir,
      includeFileDetails: false,
    });
    assert.equal(listed.ok, true);

    // Orphaned index.lock left behind by a killed/timed-out git.exe MUST be auto-cleared so future backups & restores still succeed
    const cpOk1 = await shadow.createCheckpoint({
      sessionId: 'sess-lock',
      workspaceRoot: ws,
      label: 'lock-test-v1',
      userDataDir: dataDir,
    });
    assert.equal(cpOk1.ok, true, cpOk1.error);
    const repoSub = fs.readdirSync(shadow.getCheckpointsRoot(dataDir))[0];
    const gitDir = path.join(shadow.getCheckpointsRoot(dataDir), repoSub, 'repo.git');
    fs.writeFileSync(path.join(gitDir, 'index.lock'), 'stale lock', 'utf8');
    fs.writeFileSync(path.join(gitDir, 'HEAD.lock'), 'stale head lock', 'utf8');
    fs.writeFileSync(path.join(ws, 'index.js'), 'console.log(2);\n', 'utf8');
    const cpOk2 = await shadow.createCheckpoint({
      sessionId: 'sess-lock',
      workspaceRoot: ws,
      label: 'lock-test-v2',
      userDataDir: dataDir,
    });
    assert.equal(cpOk2.ok, true, `createCheckpoint must recover from stale index.lock: ${cpOk2.error}`);
    fs.writeFileSync(path.join(gitDir, 'index.lock'), 'stale restore lock', 'utf8');
    const restored = await shadow.restoreCheckpoint({
      sessionId: 'sess-lock',
      workspaceRoot: ws,
      checkpointId: cpOk1.checkpoint.id,
      userDataDir: dataDir,
    });
    assert.equal(restored.ok, true, `restoreCheckpoint must recover from stale index.lock: ${restored.error}`);
    assert.equal(fs.readFileSync(path.join(ws, 'index.js'), 'utf8'), 'console.log(1);\n');

    // execution-policy skips shadow-checkpoint completely for read-only tools
    const fakeAdapter = {
      sessionManager: {
        getSession: () => ({
          workingDirectory: ws,
          config: { permissionMode: 'full_auto' },
          messages: [{ role: 'user', content: '查看文件' }],
        }),
      },
      createPermissionHandler: () => async () => ({ behavior: 'allow' }),
    };
    const hook = executionPolicy.permissionHook(fakeAdapter, 'sess-ro', { permissionMode: 'full_auto' }).hooks[0];
    const readRes = await hook({ tool_name: 'Read', tool_input: { file_path: path.join(ws, 'index.js') } });
    assert.equal(readRes.hookSpecificOutput.permissionDecision, 'allow');
  } finally {
    try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('Renderer streaming smoothness avoids 30fps churn, mid-stream hljs spikes, and MessageNavRail reflow storms', () => {
  // Single-stream throttle waits ~50ms after a recent flush instead of 32ms
  let scheduledDelay = -1;
  const nowMs = 10000;
  scheduleSmoothDeltaFlush(() => {}, {
    activeStreamCount: 1,
    isHidden: false,
    lastFlushAt: nowMs - 10,
    now: () => nowMs,
    requestAnimationFrameFn: () => 1,
    cancelAnimationFrameFn: () => {},
    setTimeoutFn: (_cb, ms) => { scheduledDelay = ms; return 1; },
    clearTimeoutFn: () => {},
  });
  assert.equal(scheduledDelay, 40, '50ms interval minus 10ms elapsed should wait 40ms');

  // Verify patched renderer and main bundle markers
  const renSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(renSrc.includes('/* shine-stream-smooth-md-no-mid-hljs */'), 'renderer must avoid mid-stream rehypePlugins$1 on sealed chunks');
  assert.equal(renSrc.includes('idx === lastIdx ? activeRehypePlugins : rehypePlugins$1'), false);
  assert.ok(renSrc.includes('/* shine-fe-v2-navrail-perf */'), 'MessageNavRail must use debounced scroll tracking and stable navTicksKey');
  assert.ok(renSrc.includes('[scrollContainerRef, navTicksKey]'));

  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes('/* shine-v4-session-prompt-adapter */'));
  assert.ok(mainSrc.includes('/* shine-v4-session-prompt-claude-id */'));
  assert.ok(mainSrc.includes('/* shine-dir-access-claude-sp-preset */'));
  assert.ok(mainSrc.includes('/* shine-dir-access-cli-sp-preset */'));
  assert.ok(mainSrc.includes('/* shine-dir-access-cli-sp-provider */'));
});
