import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const approvals = require('../src/main/extensions/approval-request.cjs');
const { permissionHook } = require('../src/main/extensions/execution-policy.cjs');
const report = {
  date: new Date().toISOString(),
  checks: {},
  timings: {},
  errors: [],
  scope: 'The real approval-request.cjs and the real execution-policy.cjs permissionHook, driven by stubbed permission handlers and a fake webContents. No Electron, no SDK, no model calls, no files written outside artifacts/. Waiting is opt-in: without setConsumer/setUiConnected the ask is denied immediately, exactly as before the channel existed.'
};

// A webContents stand-in: records every send so the smoke can answer by id.
function fakeContents() {
  const sent = [];
  return { sent, isDestroyed: () => false, send: (channel, payload) => { sent.push({ channel, payload }); } };
}
function handler(result) { return { createPermissionHandler: () => async () => { if (result instanceof Error) throw result; return result; } }; }
function hookFor(result, contents = null) {
  // The hook hands its adapter to emit(); making it webContents-shaped lets a
  // test drive the "UI is listening" path without Electron.
  const adapter = Object.assign(handler(result), contents || {});
  return permissionHook(adapter, 'smoke-session', { permissionMode: 'manual', autoAccept: false }).hooks[0];
}
const ask = { behavior: 'ask' };

try {
  // 1. The three replies map straight through, and only those three exist.
  approvals.reset();
  approvals.configure({ timeoutMs: 40 });
  approvals.setConsumer(() => 'allow-once');
  assert.equal((await approvals.emit(null, { toolName: 'Bash' })).decision, 'allow-once');

  approvals.setConsumer(() => ({ decision: 'allow-session-tool' }));
  const session = await approvals.emit(null, { sessionKey: 's1', toolName: 'Bash' });
  assert.equal(session.decision, 'allow-session-tool');
  assert.equal(approvals.granted('s1', 'Bash'), true, 'allow-session-tool must be remembered for that session+tool');
  assert.equal(approvals.granted('s1', 'Write'), false, 'the grant is per tool, not per session');
  assert.equal(approvals.granted('s2', 'Bash'), false, 'the grant is per session, not global');
  approvals.revokeSession('s1');
  assert.equal(approvals.granted('s1', 'Bash'), false, 'revokeSession drops the grant');

  approvals.setConsumer(() => 'deny');
  assert.equal((await approvals.emit(null, { toolName: 'Bash' })).decision, 'deny');

  // Anything outside the vocabulary is a refusal, never a grant.
  for (const out of ['allow', 'yes', true, 1, { decision: 'allow' }, 'ALLOW-ONCE']) {
    approvals.setConsumer(() => out);
    const answer = await approvals.emit(null, { toolName: 'Bash' });
    assert.equal(answer.decision, 'deny', 'unrecognized reply must deny: ' + JSON.stringify(out));
  }
  report.checks.threeWayReplies = true;

  // 2. Silence is deny: once a UI is connected, the clock settles a request
  // nobody answers.
  approvals.reset();
  approvals.configure({ timeoutMs: 25 });
  approvals.setUiConnected(true);
  const quiet = fakeContents();
  const started = Date.now();
  const timedOut = await approvals.emit(quiet, { toolName: 'Bash', toolInput: { command: 'echo gate' } });
  assert.equal(timedOut.decision, 'deny');
  assert.match(timedOut.reason, /timed out/);
  assert.ok(Date.now() - started >= 20, 'the timeout must actually be waited out');
  assert.equal(quiet.sent.length, 1, 'the request must be published before the clock runs out');
  assert.equal(quiet.sent[0].channel, 'execution:approval-request');
  assert.equal(quiet.sent[0].payload.toolName, 'Bash');
  assert.equal(approvals.pendingCount(), 0, 'a timed-out request must be deregistered');
  report.checks.timeoutDenies = true;

  // 2b. Regression guard: waiting is opt-in. A live webContents is always there
  // in the real app, so it must never be read as "somebody can answer". Without
  // a declared UI the ask is denied at once and nothing is published.
  approvals.reset();
  approvals.configure({ timeoutMs: 5000 });
  const unconnected = fakeContents();
  const fastStart = Date.now();
  const fast = await approvals.emit(unconnected, { toolName: 'Bash' });
  const fastMs = Date.now() - fastStart;
  report.timings.noUiDenyMs = fastMs;
  console.log('ask denied without a connected UI in ' + fastMs + ' ms (reason: ' + fast.reason + ')');
  assert.equal(fast.decision, 'deny');
  assert.equal(fast.reason, 'approval ui not connected');
  assert.ok(fastMs < 100, 'no connected UI must deny in <100ms, took ' + fastMs + 'ms');
  assert.equal(unconnected.sent.length, 0, 'nothing is published when nobody is listening');
  assert.equal(approvals.pendingCount(), 0, 'a fail-fast request is never registered');

  // Same answer without any target at all.
  const orphan = await approvals.emit(null, { toolName: 'Bash' });
  assert.equal(orphan.decision, 'deny');
  assert.equal(orphan.reason, 'approval ui not connected');
  assert.equal(approvals.pendingCount(), 0);
  report.checks.noUiFastDeny = true;

  // 2c. With a UI connected the wait is real, and the clock still ends in deny.
  approvals.reset();
  approvals.configure({ timeoutMs: 60 });
  approvals.setUiConnected(true);
  const listening = fakeContents();
  const waitStart = Date.now();
  const stalled = await approvals.emit(listening, { toolName: 'Bash' });
  const stalledMs = Date.now() - waitStart;
  report.timings.connectedTimeoutMs = stalledMs;
  console.log('ask with a connected UI and no reply denied after ' + stalledMs + ' ms (timeout 60 ms)');
  assert.equal(stalled.decision, 'deny');
  assert.match(stalled.reason, /timed out/);
  assert.ok(stalledMs >= 50, 'a connected UI request must actually wait out the timeout, waited ' + stalledMs + 'ms');
  assert.equal(listening.sent.length, 1, 'the request reaches the connected UI');
  assert.equal(approvals.pendingCount(), 0, 'a timed-out request must be deregistered');
  report.checks.connectedTimeoutDenies = true;

  // 3. The pending table neither loses nor duplicates a request.
  approvals.reset();
  approvals.configure({ timeoutMs: 5000 });
  approvals.setUiConnected(true);
  const sink = fakeContents();
  const first = approvals.emit(sink, { sessionKey: 's9', toolName: 'Bash' });
  const second = approvals.emit(sink, { sessionKey: 's9', toolName: 'Write' });
  assert.equal(approvals.pendingCount(), 2, 'both requests must be registered');
  const [id1, id2] = approvals.pendingIds();
  assert.notEqual(id1, id2, 'pending ids must be unique');
  assert.equal(sink.sent.length, 2);
  assert.deepEqual(sink.sent.map(entry => entry.payload.id), [id1, id2], 'the published payload carries the pending id');
  assert.equal(approvals.respond(id1, 'allow-once'), true);
  assert.equal((await first).decision, 'allow-once');
  assert.equal(approvals.respond(id1, 'deny'), false, 'a settled request cannot be answered twice');
  assert.equal(approvals.pendingCount(), 1, 'settling one request must not drop the other');
  assert.equal(approvals.cancel(id2), true);
  const cancelled = await second;
  assert.equal(cancelled.decision, 'deny');
  assert.match(cancelled.reason, /cancelled/);
  assert.equal(approvals.pendingCount(), 0, 'cancel must deregister too');
  assert.equal(approvals.respond('not-a-request', 'allow-once'), false, 'unknown ids are refused');
  assert.equal(approvals.cancel('not-a-request'), false);
  report.checks.pendingRegistryExact = true;

  // 4. An exception anywhere is a denial, never a hang and never an allow.
  approvals.reset();
  approvals.configure({ timeoutMs: 5000 });
  approvals.setUiConnected(true);
  const broken = { isDestroyed: () => false, send: () => { throw new Error('channel closed'); } };
  const deadChannel = await approvals.emit(broken, { toolName: 'Bash' });
  assert.equal(deadChannel.decision, 'deny');
  assert.equal(deadChannel.reason, 'approval channel unavailable');

  approvals.setConsumer(() => { throw new Error('consumer exploded'); });
  const badConsumer = await approvals.emit(fakeContents(), { toolName: 'Bash' });
  assert.equal(badConsumer.decision, 'deny');
  assert.match(badConsumer.reason, /approval consumer failed: consumer exploded/);

  approvals.setConsumer(() => undefined);
  approvals.configure({ timeoutMs: 20 });
  assert.equal((await approvals.emit(fakeContents(), { toolName: 'Bash' })).decision, 'deny', 'a consumer with no opinion still falls back to the clock and deny');
  report.checks.exceptionsDeny = true;

  // 5. The wired hook: "ask" goes through the channel, and every failure mode
  // around that channel still lands on deny.
  approvals.reset();
  approvals.configure({ timeoutMs: 5000 });
  const hookStart = Date.now();
  const noConsumer = await hookFor(ask)({ tool_name: 'Bash', tool_input: { command: 'echo gate' } });
  const hookMs = Date.now() - hookStart;
  report.timings.hookFastDenyMs = hookMs;
  console.log('permissionHook ask with no connected UI denied in ' + hookMs + ' ms');
  assert.equal(noConsumer.hookSpecificOutput.permissionDecision, 'deny', 'ask must never become allow without a reply');
  assert.equal(noConsumer.hookSpecificOutput.permissionDecisionReason, 'approval ui not connected');
  assert.ok(hookMs < 100, 'the hook must not stall on an unconnected UI, took ' + hookMs + 'ms');

  approvals.setConsumer(() => 'allow-once');
  assert.equal((await hookFor(ask)({ tool_name: 'Bash', tool_input: {} })).hookSpecificOutput.permissionDecision, 'allow');

  approvals.reset();
  approvals.setConsumer(() => 'deny');
  const refused = await hookFor(ask)({ tool_name: 'Bash', tool_input: {} });
  assert.equal(refused.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(refused.hookSpecificOutput.permissionDecisionReason, 'approval denied');

  approvals.reset();
  approvals.configure({ timeoutMs: 20 });
  approvals.setConsumer(() => undefined); // a consumer that never decides: the clock must
  const slow = await hookFor(ask)({ tool_name: 'Bash', tool_input: {} });
  assert.equal(slow.hookSpecificOutput.permissionDecision, 'deny', 'a timed-out ask must deny');
  assert.match(slow.hookSpecificOutput.permissionDecisionReason, /timed out/);

  // Connected UI, no consumer hook, nobody replies: still deny, via the clock.
  approvals.reset();
  approvals.configure({ timeoutMs: 30 });
  approvals.setUiConnected(true);
  const uiSink = fakeContents();
  const slowUi = await hookFor(ask, uiSink)({ tool_name: 'Bash', tool_input: {} });
  assert.equal(slowUi.hookSpecificOutput.permissionDecision, 'deny', 'a connected but silent UI must deny');
  assert.match(slowUi.hookSpecificOutput.permissionDecisionReason, /timed out/);
  assert.equal(uiSink.sent.length, 1, 'the connected UI receives the request before the clock expires');

  approvals.reset();
  approvals.setConsumer(() => { throw new Error('boom'); });
  const thrown = await hookFor(ask)({ tool_name: 'Bash', tool_input: {} });
  assert.equal(thrown.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(thrown.hookSpecificOutput.permissionDecisionReason, /approval consumer failed/);

  // A session tool grant answers later asks for that tool without a new round.
  approvals.reset();
  approvals.configure({ timeoutMs: 5000 });
  const grantHook = permissionHook(handler(ask), 'grant-session', { permissionMode: 'manual', autoAccept: false }).hooks[0];
  const asked = [];
  approvals.setConsumer(request => { asked.push(request.toolName); return 'allow-session-tool'; });
  assert.equal((await grantHook({ tool_name: 'Bash', tool_input: {} })).hookSpecificOutput.permissionDecision, 'allow');
  assert.equal((await grantHook({ tool_name: 'Bash', tool_input: {} })).hookSpecificOutput.permissionDecision, 'allow');
  assert.deepEqual(asked, ['Bash'], 'the second ask must be answered by the session grant, not the user');
  approvals.reset();
  report.checks.hookAskThroughChannel = true;

  // 6. The SDK allow/deny paths agree with the rule table on a read-only command.
  const readOnlyInput = { tool_name: 'Bash', tool_input: { command: 'echo gate' } };
  const allowed = await hookFor({ behavior: 'allow' })(readOnlyInput);
  assert.equal(allowed.hookSpecificOutput.permissionDecision, 'allow');
  assert.equal('permissionDecisionReason' in allowed.hookSpecificOutput, false);
  const denied = await hookFor({ behavior: 'deny', message: 'blocked by fixture' })(readOnlyInput);
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny', 'an SDK denial takes precedence over a read-only rule grant');
  assert.ok(denied.hookSpecificOutput.permissionDecisionReason);
  const emptyCommand = await hookFor({ behavior: 'allow' })({ tool_name: 'Bash', tool_input: {} });
  assert.equal(emptyCommand.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(emptyCommand.hookSpecificOutput.permissionDecisionReason, 'approval ui not connected');
  report.checks.allowDenyPathsUnchanged = true;

  // 7. The channel is actually wired into the hook, not dead code.
  const policy = fs.readFileSync(path.join(root, 'src/main/extensions/execution-policy.cjs'), 'utf8');
  assert.ok(policy.includes("require('./approval-request.cjs')"), 'permissionHook must reach the approval module');
  assert.ok(policy.includes("decision.decision==='ask'"), 'the ask branch must be the one that waits for a reply');
  const module = fs.readFileSync(path.join(root, 'src/main/extensions/approval-request.cjs'), 'utf8');
  assert.ok(module.includes("'execution:approval-request'"), 'the event channel name is part of the contract');
  assert.ok(module.includes('function setUiConnected'), 'waiting must be opt-in through an explicit UI declaration');
  assert.ok(module.includes("'approval ui not connected'"), 'the fail-fast reason is part of the contract');
  report.checks.wiredIntoHook = true;
} catch (error) {
  report.errors.push(error.stack || String(error));
  process.exitCode = 1;
} finally {
  approvals.reset();
  fs.mkdirSync(path.join(root, 'artifacts/approval-request'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/approval-request/report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
