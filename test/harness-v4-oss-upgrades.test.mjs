import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { patchHarnessV4Main, patchHarnessV4Renderer } from '../scripts/patch-harness-v4.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const hashline = require('../src/main/extensions/hashline-edit.cjs');
const contMod = require('../src/main/extensions/continuation-engine.cjs');
const { PlanProgressTracker } = require('../src/main/extensions/plan-progress-tracker.cjs');
const semDiag = require('../src/main/extensions/semantic-diagnostics.cjs');
const guardrails = require('../src/main/extensions/quality-guardrails.cjs');
const agentModes = require('../src/main/extensions/agent-modes.cjs');
const promptArch = require('../src/main/extensions/prompt-architecture.cjs');
const instincts = require('../src/main/extensions/trajectory-instincts.cjs');
const tolerantEdit = require('../src/main/extensions/tolerant-edit.cjs');
const prematureStop = require('../src/main/extensions/premature-stop-recovery.cjs');
const executionPolicy = require('../src/main/extensions/execution-policy.cjs');
const codexPolish = require('../src/main/extensions/codex-runtime-polish.cjs');
const lifecycle = require('../src/main/extensions/harness-lifecycle.cjs');

test('Upgrade 1: Hashline editing verifies hashes, preserves CRLF, rejects stale anchors with fresh hints, and builds omitted outlines', () => {
  const sample = 'const a = 1;\r\nconst b = 2;\r\nconst c = 3;\r\nconst d = 4;\r\n';
  const h2 = hashline.computeLineHash('const b = 2;');
  const h3 = hashline.computeLineHash('const c = 3;');
  assert.equal(h2.length, 2);
  assert.doesNotMatch(h2, /[01oil]/i);

  // Valid multi-line range replacement preserving CRLF & trailing newline
  const edited = hashline.applyHashlineEdit(sample, {
    start_anchor: `2#${h2}`,
    end_anchor: `3#${h3}`,
    new_string: 'const b = 20;\nconst c = 30;',
  });
  assert.equal(edited.nextContent, 'const a = 1;\r\nconst b = 20;\r\nconst c = 30;\r\nconst d = 4;\r\n');
  assert.equal(edited.changedStart, 2);
  assert.equal(edited.changedEnd, 3);
  assert.match(edited.snippet, /2#[23456789a-z]{2} \| const b = 20;/);

  // Stale hash rejected cleanly with fresh line anchors & shifted-line hint
  const shifted = 'const intro = 0;\nconst a = 1;\nconst b = 2;\nconst c = 3;\n';
  assert.throws(
    () => hashline.applyHashlineEdit(shifted, { start_anchor: `2#${h2}`, new_string: 'x' }),
    (err) => {
      assert.match(err.message, /Hashline anchor mismatch/);
      assert.match(err.message, /moved to line 3/);
      assert.match(err.message, /3#[23456789a-z]{2} \| const b = 2;/);
      return true;
    }
  );

  // Truncated outline extraction for JS & Markdown
  const jsLines = [
    'const top = 1;',
    'const top2 = 2;',
    'export async function renderFrame(ctx) {',
    '  return ctx;',
    '}',
    'class OceanRenderer {',
    '}',
  ];
  const outlineJs = hashline.extractOmittedOutline(jsLines, 2, 'src/ocean.js');
  assert.match(outlineJs, /Omitted outline/);
  assert.match(outlineJs, /3#[23456789a-z]{2}: export async function renderFrame/);
  assert.match(outlineJs, /6#[23456789a-z]{2}: class OceanRenderer/);
  assert.equal(hashline.extractOmittedOutline(jsLines, jsLines.length, 'src/ocean.js'), '');

  const mdLines = ['# Title', 'intro', '```', '## not a heading', '```', '## Real Section'];
  const outlineMd = hashline.extractOmittedOutline(mdLines, 1, 'README.md');
  assert.doesNotMatch(outlineMd, /not a heading/);
  assert.match(outlineMd, /6#[23456789a-z]{2}: ## Real Section/);

  const enhancedDef = hashline.enhanceEditFileToolDef({
    name: 'edit_file',
    parameters: { type: 'object', properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['file_path', 'old_string', 'new_string'] },
  });
  assert.ok(enhancedDef.parameters.properties.start_anchor);
  assert.ok(enhancedDef.parameters.properties.end_anchor);
  assert.deepEqual(enhancedDef.parameters.required, ['file_path', 'new_string']);
});

test('Upgrade 2: ContinuationEngine prioritizes semantic repair, text tool calls, intent stops, and unfinished plans; PlanProgressTracker persists DAG on disk', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-v4-plan-'));
  try {
    const tracker = new PlanProgressTracker({ sessionId: 'sess-dag-1', workspaceRoot: tmpDir, userDataDir: tmpDir });
    tracker.observeBatch([
      {
        toolName: 'update_plan',
        isError: false,
        toolInput: {
          explanation: 'Build feature',
          steps: [
            { id: 's1', step: 'Inspect code', status: 'completed' },
            { id: 's2', step: 'Implement parser', status: 'in_progress', blockedBy: ['s1'] },
            { id: 's3', step: 'Add unit tests', status: 'pending', blockedBy: ['s2'] },
          ],
        },
      },
    ]);

    // Simulate compaction / restart: fresh tracker hydrates active unfinished plan from disk
    const resumed = new PlanProgressTracker({ sessionId: 'sess-dag-1', workspaceRoot: tmpDir, userDataDir: tmpDir });
    assert.equal(resumed.hasPlan, true);
    assert.equal(resumed.total, 3);
    assert.equal(resumed.completed, 1);
    const resumeHint = resumed.getCompactionResumeHint();
    assert.match(resumeHint, /1\/3 completed/);
    assert.match(resumeHint, /blockedBy: s2/);
    assert.doesNotMatch(resumeHint, /blockedBy: s1/); // s1 is already completed

    const engine = new contMod.ContinuationEngine({ language: 'zh' });

    // 1. Semantic diagnostics failure takes top priority
    const d1 = engine.decideBeforeTurnComplete({
      text: '已完成修改。',
      hadToolCalls: true,
      planState: resumed.getState(),
      semanticDiagnostics: '- [tsc] src/app.ts:10:2 TS2304: Cannot find name foo',
    });
    assert.equal(d1.shouldContinue, true);
    assert.equal(d1.kind, 'semantic_repair');
    assert.match(d1.prompt, /TS2304/);

    // 2. Text-printed tool call triggers Crush-style nudge
    assert.equal(contMod.looksLikeTextToolCall('<tool_call>{"name":"edit_file"}</tool_call>'), true);
    assert.equal(contMod.looksLikeTextToolCall('{"tool":"bash","command":"npm test"}'), true);
    const d2 = engine.decideBeforeTurnComplete({
      text: 'edit_file({"file_path":"a.js"})',
      hadToolCalls: false,
      planState: resumed.getState(),
    });
    assert.equal(d2.shouldContinue, true);
    assert.equal(d2.kind, 'text_tool_call');

    // 3. Unfinished plan forces Boulder continuation (in active turn, unless asking user or in plan mode)
    const d3 = engine.decideBeforeTurnComplete({
      text: '先做到这里，后面还有两步。',
      hadToolCalls: true,
      planState: tracker.getState(),
    });
    assert.equal(d3.shouldContinue, true);
    assert.equal(d3.kind, 'unfinished_plan');
    assert.match(d3.prompt, /1\/3/);

    // Explicit user question must NOT be forced to continue
    const dQ = engine.decideBeforeTurnComplete({
      text: '你需要我保留旧接口吗？',
      hadToolCalls: true,
      planState: resumed.getState(),
    });
    assert.equal(dQ.shouldContinue, false);

    // Plan mode must NOT force execution continuation
    const dPlan = engine.decideBeforeTurnComplete({
      text: '方案已整理好。',
      hadToolCalls: true,
      planState: resumed.getState(),
      agentMode: 'plan',
    });
    assert.equal(dPlan.shouldContinue, false);

    // Compaction overflow breaker trips at 2 consecutive first-step compactions and resets on tool round
    assert.equal(engine.noteCompaction({ isFirstStep: true }).overflowBreakerTripped, false);
    assert.equal(engine.noteCompaction({ isFirstStep: true }).overflowBreakerTripped, true);
    engine.noteToolRound();
    assert.equal(engine.noteCompaction({ isFirstStep: false }).overflowBreakerTripped, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Upgrade 3: TurnEditAccumulator + tsc diagnostic scoping + ECC anti-cheat quality guardrails', () => {
  const ws = path.join(os.tmpdir(), 'shineai-sem-ws');
  const acc = new semDiag.TurnEditAccumulator(ws);
  acc.observeBatch([
    { toolName: 'edit_file', isError: false, toolInput: { file_path: path.join(ws, 'src/a.ts') } },
    { toolName: 'write_file', isError: true, toolInput: { file_path: path.join(ws, 'src/failed.ts') } },
    {
      toolName: 'apply_patch',
      isError: false,
      toolInput: { patch: '*** Begin Patch\n*** Update File: src/b.ts\n@@\n-1\n+2\n*** End Patch' },
    },
    { toolName: 'write_file', isError: false, toolInput: { file_path: path.join(ws, 'node_modules/pkg/x.ts') } },
  ]);
  const dirty = acc.getDirtyFiles();
  assert.equal(dirty.length, 2);
  assert.ok(dirty.some((p) => p.endsWith(path.join('src', 'a.ts'))));
  assert.ok(dirty.some((p) => p.endsWith(path.join('src', 'b.ts'))));

  // Filter tsc diagnostics strictly to edited files (ignoring untouched legacy files)
  const editedSet = new Set([path.resolve(ws, 'src/a.ts')].map((p) => (process.platform === 'win32' ? p.toLowerCase() : p)));
  const fakeTsc = [
    'src/legacy.ts(5,1): error TS2322: Legacy broken code',
    'src/a.ts(12,7): error TS2304: Cannot find name \'missingVar\'.',
  ].join('\n');
  const parsed = semDiag.parseTscDiagnosticsForFiles(fakeTsc, ws, editedSet);
  assert.equal(parsed.length, 1);
  assert.match(parsed[0], /^src\/a\.ts:12:7 TS2304:/);

  // Guardrails: Plan mode blocks file edits & mutating shell, allows read-only shell & plan markdown
  assert.equal(guardrails.inspectToolCallGuardrails({ toolName: 'edit_file', rawArgs: { file_path: 'src/app.js', new_string: 'x' }, agentMode: 'plan' }).blocked, true);
  assert.equal(guardrails.inspectToolCallGuardrails({ toolName: 'write_file', rawArgs: { file_path: 'docs/implementation_plan.md', content: '# Plan' }, agentMode: 'plan' }).blocked, false);
  assert.equal(guardrails.inspectToolCallGuardrails({ toolName: 'bash', rawArgs: { command: 'git status' }, agentMode: 'plan' }).blocked, false);
  assert.equal(guardrails.inspectToolCallGuardrails({ toolName: 'bash', rawArgs: { command: 'rm -rf dist' }, agentMode: 'plan' }).blocked, true);

  // Guardrails: Anti-cheat blocks silent tsconfig/eslint weakening unless user requested config edits
  assert.equal(
    guardrails.inspectToolCallGuardrails({
      toolName: 'edit_file',
      rawArgs: { file_path: '/repo/tsconfig.json', new_string: '"strict": false' },
      latestUserText: '帮我修复 src/app.ts 的编译报错',
    }).code,
    'config_protection'
  );
  assert.equal(
    guardrails.inspectToolCallGuardrails({
      toolName: 'edit_file',
      rawArgs: { file_path: '/repo/tsconfig.json', new_string: '"strict": false' },
      latestUserText: '帮我修改 tsconfig 放宽 strict 规则',
    }).blocked,
    false
  );

  // Guardrails: Blocks --no-verify & git reset --hard unless explicitly authorized
  assert.equal(
    guardrails.inspectToolCallGuardrails({
      toolName: 'bash',
      rawArgs: { command: 'git commit --no-verify -m "wip"' },
      latestUserText: '提交代码',
    }).code,
    'block_no_verify'
  );
  assert.equal(
    guardrails.inspectToolCallGuardrails({
      toolName: 'bash',
      rawArgs: { command: 'git reset --hard HEAD~1' },
      latestUserText: '帮我看下 git 日志',
    }).code,
    'block_destructive_op'
  );
});

test('Upgrade 4 & 5: Model-aware XML prompt architecture, tool-scoped guidelines, safe AGENTS.md loader, and Plan/Debug/Code modes', () => {
  assert.equal(promptArch.detectModelFamily('deepseek-v4-1-flash'), 'deepseek');
  assert.equal(promptArch.detectModelFamily('glm-5-4'), 'glm');
  assert.equal(promptArch.detectModelFamily('qwen4-coder'), 'qwen');
  assert.equal(promptArch.detectModelFamily('gemini-2.5-pro'), 'gemini');
  assert.equal(promptArch.detectModelFamily('claude-sonnet-4-5'), 'claude');
  assert.equal(promptArch.detectModelFamily('gpt-6.3-astra', 'codex'), 'codex-gpt');

  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-v4-ws-'));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-v4-data-'));
  try {
    fs.writeFileSync(path.join(tmpWs, 'AGENTS.md'), '# Project Rules\n- Always run npm test\n', 'utf8');

    // Mode persistence & protocol-level tool pruning (including Draft -> new session inheritance)
    assert.equal(agentModes.getSessionAgentMode('__draft__', { userDataDir: tmpData }), 'code');
    agentModes.setSessionAgentMode('__draft__', 'debug', { userDataDir: tmpData });
    assert.equal(agentModes.getSessionAgentMode('__draft__', { userDataDir: tmpData }), 'debug');
    assert.equal(agentModes.adoptDraftModeForSession('s-from-draft', { userDataDir: tmpData }), 'debug');
    assert.equal(agentModes.getSessionAgentMode('s-from-draft', { userDataDir: tmpData }), 'debug');
    assert.equal(agentModes.getSessionAgentMode('__draft__', { userDataDir: tmpData }), 'code');

    assert.equal(agentModes.getSessionAgentMode('s-mode', { userDataDir: tmpData }), 'code');
    agentModes.setSessionAgentMode('s-mode', 'plan', { userDataDir: tmpData });
    assert.equal(agentModes.getSessionAgentMode('s-mode', { userDataDir: tmpData }), 'plan');

    const allTools = [
      { name: 'read_file' },
      { name: 'write_file' },
      { name: 'edit_file' },
      { name: 'apply_patch' },
      { name: 'repo_map' },
      { name: 'update_plan' },
    ];
    const planTools = agentModes.filterToolDefinitionsForMode(allTools, 'plan');
    assert.deepEqual(planTools.map((t) => t.name), ['read_file', 'repo_map', 'update_plan']);

    // Adaptive prompt augmentation includes <model>, <mode>, <engineering_judgment>, <tool_guidelines>, <project_context>
    const aug = promptArch.buildAdaptiveHarnessAugmentation({
      modelId: 'qwen4-coder',
      providerId: 'dashscope',
      language: 'zh',
      agentMode: 'plan',
      sessionId: 's-mode',
      workspaceRoot: tmpWs,
      declaredTools: planTools,
      userDataDir: tmpData,
    });
    assert.match(aug.text, /<model>[\s\S]*qwen4-coder[\s\S]*<\/model>/);
    assert.match(aug.text, /<mode>[\s\S]*规划模式[\s\S]*<\/mode>/);
    assert.match(aug.text, /<engineering_judgment>[\s\S]*可逆性与影响半径[\s\S]*<\/engineering_judgment>/);
    assert.match(aug.text, /<tool_guidelines>[\s\S]*repo_map[\s\S]*<\/tool_guidelines>/);
    // Because edit_file was pruned in plan mode, Hashline edit guideline must NOT be attached
    assert.doesNotMatch(aug.sections.tool_guidelines || '', /start_anchor/);
    assert.match(aug.text, /<project_context>[\s\S]*Always run npm test[\s\S]*<\/project_context>/);

    // Section-level diff returns null when unchanged, minimal patch when mode switches
    const augSame = promptArch.buildAdaptiveHarnessAugmentation({
      modelId: 'qwen4-coder',
      providerId: 'dashscope',
      language: 'zh',
      agentMode: 'plan',
      sessionId: 's-mode',
      workspaceRoot: tmpWs,
      declaredTools: planTools,
      userDataDir: tmpData,
    });
    assert.equal(promptArch.diffPromptSections(aug.sections, augSame.sections), null);
    const augCode = promptArch.buildAdaptiveHarnessAugmentation({
      modelId: 'qwen4-coder',
      providerId: 'dashscope',
      language: 'zh',
      agentMode: 'code',
      sessionId: 's-mode',
      workspaceRoot: tmpWs,
      declaredTools: allTools,
      userDataDir: tmpData,
    });
    const diff = promptArch.diffPromptSections(aug.sections, augCode.sections);
    assert.ok(diff);
    assert.equal(diff.model, undefined); // untouched section stays cache-warm
    // Native ShineAI `planModeEnabled` flag automatically activates Plan mode without extra UI switches
    assert.equal(agentModes.getSessionAgentMode('s-native-plan', { userDataDir: tmpData, planModeEnabled: true }), 'plan');
    const prevMgr = globalThis.__shineaiSessionManager;
    try {
      globalThis.__shineaiSessionManager = { sessions: new Map([['s-live-plan', { config: { planModeEnabled: true } }]]) };
      assert.equal(agentModes.getSessionAgentMode('s-live-plan', { userDataDir: tmpData }), 'plan');
    } finally {
      if (prevMgr === undefined) delete globalThis.__shineaiSessionManager;
      else globalThis.__shineaiSessionManager = prevMgr;
    }

    assert.equal(diff.mode, null);       // mode section removed in plain code mode
    assert.match(diff.tool_guidelines, /start_anchor/);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Upgrade 6: TrajectoryObserver distills Error->Fix->Success instincts into transparent Markdown with corroboration and credential scrubbing', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-v4-inst-ws-'));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-v4-inst-data-'));
  try {
    const obs = new instincts.TrajectoryObserver({ workspaceRoot: tmpWs, userDataDir: tmpData });

    // Round 1: failing bash command
    obs.observeBatch([
      {
        toolName: 'bash',
        isError: true,
        toolInput: { command: 'pytest tests/' },
        toolResult: 'Exit code 1\nModuleNotFoundError: No module named app',
      },
    ]);
    // Round 2: command adjusted and succeeds
    const learned = obs.observeBatch([
      {
        toolName: 'bash',
        isError: false,
        toolInput: { command: 'python -m pytest tests/' },
        toolResult: '12 passed in 0.4s',
      },
    ]);
    assert.equal(learned.length, 1);
    assert.match(learned[0].trigger, /ModuleNotFoundError/);
    assert.match(learned[0].lesson, /python -m pytest tests\//);
    assert.equal(learned[0].confidence, 0.5);

    // Corroboration increases confidence and evidence count
    const again = instincts.recordInstinct({
      workspaceRoot: tmpWs,
      trigger: learned[0].trigger,
      lesson: learned[0].lesson,
      userDataDir: tmpData,
    });
    assert.equal(again.evidenceCount, 2);
    assert.equal(again.confidence, 0.65);

    // Credential rejection
    const rejected = instincts.recordInstinct({
      workspaceRoot: tmpWs,
      trigger: 'auth failed',
      lesson: 'use api_key=sk-1234567890abcdef123456',
      userDataDir: tmpData,
    });
    assert.equal(rejected, null);

    // Transparent Markdown file exists & prompt recall returns compact verified section
    const mdPath = instincts.getWorkspaceInstinctsPath(tmpWs, tmpData);
    assert.ok(fs.existsSync(mdPath));
    const mdRaw = fs.readFileSync(mdPath, 'utf8');
    assert.match(mdRaw, /# ShineAI Learned Instincts/);
    const recalled = instincts.buildInstinctsPromptSection({ workspaceRoot: tmpWs, queryText: 'pytest ModuleNotFoundError', userDataDir: tmpData });
    assert.match(recalled, /\[65%\]/);
    assert.match(recalled, /python -m pytest tests\//);

    // Delete & clear
    assert.equal(instincts.deleteInstinct({ workspaceRoot: tmpWs, id: learned[0].id, userDataDir: tmpData }).ok, true);
    assert.equal(instincts.loadInstincts({ workspaceRoot: tmpWs, userDataDir: tmpData }).length, 0);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Harness v4 patches are applied cleanly, idempotent, and keep renderer chrome minimal', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  const renSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-design-polish.css'), 'utf8');

  for (const m of [
    '/* shine-v4-hashline-read */',
    '/* shine-v4-read-outline */',
    '/* shine-v4-hashline-edit */',
    '/* shine-v4-hashline-c2e */',
    '/* shine-v4-hashline-defs */',
    '/* shine-v4-loop-init */',
    '/* shine-v4-loop-compact */',
    '/* shine-v4-loop-prompt-tools */',
    '/* shine-v4-guardrails */',
    '/* shine-v4-post-batch */',
    '/* shine-v4-turn-gate */',
    '/* shine-v4-session-prompt */',
  ]) {
    assert.ok(mainSrc.includes(m), `missing main marker: ${m}`);
  }

  // No extra mode or instincts UI buttons cluttering the composer or top bar
  assert.equal(renSrc.includes('dev-harness-controls.mjs'), false);
  assert.equal(renSrc.includes('shine-v4-mode-mount'), false);
  assert.equal(renSrc.includes('shine-v4-instincts-topbar'), false);
  // Duplicate ViewTabBar Split/Preview/Browser deduplication rule remains active
  assert.match(cssSrc, /shine-ag2-canvas-tabs.*shine-split-toggle-btn/s);

  assert.equal(patchHarnessV4Main(mainSrc).changed, false);
  assert.equal(patchHarnessV4Renderer(renSrc).changed, false);
});

test('Risk 1-3 Remediation: Hashline prefix fallback, plan TTL & topic-switch guard, Claude/Codex parity, and extensible lifecycle bus', async () => {
  // 1a. Tolerant edit strips accidentally copied Hashline prefixes without harming pipe tables
  const src = 'const a = 1;\nconst b = 2;\nconst c = 3;\n';
  const h2 = hashline.computeLineHash('const b = 2;');
  const match = tolerantEdit.findUniqueReplacementMatch(src, `2#${h2} | const b = 2;`, `2#${h2} | const b = 22;`);
  assert.equal(match.ok, true);
  assert.equal(match.stage, 'hashline_prefix_strip');
  assert.equal(match.replacement, 'const b = 22;');
  assert.equal(tolerantEdit.stripReadFileLinePrefixes('| A | B |\n|---|---|\n| 1 | 2 |'), null);

  // 1b. Topic-switch & TTL guard prevents old plans from hijacking unrelated questions
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-risk-fix-'));
  try {
    const t1 = new PlanProgressTracker({ sessionId: 's-ttl', workspaceRoot: tmpData, userDataDir: tmpData });
    t1.observeBatch([{ toolName: 'update_plan', isError: false, toolInput: { steps: [{ step: 'A', status: 'completed' }, { step: 'B', status: 'pending' }] } }]);
    assert.equal(t1.getState().updatedInCurrentTurn, true);

    const t2 = new PlanProgressTracker({ sessionId: 's-ttl', workspaceRoot: tmpData, userDataDir: tmpData });
    assert.equal(t2.getState().updatedInCurrentTurn, false);
    const eng = new contMod.ContinuationEngine({ language: 'zh' });
    // Unrelated new prompt -> MUST NOT force Boulder continuation
    assert.equal(eng.decideBeforeTurnComplete({ text: '回答完毕。', hadToolCalls: true, planState: t2.getState(), latestUserText: '请问今天星期几？' }).shouldContinue, false);
    // Explicit continuation prompt -> MUST enforce Boulder continuation
    assert.equal(eng.decideBeforeTurnComplete({ text: '继续查看中。', hadToolCalls: true, planState: t2.getState(), latestUserText: '继续完成剩余步骤' }).kind, 'unfinished_plan');

    // Stale (>90m) plan does NOT hydrate as active
    const tStale = new PlanProgressTracker({
      sessionId: 's-ttl',
      workspaceRoot: tmpData,
      userDataDir: tmpData,
      now: () => Date.now() + contMod.DEFAULT_PLAN_TTL_MS + 5000,
    });
    assert.equal(tStale.hasPlan, false);
    assert.equal(tStale.isStale, true);

    // 2a. Claude SDK premature-stop-recovery catches plain-text tool calls
    assert.equal(prematureStop.isPrematureIntentOnlyStop('<tool_call>{"name":"Bash"}</tool_call>', { hadToolCalls: false }), true);

    // 2b. Claude SDK permissionHook enforces ECC anti-cheat config protection & --no-verify
    const fakeAdapter = {
      createPermissionHandler: () => async () => ({ allow: true }),
      sessionManager: { getSession: () => ({ config: { workingDirectory: tmpData, planModeEnabled: false }, messages: [{ role: 'user', content: '修复报错' }] }) },
    };
    const hook = executionPolicy.permissionHook(fakeAdapter, 's-claude', { autoAccept: true, permissionMode: 'full_auto' }).hooks[0];
    const denyCfg = await hook({ tool_name: 'Edit', tool_input: { file_path: path.join(tmpData, 'tsconfig.json'), new_string: '"strict": false' } });
    assert.equal(denyCfg.hookSpecificOutput.permissionDecision, 'deny');
    const denyNoVerify = await hook({ tool_name: 'Bash', tool_input: { command: 'git commit --no-verify -m "x"' } });
    assert.equal(denyNoVerify.hookSpecificOutput.permissionDecision, 'deny');

    // 2c. Codex runtime observer feeds TrajectoryObserver & TurnEditAccumulator
    codexPolish.observeCodexRuntimeEvent('item/completed', { item: { type: 'fileChange', changes: [{ path: path.join(tmpData, 'x.ts') }] } }, { sessionId: 's-codex', workspaceRoot: tmpData, userDataDir: tmpData });
    assert.equal(codexPolish.getCodexSessionSemanticState('s-codex').dirtyFiles.length, 1);
    codexPolish.clearCodexSessionObserver('s-codex');

    // 3. Extensible HarnessLifecycle plugin bus
    const unregister = lifecycle.registerPlugin({
      name: 'unit-test-plugin',
      beforeTool: ({ toolName }) => (toolName === 'forbidden_custom' ? { blocked: true, code: 'plugin_block', message: 'blocked by plugin' } : { blocked: false }),
    });
    try {
      assert.ok(lifecycle.listPlugins().includes('unit-test-plugin'));
      const bus = lifecycle.createTurnLifecycle({ sessionId: 's-bus', workspaceRoot: tmpData, userDataDir: tmpData });
      assert.equal(bus.beforeTool({ toolName: 'forbidden_custom' }).code, 'plugin_block');
    } finally {
      unregister();
    }
  } finally {
    try { fs.rmSync(tmpData, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});
