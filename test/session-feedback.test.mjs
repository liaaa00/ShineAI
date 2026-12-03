import fs from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { patchSessionFeedbackMain, patchSessionFeedbackRenderer } from '../scripts/patch-session-feedback.mjs';
import { patchTransientRecoveryMain, patchTransientRecoveryRenderer } from '../scripts/patch-transient-recovery.mjs';
import { patchChatNoiseRenderer } from '../scripts/patch-chat-noise.mjs';

const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
const renderer = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');

test('feedback and earlier recovery/noise patches can replay together without reverting fixes', () => {
  assert.equal(patchSessionFeedbackMain(patchTransientRecoveryMain(main)), main);
  assert.equal(patchSessionFeedbackRenderer(patchTransientRecoveryRenderer(patchChatNoiseRenderer(renderer))), renderer);
  assert.equal(patchSessionFeedbackRenderer(renderer), renderer);
  assert.match(renderer, /const canAbortCurrentTurn = !isShineManuallyStopped\(sessionId\) && \(status2 === "running" \|\| isStreaming\) && !isSessionEnded;/);
});

test('stop button rejects duplicate clicks and exposes a rejected stop request', async () => {
  const start = renderer.indexOf('function ShineStopButton(');
  const end = renderer.indexOf('function wbRenderLiveSpinner(', start);
  assert.ok(start >= 0 && end > start);
  const states = [];
  let index = 0, pendingRef = { current: false }, rejectStop, calls = 0;
  const context = {
    reactExports: { useState: value => { const i = index++; states[i] = value; return [value, next => { states[i] = next; }]; }, useRef: () => pendingRef },
    instance: { language: 'zh-CN' },
    jsxRuntimeExports: { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
  };
  vm.createContext(context);
  vm.runInContext(renderer.slice(start, end) + '\nthis.renderStop = ShineStopButton;', context);
  const component = context.renderStop({ onStop: () => { calls++; return new Promise((_, reject) => { rejectStop = reject; }); }, label: '停止生成', title: '停止' });
  const click = component.props.children[0].props.onClick;
  const first = click();
  assert.equal(states[0], true);
  await click();
  assert.equal(calls, 1);
  rejectStop(new Error('local stop failure'));
  await first;
  assert.equal(states[0], false);
  assert.equal(states[1], '停止失败，请重试');
  assert.equal(pendingRef.current, false);
});

test('agent lifecycle supplies a failure reason and bounds worktree cleanup', async () => {
  const { normalizeFailure, settleWorktreeCommit, DEFAULT_WORKTREE_SETTLE_TIMEOUT_MS } = await import('../src/main/extensions/agent-lifecycle.cjs');
  assert.equal(normalizeFailure(0, ''), undefined);
  assert.equal(normalizeFailure(-1, ''), 'Agent exited with code -1');
  assert.equal(normalizeFailure(-1, 'provider disconnected'), 'provider disconnected');
  assert.equal(normalizeFailure(-1, new Error('spawn failed')), 'spawn failed');
  const started = Date.now();
  const result = await settleWorktreeCommit(new Promise(() => {}), 15);
  assert.deepEqual(result, { timedOut: true });
  assert.ok(Date.now() - started < DEFAULT_WORKTREE_SETTLE_TIMEOUT_MS);
});

test('Claude stop publishes waiting_input immediately and remains safe for idle sessions', async () => {
  const { EventEmitter } = await import('node:events');
  const { markImmediateStop } = await import('../src/main/extensions/claude-stop.cjs');
  const adapter = new EventEmitter();
  const events = [];
  adapter.on('status-change', (...args) => events.push(args));
  const running = { status: 'running' };
  assert.equal(markImmediateStop(adapter, 'session-a', running), true);
  assert.equal(running.status, 'waiting_input');
  assert.deepEqual(events, [['session-a', 'waiting_input']]);
  assert.equal(markImmediateStop(adapter, 'session-a', running), false);
  assert.equal(markImmediateStop(adapter, 'session-b', { status: 'waiting_input' }), false);
});

test('user stop kills only owned live Claude processes and releases exited references', async () => {
  const { createRequire } = await import('node:module');
  const { EventEmitter } = await import('node:events');
  const { trackQueryProcess, stopOwnedQueryProcesses } = createRequire(import.meta.url)('../src/main/extensions/claude-effort.cjs');
  const adapter = {}, calls = [];
  function child(name) {
    const value = new EventEmitter();
    value.exitCode = null; value.signalCode = null;
    value.kill = signal => { calls.push([name, signal]); return true; };
    return value;
  }
  const a = child('a'), b = child('b');
  const first = { spawnClaudeCodeProcess: () => a }, second = { spawnClaudeCodeProcess: () => b };
  trackQueryProcess(adapter, 'a', first); trackQueryProcess(adapter, 'b', second);
  assert.equal(first.spawnClaudeCodeProcess({}), a);
  assert.equal(second.spawnClaudeCodeProcess({}), b);
  stopOwnedQueryProcesses(adapter, 'a');
  assert.deepEqual(calls, [['a', 'SIGKILL']]);
  a.exitCode = 0; a.emit('exit', 0);
  stopOwnedQueryProcesses(adapter, 'a');
  assert.equal(calls.length, 1);
  stopOwnedQueryProcesses(adapter, 'unknown');
  assert.equal(calls.length, 1);
  stopOwnedQueryProcesses(adapter, 'b');
  assert.deepEqual(calls[1], ['b', 'SIGKILL']);
});
