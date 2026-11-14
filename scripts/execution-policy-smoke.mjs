import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const gate = require('../src/main/extensions/tool-gate-policy.cjs');
const { permissionHook } = require('../src/main/extensions/execution-policy.cjs');
const report = {
  date: new Date().toISOString(),
  checks: {},
  errors: [],
  scope: 'Pure policy modules: the real tool-gate-policy.cjs and the real execution-policy.cjs permissionHook, driven by stubbed permission handlers. No Electron, no SDK, no model calls, no files created outside artifacts/.'
};
function handler(result) { return { createPermissionHandler: () => async () => { if (result instanceof Error) throw result; return result; } }; }
async function callHook(result, toolName = 'Bash', input = { command: 'echo gate' }) {
  const hook = permissionHook(handler(result), 'smoke-session', { permissionMode: 'full_auto', autoAccept: true }).hooks[0];
  const output = await hook({ tool_name: toolName, tool_input: input });
  return output;
}
try {
  // 1. Only an exact "allow" allows; every other shape fails closed locally.
  assert.equal(gate.decide({ behavior: 'allow' }).allow, true);
  assert.equal(gate.decide({ behavior: 'allowed-once' }).allow, true, 'a one-shot grant still grants');
  assert.equal(gate.decide('allow').allow, true, 'a bare vocabulary name is accepted');
  for (const value of [undefined, null, {}, { behavior: 'deny' }, { behavior: 'ALLOW' }, { behavior: 'ask' }, { allow: true }, 'grant', 'ALLOW'])
    assert.equal(gate.decide(value).allow, false, 'non-allow decision must deny: ' + JSON.stringify(value));
  report.checks.onlyExactAllowAllows = true;

  // 2. Deny-precedence: a denial anywhere in the source list cannot be flipped
  // back, and "ask" stays a denial because no confirmation channel exists yet.
  assert.equal(gate.aggregate([{ behavior: 'allow' }, { behavior: 'deny', message: 'blocked elsewhere' }]).decision, 'deny');
  assert.equal(gate.aggregate([{ behavior: 'deny', message: 'blocked elsewhere' }, { behavior: 'allow' }]).reason, 'blocked elsewhere');
  assert.equal(gate.aggregate([{ behavior: 'allow' }, { behavior: 'ask' }]).decision, 'ask');
  assert.equal(gate.decide({ behavior: 'ask' }).allow, false);
  assert.equal(gate.decide({ behavior: 'ask' }).reason, 'requires user confirmation');
  assert.equal(gate.aggregate([]).decision, 'deny', 'no source is not permission');
  assert.equal(gate.aggregate([{ behavior: 'bogus' }]).reason, 'unrecognized permission decision: bogus');
  report.checks.denyPrecedence = true;

  // 3. Denials always explain themselves, and the text is normalized and bounded.
  assert.equal(gate.decide({}).reason, 'denied by permission policy');
  const noisy = { behavior: 'deny', message: 'blocked\nby\tpolicy   ' + 'x'.repeat(500) };
  const bounded = gate.decide(noisy);
  assert.ok(bounded.reason.startsWith('blocked by policy'), bounded.reason);
  assert.ok(!/[\n\r\t]/.test(bounded.reason), 'reason must be single-line');
  assert.ok(bounded.reason.length <= gate.MAX_REASON, 'reason length ' + bounded.reason.length);
  assert.equal(gate.reason('   '), undefined);
  assert.equal(gate.reason(42), undefined);
  report.checks.reasonNormalizedAndBounded = true;

  // 4. The real wired hook: a permission handler that throws becomes a local deny.
  const thrown = await callHook(Error('handler exploded\n  at fixture'));
  assert.equal(thrown.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(thrown.hookSpecificOutput.permissionDecision, 'deny');
  assert.ok(thrown.hookSpecificOutput.permissionDecisionReason.startsWith('permission check failed: handler exploded'), thrown.hookSpecificOutput.permissionDecisionReason);
  report.checks.handlerThrowDenies = true;

  // 5. Normal behaviour is unchanged: allow stays allow, deny keeps its reason.
  const allowed = await callHook({ behavior: 'allow' });
  assert.equal(allowed.hookSpecificOutput.permissionDecision, 'allow');
  assert.equal('permissionDecisionReason' in allowed.hookSpecificOutput, false);
  const denied = await callHook({ behavior: 'deny', message: 'blocked\nby fixture policy' });
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(denied.hookSpecificOutput.permissionDecisionReason, 'blocked by fixture policy');
  report.checks.normalDecisionsUnchanged = true;

  // 6. Interactive tools keep their dedicated SDK callbacks and skip the gate.
  let asked = 0;
  const askHook = permissionHook({ createPermissionHandler: () => async () => { asked++; return { behavior: 'deny' }; } }, 'smoke-session', { permissionMode: 'manual', autoAccept: false }).hooks[0];
  assert.deepEqual(await askHook({ tool_name: 'AskUserQuestion', tool_input: {} }), { continue: true });
  assert.deepEqual(await askHook({ tool_name: 'ExitPlanMode', tool_input: {} }), { continue: true });
  assert.equal(asked, 0, 'AskUserQuestion/ExitPlanMode must not reach the permission handler');
  report.checks.interactiveBypassIntact = true;

  // 7. The module is actually wired into the running main process, not dead code.
  const main = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(main.includes('require("./extensions/execution-policy.cjs")'), 'main process must load the execution policy');
  const policy = fs.readFileSync(path.join(root, 'src/main/extensions/execution-policy.cjs'), 'utf8');
  assert.ok(policy.includes("require('./tool-gate-policy.cjs').evaluate("), 'permissionHook must resolve decisions through the gate policy');
  report.checks.wiredIntoMain = true;
} catch (error) {
  report.errors.push(error.stack || String(error));
  process.exitCode = 1;
} finally {
  fs.mkdirSync(path.join(root, 'artifacts/execution-policy'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/execution-policy/report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
