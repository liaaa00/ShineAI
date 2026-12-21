import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { patchAgentRecoveryBridge, patchAgentRecoveryBridgeMain } from '../scripts/patch-agent-recovery-bridge.mjs';

const require = createRequire(import.meta.url);
const { installAgentRecoveryBridge } = require('../src/main/extensions/agent-recovery-bridge.cjs');
const { createRecoveryController } = require('../src/main/extensions/transient-stream-recovery.cjs');

test('installAgentRecoveryBridge fails oneShot subagent immediately on exhausted HTTP 503 instead of stalling', () => {
  const listeners = new Set();
  const recovery = { subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
  const emit = state => { for (const fn of listeners) fn(state); };

  const completed = [];
  const activities = [];
  const recordedAt = [];
  const notified = [];

  const manager = {
    childToAgent: new Map([['agent-8db1254a', '8db1254a-full'], ['agent-team1', 'team1-full']]),
    agents: new Map([
      ['8db1254a-full', { oneShot: true, info: { agentId: '8db1254a-full', name: '鲸跃海·视觉与成片', status: 'running' } }],
      ['team1-full', { oneShot: false, info: { agentId: 'team1-full', name: '长期成员', status: 'running' } }],
    ]),
    oneShotDetector: { recordActivityAt: (id, ts) => recordedAt.push([id, ts]) },
    sessionManager: { emit: (ev, sid, payload) => activities.push({ ev, sid, payload }) },
    completeAgent: (id, code, reason) => completed.push({ id, code, reason }),
    notifyParentAgentLifecycle: (agent, report) => notified.push({ agent, report }),
    cleanup: () => {},
  };

  installAgentRecoveryBridge(manager, recovery);

  // 1. Top-level non-subagent session is ignored
  emit({ sessionId: 'session-root', active: false, exhausted: true, attempt: 3, maxAttempts: 3, code: '503', label: 'HTTP 503', version: 1 });
  assert.equal(completed.length, 0);
  assert.equal(notified.length, 0);

  // 2. Active retry records activity and emits human-readable retry status
  emit({ sessionId: 'agent-8db1254a', active: true, exhausted: false, attempt: 1, maxAttempts: 3, code: '503', label: 'HTTP 503', zhReason: '上游服务暂不可用', version: 2 });
  assert.equal(recordedAt.length, 1);
  assert.equal(recordedAt[0][0], '8db1254a-full');
  assert.equal(activities.length, 1);
  assert.match(activities[0].payload.detail, /HTTP 503.*1\/3/);
  assert.equal(completed.length, 0);

  // 3. Exhausted retry on oneShot child immediately completes with exitCode 1 and HTTP 503 reason
  emit({ sessionId: 'agent-8db1254a', active: false, exhausted: true, attempt: 3, maxAttempts: 3, code: '503', label: 'HTTP 503', zhReason: '上游服务暂不可用', version: 5 });
  assert.equal(completed.length, 1);
  assert.equal(completed[0].id, '8db1254a-full');
  assert.equal(completed[0].code, 1);
  assert.match(completed[0].reason, /HTTP 503.*3 次/);

  // 4. Duplicate broadcast with same version is deduplicated
  emit({ sessionId: 'agent-8db1254a', active: false, exhausted: true, attempt: 3, maxAttempts: 3, code: '503', label: 'HTTP 503', zhReason: '上游服务暂不可用', version: 5 });
  assert.equal(completed.length, 1);

  // 5. Exhausted retry on non-oneShot (persistent) child notifies parent with provider_api_error
  emit({ sessionId: 'agent-team1', active: false, exhausted: true, attempt: 3, maxAttempts: 3, code: '502', label: 'HTTP 502', zhReason: '上游网关错误', version: 4 });
  assert.equal(notified.length, 1);
  assert.equal(notified[0].report.tag, 'AGENT_BLOCKED');
  assert.equal(notified[0].report.reasonCode, 'provider_api_error');
  assert.match(notified[0].report.reason, /HTTP 502.*3 次/);

  // 6. Works with a real createRecoveryController instance too
  const realController = createRecoveryController({ maxAttempts: 0, delays: [0] });
  const realDone = [];
  const realMgr = {
    childToAgent: new Map([['agent-real', 'real-id']]),
    agents: new Map([['real-id', { oneShot: true, info: { agentId: 'real-id', name: 'Real', status: 'running' } }]]),
    completeAgent: (id, code, reason) => realDone.push({ id, code, reason }),
    cleanup: () => {},
  };
  installAgentRecoveryBridge(realMgr, realController);
  realController.handleClaudeResult({ emit() {} }, 'agent-real', { messages: [] }, { subtype: 'error', is_error: true, result: 'API Error: 503 Service Unavailable' });
  assert.equal(realDone.length, 1);
  assert.equal(realDone[0].id, 'real-id');
  assert.equal(realDone[0].code, 1);
  assert.match(realDone[0].reason, /HTTP 503/);
  realMgr.cleanup();
});

test('patch-agent-recovery-bridge is applied and idempotent', () => {
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  assert.ok(main.includes('/* shine-agent-recovery-bridge */'));
  assert.ok(main.includes('/* shine-agent-provider-error-label */'));
  assert.equal(patchAgentRecoveryBridge(), false);
  assert.equal(patchAgentRecoveryBridgeMain(main).changed, false);
});
