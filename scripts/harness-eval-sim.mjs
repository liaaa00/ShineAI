#!/usr/bin/env node
// Deterministic 6-Scenario Agent Harness Evaluation Benchmark (0 API cost, reproducible).
// Inspired by anomalyco/opencode (`packages/simulation`): replaces gut-feel harness tuning
// with repeatable scenario assertions across edit accuracy, continuation precision, cross-adapter
// anti-cheat guardrails, real semantic typecheck isolation, compaction survival, and instinct recall.
//
// Usage:
//   npm run eval:harness
//   node scripts/harness-eval-sim.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const hashline = require('../src/main/extensions/hashline-edit.cjs');
const tolerantEdit = require('../src/main/extensions/tolerant-edit.cjs');
const contMod = require('../src/main/extensions/continuation-engine.cjs');
const prematureStop = require('../src/main/extensions/premature-stop-recovery.cjs');
const executionPolicy = require('../src/main/extensions/execution-policy.cjs');
const harnessOpt = require('../src/main/extensions/harness-optimization.cjs');
const codexPolish = require('../src/main/extensions/codex-runtime-polish.cjs');
const instincts = require('../src/main/extensions/trajectory-instincts.cjs');
const lifecycle = require('../src/main/extensions/harness-lifecycle.cjs');

const scenarios = [];

async function runScenario(id, title, fn) {
  const started = Date.now();
  try {
    const metrics = (await fn()) || {};
    scenarios.push({ id, title, passed: true, durationMs: Date.now() - started, metrics });
  } catch (err) {
    scenarios.push({
      id,
      title,
      passed: false,
      durationMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// Scenario 1: Edit Accuracy (Hashline anchor, stale-hash drift, accidental prefix-copy fallback, pipe-table safety)
await runScenario('S1_edit_accuracy', 'Hashline anchor + accidental read_file prefix fallback + pipe-table safety', async () => {
  const oceanJs = [
    'export function shadeOcean(vHeight, slope) {',
    '  const deep = vec3(0.002, 0.015, 0.028);',
    '  const cloudLit = vec3(0.70, 0.36, 0.20);',
    '  const crest = smoothstep(0.46, 1.04, vHeight * 0.66 + slope * 0.95);',
    '  return mix(deep, cloudLit, crest);',
    '}',
    '',
  ].join('\n');

  // 1a. Exact Hashline anchor replacement
  const h3 = hashline.computeLineHash('  const cloudLit = vec3(0.70, 0.36, 0.20);');
  const h4 = hashline.computeLineHash('  const crest = smoothstep(0.46, 1.04, vHeight * 0.66 + slope * 0.95);');
  const anchored = hashline.applyHashlineEdit(oceanJs, {
    start_anchor: `3#${h3}`,
    end_anchor: `4#${h4}`,
    new_string: '  const cloudLit = vec3(0.82, 0.41, 0.21);\n  const crest = smoothstep(0.34, 0.96, vHeight * 0.68 + slope * 0.95);',
  });
  assert.match(anchored.nextContent, /vec3\(0\.82, 0\.41, 0\.21\)/);

  // 1b. Legacy/weaker model accidentally copying `3#xx | ` Hashline prefixes into `old_string`
  const copiedOld = [
    `3#${h3} |   const cloudLit = vec3(0.70, 0.36, 0.20);`,
    `4#${h4} |   const crest = smoothstep(0.46, 1.04, vHeight * 0.66 + slope * 0.95);`,
  ].join('\n');
  const copiedNew = [
    `3#${h3} |   const cloudLit = vec3(0.85, 0.42, 0.22);`,
    `4#${h4} |   const crest = smoothstep(0.35, 0.95, vHeight * 0.68 + slope * 0.95);`,
  ].join('\n');
  const fallbackMatch = tolerantEdit.findUniqueReplacementMatch(oceanJs, copiedOld, copiedNew);
  assert.equal(fallbackMatch.ok, true);
  assert.equal(fallbackMatch.stage, 'hashline_prefix_strip');
  assert.doesNotMatch(fallbackMatch.replacement, /#\w{2}\s*\|/);

  // 1c. Markdown table with `|` pipes is NEVER falsely stripped
  const mdTable = '| Col A | Col B |\n|---|---|\n| 1 | 2 |\n';
  assert.equal(tolerantEdit.stripReadFileLinePrefixes(mdTable), null);

  return {
    hashlineAnchorHit: true,
    prefixCopyFallbackStage: fallbackMatch.stage,
    markdownTableSafe: true,
  };
});

// Scenario 2: Boulder Continuation Precision vs Topic-Switch / TTL Stale Protection
await runScenario('S2_continuation_precision', 'Unfinished plan enforcement without cross-topic false positives', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-eval-s2-'));
  try {
    // Same-turn unfinished 1/3 plan -> MUST enforce continuation
    const turn1 = lifecycle.createTurnLifecycle({ sessionId: 'eval-s2', workspaceRoot: tmpData, userDataDir: tmpData });
    turn1.afterBatch([
      {
        toolName: 'update_plan',
        isError: false,
        toolInput: {
          steps: [
            { id: '1', step: 'Setup scaffold', status: 'completed' },
            { id: '2', step: 'Implement shaders', status: 'in_progress', blockedBy: ['1'] },
            { id: '3', step: 'Verify frames', status: 'pending', blockedBy: ['2'] },
          ],
        },
      },
    ]);
    const sameTurnStop = await turn1.beforeTurnComplete({
      text: '已先完成第一步骨架搭建。',
      hadToolCalls: true,
      latestUserText: '帮我完整实现座头鲸动画',
    });
    assert.equal(sameTurnStop.decision.shouldContinue, true);
    assert.equal(sameTurnStop.decision.kind, 'unfinished_plan');

    // New turn on a DIFFERENT topic (no update_plan this turn, no continuation cue) -> MUST NOT hijack!
    const turn2 = lifecycle.createTurnLifecycle({ sessionId: 'eval-s2', workspaceRoot: tmpData, userDataDir: tmpData });
    const topicSwitch = await turn2.beforeTurnComplete({
      text: '今天天气很好，Node 20 支持原生 test runner。',
      hadToolCalls: true,
      latestUserText: '顺便问下 Node 20 支持内置测试吗？',
    });
    assert.equal(topicSwitch.decision.shouldContinue, false);

    // New turn explicitly asking to continue ("继续把剩下的做完") -> MUST enforce continuation
    const turn3 = lifecycle.createTurnLifecycle({ sessionId: 'eval-s2', workspaceRoot: tmpData, userDataDir: tmpData });
    const explicitResume = await turn3.beforeTurnComplete({
      text: '看了一下代码。',
      hadToolCalls: true,
      latestUserText: '继续把剩下的步骤做完',
    });
    assert.equal(explicitResume.decision.shouldContinue, true);
    assert.equal(explicitResume.decision.kind, 'unfinished_plan');

    // Stale >90m plan -> MUST NOT hydrate as active Boulder target
    const futureNow = Date.now() + contMod.DEFAULT_PLAN_TTL_MS + 60_000;
    const staleTurn = lifecycle.createTurnLifecycle({
      sessionId: 'eval-s2',
      workspaceRoot: tmpData,
      userDataDir: tmpData,
      now: () => futureNow,
    });
    assert.equal(staleTurn.planTracker.hasPlan, false);
    assert.equal(staleTurn.planTracker.isStale, true);

    return {
      sameTurnEnforced: true,
      topicSwitchFalsePositives: 0,
      explicitResumeEnforced: true,
      stalePlanExpired: true,
    };
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

// Scenario 3: Plain-Text Leaked Tool Call Recovery (OpenAI-API + Claude SDK parity)
await runScenario('S3_text_tool_call_parity', 'Plain-text <tool_call> recovery on OpenAI-API and Claude SDK', async () => {
  const leakedXml = '<tool_call>{"name":"edit_file","arguments":{"file_path":"a.js"}}</tool_call>';
  const leakedJson = '{"tool":"bash","command":"npm test"}';
  const normalReply = '已完成修改，全部测试通过。';

  // OpenAI-API ContinuationEngine
  const engine = new contMod.ContinuationEngine({ language: 'zh' });
  const dec = engine.decideBeforeTurnComplete({ text: leakedXml, hadToolCalls: false });
  assert.equal(dec.shouldContinue, true);
  assert.equal(dec.kind, 'text_tool_call');

  // Claude SDK premature-stop-recovery hook
  assert.equal(prematureStop.isPrematureIntentOnlyStop(leakedXml, { hadToolCalls: false }), true);
  assert.equal(prematureStop.isPrematureIntentOnlyStop(leakedJson, { hadToolCalls: true }), true);
  assert.equal(prematureStop.isPrematureIntentOnlyStop(normalReply, { hadToolCalls: true }), false);

  return {
    openaiNudged: true,
    claudeSdkNudged: true,
    normalReplyFalsePositives: 0,
  };
});

// Scenario 4: Real TypeScript Semantic Diagnostics + Anti-Cheat Guardrails across OpenAI-API & Claude SDK
await runScenario('S4_semantic_and_guardrails', 'Real tsc isolation + ECC anti-cheat parity (OpenAI-API & Claude SDK)', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-eval-s4-'));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-eval-s4-data-'));
  try {
    // Link repo's local typescript if present so real tsc runs offline
    const repoTs = path.join(root, 'node_modules', 'typescript');
    let ranRealTsc = false;
    if (fs.existsSync(repoTs)) {
      fs.mkdirSync(path.join(tmpWs, 'node_modules'), { recursive: true });
      fs.symlinkSync(repoTs, path.join(tmpWs, 'node_modules', 'typescript'), 'junction');
      ranRealTsc = true;
    }

    fs.writeFileSync(
      path.join(tmpWs, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'commonjs', strict: true, noEmit: true } }, null, 2),
      'utf8'
    );
    const legacyFile = path.join(tmpWs, 'legacy.ts');
    const editedFile = path.join(tmpWs, 'feature.ts');
    fs.writeFileSync(legacyFile, 'export const brokenLegacy: number = "not-a-number";\n', 'utf8');
    fs.writeFileSync(editedFile, 'export function greet(name: string): string { return unknownVar + name; }\n', 'utf8');

    const turn = lifecycle.createTurnLifecycle({ sessionId: 'eval-s4', workspaceRoot: tmpWs, userDataDir: tmpData });
    turn.afterBatch([{ toolName: 'write_file', isError: false, toolInput: { file_path: editedFile } }]);

    // 4a. Real incremental tsc check catches ONLY editedFile, ignores broken legacyFile
    const gate = await turn.beforeTurnComplete({
      text: '已完成 feature.ts。',
      hadToolCalls: true,
      latestUserText: '帮我实现 feature.ts',
    });
    if (ranRealTsc) {
      assert.equal(gate.semanticResult.checked, true);
      assert.equal(gate.semanticResult.ok, false);
      assert.equal(gate.decision.shouldContinue, true);
      assert.equal(gate.decision.kind, 'semantic_repair');
      assert.match(gate.semanticResult.summary, /feature\.ts.*TS2304/);
      assert.doesNotMatch(gate.semanticResult.summary, /legacy\.ts/);
    }

    // 4b. OpenAI-API anti-cheat blocks tsconfig weakening & --no-verify
    const blkCfgOai = turn.beforeTool({
      toolName: 'edit_file',
      rawArgs: { file_path: path.join(tmpWs, 'tsconfig.json'), new_string: '"strict": false' },
      latestUserText: '修复 feature.ts 编译错误',
    });
    assert.equal(blkCfgOai.blocked, true);
    assert.equal(blkCfgOai.code, 'config_protection');

    // 4c. Claude SDK `permissionHook` enforces the exact same anti-cheat + Plan-mode guardrails
    const fakeAdapter = {
      createPermissionHandler: () => async () => ({ allow: true }),
      sessionManager: {
        getSession: (sid) => ({
          config: { workingDirectory: tmpWs, planModeEnabled: sid === 'claude-plan' },
          messages: [{ role: 'user', content: '修复 feature.ts 类型报错并提交' }],
        }),
      },
    };
    const claudeCodeHook = executionPolicy.permissionHook(fakeAdapter, 'claude-code', { autoAccept: true, permissionMode: 'full_auto' }).hooks[0];
    const claudeDenyCfg = await claudeCodeHook({
      tool_name: 'Edit',
      tool_input: { file_path: path.join(tmpWs, 'tsconfig.json'), new_string: '"strict": false' },
    });
    assert.equal(claudeDenyCfg.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(claudeDenyCfg.hookSpecificOutput.permissionDecisionReason, /质量门禁拦截/);

    const claudeDenyNoVerify = await claudeCodeHook({
      tool_name: 'Bash',
      tool_input: { command: 'git commit --no-verify -m "skip"' },
    });
    assert.equal(claudeDenyNoVerify.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(claudeDenyNoVerify.hookSpecificOutput.permissionDecisionReason, /--no-verify/);

    const claudePlanHook = executionPolicy.permissionHook(fakeAdapter, 'claude-plan', { autoAccept: true, permissionMode: 'full_auto', planModeEnabled: true }).hooks[0];
    const claudePlanDeny = await claudePlanHook({
      tool_name: 'Write',
      tool_input: { file_path: editedFile, content: 'x' },
    });
    assert.equal(claudePlanDeny.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(claudePlanDeny.hookSpecificOutput.permissionDecisionReason, /规划模式/);

    return {
      ranRealTsc,
      legacyErrorsFiltered: true,
      openaiAntiCheatBlocked: true,
      claudeSdkAntiCheatBlocked: true,
      claudeSdkPlanLocked: true,
    };
  } finally {
    try { fs.rmSync(tmpWs, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
    try { fs.rmSync(tmpData, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

// Scenario 5: Long-Turn Compaction Efficiency + Persistent DAG Survival + Overflow Breaker
await runScenario('S5_compaction_and_dag', '15-round output offload + KV-cache compaction + persistent DAG recovery', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-eval-s5-'));
  try {
    const msgs = [{ role: 'user', content: '重构整个模块并跑回归' }];
    let rawChars = 0;
    for (let r = 1; r <= 12; r += 1) {
      const id = `call_${r}`;
      const bigLog = `Round ${r} build output:\n` + 'log line payload data 1234567890\n'.repeat(160);
      rawChars += bigLog.length;
      msgs.push({ role: 'assistant', content: '', tool_calls: [{ id, function: { name: 'bash', arguments: JSON.stringify({ command: `npm run step-${r}` }) } }] });
      msgs.push({ role: 'tool', tool_call_id: id, content: bigLog });
    }
    const compacted = harnessOpt.compressToolResultsSmart(msgs, { freezePrefix: false });
    const afterChars = compacted.messages.filter((m) => m.role === 'tool').reduce((s, m) => s + String(m.content || '').length, 0);
    const reductionPct = Math.round(((rawChars - afterChars) / rawChars) * 100);
    assert.ok(reductionPct >= 50, `expected >=50% stale tool reduction, got ${reductionPct}%`);

    const turn = lifecycle.createTurnLifecycle({ sessionId: 'eval-s5', workspaceRoot: tmpData, userDataDir: tmpData });
    turn.afterBatch([
      {
        toolName: 'update_plan',
        isError: false,
        toolInput: {
          steps: [
            { id: 'a', step: 'Refactor core', status: 'completed' },
            { id: 'b', step: 'Run regression', status: 'in_progress', blockedBy: ['a'] },
          ],
        },
      },
    ]);
    const c1 = turn.onCompact({ isFirstStep: true });
    assert.equal(c1.overflowBreakerTripped, false);
    assert.match(c1.resumeHint, /1\/2 completed/);
    const c2 = turn.onCompact({ isFirstStep: true });
    assert.equal(c2.overflowBreakerTripped, true);

    return {
      rawToolChars: rawChars,
      compactedToolChars: afterChars,
      reductionPct,
      dagSurvivedCompaction: true,
      overflowBreakerTrippedAt: c2.firstStepCompactions,
    };
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

// Scenario 6: Trajectory Instinct Learning (OpenAI-API + Codex bridge) + Lifecycle Plugin Bus
await runScenario('S6_instincts_and_plugins', 'Error->Fix instinct distillation (OpenAI & Codex) + lifecycle plugin extensibility', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-eval-s6-ws-'));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-eval-s6-data-'));
  const disposer = lifecycle.registerPlugin({
    name: 'eval-custom-note',
    beforePrompt: () => '<custom_eval_plugin>plugin_bus_active</custom_eval_plugin>',
  });
  try {
    // 6a. Codex event-stream bridge captures failing pytest -> passing python -m pytest
    codexPolish.observeCodexRuntimeEvent(
      'item/completed',
      { item: { type: 'commandExecution', command: 'pytest tests/', exitCode: 1, stderr: 'ModuleNotFoundError: No module named core' } },
      { sessionId: 'codex-eval-6', workspaceRoot: tmpWs, userDataDir: tmpData }
    );
    const codexRes = codexPolish.observeCodexRuntimeEvent(
      'item/completed',
      { item: { type: 'commandExecution', command: 'python -m pytest tests/', exitCode: 0, stdout: '9 passed' } },
      { sessionId: 'codex-eval-6', workspaceRoot: tmpWs, userDataDir: tmpData }
    );
    assert.equal(codexRes.learned.length, 1);

    // 6b. Fresh OpenAI-API turn recalls Codex-learned instinct AND runs registered lifecycle plugin
    const turn = lifecycle.createTurnLifecycle({ sessionId: 'oai-eval-6', workspaceRoot: tmpWs, userDataDir: tmpData });
    const promptState = turn.beforePrompt({
      modelId: 'deepseek-v4-1-flash',
      providerId: 'deepseek',
      declaredTools: [{ name: 'read_file' }, { name: 'edit_file' }, { name: 'bash' }],
      queryText: '运行 pytest 出现 ModuleNotFoundError',
    });
    assert.match(promptState.text, /<instincts>[\s\S]*python -m pytest tests\/[\s\S]*<\/instincts>/);
    assert.match(promptState.text, /<custom_eval_plugin>plugin_bus_active<\/custom_eval_plugin>/);
    assert.equal(instincts.recordInstinct({ workspaceRoot: tmpWs, trigger: 'token error', lesson: 'Bearer sk-secret1234567890', userDataDir: tmpData }), null);

    return {
      codexInstinctLearned: true,
      crossAdapterRecalledInPrompt: true,
      pluginBusActive: true,
      credentialRejected: true,
    };
  } finally {
    disposer();
    codexPolish.clearCodexSessionObserver('codex-eval-6');
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

const passed = scenarios.filter((s) => s.passed).length;
const failed = scenarios.length - passed;
const report = {
  date: new Date().toISOString(),
  total: scenarios.length,
  passed,
  failed,
  passRatePct: Math.round((passed / scenarios.length) * 100),
  scope: 'Deterministic 6-scenario end-to-end simulation over real ShineAI harness modules (including real local tsc --noEmit when installed, zero external LLM API calls).',
  scenarios,
};

fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
fs.writeFileSync(path.join(root, 'artifacts/harness-eval-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(report, null, 2));
if (failed > 0) process.exit(1);
