import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { patchSystemPromptHygieneMain } from '../scripts/patch-system-prompt-hygiene.mjs';

const require = createRequire(import.meta.url);
const hygiene = require('../src/main/extensions/system-prompt-hygiene.cjs');
const modeSync = require('../src/main/extensions/session-mode-sync.cjs');
const { WebLlmAdapter } = require('../src/main/extensions/web-llm-adapter.cjs');

test('P0: agent_dispatch_hint is never injected in normal/off sessions and non_claude_commentary is deduplicated', () => {
  assert.equal(hygiene.shouldInjectAgentDispatchHint({ sessionMode: 'normal' }), false);
  assert.equal(hygiene.shouldInjectAgentDispatchHint({ sessionMode: 'awareness' }), false);
  assert.equal(hygiene.shouldInjectAgentDispatchHint({}), false);
  // Supervisor sessions already have dedicated supervisor_mode_prompt
  assert.equal(hygiene.shouldInjectAgentDispatchHint({ supervisorMode: true, sessionMode: 'supervisor' }), false);

  assert.equal(hygiene.shouldInjectNonClaudeCommentary('openai-api'), false);
  assert.equal(hygiene.shouldInjectNonClaudeCommentary('web-llm'), false);
  assert.equal(hygiene.shouldInjectNonClaudeCommentary('claude-sdk'), false);
  assert.equal(hygiene.shouldInjectNonClaudeCommentary('codex-appserver'), true);
});

test('P0: selectPromptKeysForHost filters web-llm, drops removed mobile delivery on main, and slims child workers', () => {
  const mainKeys = ['role_prompt', 'goal_anchor_prompt', 'search_tools_prompt', 'mobile_file_delivery_prompt', 'mcp_first_prompt', 'skill_catalog_prompt', 'custom_system_prompt', 'always_reply_in_chinese'];
  const mainOut = hygiene.selectPromptKeysForHost('main', { adapterType: 'openai-api' }, mainKeys);
  assert.equal(mainOut.includes('mobile_file_delivery_prompt'), false);
  assert.equal(mainOut.includes('role_prompt'), true);

  const webOut = hygiene.selectPromptKeysForHost('main', { adapterType: 'web-llm' }, mainKeys);
  assert.deepEqual(webOut, ['goal_anchor_prompt', 'custom_system_prompt', 'always_reply_in_chinese']);

  const childKeys = ['role_prompt', 'worktree_prompt', 'mcp_first_prompt', 'image_generation_setup', 'video_generation_setup', 'skill_catalog_prompt', 'diagram_gate_prompt', 'caller_append', 'always_reply_in_chinese'];
  const childOut = hygiene.selectPromptKeysForHost('child', { adapterType: 'openai-api' }, childKeys);
  assert.equal(childOut.includes('image_generation_setup'), false);
  assert.equal(childOut.includes('video_generation_setup'), false);
  assert.equal(childOut.includes('skill_catalog_prompt'), false);
  assert.equal(childOut.includes('diagram_gate_prompt'), false);
  assert.equal(childOut.includes('role_prompt'), true);
  assert.equal(childOut.includes('caller_append'), true);
});

test('P0 + P1 + P2: compact builders dramatically cut prompt bloat, remove contradictions, and stay strippable by session-mode-sync', () => {
  const mainId = hygiene.buildCompactIdentityPrompt({ toolPrefix: '', allowShortFallback: true, language: 'zh', isChild: false });
  assert.ok(mainId.length < 1800, `main identity prompt should stay lean (got ${mainId.length})`);
  assert.doesNotMatch(mainId, /### 交接/);
  assert.doesNotMatch(mainId, /bot_send_file/);
  assert.match(mainId, /前端视觉对齐/);
  assert.match(mainId, /browser_get_diagnostics/);
  assert.match(mainId, /browser_screenshot/);

  const mainIdEn = hygiene.buildCompactIdentityPrompt({ toolPrefix: '', allowShortFallback: true, language: 'en', isChild: false });
  assert.match(mainIdEn, /Frontend Visual Alignment/);
  assert.match(mainIdEn, /browser_screenshot/);

  const childId = hygiene.buildCompactIdentityPrompt({ toolPrefix: '', allowShortFallback: true, language: 'zh', isChild: true });
  assert.ok(childId.length < 600, `child identity prompt should stay very lean (got ${childId.length})`);
  assert.match(childId, /对齐/);
  assert.doesNotMatch(childId, /create_standalone_session/);

  const supPrompt = hygiene.buildCompactSupervisorPrompt({ toolPrefix: '', language: 'zh' });
  assert.ok(supPrompt.length < 3200, `supervisor prompt should be far smaller than 22K (got ${supPrompt.length})`);
  assert.equal(modeSync.hasSupervisorPromptText(supPrompt), true);
  // Stripping supervisor prompt when collaboration is toggled off must remove all orchestrator prohibitions cleanly
  const stripped = modeSync.stripExactSnippets(supPrompt, []);
  assert.equal(modeSync.hasSupervisorPromptText(stripped), false);
  assert.doesNotMatch(stripped, /你是调度者，不是执行者/);
  assert.doesNotMatch(stripped, /禁止直接用 Edit\/Write/);

  const oaiBase = hygiene.buildSlimOpenAiBasePrompt({
    workingDirectory: 'D:\\repo',
    additionalRootsSection: '- Additional roots: none',
    envInfo: { platform: 'Windows', osVersion: '11', shell: 'PowerShell', shellName: 'powershell.exe' },
    userSystemPrompt: mainId,
  });
  assert.ok(oaiBase.length < 4000, `combined normal OpenAI system prompt should stay under 4000 chars (got ${oaiBase.length})`);
  assert.doesNotMatch(oaiBase, /120s timeout/);
  assert.match(oaiBase, /300s/);
  assert.doesNotMatch(oaiBase, /MCP-First Rule \(MANDATORY\)/);

  const shellRules = hygiene.buildCompactShellRules('zh');
  assert.doesNotMatch(shellRules, /120 秒/);
  assert.match(shellRules, /300 秒/);

  const mcpPrompt = hygiene.buildCompactMcpFirstPrompt([{ id: 'relay-image', name: 'relay-image', description: 'Image generation' }], '', 'zh', false);
  assert.doesNotMatch(mcpPrompt, /中转额度/);
  assert.match(mcpPrompt, /设置中配置的绘图模型/);
});

test('WebLlmAdapter strips desktop MCP/Skill/mobile boilerplate while preserving user custom prompts', async () => {
  // Clean short user prompt stays untouched
  assert.equal(hygiene.sanitizeWebLlmSystemPrompt('你是代码架构助手'), '你是代码架构助手');

  // Auto-assembled desktop prompt blob is stripped to clean blocks only
  const desktopBlob = '## ⚠️ ShineAI 宿主身份与平台优先\n使用 search_mcp_tools 与 bot_send_file...\n\n# Shell 文件操作规范';
  const cleanedWithBlocks = hygiene.sanitizeWebLlmSystemPrompt(desktopBlob, {
    systemPromptBlocks: [
      { source: 'awareness_prompt', content: desktopBlob },
      { source: 'custom_system_prompt', content: '请保持简洁专业风格。' },
      { source: 'always_reply_in_chinese', content: '请用中文回答。' },
    ],
  });
  assert.equal(cleanedWithBlocks, '请保持简洁专业风格。\n\n请用中文回答。');

  // End-to-end through WebLlmAdapter: huge desktop systemPrompt must NOT be pasted into Gemini/ChatGPT
  const sentPrompts = [];
  const adapter = new WebLlmAdapter({
    getRuntime: () => ({
      storePath: 'dummy.json',
      ensurePort: async () => 9222,
      presets: {
        DEFAULT_MAX_CHARS: 50000,
        readStore: () => ({
          enabled: true,
          riskAcknowledgedAt: '2026-01-01T00:00:00Z',
          sites: [{ id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app', enabled: true, isDefault: true }],
        }),
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: async (_site, opts) => {
          sentPrompts.push(opts.prompt);
          return { text: '好的', conversationUrl: 'https://gemini.google.com/app/test123' };
        },
      },
    }),
  });

  await adapter.startSession('web-clean', {
    model: 'gemini',
    systemPrompt: desktopBlob + '\n\n请使用中文回答。',
    initialPrompt: '你好',
  });
  assert.equal(sentPrompts.length, 1);
  assert.doesNotMatch(sentPrompts[0], /search_mcp_tools|bot_send_file|Shell 文件操作规范/);
  assert.ok(sentPrompts[0].length < 200, `web-llm prompt should stay tiny (got ${sentPrompts[0].length})`);
});

test('patchSystemPromptHygieneMain is applied and idempotent in src/main/index.js', () => {
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  assert.ok(main.includes('/* shine-prompt-hygiene-gp */'));
  assert.ok(main.includes('/* shine-prompt-hygiene-wp */'));
  assert.ok(main.includes('/* shine-prompt-hygiene-ro */'));
  assert.ok(main.includes('/* shine-prompt-hygiene-hint */'));
  assert.ok(main.includes('/* shine-prompt-hygiene-i2e */'));
  assert.equal(patchSystemPromptHygieneMain(main).changed, false);
});
