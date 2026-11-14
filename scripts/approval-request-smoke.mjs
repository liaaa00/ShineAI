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
  errors: [],
  scope: 'The real approval-request.cjs and the real execution-policy.cjs permissionHook, driven by stubbed permission handlers and a fake webContents. No Electron, no SDK, no model calls, no files written outside artifacts/.'
};

// A webContents stand-in: records every send so the smoke can answer by id.
function fakeContents() {
  const sent = [];
  return { sent, isDestroyed: () => false, send: (channel, payload) => { sent.push({ channel, payload }); } };
}
function handler(result) { return { createPermissionHandler: () => async () => { if (result instanceof Error) throw result; return result; } }; }
function hookFor(result) {
  return permissionHook(handler(result), 'smoke-session', { permissionMode: 'manual', autoAccept: false }).hooks[0];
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

  // 2. Silence is deny: the clock settles a request nobody answers.
  approvals.reset();
  approvals.configure({ timeoutMs: 25 });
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

  // 3. No consumer at all fails closed and fails fast.
  approvals.reset();
  approvals.configure({ timeoutMs: 5000 });
  const idle = Date.now();
  const orphan = await approvals.emit(null, { toolName: 'Bash' });
  assert.equal(orphan.decision, 'deny');
  assert.equal(orphan.reason, 'no approval consumer');
  assert.ok(Date.now() - idle < 1000, 'a request with no consumer must not wait for the timeout');
  assert.equal(approvals.pendingCount(), 0);
  report.checks.noConsumerDenies = true;

  // 4. The pending table neither loses nor duplicates a request.
  approvals.reset();
  approvals.configure({ timeoutMs: 5000 });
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

  // 5. An exception anywhere is a denial, never a hang and never an allow.
  approvals.reset();
  approvals.configure({ timeoutMs: 5000 });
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

  // 6. The wired hook: "ask" now goes through the channel, and every failure
  // mode around that channel still lands on deny.
  approvals.reset();
  approvals.configure({ timeoutMs: 5000 });
  const noConsumer = await hookFor(ask)({ tool_name: 'Bash', tool_input: { command: 'echo gate' } });
  assert.equal(noConsumer.hookSpecificOutput.permissionDecision, 'deny', 'ask must never become allow without a reply');
  assert.equal(noConsumer.hookSpecificOutput.permissionDecisionReason, 'no approval consumer');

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

  // 7. The allow/deny fast paths are untouched by the new branch.
  const allowed = await hookFor({ behavior: 'allow' })({ tool_name: 'Bash', tool_input: {} });
  assert.equal(allowed.hookSpecificOutput.permissionDecision, 'allow');
  assert.equal('permissionDecisionReason' in allowed.hookSpecificOutput, false);
  const denied = await hookFor({ behavior: 'deny', message: 'blocked by fixture' })({ tool_name: 'Bash', tool_input: {} });
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(denied.hookSpecificOutput.permissionDecisionReason, 'blocked by fixture');
  report.checks.allowDenyPathsUnchanged = true;

  // 8. The channel is actually wired into the hook, not dead code.
  const policy = fs.readFileSync(path.join(root, 'src/main/extensions/execution-policy.cjs'), 'utf8');
  assert.ok(policy.includes("require('./approval-request.cjs')"), 'permissionHook must reach the approval module');
  assert.ok(policy.includes("decision.decision==='ask'"), 'the ask branch must be the one that waits for a reply');
  const module = fs.readFileSync(path.join(root, 'src/main/extensions/approval-request.cjs'), 'utf8');
  assert.ok(module.includes("'execution:approval-request'"), 'the event channel name is part of the contract');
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
