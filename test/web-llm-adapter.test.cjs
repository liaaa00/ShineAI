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
