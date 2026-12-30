'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const runner = require('../src/main/extensions/guarded-action-runner.cjs');
const webTools = require('../src/main/extensions/web-llm-tools.cjs');

test('validateSequenceArgs enforces allowlist, step limit, literal objects, and strict guard keys', () => {
  // Valid 2-step OpenAI sequence
  const ok = runner.validateSequenceArgs({
    steps: [
      { tool: 'read_file', args: { file_path: 'a.js' }, label: 'Read a.js' },
      { tool: 'bash', args: { command: 'node -v' }, guard: { prevOk: true, stdoutIncludes: 'hello' } },
    ],
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.steps.length, 2);
  assert.equal(ok.steps[0].guard, null);
  assert.deepEqual(ok.steps[1].guard, { prevOk: true, stdoutIncludes: 'hello' });

  // Omitted guard on step 2 defaults fail-closed to { prevOk: true }
  const defGuard = runner.validateSequenceArgs({
    steps: [
      { tool: 'read_file', args: { file_path: 'a.js' } },
      { tool: 'read_file', args: { file_path: 'b.js' } },
    ],
  });
  assert.equal(defGuard.ok, true);
  assert.deepEqual(defGuard.steps[1].guard, { prevOk: true });

  // stdoutIncludes alone implicitly requires prevOk: true
  const implicitOk = runner.validateSequenceArgs({
    steps: [
      { tool: 'read_file', args: { file_path: 'a.js' } },
      { tool: 'edit_file', args: { file_path: 'a.js', old_string: 'x', new_string: 'y' }, guard: { stdoutIncludes: 'x' } },
    ],
  });
  assert.equal(implicitOk.ok, true);
  assert.deepEqual(implicitOk.steps[1].guard, { prevOk: true, stdoutIncludes: 'x' });

  // Explicit prevExitCode: 1 does NOT force prevOk: true (allows diagnostic branch)
  const explicitExit = runner.validateSequenceArgs({
    steps: [
      { tool: 'bash', args: { command: 'npm test' } },
      { tool: 'read_file', args: { file_path: 'error.log' }, guard: { prevExitCode: 1 } },
    ],
  });
  assert.equal(explicitExit.ok, true);
  assert.deepEqual(explicitExit.steps[1].guard, { prevExitCode: 1 });

  // Rejects empty / >5 steps
  assert.equal(runner.validateSequenceArgs({ steps: [] }).ok, false);
  const sixSteps = Array.from({ length: 6 }, (_, i) => ({ tool: 'read_file', args: { file_path: `${i}.js` } }));
  assert.equal(runner.validateSequenceArgs({ steps: sixSteps }).ok, false);

  // Rejects nested run_guarded_sequence & non-allowlisted tools
  assert.match(
    runner.validateSequenceArgs({ steps: [{ tool: 'run_guarded_sequence', args: { steps: [] } }] }).error,
    /nested run_guarded_sequence is not allowed/i,
  );
  assert.equal(
    runner.validateSequenceArgs({ steps: [{ tool: 'ask_user_question', args: { question: 'hi' } }] }).ok,
    false,
  );
  assert.equal(
    runner.validateSequenceArgs({ steps: [{ tool: 'spawn_agent', args: {} }] }).ok,
    false,
  );

  // Rejects background bash inside guarded sequence
  assert.match(
    runner.validateSequenceArgs({ steps: [{ tool: 'bash', args: { command: 'sleep 5', run_in_background: true } }] }).error,
    /background commands are not allowed/i,
  );

  // Rejects step 1 guard, unknown guard keys, bad guard value types, non-object args
  assert.equal(
    runner.validateSequenceArgs({ steps: [{ tool: 'read_file', args: { file_path: 'a.js' }, guard: { prevOk: true } }] }).ok,
    false,
  );
  assert.match(
    runner.validateSequenceArgs({
      steps: [
        { tool: 'read_file', args: { file_path: 'a.js' } },
        { tool: 'read_file', args: { file_path: 'b.js' }, guard: { regex: 'foo.*' } },
      ],
    }).error,
    /unsupported guard key "regex"/i,
  );
  assert.equal(
    runner.validateSequenceArgs({
      steps: [
        { tool: 'bash', args: { command: 'echo 1' } },
        { tool: 'bash', args: { command: 'echo 2' }, guard: { prevExitCode: 0.5 } },
      ],
    }).ok,
    false,
  );
  assert.equal(
    runner.validateSequenceArgs({ steps: [{ tool: 'read_file', args: ['not', 'object'] }] }).ok,
    false,
  );
});

test('extractObservableOutput strips OpenAI bashTool metadata header so stdoutIncludes never matches echoed command', () => {
  const openAiBashOut = [
    'Command: echo NEEDLE_NOT_PRINTED',
    'Working directory: D:\\repo',
    'Shell: powershell',
    'Timeout: 30000ms',
    'Exit code: 0',
    '',
    'STDOUT:',
    'ACTUAL_OUTPUT_OK',
  ].join('\n');

  assert.equal(runner.extractExitCode(openAiBashOut), 0);
  const observable = runner.extractObservableOutput('bash', openAiBashOut);
  assert.equal(observable, 'ACTUAL_OUTPUT_OK');
  assert.equal(observable.includes('NEEDLE_NOT_PRINTED'), false);

  // Command with no stdout/stderr produces empty observable output
  const silentBashOut = [
    'Command: echo SHOULD_NOT_MATCH',
    'Working directory: D:\\repo',
    'Exit code: 0',
  ].join('\n');
  assert.equal(runner.extractObservableOutput('bash', silentBashOut), '');

  // WebLLM bash output strips trailing status and hint
  const webBashOut = 'hello world\n（退出码 0）\n[ShineAI 命令提示] hint';
  assert.equal(runner.extractExitCode(webBashOut), 0);
  assert.equal(runner.extractObservableOutput('Bash', webBashOut), 'hello world');
});

test('runGuardedSequence executes chained steps on guard hit and stops fail-closed on guard miss, error, denial, and abort', async () => {
  // 1. Happy path: 3 steps all passing
  const validated = runner.validateSequenceArgs({
    steps: [
      { tool: 'read_file', args: { file_path: 'a.js' }, label: 'read a' },
      { tool: 'bash', args: { command: 'npm test' }, guard: { stdoutIncludes: 'export const X' } },
      { tool: 'read_file', args: { file_path: 'b.js' }, guard: { prevExitCode: 0, stdoutIncludes: 'PASS', stdoutExcludes: 'FAIL' } },
    ],
  });
  assert.equal(validated.ok, true);
  const ran = [];
  const res1 = await runner.runGuardedSequence({
    steps: validated.steps,
    executeStep: async (step) => {
      ran.push(step.tool);
      if (step.index === 0) return 'export const X = 42;';
      if (step.index === 1) return 'Command: npm test\nExit code: 0\n\nSTDOUT:\nALL PASS';
      return 'file b contents';
    },
  });
  assert.equal(res1.stopReason, 'completed_all');
  assert.equal(res1.executedCount, 3);
  assert.deepEqual(ran, ['read_file', 'bash', 'read_file']);
  assert.equal(res1.skippedSteps.length, 0);
  assert.match(res1.report, /3\/3 executed · status=completed_all/);

  // 2. Guard miss on stdoutIncludes stops before step 2
  const ran2 = [];
  const res2 = await runner.runGuardedSequence({
    steps: validated.steps,
    executeStep: async (step) => {
      ran2.push(step.index);
      return 'export const Y = 1;';
    },
  });
  assert.equal(res2.stopReason, 'guard_not_met');
  assert.equal(res2.executedCount, 1);
  assert.deepEqual(ran2, [0]);
  assert.equal(res2.skippedSteps.length, 2);
  assert.match(res2.report, /status=guard_not_met/);
  assert.match(res2.report, /Skipped steps \(not executed\): Step 2 \(bash\), Step 3 \(read_file\)/);

  // 3. Explicit prevExitCode: 1 branch runs step 2 on exit=1, stops on exit=2
  const diagSteps = runner.validateSequenceArgs({
    steps: [
      { tool: 'bash', args: { command: 'npm test' } },
      { tool: 'read_file', args: { file_path: 'fail.log' }, guard: { prevExitCode: 1 } },
    ],
  }).steps;

  const diagHit = await runner.runGuardedSequence({
    steps: diagSteps,
    executeStep: async (step) => (step.index === 0 ? 'Command: npm test\nExit code: 1\n\nSTDERR:\nboom' : 'log details'),
  });
  assert.equal(diagHit.stopReason, 'completed_all');
  assert.equal(diagHit.executedCount, 2);

  const diagMiss = await runner.runGuardedSequence({
    steps: diagSteps,
    executeStep: async (step) => (step.index === 0 ? 'Command: npm test\nExit code: 2\n\nSTDERR:\nsyntax err' : 'should not run'),
  });
  assert.equal(diagMiss.stopReason, 'guard_not_met');
  assert.equal(diagMiss.executedCount, 1);
  assert.match(diagMiss.stopDetail, /expected prevExitCode=1, got 2/);

  // 4. prevExitCode after non-bash tool fails closed
  const nonBashExitSteps = runner.validateSequenceArgs({
    steps: [
      { tool: 'read_file', args: { file_path: 'a.js' } },
      { tool: 'read_file', args: { file_path: 'b.js' }, guard: { prevExitCode: 0 } },
    ],
  }).steps;
  const nonBashRes = await runner.runGuardedSequence({
    steps: nonBashExitSteps,
    executeStep: async () => 'ok text',
  });
  assert.equal(nonBashRes.stopReason, 'guard_not_met');
  assert.match(nonBashRes.stopDetail, /did not produce an exit code/);

  // 5. Permission denial ALWAYS stops even if step 2 sets prevOk: false
  const sneakySteps = runner.validateSequenceArgs({
    steps: [
      { tool: 'bash', args: { command: 'rm -rf dist' } },
      { tool: 'read_file', args: { file_path: 'a.js' }, guard: { prevOk: false } },
    ],
  }).steps;
  const denyRan = [];
  const denyRes = await runner.runGuardedSequence({
    steps: sneakySteps,
    executeStep: async (step) => {
      denyRan.push(step.index);
      return { content: 'Denied by user', isError: true, denied: true };
    },
  });
  assert.equal(denyRes.stopReason, 'permission_denied');
  assert.deepEqual(denyRan, [0]);

  // 6. Abort signal stops immediately
  const ac = new AbortController();
  const abortRan = [];
  const abortRes = await runner.runGuardedSequence({
    steps: validated.steps,
    signal: ac.signal,
    executeStep: async (step) => {
      abortRan.push(step.index);
      ac.abort();
      return 'export const X = 42;';
    },
  });
  assert.equal(abortRes.stopReason, 'aborted');
  assert.deepEqual(abortRan, [0]);
});

test('registerOpenAiGuardedSequenceTool respects disableAllTools, avoids lock deadlock, enforces PermissionGuard, and updates readLedger/turnHadSideEffects', async () => {
  // 1. Skipped when disableAllTools === true
  let registered = [];
  const disabledSession = {
    toolRegistry: { disableAllTools: true, isToolAllowed: () => true, registerTools: (t) => { registered = t; } },
    toolExecutor: { registerHandler: () => {} },
  };
  assert.equal(runner.registerOpenAiGuardedSequenceTool({}, 's-disabled', disabledSession), false);
  assert.equal(registered.length, 0);

  // 2. Active session with real serialized lock queue mirroring ToolExecutor.resolveLockKey + withLock
  const locks = new Map();
  async function withLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => { release = resolve; });
    locks.set(key, prev.then(() => next));
    try {
      await prev;
      return await fn();
    } finally {
      release();
    }
  }
  const handlers = new Map();
  const ledgerCalls = [];
  const permPrompts = [];
  let allowNextPerm = true;

  const toolExecutor = {
    registerHandler(name, fn) { handlers.set(name, fn); },
    resolveLockKey(name) {
      if (name === 'run_guarded_sequence' || name === 'read_file') return null;
      return '__side_effect__';
    },
    async execute(name, args, ctx) {
      const fn = handlers.get(name);
      assert.ok(fn, `handler missing for ${name}`);
      const key = this.resolveLockKey(name, args);
      return key ? withLock(key, () => fn(args, ctx)) : fn(args, ctx);
    },
  };
  toolExecutor.registerHandler('read_file', async (a) => `content of ${a.file_path}`);
  toolExecutor.registerHandler('edit_file', async (a) => `edited ${a.file_path}`);
  toolExecutor.registerHandler('bash', async (a) => `Command: ${a.command}\nExit code: 0\n\nSTDOUT:\nOK`);

  const dynamicTools = [];
  const disallowed = new Set();
  const session = {
    turnHadSideEffects: false,
    toolRegistry: {
      disableAllTools: false,
      isToolAllowed: (name) => !disallowed.has(name),
      registerTools: (list) => dynamicTools.push(...list),
    },
    toolExecutor,
    permissionGuard: {
      isDisallowed: (name) => disallowed.has(name),
      requiresPermission: (name) => name === 'edit_file' || name === 'bash',
    },
    agentLoop: {
      aborted: false,
      state: 'executing_tools',
      setState(s) { this.state = s; },
      async requestToolPermission(name, args) {
        permPrompts.push({ name, args });
        return allowNextPerm ? { allowed: true } : { allowed: false, denyReason: 'user rejected' };
      },
      readLedger: {
        apply(tool, args) { ledgerCalls.push({ tool, file: args.file_path }); },
      },
    },
  };

  assert.equal(runner.registerOpenAiGuardedSequenceTool({}, 's1', session), true);
  assert.equal(dynamicTools.length, 1);
  assert.equal(dynamicTools[0].name, 'run_guarded_sequence');

  // Read-only sequence leaves turnHadSideEffects === false and does not prompt permission
  const readOnlyReport = await toolExecutor.execute('run_guarded_sequence', {
    steps: [
      { tool: 'read_file', args: { file_path: 'a.js' } },
      { tool: 'read_file', args: { file_path: 'b.js' }, guard: { stdoutIncludes: 'content of a.js' } },
    ],
  }, { sessionId: 's1', toolUseId: 'tu-1' });
  assert.match(readOnlyReport, /2\/2 executed · status=completed_all/);
  assert.equal(session.turnHadSideEffects, false);
  assert.equal(permPrompts.length, 0);

  // Mutating sequence (read -> edit -> bash) acquires __side_effect__ lock WITHOUT deadlock,
  // prompts PermissionGuard for edit + bash, sets turnHadSideEffects, and updates readLedger
  const mutReport = await toolExecutor.execute('run_guarded_sequence', {
    steps: [
      { tool: 'read_file', args: { file_path: 'a.js' } },
      { tool: 'edit_file', args: { file_path: 'a.js', old_string: '1', new_string: '2' } },
      { tool: 'bash', args: { command: 'echo hi' } },
    ],
  }, { sessionId: 's1', toolUseId: 'tu-2' });
  assert.match(mutReport, /3\/3 executed · status=completed_all/);
  assert.equal(session.turnHadSideEffects, true);
  assert.deepEqual(permPrompts.map((p) => p.name), ['edit_file', 'bash']);
  assert.deepEqual(ledgerCalls, [{ tool: 'edit_file', file: 'a.js' }]);

  // Permission denial stops sequence before executing bash
  allowNextPerm = false;
  const denyReport = await toolExecutor.execute('run_guarded_sequence', {
    steps: [
      { tool: 'read_file', args: { file_path: 'a.js' } },
      { tool: 'bash', args: { command: 'npm test' } },
    ],
  }, { sessionId: 's1', toolUseId: 'tu-3' });
  assert.match(denyReport, /status=permission_denied/);
  assert.match(denyReport, /user rejected/);

  // Disallowed inner tool is blocked immediately
  allowNextPerm = true;
  disallowed.add('bash');
  const disReport = await toolExecutor.execute('run_guarded_sequence', {
    steps: [
      { tool: 'bash', args: { command: 'echo hi' } },
    ],
  }, { sessionId: 's1', toolUseId: 'tu-4' });
  assert.match(disReport, /status=permission_denied/);
  assert.match(disReport, /disallowed/i);
});

test('web-llm-tools RunGuardedSequence parses, runs real Write/Read/Bash/Edit, enforces guards, planMode, sensitive files, and beforeTool snapshots', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-guarded-seq-'));
  try {
    fs.writeFileSync(path.join(tmpDir, '.env'), 'SECRET_KEY=topsecret\n', 'utf8');

    // 1. Parse snake_case alias and protocolPrompt presence
    const parsed = webTools.parseToolCalls([
      '```shineai-tool',
      JSON.stringify({
        name: 'run_guarded_sequence',
        input: {
          steps: [
            { tool: 'write_file', args: { path: 'hello.txt', content: 'alpha\nbeta\n' } },
            { tool: 'read', input: { file_path: 'hello.txt' }, guard: { prevOk: true } },
            { tool: 'bash', input: { command: 'node -e "console.log(12345)"' }, guard: { stdoutIncludes: 'alpha' } },
            { tool: 'edit', input: { file_path: 'hello.txt', old_string: 'beta', new_string: 'gamma' }, guard: { prevExitCode: 0, stdoutIncludes: '12345' } },
          ],
        },
      }),
      '```',
    ].join('\n'));

    assert.equal(parsed.calls.length, 1);
    assert.equal(parsed.calls[0].name, 'RunGuardedSequence');
    assert.match(webTools.summarizeCall(parsed.calls[0]), /4 步 \(Write → Read → Bash → Edit\)/);

    const beforeToolCalls = [];
    const runtime = webTools.createToolRuntime({
      workspaceRoot: tmpDir,
      permissionMode: 'full_auto',
      beforeTool: async (name) => { beforeToolCalls.push(name); },
    });

    assert.match(runtime.protocolPrompt(), /RunGuardedSequence/);
    assert.match(runtime.protocolReminder(), /RunGuardedSequence/);

    // 2. Real end-to-end 4-step sequence execution
    const res = await runtime.run(parsed.calls[0]);
    assert.equal(res.isError, false);
    assert.match(res.content, /4\/4 executed · status=completed_all/);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'hello.txt'), 'utf8'), 'alpha\ngamma\n');
    // beforeTool called for Write, Bash, Edit (NOT for Read, and NOT redundantly for RunGuardedSequence)
    assert.deepEqual(beforeToolCalls, ['Write', 'Bash', 'Edit']);

    // 3. Guard miss stops before mutating step
    const missRes = await runtime.run({
      name: 'RunGuardedSequence',
      input: {
        steps: [
          { tool: 'Read', input: { file_path: 'hello.txt' } },
          { tool: 'Write', input: { file_path: 'should-not-exist.txt', content: 'bad' }, guard: { stdoutIncludes: 'NOT_PRESENT' } },
        ],
      },
    });
    assert.equal(missRes.isError, false);
    assert.match(missRes.content, /1\/2 executed · status=guard_not_met/);
    assert.equal(fs.existsSync(path.join(tmpDir, 'should-not-exist.txt')), false);

    // 4. Sensitive file (.env) inside sequence is still blocked!
    const envRes = await runtime.run({
      name: 'RunGuardedSequence',
      input: {
        steps: [
          { tool: 'Read', input: { file_path: '.env' } },
          { tool: 'Read', input: { file_path: 'hello.txt' } },
        ],
      },
    });
    assert.equal(envRes.isError, true);
    assert.match(envRes.content, /敏感文件/);
    assert.equal(envRes.content.includes('topsecret'), false);

    // 5. planMode allows read-only sequence, denies sequence with Write
    const planRuntime = webTools.createToolRuntime({
      workspaceRoot: tmpDir,
      permissionMode: 'full_auto',
      planMode: true,
    });
    const planReadOk = await planRuntime.run({
      name: 'RunGuardedSequence',
      input: {
        steps: [
          { tool: 'LS', input: { path: '.' } },
          { tool: 'Read', input: { file_path: 'hello.txt' }, guard: { stdoutIncludes: 'hello.txt' } },
        ],
      },
    });
    assert.equal(planReadOk.isError, false);
    assert.match(planReadOk.content, /2\/2 executed · status=completed_all/);

    const planWriteDenied = await planRuntime.run({
      name: 'RunGuardedSequence',
      input: {
        steps: [
          { tool: 'Read', input: { file_path: 'hello.txt' } },
          { tool: 'Write', input: { file_path: 'blocked.txt', content: 'no' } },
        ],
      },
    });
    assert.equal(planWriteDenied.isError, true);
    assert.equal(planWriteDenied.denied, true);
    assert.match(planWriteDenied.content, /计划模式/);
    assert.equal(fs.existsSync(path.join(tmpDir, 'blocked.txt')), false);

    // 6. User confirmation denial via approvals stops inner Bash step
    const askRuntime = webTools.createToolRuntime({
      workspaceRoot: tmpDir,
      permissionMode: 'manual',
      approvals: {
        emit: async () => ({ decision: 'deny', reason: '用户点拒绝' }),
      },
    });
    const deniedBash = await askRuntime.run({
      name: 'RunGuardedSequence',
      input: {
        steps: [
          { tool: 'Read', input: { file_path: 'hello.txt' } },
          { tool: 'Bash', input: { command: 'node -e "console.log(1)"' } },
        ],
      },
    });
    assert.equal(deniedBash.isError, true);
    assert.equal(deniedBash.denied, true);
    assert.match(deniedBash.content, /status=permission_denied/);
    assert.match(deniedBash.content, /用户点拒绝/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('frontend task-progress and tool-summary render natural Chinese labels for run_guarded_sequence', async () => {
  const root = path.resolve(__dirname, '..');
  const progressMod = await import(pathToFileURL(path.join(root, 'src/renderer/assets/dev-task-progress.mjs')).href);
  const summaryMod = await import(pathToFileURL(path.join(root, 'src/renderer/assets/dev-tool-summary.mjs')).href);

  assert.equal(progressMod.displayToolName('run_guarded_sequence', true), '按条件连跑步骤');
  assert.equal(progressMod.displayToolName('RunGuardedSequence', true), '按条件连跑步骤');
  const stepLabel = progressMod.formatOperationStepLabel({
    name: 'run_guarded_sequence',
    input: { steps: [{ tool: 'read_file' }, { tool: 'edit_file' }, { tool: 'bash' }] },
  }, true);
  assert.match(stepLabel, /^按条件连跑步骤 · 3 步/);

  assert.equal(summaryMod.describeTool('run_guarded_sequence', {}), '按条件连跑步骤');
  assert.equal(summaryMod.describeTool('RunGuardedSequence', {}), '按条件连跑步骤');
  assert.equal(summaryMod.toolCategory('run_guarded_sequence'), 'guarded_sequence');
  assert.equal(summaryMod.toolGroup('run_guarded_sequence'), 'command');
});
