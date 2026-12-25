import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { patchSystemPromptHygieneMain } from '../scripts/patch-system-prompt-hygiene.mjs';
import { patchCodexRuntimePolishMain } from '../scripts/patch-codex-runtime-polish.mjs';
import { patchStreamSmoothRenderer } from '../scripts/patch-stream-smooth.mjs';
import {
  scheduleSmoothDeltaFlush,
  clearSmoothDeltaFlush,
  splitMarkdownBlocks,
} from '../src/renderer/assets/dev-stream-smooth.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const hygiene = require('../src/main/extensions/system-prompt-hygiene.cjs');
const { MemoryContextBuilder } = require('../src/main/upstream108/memory.cjs');
const relayVideoSettings = require('../src/main/chunks/relayVideoSettings-DKFXhQI8.js');
const codexPolish = require('../src/main/extensions/codex-runtime-polish.cjs');
const memFilter = require('../src/main/extensions/memory-eval-filter.cjs');

test('Track A: secondary system prompt slimming cuts Codex base_instructions by >45% while keeping all contracts', () => {
  const memBuilder = new MemoryContextBuilder({ query: () => [] });
  const emptyMem = memBuilder.buildMemoryContextWithDetails('测试', '你好', 'D:/repo');
  assert.match(emptyMem.context, /<memory-tools>/);
  assert.match(emptyMem.context, /outcome\/action\/pending\/persisted/);
  assert.ok(emptyMem.context.length < 300, `empty <memory-tools> should be compact (got ${emptyMem.context.length})`);

  const assembledCodexBase = [
    emptyMem.context,
    hygiene.buildCompactNonClaudeCommentaryPrompt('zh'),
    hygiene.buildCompactIdentityPrompt({ toolPrefix: 'mcp__shineai-agent__', allowShortFallback: true, language: 'zh', isChild: false }),
    hygiene.buildCompactShellRules('zh'),
    hygiene.buildCompactFileOpsRules({ toolPrefix: 'mcp__shineai-agent__', hasNativeFileTools: false, language: 'zh' }),
    hygiene.buildCompactMcpFirstPrompt([
      { id: 'shineai-claw', name: '内置浏览器', description: '内置浏览器自动化与网页检索能力' },
      { id: 'relay-image', name: '对话生图', description: '调用设置中配置的绘图模型生图' },
    ], 'mcp__shineai-agent__', 'zh', false),
    relayVideoSettings.buildVideoGenerationSetupReminder({}),
    hygiene.buildCompactSkillCatalogPrompt('mcp__shineai-agent__', 'zh'),
    hygiene.buildCompactDiagramRulesPrompt('zh'),
    hygiene.buildCompactChineseReplyPrompt(),
  ].filter(Boolean).join('\n\n');

  // Previously 5,638 chars in live Codex rollout; secondary slimming cuts >45% (down to ~3,086 chars).
  assert.ok(
    assembledCodexBase.length < 3300,
    `assembled Codex base_instructions should stay under 3300 chars (got ${assembledCodexBase.length})`
  );
  assert.match(assembledCodexBase, /默认中文回复/);
  assert.match(assembledCodexBase, /执行进度和最终交付默认都用简明中文/);
  assert.match(assembledCodexBase, /用户限制优先/);
  assert.match(assembledCodexBase, /30KB\+/);

  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  for (const marker of [
    '/* shine-prompt-hygiene-hi */',
    '/* shine-prompt-hygiene-zr */',
    '/* shine-prompt-hygiene-comm-v2 */',
  ]) {
    assert.ok(mainSrc.includes(marker), `missing Track A marker: ${marker}`);
  }
  assert.equal(patchSystemPromptHygieneMain(mainSrc).changed, false);
});

test('Track B1: version-aware Codex [agents].enabled = false upgrade keeps old Codex safe and eliminates 0.150+ deprecation warnings', () => {
  assert.deepEqual(codexPolish.parseCodexVersion('codex-cli 0.172.0'), { major: 0, minor: 172, patch: 0, raw: '0.172.0' });
  assert.equal(codexPolish.supportsAgentsEnabledConfig('0.128.0'), false);
  assert.equal(codexPolish.supportsAgentsEnabledConfig('0.149.9'), false);
  assert.equal(codexPolish.supportsAgentsEnabledConfig('0.150.0'), true);
  assert.equal(codexPolish.supportsAgentsEnabledConfig('0.151.0'), true);
  assert.equal(codexPolish.supportsAgentsEnabledConfig('0.172.0'), true);

  const legacyToml = [
    'model = "gpt-6.3-astra"',
    '',
    '# ShineAI 单轨子智能体隔离：禁用 Codex 原生 multi_agent',
    '[features]',
    'multi_agent = false',
    '',
  ].join('\n');

  // Old Codex (< 0.150.0) or unknown version: keep [features].multi_agent = false untouched
  assert.equal(codexPolish.upgradeCodexSingleTrackConfig(legacyToml, { codexVersion: '0.128.0' }), legacyToml);
  assert.equal(codexPolish.upgradeCodexSingleTrackConfig(legacyToml, { codexVersion: null }), legacyToml);

  // Modern Codex (>= 0.150.0): cleanly switch to [agents].enabled = false and drop empty [features]
  const upgraded = codexPolish.upgradeCodexSingleTrackConfig(legacyToml, { codexVersion: '0.172.0' });
  assert.doesNotMatch(upgraded, /multi_agent\s*=\s*false/);
  assert.doesNotMatch(upgraded, /\[features\]/);
  assert.match(upgraded, /\[agents\]\nenabled = false/);
  // Idempotent on second call
  assert.equal(codexPolish.upgradeCodexSingleTrackConfig(upgraded, { codexVersion: '0.172.0' }), upgraded);

  // When [features] carries other flags, preserve them while moving single-track to [agents]
  const mixedFeatures = 'model = "x"\n\n[features]\nfast_mode = true\nmulti_agent = false\n';
  const upgradedMixed = codexPolish.upgradeCodexSingleTrackConfig(mixedFeatures, { codexVersion: '0.151.0' });
  assert.match(upgradedMixed, /\[features\]\nfast_mode = true/);
  assert.doesNotMatch(upgradedMixed, /multi_agent\s*=\s*false/);
  assert.match(upgradedMixed, /\[agents\]\nenabled = false/);
});

test('Track B2: hasGatewayServerInCodexToml skips duplicate eager relay-image/video MCP when gateway serves them lazily', () => {
  const inlineToml = [
    '[mcp_servers.shineai-agent]',
    'command = "ShineAI.exe"',
    '[mcp_servers.shineai-agent.env]',
    `CLAUDEOPS_GATEWAY_SERVERS = '''{"relay-image":{"transport":"stdio"},"shineai-claw":{"transport":"stdio"}}'''`,
  ].join('\n');

  assert.equal(codexPolish.hasGatewayServerInCodexToml(inlineToml, 'relay-image'), true);
  assert.equal(codexPolish.hasGatewayServerInCodexToml(inlineToml, 'relay-video'), false);

  // Without shineai-agent section, never skips direct injection
  assert.equal(codexPolish.hasGatewayServerInCodexToml('model = "gpt-5"\n', 'relay-image'), false);

  // Supports external CLAUDEOPS_GATEWAY_SERVERS_FILE JSON
  const fileToml = [
    '[mcp_servers.shineai-agent]',
    '[mcp_servers.shineai-agent.env]',
    `CLAUDEOPS_GATEWAY_SERVERS = '''{}'''`,
    `CLAUDEOPS_GATEWAY_SERVERS_FILE = '''D:\\tmp\\gw-servers.json'''`,
  ].join('\n');
  assert.equal(
    codexPolish.hasGatewayServerInCodexToml(fileToml, 'relay-video', {
      readFileSync: () => JSON.stringify([{ id: 'relay-video' }]),
    }),
    true
  );
});

test('Track B3: benign Codex 0.151-0.172 notifications are silenced while real warnings remain visible', () => {
  for (const method of [
    'remoteControl/status/changed',
    'thread/readState/changed',
    'thread/goal/cleared',
    'thread/settings/updated',
    'turn/moderationMetadata',
  ]) {
    assert.equal(codexPolish.isBenignCodexNotification(method, {}), true);
  }
  assert.equal(
    codexPolish.isBenignCodexNotification('warning', {
      message: 'Model metadata for `gpt-6.3-astra` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.',
    }),
    true
  );
  // Real actionable warnings must NOT be silenced
  assert.equal(
    codexPolish.isBenignCodexNotification('warning', {
      message: 'Combined user instructions use 32770 bytes, above the 32768-byte project_doc_max_bytes setting.',
    }),
    false
  );
  assert.equal(codexPolish.isBenignCodexNotification('turn/completed', {}), false);
});

test('Track B4: async CODEX_HOME cleanup retries Windows EPERM locks, preserves generated_images, and sweeps orphans non-blockingly', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-codex-clean-test-'));
  try {
    // 1. Non-tmpdir codex-images/session-* preserves generated_images while removing goals_1.sqlite after transient EPERM
    const sessionDir = path.join(base, 'codex-images', 'session-123');
    const imgDir = path.join(sessionDir, 'generated_images');
    fs.mkdirSync(imgDir, { recursive: true });
    fs.writeFileSync(path.join(imgDir, 'keep.png'), 'png-bytes');
    fs.writeFileSync(path.join(sessionDir, 'goals_1.sqlite'), 'sqlite-bytes');
    fs.writeFileSync(path.join(sessionDir, 'config.toml'), 'model = "x"');

    let lockFailures = 0;
    const flakyFsPromises = {
      readdir: (...a) => fs.promises.readdir(...a),
      rm: async (target, opts) => {
        if (target.endsWith('goals_1.sqlite') && lockFailures < 2) {
          lockFailures += 1;
          const err = new Error('EPERM: operation not permitted');
          err.code = 'EPERM';
          throw err;
        }
        return fs.promises.rm(target, opts);
      },
    };

    const res = await codexPolish.scheduleAsyncCodexHomeCleanup(sessionDir, {
      fsPromises: flakyFsPromises,
      retryDelaysMs: [5, 5, 5],
      unrefTimers: false,
      tmpRoot: path.join(base, 'other-tmp'),
    });
    assert.equal(res.removed, true);
    assert.equal(res.attempts, 3);
    assert.equal(fs.existsSync(path.join(sessionDir, 'goals_1.sqlite')), false);
    assert.equal(fs.existsSync(path.join(sessionDir, 'config.toml')), false);
    assert.equal(fs.existsSync(path.join(imgDir, 'keep.png')), true, 'generated_images must be preserved');

    // 2. Async orphan GC sweeps expired temp + ephemeral dirs while protecting active sessions
    const tmpRoot = path.join(base, 'tmp');
    const imagesRoot = path.join(base, 'images');
    const oldTmp = path.join(tmpRoot, 'codex-home-old-1');
    const activeTmp = path.join(tmpRoot, 'codex-home-live-1');
    const oldImg = path.join(imagesRoot, 'session-expired');
    fs.mkdirSync(oldTmp, { recursive: true });
    fs.mkdirSync(activeTmp, { recursive: true });
    fs.mkdirSync(oldImg, { recursive: true });
    const oldTime = new Date(Date.now() - 7200_000);
    fs.utimesSync(oldTmp, oldTime, oldTime);
    fs.utimesSync(activeTmp, oldTime, oldTime);
    fs.utimesSync(oldImg, oldTime, oldTime);

    const gc = await codexPolish.cleanupOrphanCodexHomesAsync({
      tmpRoot,
      imagesRoot,
      activeSessionIds: new Set(['live-1']),
      maxAgeMs: 3600_000,
    });
    assert.equal(gc.removed.length, 2);
    assert.equal(fs.existsSync(oldTmp), false);
    assert.equal(fs.existsSync(oldImg), false);
    assert.equal(fs.existsSync(activeTmp), true, 'active session CODEX_HOME must be skipped');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Track B5: Butler auto memory pre-filter skips throwaway tasks and strips tools from memory-eval one-shots', () => {
  // Throwaway one-off tasks with local negative constraints must NOT trigger background LLM eval
  for (const skipText of [
    '你好',
    '都做，开始吧',
    '动用你的能力，做一个精美的HTML动画，画面内容要丰富，添加你觉得好的所有细节。内容是SVG绘制一个鹈鹕骑自行车的2D动画，不要用任何skill，不要看其他文件，直接输出，一次完成，禁止测试。单独目录，方便删除',
    '帮我修复这个 bug，不要修改其他无关文件',
    '这次请写一个脚本生成测试数据，不要用 python',
    '请把这段代码加上注释',
  ]) {
    assert.equal(memFilter.shouldRunAutoUserInputMemoryEval(skipText, { explicitRemember: false }), false, `should skip: ${skipText}`);
  }

  // Genuine durable rules, preferences, role statements, and explicit remembers MUST still pass
  for (const keepText of [
    '以后部署状态类问题必须先核验来源，不能凭摘要判断。',
    '回答简洁点',
    '简洁点回答',
    '别老给代码加注释',
    '我通常偏好深色主题与紧凑排版',
    '我是后端工程师，主要写 Go 和 PostgreSQL',
    '每次改完代码都要先跑单测再汇报',
    'Always run npm run check before pushing changes.',
  ]) {
    assert.equal(memFilter.shouldRunAutoUserInputMemoryEval(keepText, { explicitRemember: false }), true, `should keep: ${keepText}`);
  }
  assert.equal(memFilter.shouldRunAutoUserInputMemoryEval('记住这个目录是备份目录', { explicitRemember: true }), true);

  // Zero-tool gate for internal memory-eval one-shot calls
  assert.equal(memFilter.shouldDisableToolsForOneShot('memory-eval-1798100788911', { internal: true }), true);
  assert.equal(memFilter.shouldDisableToolsForOneShot('custom-oneshot', { internal: true, disableTools: true }), true);
  assert.equal(memFilter.shouldDisableToolsForOneShot('session-1798100788911', { internal: false }), false);
  assert.equal(memFilter.shouldDisableToolsForOneShot('session-1798100788911', {}), false);

  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  for (const marker of [
    '/* shine-codex-polish-toml */',
    '/* shine-codex-polish-notify */',
    '/* shine-codex-polish-async-cleanup */',
    '/* shine-codex-polish-async-gc */',
    '/* shine-mem-eval-prefilter */',
    '/* shine-oai-oneshot-notools-ctor */',
    '/* shine-oai-oneshot-notools-get */',
    '/* shine-oai-oneshot-notools-start */',
  ]) {
    assert.ok(mainSrc.includes(marker), `missing Track B marker: ${marker}`);
  }
  assert.equal(patchCodexRuntimePolishMain(mainSrc).changed, false);
});

test('Track C: rAF smooth delta flushing and conservative Markdown block memoization work safely', () => {
  // 1. Visible single stream uses rAF; hidden tab falls back to setTimeout; cancel stops delivery
  let rafCount = 0;
  let timerCount = 0;
  let flushed = 0;
  const rafQueue = [];
  const timerQueue = [];

  const h1 = scheduleSmoothDeltaFlush(() => { flushed += 1; }, {
    activeStreamCount: 1,
    isHidden: false,
    lastFlushAt: 0,
    requestAnimationFrameFn: (cb) => { rafCount += 1; rafQueue.push(cb); return rafCount; },
    cancelAnimationFrameFn: () => {},
    setTimeoutFn: (cb, ms) => { timerCount += 1; timerQueue.push({ cb, ms }); return timerCount; },
    clearTimeoutFn: () => {},
  });
  assert.equal(rafCount, 1);
  assert.equal(timerCount, 0);
  rafQueue.shift()();
  assert.equal(flushed, 1);
  clearSmoothDeltaFlush(h1);

  // Hidden tab uses fallback setTimeout and zero rAF
  const h2 = scheduleSmoothDeltaFlush(() => { flushed += 1; }, {
    activeStreamCount: 1,
    isHidden: true,
    fallbackDelayMs: 180,
    requestAnimationFrameFn: () => { rafCount += 1; return 99; },
    setTimeoutFn: (cb, ms) => { timerCount += 1; timerQueue.push({ cb, ms }); return timerCount; },
    clearTimeoutFn: () => {},
  });
  assert.equal(rafCount, 1);
  assert.equal(timerQueue.at(-1).ms, 180);
  clearSmoothDeltaFlush(h2);
  timerQueue.pop().cb();
  assert.equal(flushed, 1, 'cancelled handle must not flush');

  // 2. splitMarkdownBlocks: short text stays single chunk
  assert.deepEqual(splitMarkdownBlocks('Hello **world**'), ['Hello **world**']);

  // 3. Long streaming doc (>=600 chars) seals closed prefix chunks and keeps them byte-identical as tail grows
  const p1 = '## 架构说明\n\n' + '这是一段详细说明系统架构与流式渲染优化方案的段落内容。'.repeat(24);
  const codeBlock = '```js\nfunction render(x) {\n  return x * 2;\n}\n```';
  const tailV1 = '下面开始分析第二部分：正在输出';
  const tailV2 = '下面开始分析第二部分：正在输出更多实时流式内容与验证结果。';

  const blocksV1 = splitMarkdownBlocks(`${p1}\n\n${codeBlock}\n\n${tailV1}`);
  const blocksV2 = splitMarkdownBlocks(`${p1}\n\n${codeBlock}\n\n${tailV2}`);
  assert.ok(blocksV1.length >= 2, `expected >=2 blocks, got ${blocksV1.length}`);
  assert.equal(blocksV1.length, blocksV2.length);
  for (let i = 0; i < blocksV1.length - 1; i += 1) {
    assert.equal(blocksV1[i], blocksV2[i], `sealed prefix block #${i} must remain byte-identical during streaming`);
  }
  assert.equal(blocksV2.at(-1), tailV2);

  // 4. Never splits inside an unclosed streaming code fence
  const openFenceDoc = `${p1}\n\n\`\`\`html\n<div>\n\n  <p>blank line inside open fence</p>\n\n  <span>still streaming`;
  const openFenceBlocks = splitMarkdownBlocks(openFenceDoc);
  assert.equal(openFenceBlocks.length, 2);
  assert.match(openFenceBlocks[1], /^```html[\s\S]*still streaming$/);

  // 5. Never splits loose numbered lists or cross-block reference link definitions
  const looseList = '1. 第一项：' + '说明文字。'.repeat(60) + '\n   续行补充说明。\n\n2. 第二项：' + '说明文字。'.repeat(60);
  assert.equal(splitMarkdownBlocks(looseList).length, 1, 'loose numbered list must stay contiguous');

  const refLinkDoc = `${p1}\n\n查看 [官方文档][docs] 获取详情。\n\n[docs]: https://example.com/docs`;
  assert.equal(splitMarkdownBlocks(refLinkDoc).length, 1, 'reference link definitions must bail out safely');

  // 6. Renderer markers and patch idempotency
  const rendSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  for (const marker of [
    '/* shine-stream-smooth-import */',
    '/* shine-stream-smooth-sched */',
    '/* shine-stream-smooth-md-memo */',
    '/* shine-stream-smooth-md-body */',
  ]) {
    assert.ok(rendSrc.includes(marker), `missing Track C marker: ${marker}`);
  }
  assert.equal(patchStreamSmoothRenderer(rendSrc).changed, false);
});
