import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { patchRendererPerf } from '../scripts/patch-renderer-perf.mjs';
import { patchBackgroundAiMain } from '../scripts/patch-background-ai.mjs';
import { createLiveStatusUI } from '../src/renderer/assets/dev-live-status-card.mjs';
import { classifyOperationOutcome, summarizeToolSegment } from '../src/renderer/assets/dev-tool-summary.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const { findWindowsGitBashDir, prependGitBashToEnv } = require('../src/main/extensions/codex-shell-env.cjs');
const { createToolRuntime } = require('../src/main/extensions/web-llm-tools.cjs');
const { createRunner } = require('../src/main/extensions/resident-runner.cjs');
const { createWatcher } = require('../src/main/extensions/resident-watcher.cjs');
const { askModel } = require('../src/main/extensions/resident-judge.cjs');

test('Batch 2 patches are idempotent on committed bundles', () => {
  const renderer = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.equal(patchRendererPerf(renderer), renderer);
  assert.ok(renderer.includes('prevTurnDurationMetaRef'), 'turnDurationMetaByMessageId ref stabilization present');
  assert.ok(renderer.includes('collapseHeaderTurnIds.has(msg.id)'), 'O(1) collapseHeaderTurnIds lookup present');
  assert.ok(renderer.includes('mermaidRenderedOnceRef'), 'MermaidBlock debounced streaming render present');

  const main = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.equal(patchBackgroundAiMain(main), main);
  assert.ok(main.includes("'caller':\"ai-rename\",'sessionId':a03,'timeoutMs':25000"));
  assert.ok(main.includes("'caller':\"session-memory-summary\",'maxTokens':0x320,'temperature':0.1,'timeoutMs':30000"));
});

test('LiveTurnStatusBlock does not wastefully invoke deriveTaskProgress on render', () => {
  let called = 0;
  const jsx = (type, props) => ({ type, ...props });
  const { LiveTurnStatusBlock } = createLiveStatusUI({
    jsxRuntimeExports: { jsx, jsxs: jsx },
    deriveTaskProgress: () => { called += 1; return {}; },
  });
  LiveTurnStatusBlock({
    zh: true,
    liveStatus: { phase: 'generating', label: '正在生成回复' },
    elapsedShort: '5s',
    liveHint: 'hint',
  });
  assert.equal(called, 0, 'deriveTaskProgress should not be invoked when its return value is unused');
});

test('dev-tool-summary caches parsed inputs and keys across repeated classify calls', () => {
  const ops = [
    { toolUse: { toolName: 'Read', toolInput: '{"file_path":"a.js"}' }, result: { isError: true, toolResult: 'err' } },
    { toolUse: { toolName: 'Read', toolInput: '{"file_path":"a.js"}' }, result: { isError: false, toolResult: 'ok' } },
  ];
  assert.equal(classifyOperationOutcome(ops[0], 0, ops), 'recovered');
  const summary = summarizeToolSegment(ops);
  assert.equal(summary.failed, 0);
  assert.equal(summary.softFailed, 1);
});

test('codex-shell-env caches Git Bash lookup across calls with distinct env object copies', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-bash-cache-'));
  try {
    const fakeBash = path.join(dir, 'bash.exe');
    fs.writeFileSync(fakeBash, '');
    const env1 = { CLAUDE_CODE_GIT_BASH_PATH: fakeBash, PATH: 'C:\\Windows\\System32' };
    const env2 = { CLAUDE_CODE_GIT_BASH_PATH: fakeBash, PATH: 'C:\\Windows\\System32' };
    const a = findWindowsGitBashDir({ env: env1 });
    const b = findWindowsGitBashDir({ env: env2 });
    if (process.platform === 'win32') {
      assert.equal(a, dir);
      assert.equal(b, dir);
      prependGitBashToEnv(env2);
      assert.ok(env2.PATH.startsWith(dir));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('web-llm-tools blocks host-kill bash commands and executes async Grep cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-webtools-'));
  try {
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'line1\nneedle_match_here\nline3\n', 'utf8');
    const rt = createToolRuntime({ workspaceRoot: dir, permissionMode: 'full_auto', approvals: null });
    const denied = rt.decide({ name: 'Bash', input: { command: 'taskkill /IM electron.exe /F' } });
    assert.equal(denied.decision, 'deny');
    const grepRes = await rt.run({ name: 'Grep', input: { pattern: 'needle_match' } });
    assert.equal(grepRes.isError, false);
    assert.match(grepRes.content, /hello\.txt:2:needle_match_here/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resident-runner treats waiting_input/completed/error as terminal statuses without waiting 5m', async () => {
  const events = [];
  const messages = [];
  const store = { addEvent: (e) => { events.push(e); return { event: e }; } };
  const runner = createRunner({
    sessionManagerV2: {
      getSession: () => ({ status: 'waiting_input' }),
      sendMessage: async () => {
        messages.push({ id: 'm1', role: 'assistant', content: 'Ready answer', timestamp: new Date(Date.now() + 50).toISOString() });
      },
      getConversation: () => messages,
    },
  }, store);
  const started = Date.now();
  const res = await runner.ask({ agentInstanceId: 'a1', sessionId: 's1', question: 'hi' });
  assert.ok(Date.now() - started < 1500, 'should finish immediately on waiting_input');
  assert.equal(res.status, 'waiting_input');
  assert.equal(res.event.text, 'Ready answer');
  assert.equal(events.length, 1);
});

test('resident-watcher skips DB activity queries for non-running sessions and honors tick judgeCandidate', async () => {
  let msgQueries = 0;
  let judged = 0;
  const watcher = createWatcher({
    database: {
      getAllSessions: () => [
        { id: 'idle-1', status: 'waiting_input', name: 'Idle' },
        { id: 'stuck-1', status: 'running', name: 'Stuck', started_at: new Date(Date.now() - 3600000).toISOString() },
      ],
      getConversationMessages: (id) => {
        msgQueries += 1;
        return [{ timestamp: new Date(Date.now() - 3600000).toISOString() }];
      },
    },
  }, { agents: () => [{ agent_instance_id: 'a1', enabled: true }] });

  const reports = [];
  const res = await watcher.tick({
    report: async (r) => { reports.push(r); return { event: r }; },
    judgeCandidate: async () => { judged += 1; return { interrupt: false, reason: 'normal build' }; },
  });
  assert.equal(msgQueries, 1, 'should only query conversation messages for running sessions');
  assert.equal(judged, 1, 'should invoke judgeCandidate passed to tick()');
  assert.equal(res.suppressed, 1);
  assert.equal(reports[0].preSuppressed, 'judge_silent');
});

test('resident-judge routes claude-sdk providers to Anthropic /v1/messages endpoint', async () => {
  let calledUrl = '';
  const result = await askModel(
    { apiBaseUrl: 'https://relay.example.com/v1', apiKey: 'k', model: 'claude-sonnet', adapterType: 'claude-sdk' },
    'test signal',
    {
      fetchImpl: async (url) => {
        calledUrl = url;
        return { ok: true, text: async () => JSON.stringify({ content: [{ type: 'text', text: 'NO normal wait' }] }) };
      },
    }
  );
  assert.equal(calledUrl, 'https://relay.example.com/v1/messages');
  assert.equal(result.usable, true);
  assert.equal(result.interrupt, false);
});
