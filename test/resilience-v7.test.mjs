import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isPrematureIntentOnlyStop,
  createPrematureStopGuard,
  extractLatestAssistantText,
} from '../src/main/extensions/premature-stop-recovery.cjs';
import { createClaudeTolerantEditHook } from '../src/main/extensions/tolerant-edit.cjs';
import { configureQueryOptions } from '../src/main/extensions/claude-effort.cjs';
import {
  isBenignSearchMiss,
  classifyOperationOutcome,
} from '../src/renderer/assets/dev-tool-summary.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Resilience v7 #1: Premature intent-only stops (Screenshot 3 exact replay) trigger bounded auto-continue without false positives', () => {
  // Exact replay of session-1797776415655 (gemini-4-neon inside Claude Code)
  assert.equal(isPrematureIntentOnlyStop('编辑未生效，重新应用', { hadToolCalls: true }), true);
  assert.equal(isPrematureIntentOnlyStop('下面修改 shaders.js：', { hadToolCalls: true }), true);
  assert.equal(isPrematureIntentOnlyStop('Let me fix ocean.js:', { hadToolCalls: true }), true);
  assert.equal(isPrematureIntentOnlyStop('补上 GERSTNER 定义并重新渲染', { hadToolCalls: true }), true);

  // Never triggers when no tool calls occurred in turn (plain Q&A)
  assert.equal(isPrematureIntentOnlyStop('编辑未生效，重新应用', { hadToolCalls: false }), false);

  // Never triggers on real completions, user questions, refusals, or structured final answers
  assert.equal(isPrematureIntentOnlyStop('已完成全部修改，请刷新浏览器预览。', { hadToolCalls: true }), false);
  assert.equal(isPrematureIntentOnlyStop('需要我继续优化鲸鱼贴图吗？', { hadToolCalls: true }), false);
  assert.equal(isPrematureIntentOnlyStop('请前往 设置 → AI 模型 → 生视频 配置后再试。', { hadToolCalls: true }), false);
  assert.equal(isPrematureIntentOnlyStop('All done, the animation is ready in hwhale/index.html.', { hadToolCalls: true }), false);
  assert.equal(isPrematureIntentOnlyStop('1. 修复了海洋着色器\n2. 补上了水雾粒子\n3. 验证通过', { hadToolCalls: true }), false);

  // Hard cap at maxContinues (2) prevents any infinite loop
  const guard = createPrematureStopGuard(2);
  assert.equal(guard.shouldContinue('编辑未生效，重新应用', { hadToolCalls: true }), true);
  assert.equal(guard.shouldContinue('继续修复 shaders.js', { hadToolCalls: true }), true);
  assert.equal(guard.shouldContinue('再次重新应用', { hadToolCalls: true }), false);

  // extractLatestAssistantText falls back to latest non-thinking assistant message
  assert.equal(
    extractLatestAssistantText('', [
      { role: 'user', content: '继续' },
      { role: 'assistant', isThinking: true, content: 'thinking...' },
      { role: 'assistant', content: '编辑未生效，重新应用' },
    ]),
    '编辑未生效，重新应用'
  );
});

test('Resilience v7 #2: Claude PreToolUse tolerant Edit hook fixes whitespace/indentation mismatches and supplies closest lines on miss', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-v7-edit-'));
  try {
    const file = path.join(dir, 'scene.js');
    fs.writeFileSync(file, [
      'function buildOcean() {',
      '    const shader = "#include <emissivemap_fragment>";',
      '    const scale = 1.25;',
      '    return { shader, scale };',
      '}',
      '',
    ].join('\r\n'), 'utf8');

    const hookObj = createClaudeTolerantEditHook();
    assert.equal(hookObj.matcher, 'Edit');
    const runHook = hookObj.hooks[0];

    // 1. Exact literal match passes straight through with no updatedInput
    const exactRes = await runHook({
      tool_name: 'Edit',
      tool_input: {
        file_path: file,
        old_string: '    const scale = 1.25;',
        new_string: '    const scale = 1.5;',
      },
    });
    assert.equal(exactRes.continue, true);
    assert.equal(exactRes.hookSpecificOutput, undefined);

    // 2. LF + 2-space indent + missing internal space -> transparently normalized to exact CRLF/4-space file slice!
    const fuzzyRes = await runHook({
      tool_name: 'Edit',
      tool_input: {
        file_path: file,
        old_string: '  const shader = "#include<emissivemap_fragment>";\n  const scale = 1.25;',
        new_string: '  const shader = "#include <emissivemap_fragment>";\n  const scale = 2.0;',
      },
    });
    assert.equal(fuzzyRes.continue, true);
    assert.equal(fuzzyRes.hookSpecificOutput?.hookEventName, 'PreToolUse');
    assert.equal(
      fuzzyRes.hookSpecificOutput?.updatedInput?.old_string,
      '    const shader = "#include <emissivemap_fragment>";\r\n    const scale = 1.25;'
    );
    assert.equal(
      fuzzyRes.hookSpecificOutput?.updatedInput?.new_string,
      '    const shader = "#include <emissivemap_fragment>";\r\n    const scale = 2.0;'
    );

    // 3. Truly absent block -> does NOT mutate input, supplies closest actual file lines as additionalContext
    const missRes = await runHook({
      tool_name: 'Edit',
      tool_input: {
        file_path: file,
        old_string: 'function buildOcean() {\n  const totallyDifferent = 999;\n}',
        new_string: 'function buildOcean() {}',
      },
    });
    assert.equal(missRes.continue, true);
    assert.equal(missRes.hookSpecificOutput?.updatedInput, undefined);
    assert.match(missRes.hookSpecificOutput?.additionalContext || '', /Closest actual lines in scene\.js/);
    assert.match(missRes.hookSpecificOutput?.additionalContext || '', /buildOcean/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Resilience v7 #3: Quiet multi-path ls probes (Screenshot 1) and self-healed same-file Edit retries (Screenshot 2) are not marked hard red failures', () => {
  // Screenshot 1 exact replay
  const chromeProbe = {
    toolUse: {
      toolName: 'Bash',
      toolInput: {
        command: 'ls "C:/Program Files/Google/Chrome/Application/chrome.exe" 2>/dev/null; ls "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" 2>/dev/null; ls "/c/Program Files/Microsoft/Edge/Application/msedge.exe" 2>/dev/null',
      },
    },
    result: {
      isError: true,
      toolResult: 'Exit code 2\nC:/Program Files/Google/Chrome/Application/chrome.exe\nC:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    },
  };
  assert.equal(isBenignSearchMiss(chromeProbe), true);
  assert.equal(classifyOperationOutcome(chromeProbe), 'benign_miss');

  // Real ls error (not silenced with 2>/dev/null or permission denied) remains a hard failure
  const realLsErr = {
    toolUse: { toolName: 'Bash', toolInput: { command: 'ls /nonexistent/dir' } },
    result: { isError: true, toolResult: 'ls: cannot access /nonexistent/dir: No such file or directory\nExit code 2' },
  };
  assert.equal(isBenignSearchMiss(realLsErr), false);
  assert.equal(classifyOperationOutcome(realLsErr), 'failed');

  // PowerShell exact replay: Shell.Application + Get-Command + Get-ChildItem ... -ErrorAction SilentlyContinue -> Exit code 1 with full stdout and zero stderr
  const psProbe = {
    toolUse: {
      toolName: 'Bash',
      toolInput: {
        command: `$vid = 'E:\\DeskTop\\sample.mp4'; Write-Output '---TOOLS---'; Get-Command python, node -ErrorAction SilentlyContinue | Select-Object Name, Source; Get-ChildItem -Path 'C:\\Program Files', 'C:\\ProgramData' -Filter 'ffmpeg.exe' -Recurse -Depth 4 -ErrorAction SilentlyContinue | Select-Object -First 3 FullName`,
      },
    },
    result: {
      isError: true,
      toolResult: 'Exit code 1\n大小 : 25.4 MB\n---TOOLS---\nName Source\npython.exe C:\\Python312\\python.exe\nnode.exe D:\\node.exe',
    },
  };
  assert.equal(isBenignSearchMiss(psProbe), true);
  assert.equal(classifyOperationOutcome(psProbe), 'benign_miss');

  // PowerShell real error (without SilentlyContinue or with CategoryInfo / Exception / destructive pipe) MUST stay hard failure
  const psRealErr = {
    toolUse: { toolName: 'Bash', toolInput: { command: `Get-ChildItem 'Z:\\missing'` } },
    result: { isError: true, toolResult: 'Exit code 1\nGet-ChildItem : Cannot find path\nCategoryInfo : ObjectNotFound' },
  };
  assert.equal(isBenignSearchMiss(psRealErr), false);
  assert.equal(classifyOperationOutcome(psRealErr), 'failed');

  const psDestructivePipe = {
    toolUse: { toolName: 'Bash', toolInput: { command: `Get-ChildItem -Filter '*.tmp' -ErrorAction SilentlyContinue | Remove-Item` } },
    result: { isError: true, toolResult: 'Exit code 1' },
  };
  assert.equal(isBenignSearchMiss(psDestructivePipe), false);
  assert.equal(classifyOperationOutcome(psDestructivePipe), 'failed');

  // Verify renderer v7 markers for benign badge & neutral output tone
  const renSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(renSrc.includes('/* shine-resilience-v7-benign-badge */'));
  assert.ok(renSrc.includes('/* shine-resilience-v7-benign-output-tone */'));

  // Screenshot 2 exact replay: Edit scene.js failed with not_found -> Read -> Edit scene.js succeeded with corrected old_string
  const editMiss = {
    toolUse: { toolName: 'Edit', toolInput: { file_path: 'C:\\proj\\scene.js', old_string: 'staleA', new_string: 'nextA' } },
    result: { isError: true, toolResult: '<tool_use_error>String to replace not found in file.\nString: staleA</tool_use_error>' },
  };
  const readFix = {
    toolUse: { toolName: 'Read', toolInput: { file_path: 'C:\\proj\\scene.js' } },
    result: { isError: false, toolResult: 'realA' },
  };
  const editOkSameFile = {
    toolUse: { toolName: 'Edit', toolInput: { file_path: 'c:/proj/scene.js', old_string: 'realA', new_string: 'nextA' } },
    result: { isError: false, toolResult: 'updated' },
  };
  const editOkOtherFile = {
    toolUse: { toolName: 'Edit', toolInput: { file_path: 'c:/proj/other.js', old_string: 'x', new_string: 'y' } },
    result: { isError: false, toolResult: 'updated' },
  };

  assert.equal(classifyOperationOutcome(editMiss, 0, [editMiss, readFix, editOkSameFile]), 'recovered');
  // Editing a DIFFERENT file must NOT mark scene.js failure as recovered
  assert.equal(classifyOperationOutcome(editMiss, 0, [editMiss, editOkOtherFile]), 'failed');

  // Verify configureQueryOptions attaches the tolerant Edit hook after permissionHook (idempotently)
  const fakeAdapter = { sessionEfforts: new Map() };
  const opts = { hooks: { PreToolUse: [{ matcher: '.*', hooks: [] }] } };
  configureQueryOptions(fakeAdapter, 's1', {}, opts);
  configureQueryOptions(fakeAdapter, 's1', {}, opts);
  assert.equal(opts.hooks.PreToolUse.length, 2);
  assert.equal(opts.hooks.PreToolUse[1].matcher, 'Edit');
  assert.equal(opts.hooks.PreToolUse[1].__shineTolerantEditHook, true);

  // Verify v7 markers in src/main/index.js
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  for (const marker of [
    '/* shine-resilience-v7-claude-premature-stop */',
    '/* shine-resilience-v7-openai-premature-guard */',
    '/* shine-resilience-v7-openai-premature-stop */',
  ]) {
    assert.ok(mainSrc.includes(marker), `missing v7 marker: ${marker}`);
  }
});
