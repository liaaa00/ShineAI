'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WebLlmAdapter } = require('../src/main/extensions/web-llm-adapter.cjs');
const { syncWebLlmProvider } = require('../src/main/extensions/web-llm-provider.cjs');

test('syncWebLlmProvider creates, updates, and disables the web-llm builtin provider', () => {
  const providers = new Map();
  let updatedBuiltinSql = 0;
  const database = {
    getProvider: (id) => providers.get(id) || null,
    createProvider: (p) => {
      providers.set(p.id, { ...p, isBuiltin: false });
      return providers.get(p.id);
    },
    updateProvider: (id, patch) => {
      providers.set(id, { ...providers.get(id), ...patch });
    },
    getDb: () => ({
      prepare: (sql) => ({
        run: () => {
          if (sql.includes("SET is_builtin = 1 WHERE id = 'web-llm'")) updatedBuiltinSql += 1;
        },
      }),
    }),
  };

  let mockStore = {
    enabled: true,
    riskAcknowledgedAt: '2026-01-01T00:00:00Z',
    sites: [
      { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com', enabled: true, isDefault: true },
      { id: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com', enabled: true },
      { id: 'disabled-site', name: 'Disabled', url: 'https://disabled.example', enabled: false },
    ],
  };

  const fakeDriver = {
    readStore: () => mockStore,
    pickDefaultSite: (s) => s.sites.find((x) => x.isDefault && x.enabled) || s.sites[0],
  };

  const first = syncWebLlmProvider(database, 'ignored.json', fakeDriver);
  assert.equal(first.enabled, true);
  assert.deepEqual(first.availableModels, ['chatgpt', 'deepseek']);
  assert.equal(first.defaultModel, 'chatgpt');
  assert.equal(updatedBuiltinSql, 1);
  assert.equal(providers.get('web-llm').adapterType, 'web-llm');

  mockStore = { ...mockStore, enabled: false };
  const second = syncWebLlmProvider(database, 'ignored.json', fakeDriver);
  assert.equal(second.enabled, false);
  assert.equal(providers.get('web-llm').enabled, false);
});

test('WebLlmAdapter handles multi-turn continuation, systemPrompt, model switch, and abort', async () => {
  const calls = [];
  let store = {
    enabled: true,
    riskAcknowledgedAt: '2026-01-01T00:00:00Z',
    sites: [
      { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com', enabled: true, isDefault: true },
      { id: 'claude', name: 'Claude', url: 'https://claude.ai', enabled: true },
    ],
  };
  let askBehavior = async (site, opts) => {
    calls.push({ siteId: site.id, ...opts });
    if (calls.length === 1) {
      return {
        text: '首轮回答内容',
        codeBlocks: [],
        conversationUrl: 'https://chatgpt.com/c/abc',
        elapsedSec: 1.2,
        timedOut: false,
      };
    }
    return {
      text: '第二轮回答',
      codeBlocks: [],
      conversationUrl: 'https://chatgpt.com/c/abc',
      elapsedSec: 0.9,
      timedOut: false,
      note: '已续聊',
    };
  };

  const adapter = new WebLlmAdapter({
    getRuntime: () => ({
      storePath: 'dummy.json',
      ensurePort: async () => 9222,
      presets: {
        DEFAULT_MAX_CHARS: 50000,
        readStore: () => store,
        pickDefaultSite: (s) => s.sites.find((x) => x.isDefault),
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: (...args) => askBehavior(...args),
      },
    }),
  });

  const messages = [];
  const statuses = [];
  const sessionIds = [];
  adapter.on('conversation-message', (_sid, msg) => messages.push(msg));
  adapter.on('status-change', (_sid, status) => statuses.push(status));
  adapter.on('provider-session-id', (_sid, id) => sessionIds.push(id));

  await adapter.startSession('s1', {
    model: 'chatgpt',
    systemPrompt: '你是代码架构助手',
    initialPrompt: '分析一下结构',
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].newChat, true);
  assert.equal(calls[0].conversationUrl, undefined);
  assert.match(calls[0].prompt, /\[系统指令\]\n你是代码架构助手/);
  assert.match(calls[0].prompt, /\[用户消息\]\n分析一下结构/);
  assert.deepEqual(sessionIds, ['https://chatgpt.com/c/abc']);
  assert.equal(messages[messages.length - 1].role, 'assistant');
  assert.equal(messages[messages.length - 1].content, '首轮回答内容');
  assert.equal(statuses[statuses.length - 1], 'waiting_input');

  await adapter.sendMessage('s1', '继续细节');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].newChat, false);
  assert.equal(calls[1].conversationUrl, 'https://chatgpt.com/c/abc');
  assert.equal(calls[1].prompt, '继续细节');
  assert.match(messages[messages.length - 1].content, /第二轮回答[\s\S]*已续聊/);

  // Switching model clears conversationUrl & resets systemPromptSent
  assert.equal(adapter.supportsInPlaceModelSwitch(), true);
  await adapter.switchModelInPlace('s1', 'claude');
  assert.equal(adapter.sessions.get('s1').conversationUrl, undefined);
  assert.equal(adapter.sessions.get('s1').systemPromptSent, false);

  // Abort drops late resolution
  let releasePending;
  askBehavior = () => new Promise((resolve) => {
    releasePending = () => resolve({ text: '过期响应', conversationUrl: 'https://claude.ai/chat/late' });
  });
  const pendingSend = adapter.sendMessage('s1', '会中止的请求');
  await adapter.abortCurrentTurn('s1');
  const countBeforeResolve = messages.length;
  releasePending();
  await pendingSend;
  assert.equal(messages.length, countBeforeResolve);
});

function toolLoopAdapter(workingDirectory, replies, extraConfig = {}, adapterOptions = {}) {
  const calls = [];
  const store = {
    enabled: true,
    riskAcknowledgedAt: '2026-01-01T00:00:00Z',
    sites: [{ id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com', enabled: true, isDefault: true }],
  };
  const adapter = new WebLlmAdapter({
    ...adapterOptions,
    getRuntime: () => ({
      storePath: 'dummy.json',
      ensurePort: async () => 9222,
      presets: {
        DEFAULT_MAX_CHARS: 100000,
        readStore: () => store,
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: async (_site, opts) => {
          calls.push(opts);
          const next = replies.shift();
          return typeof next === 'function' ? next(opts) : { conversationUrl: 'https://chatgpt.com/c/loop', ...next };
        },
      },
    }),
  });
  const messages = [];
  const statuses = [];
  adapter.on('conversation-message', (_sid, msg) => messages.push(msg));
  adapter.on('status-change', (_sid, status) => statuses.push(status));
  return { adapter, calls, messages, statuses, config: { model: 'chatgpt', workingDirectory, permissionMode: 'balanced', ...extraConfig } };
}

const toolBlock = (input) => '```shineai-tool\n' + JSON.stringify(input) + '\n```';

test('WebLlmAdapter runs a local tool loop in one browser conversation until the model answers', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-loop-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'old value\n');
  const { adapter, calls, messages, statuses, config } = toolLoopAdapter(dir, [
    { text: '先读一下。\n' + toolBlock({ name: 'Read', input: { file_path: 'a.txt' } }) },
    { text: toolBlock({ name: 'Edit', input: { file_path: 'a.txt', old_string: 'old value', new_string: 'new value' } }) + '\n' + toolBlock({ name: 'Bash', input: { command: 'git status' } }) },
    { text: '已完成：a.txt 已更新。' },
  ]);
  await adapter.startSession('loop', { ...config, systemPrompt: '你是助手', initialPrompt: '把 a.txt 里的 old 改成 new' });

  assert.equal(calls.length, 3);
  assert.equal(calls[0].newChat, true);
  assert.match(calls[0].prompt, /\[系统指令\]\n你是助手/);
  assert.match(calls[0].prompt, /\[ShineAI 本地工具协议\]/);
  assert.match(calls[0].prompt, /\[用户消息\]\n把 a\.txt/);
  for (const later of calls.slice(1)) {
    assert.equal(later.newChat, false);
    assert.equal(later.conversationUrl, 'https://chatgpt.com/c/loop');
    assert.doesNotMatch(later.prompt, /ShineAI 本地工具协议/);
  }
  assert.ok(calls[1].prompt.startsWith('[ShineAI 工具结果]'));
  assert.match(calls[1].prompt, /1\told value/);
  assert.match(calls[2].prompt, /已修改 a\.txt/);
  assert.match(calls[2].prompt, /\[工具结果 2\] Bash git status/);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'new value\n');

  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'tool_use', 'tool_result', 'tool_use', 'tool_result', 'tool_use', 'tool_result', 'assistant']);
  const use = messages.find((m) => m.role === 'tool_use');
  const result = messages.find((m) => m.role === 'tool_result');
  assert.equal(use.toolName, 'Read');
  assert.equal(use.toolUseId, result.toolUseId);
  assert.equal(result.isError, false);
  assert.equal(messages[1].content, '先读一下。');
  assert.equal(messages[messages.length - 1].content, '已完成：a.txt 已更新。');
  assert.equal(statuses[statuses.length - 1], 'waiting_input');
  assert.equal(statuses.filter((s) => s === 'running').length, 1);
});

test('WebLlmAdapter tool loop reports denials back to the model and is off without a workspace or when disabled', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-deny-'));
  const { adapter, calls, messages } = toolLoopAdapter(dir, [
    { text: toolBlock({ name: 'Write', input: { file_path: '.env', content: 'X=1' } }) },
    { text: '无法写入敏感文件。' },
  ]);
  await adapter.startSession('deny', { model: 'chatgpt', workingDirectory: dir, permissionMode: 'balanced', initialPrompt: '写 .env' });
  assert.equal(fs.existsSync(path.join(dir, '.env')), false);
  assert.match(calls[1].prompt, /已拒绝/);
  assert.equal(messages.find((m) => m.role === 'tool_result').isError, true);

  const plain = toolLoopAdapter(dir, [{ text: toolBlock({ name: 'Bash', input: { command: 'ls' } }) }], { webLlmTools: false });
  await plain.adapter.startSession('off', { ...plain.config, initialPrompt: '你好' });
  assert.equal(plain.calls.length, 1, 'tool blocks are plain text when the bridge is off');
  assert.doesNotMatch(plain.calls[0].prompt, /本地工具协议/);
  assert.match(plain.messages[plain.messages.length - 1].content, /shineai-tool/);

  const noDir = toolLoopAdapter('', [{ text: '普通回答' }]);
  await noDir.adapter.startSession('nodir', { ...noDir.config, initialPrompt: '你好' });
  assert.equal(noDir.calls[0].prompt, '你好');
});

test('WebLlmAdapter abort stops a pending tool loop without running more tools', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-abort-'));
  let release;
  const { adapter, calls, messages, config } = toolLoopAdapter(dir, [
    () => new Promise((resolve) => { release = () => resolve({ conversationUrl: 'https://chatgpt.com/c/loop', text: toolBlock({ name: 'Write', input: { file_path: 'late.txt', content: 'x' } }) }); }),
  ]);
  await adapter.startSession('abort', config);
  const pending = adapter.sendMessage('abort', '写文件');
  await new Promise((resolve) => setImmediate(resolve));
  await adapter.abortCurrentTurn('abort');
  release();
  await pending;
  assert.equal(calls.length, 1);
  assert.equal(fs.existsSync(path.join(dir, 'late.txt')), false);
  assert.equal(messages.some((m) => m.role === 'tool_use'), false);
});

test('WebLlmAdapter exposes a permission handler so file baselines are captured before writes', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-perm-'));
  const { adapter, config } = toolLoopAdapter(dir, []);
  await adapter.startSession('perm', config);
  assert.equal(require('../src/main/extensions/turn-snapshot.cjs').supportsGate(adapter), true);
  const check = adapter.createPermissionHandler('perm', true, undefined, 'balanced', [], false);
  assert.equal((await check('Read', { file_path: 'a.txt' })).behavior, 'allow');
  assert.equal((await check('Bash', { command: 'shutdown /s' })).behavior, 'deny');
  assert.equal((await check('Bash', { command: 'npm install x' })).behavior, 'ask');
});

test('WebLlmAdapter emits error only via error event (not duplicate conversation-message)', async () => {
  const store = {
    enabled: true,
    riskAcknowledgedAt: '2026-01-01T00:00:00Z',
    sites: [{ id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app', enabled: true, isDefault: true }],
  };
  const adapter = new WebLlmAdapter({
    getRuntime: () => ({
      storePath: 'dummy.json',
      ensurePort: async () => 9222,
      presets: {
        DEFAULT_MAX_CHARS: 50000,
        readStore: () => store,
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: async () => {
          throw new Error('Gemini 未登录。');
        },
      },
    }),
  });

  const convMessages = [];
  const errorEvents = [];
  const statuses = [];
  adapter.on('conversation-message', (_sid, msg) => convMessages.push(msg));
  adapter.on('event', (ev) => {
    if (ev.type === 'error') errorEvents.push(ev);
  });
  adapter.on('status-change', (_sid, st) => statuses.push(st));

  await adapter.startSession('err-session', { model: 'gemini', initialPrompt: '你好' });

  assert.equal(errorEvents.length, 1);
  assert.equal(errorEvents[0].data.text, '❌ Gemini 未登录。');
  assert.equal(
    convMessages.filter((m) => m.role === 'system').length,
    0,
    'adapter must not emit a duplicate system conversation-message alongside error event',
  );
  assert.equal(
    adapter.getConversation('err-session').filter((m) => m.role === 'system').length,
    1,
  );
  assert.equal(statuses[statuses.length - 1], 'waiting_input');
});

test('main/index.js registers web-llm adapter type, availability check, and test handler', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.js'), 'utf8');
  assert.ok(mainSrc.includes('case "web-llm":return "web-llm"===a02;'));
  assert.ok(mainSrc.includes('WebLlmAdapter'));
  assert.ok(mainSrc.includes('"web-llm"===a02["adapterType"]'));
});

test('WebLlmAdapter periodically reinforces shineai-tool protocol and catches soft drift', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-reinforce-'));
  fs.writeFileSync(path.join(dir, 'note.txt'), 'hello\n');
  const replies = [];
  // 14 consecutive Read tool calls (turns 0..13) + 1 final answer -> 15 web requests in one session
  for (let i = 0; i < 14; i += 1) {
    replies.push({ text: toolBlock({ name: 'Read', input: { file_path: 'note.txt' } }) });
  }
  replies.push({ text: '我已经修改了 note.txt 并保存。' }); // triggers soft drift on turn >= 8
  replies.push({ text: '已核对完成。' });

  const { adapter, calls, config } = toolLoopAdapter(dir, replies);
  await adapter.startSession('reinforce', { ...config, initialPrompt: '连续读取并检查' });

  assert.equal(calls.length, 15);
  assert.match(calls[0].prompt, /\[ShineAI 本地工具协议\]/);
  for (let i = 1; i < 13; i += 1) {
    assert.doesNotMatch(calls[i].prompt, /\[工具格式提醒\]/, `turn ${i} should not remind early`);
    assert.doesNotMatch(calls[i].prompt, /\[ShineAI 本地工具协议\]/);
  }
  // After 12 full turns since initial protocol (webTurnCount 13 - lastReinforced 1 >= 12), injects lightweight reminder
  assert.match(calls[13].prompt, /\[工具格式提醒\]/);
  assert.doesNotMatch(calls[13].prompt, /\[ShineAI 本地工具协议\]/);

  // Soft drift was flagged by reply #15 ("我已经修改了 note.txt" with 0 tool calls) -> next message reinforces immediately!
  assert.equal(adapter.sessions.get('reinforce').needsProtocolReminder, true);
  await adapter.sendMessage('reinforce', '确认保存了吗');
  assert.match(calls[15].prompt, /\[工具格式提醒\]/);
  assert.equal(adapter.sessions.get('reinforce').needsProtocolReminder, false);
});

test('WebLlmAdapter runs proactive auto-handoff at site threshold, rotates URL, resets controls, and retires old tab', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-handoff-'));
  const calls = [];
  const retiredUrls = [];
  const providerIds = [];
  const store = {
    enabled: true,
    riskAcknowledgedAt: '2026-01-01T00:00:00Z',
    sites: [{ id: 'claude', name: 'Claude', url: 'https://claude.ai', enabled: true, isDefault: true }],
  };
  const adapter = new WebLlmAdapter({
    getRuntime: () => ({
      storePath: 'dummy.json',
      ensurePort: async () => 9222,
      closeIdleConversationTab: (url) => {
        retiredUrls.push(url);
        return true;
      },
      presets: {
        DEFAULT_MAX_CHARS: 100000,
        readStore: () => store,
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: async (_site, opts) => {
          calls.push(opts);
          if (opts.prompt.includes('[ShineAI 内部进度交接请求')) {
            assert.equal(opts.timeoutMs, 45_000);
            assert.equal(opts.newChat, false);
            return {
              text: '1. 核心目标：完成支付模块重构。\n2. 已改文件：src/pay.js。\n3. 决策：保留幂等键。\n4. 下一步：补齐退款单测。',
              conversationUrl: 'https://claude.ai/chat/old-1',
            };
          }
          return {
            text: '已承接进度，现在补齐退款单测。',
            conversationUrl: 'https://claude.ai/chat/new-2',
          };
        },
      },
    }),
  });
  const convMsgs = [];
  adapter.on('conversation-message', (_sid, msg) => convMsgs.push(msg));
  adapter.on('provider-session-id', (_sid, url) => providerIds.push(url));

  await adapter.startSession('proactive', {
    model: 'claude',
    workingDirectory: dir,
    systemPrompt: '你是资深后端',
    conversationUrl: 'https://claude.ai/chat/old-1',
  });
  // Simulate an existing session at Claude's 24-turn comfort limit with controls already applied
  const s = adapter.sessions.get('proactive');
  s.systemPromptSent = true;
  s.webTurnCount = 24;
  s.appliedWebControlKey = 'claude::Sonnet::high';
  s.webSubModel = 'Sonnet';
  s.webThinkingEffort = 'high';

  await adapter.sendMessage('proactive', '继续补齐退款单测');

  assert.equal(calls.length, 2, '1 silent self-summary + 1 fresh-tab user prompt');
  assert.equal(calls[0].conversationUrl, 'https://claude.ai/chat/old-1');
  assert.equal(calls[1].newChat, true);
  assert.equal(calls[1].conversationUrl, undefined);
  assert.equal(calls[1].webSubModel, 'Sonnet', 'fresh tab must re-apply saved web sub-model');
  assert.equal(calls[1].webThinkingEffort, 'high', 'fresh tab must re-apply saved thinking effort');
  assert.match(calls[1].prompt, /\[系统指令\]\n你是资深后端/);
  assert.match(calls[1].prompt, /\[ShineAI 本地工具协议\]/);
  assert.match(calls[1].prompt, /\[对话接力摘要\][\s\S]*完成支付模块重构/);
  assert.match(calls[1].prompt, /\[用户消息\]\n继续补齐退款单测/);
  assert.deepEqual(providerIds, ['https://claude.ai/chat/new-2']);
  assert.deepEqual(retiredUrls, ['https://claude.ai/chat/old-1']);
  assert.equal(s.webTurnCount, 1);
  // Silent self-summary must NEVER pollute the user-visible chat transcript
  assert.equal(convMsgs.some((m) => String(m.content || '').includes('完成支付模块重构')), false);

  // Also verify Tier-2 fallback when Tier-1 self-summary times out / returns null
  s.webTurnCount = 24;
  let sawFallback = false;
  const origAsk = adapter.performSilentSelfSummary.bind(adapter);
  adapter.performSilentSelfSummary = async () => { sawFallback = true; return null; };
  await adapter.sendMessage('proactive', '继续下一步');
  adapter.performSilentSelfSummary = origAsk;
  assert.equal(sawFallback, true);
  assert.match(calls.at(-1).prompt, /\[对话接力摘要\][\s\S]*继续补齐退款单测/);
});

test('WebLlmAdapter passively recovers from conversation_too_long on both turn 0 and mid-tool-loop without infinite retry', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-passive-'));
  fs.writeFileSync(path.join(dir, 'info.txt'), 'secret-free content\n');

  // Case 1: Mid-tool-loop conversation_too_long (round 1 fails on old tab -> recovers with tool result on new tab)
  let step = 0;
  const midCalls = [];
  const store = {
    enabled: true,
    riskAcknowledgedAt: '2026-01-01T00:00:00Z',
    sites: [{ id: 'claude', name: 'Claude', url: 'https://claude.ai', enabled: true, isDefault: true }],
  };
  const midAdapter = new WebLlmAdapter({
    getRuntime: () => ({
      storePath: 'dummy.json',
      ensurePort: async () => 9222,
      presets: {
        DEFAULT_MAX_CHARS: 100000,
        readStore: () => store,
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: async (_site, opts) => {
          midCalls.push(opts);
          step += 1;
          if (step === 1) {
            return {
              text: toolBlock({ name: 'Read', input: { file_path: 'info.txt' } }),
              conversationUrl: 'https://claude.ai/chat/full-1',
            };
          }
          if (step === 2) {
            const err = new Error('Claude 提示当前对话已达长度上限。');
            err.code = 'conversation_too_long';
            throw err;
          }
          return {
            text: '在新页面承接工具结果完成回复。',
            conversationUrl: 'https://claude.ai/chat/fresh-2',
          };
        },
      },
    }),
  });
  await midAdapter.startSession('mid-loop', { model: 'claude', workingDirectory: dir, initialPrompt: '读一下 info.txt' });
  assert.equal(midCalls.length, 3);
  assert.equal(midCalls[2].newChat, true);
  assert.equal(midCalls[2].conversationUrl, undefined);
  assert.match(midCalls[2].prompt, /\[ShineAI 本地工具协议\]/);
  assert.match(midCalls[2].prompt, /\[对话接力摘要\]/);
  assert.match(midCalls[2].prompt, /\[ShineAI 工具结果\][\s\S]*secret-free content/);
  assert.equal(midAdapter.sessions.get('mid-loop').conversationUrl, 'https://claude.ai/chat/fresh-2');

  // Case 2: If the newly opened page ALSO throws conversation_too_long, stop immediately after 1 retry (no infinite loop)
  let failCalls = 0;
  const errEvents = [];
  const stopAdapter = new WebLlmAdapter({
    getRuntime: () => ({
      storePath: 'dummy.json',
      ensurePort: async () => 9222,
      presets: {
        DEFAULT_MAX_CHARS: 100000,
        readStore: () => store,
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: async () => {
          failCalls += 1;
          const err = new Error('You reached the maximum length for this conversation.');
          err.code = 'conversation_too_long';
          throw err;
        },
      },
    }),
  });
  stopAdapter.on('event', (ev) => { if (ev.type === 'error') errEvents.push(ev); });
  await stopAdapter.startSession('no-loop', { model: 'claude', conversationUrl: 'https://claude.ai/chat/old' });
  stopAdapter.sessions.get('no-loop').systemPromptSent = true;
  await stopAdapter.sendMessage('no-loop', 'hello');
  assert.equal(failCalls, 2, 'must attempt at most 1 automatic handoff retry per turn');
  assert.equal(errEvents.length, 1);
});

test('WebLlmAdapter preserves redacted context across cross-site switch, hints on quota_exceeded, and estimates baseline on resume', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-webllm-switch-'));
  const calls = [];
  const store = {
    enabled: true,
    riskAcknowledgedAt: '2026-01-01T00:00:00Z',
    sites: [
      { id: 'claude', name: 'Claude', url: 'https://claude.ai', enabled: true, isDefault: true },
      { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app', enabled: true },
    ],
  };
  let failQuotaNext = false;
  const adapter = new WebLlmAdapter({
    database: {
      getConversationMessages: (_sid) => [
        { role: 'user', content: '历史需求 1' },
        { role: 'assistant', content: '历史回复 1' },
        { role: 'user', content: '历史需求 2' },
      ],
    },
    getRuntime: () => ({
      storePath: 'dummy.json',
      ensurePort: async () => 9222,
      presets: {
        DEFAULT_MAX_CHARS: 100000,
        readStore: () => store,
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: async (site, opts) => {
          calls.push({ siteId: site.id, ...opts });
          if (failQuotaNext) {
            const err = new Error('Claude 提示额度用完或被限流。');
            err.code = 'quota_exceeded';
            throw err;
          }
          return { text: `来自 ${site.name} 的回复`, conversationUrl: `${site.url}/c/${calls.length}` };
        },
      },
    }),
  });
  const errors = [];
  adapter.on('event', (ev) => { if (ev.type === 'error') errors.push(ev.data.text); });

  await adapter.startSession('sw', { model: 'claude', workingDirectory: dir, initialPrompt: '请处理订单模块，勿泄露 sk-proj-TOPSECRET123456789012345' });
  failQuotaNext = true;
  await adapter.sendMessage('sw', '继续');
  assert.match(errors[0], /自动继承当前进度/);

  // Switch Claude -> Gemini: Gemini first turn receives redacted cross-site handoff summary!
  failQuotaNext = false;
  await adapter.switchModelInPlace('sw', 'gemini');
  await adapter.sendMessage('sw', '用 Gemini 接着写测试');
  const geminiCall = calls.at(-1);
  assert.equal(geminiCall.siteId, 'gemini');
  assert.equal(geminiCall.newChat, true);
  assert.match(geminiCall.prompt, /\[跨站对话接力摘要\]/);
  assert.match(geminiCall.prompt, /订单模块/);
  assert.doesNotMatch(geminiCall.prompt, /sk-proj-TOPSECRET/);
  assert.match(geminiCall.prompt, /\[REDACTED/);

  // Resume persisted conversation: estimates baseline turn count from SQLite & sends lightweight reminder (not full protocol)
  await adapter.resumeSession('resumed-s', 'https://gemini.google.com/app/old-chat', {
    model: 'gemini',
    workingDirectory: dir,
    systemPrompt: '你是代码助手',
  });
  const resumed = adapter.sessions.get('resumed-s');
  assert.equal(resumed.webTurnCount, 2, 'must estimate baseline turns from persisted DB messages');
  await adapter.sendMessage('resumed-s', '接着上次进度');
  const resumedCall = calls.at(-1);
  assert.equal(resumedCall.newChat, false);
  assert.equal(resumedCall.conversationUrl, 'https://gemini.google.com/app/old-chat');
  assert.match(resumedCall.prompt, /\[工具格式提醒\]/);
  assert.doesNotMatch(resumedCall.prompt, /\[系统指令\]/);
});
