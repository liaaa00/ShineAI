const test = require('node:test');
const assert = require('node:assert/strict');
const { configureQueryOptions, setSessionEffort, synchronizeBeforeInput, selectedEffort, requiresAdaptiveThinkingOverride, sanitizeWindowsClaudeEnv } = require('../src/main/extensions/claude-effort.cjs');
const { rewriteMessagesBody, installFetchShim } = require('../src/main/extensions/claude-adaptive-shim.cjs');
function adapter(config) { return { sessionEfforts: new Map(), sessionConfigs: new Map([['test', config]]), sdkQueries: new Map(), sessions: new Map() }; }
test('Claude custom model aliases forward explicit effort and override stale inherited effort', () => {
  const config = { model: 'claude-opus-5-5', reasoningEffort: 'high' };
  const instance = adapter(config);
  const result = configureQueryOptions(instance, 'test', config, {
    pathToClaudeCodeExecutable: 'D:/app/node_modules/@anthropic-ai/claude-agent-sdk/cli.js',
    env: { ANTHROPIC_BASE_URL: 'https://relay.example', CLAUDE_CODE_EFFORT_LEVEL: 'low' }
  });
  assert.equal(result.effort, 'high');
  assert.equal(result.env.CLAUDE_CODE_EFFORT_LEVEL, 'high');
  assert.equal(result.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT, '1');
  assert.equal(result.settings.env.CLAUDE_CODE_EFFORT_LEVEL, 'high');
  assert.equal(result.settings.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT, '1');
  assert.deepEqual(result.thinking, { type: 'adaptive' });
  assert.ok(Array.isArray(result.executableArgs) && result.executableArgs.includes('-r'));
});
test('newer 5.x/4.8+ Claude models attach adaptive shim only for bundled JS CLI and never for native binaries', () => {
  assert.equal(requiresAdaptiveThinkingOverride('claude-opus-5-5'), true);
  assert.equal(requiresAdaptiveThinkingOverride('claude-sonnet-5-0'), true);
  assert.equal(requiresAdaptiveThinkingOverride('claude-opus-4-8'), true);
  assert.equal(requiresAdaptiveThinkingOverride('claude-opus-4-7'), false);
  assert.equal(requiresAdaptiveThinkingOverride('claude-haiku-4-5-20251001'), false);

  const nativeOpts = configureQueryOptions(adapter({ model: 'claude-opus-5-5' }), 'test', { model: 'claude-opus-5-5' }, {
    pathToClaudeCodeExecutable: 'D:/node/node_modules/@anthropic-ai/claude-code/bin/claude.exe',
    env: {}
  });
  assert.deepEqual(nativeOpts.thinking, { type: 'adaptive' });
  assert.equal(nativeOpts.executableArgs, undefined);

  const disabledOpts = configureQueryOptions(adapter({ model: 'claude-opus-5-5' }), 'test', { model: 'claude-opus-5-5' }, {
    pathToClaudeCodeExecutable: 'D:/app/node_modules/@anthropic-ai/claude-agent-sdk/cli.js',
    env: { CLAUDE_CODE_DISABLE_THINKING: '1' }
  });
  assert.equal(disabledOpts.thinking, undefined);
  assert.equal(disabledOpts.executableArgs, undefined);
});
test('adaptive fetch shim rewrites enabled thinking to adaptive only for newer Claude models', async () => {
  const opusBody = JSON.stringify({ model: 'claude-opus-5-5', thinking: { type: 'enabled', budget_tokens: 31999, display: 'summarized' } });
  const rewritten = JSON.parse(rewriteMessagesBody(opusBody));
  assert.deepEqual(rewritten.thinking, { type: 'adaptive', display: 'summarized' });

  const haikuBody = JSON.stringify({ model: 'claude-haiku-4-5-20251001', thinking: { type: 'enabled', budget_tokens: 4000 } });
  assert.equal(rewriteMessagesBody(haikuBody), haikuBody);

  const seen = [];
  const fakeHost = { fetch: async (url, init) => { seen.push({ url, body: init?.body }); return { ok: true }; } };
  installFetchShim(fakeHost);
  await fakeHost.fetch('https://relay.example/v1/messages?beta=true', { method: 'POST', body: opusBody });
  await fakeHost.fetch('https://relay.example/v1/messages?beta=true', { method: 'POST', body: haikuBody });
  assert.deepEqual(JSON.parse(seen[0].body).thinking, { type: 'adaptive', display: 'summarized' });
  assert.deepEqual(JSON.parse(seen[1].body).thinking, { type: 'enabled', budget_tokens: 4000 });
});
test('default and official Claude sessions preserve model capability detection', () => {
  for (const config of [{}, { reasoningEffort: 'medium', apiBaseUrl: 'https://api.anthropic.com' }]) {
    const result = configureQueryOptions(adapter(config), 'test', config, { env: {} });
    assert.equal(result.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT, undefined);
    assert.equal(result.effort, config.reasoningEffort);
  }
});
test('changing Claude effort resumes the pipeline before the next idle input and clearing restores default', async () => {
  const config = { model: 'claude-opus-5-5', reasoningEffort: 'low' };
  const instance = adapter(config); const updates = [];
  instance.sdkQueries.set('test', {}); instance.sessions.set('test', { status: 'running' });
  instance.switchModelInPlace = async (id, model) => updates.push({ id, model, effort: config.reasoningEffort });
  setSessionEffort(instance, 'test', 'high');
  assert.equal(selectedEffort(instance, 'test', config), 'high');
  await synchronizeBeforeInput(instance, 'test'); assert.equal(updates.length, 0);
  instance.sessions.get('test').status = 'waiting_input';
  await synchronizeBeforeInput(instance, 'test');
  await synchronizeBeforeInput(instance, 'test'); assert.equal(updates.length, 1);
  setSessionEffort(instance, 'test', null); await synchronizeBeforeInput(instance, 'test');
  assert.equal(selectedEffort(instance, 'test', config), undefined);
  assert.equal(updates[1].effort, undefined);
  assert.throws(() => setSessionEffort(instance, 'test', 'invalid'), /Invalid/);
});

test('sanitizeWindowsClaudeEnv merges Path/PATH, prepends Git Bash bin, and strips MSIX WindowsApps pwsh', () => {
  const gitBash = 'C:\\Users\\Dev\\AppData\\Local\\Programs\\Git\\bin\\bash.exe';
  const winAppsPwsh = 'C:\\Users\\Dev\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe';
  const winPs = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const existing = new Set([gitBash.toLowerCase(), winAppsPwsh.toLowerCase(), winPs.toLowerCase()]);
  const existsSync = (p) => existing.has(String(p).toLowerCase());

  const env = {
    LOCALAPPDATA: 'C:\\Users\\Dev\\AppData\\Local',
    SystemRoot: 'C:\\Windows',
    Path: 'C:\\Windows\\System32;C:\\Users\\Dev\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Users\\Dev\\AppData\\Local\\Programs\\Git\\cmd',
    PATH: 'C:\\Program Files\\nodejs',
  };
  const changed = sanitizeWindowsClaudeEnv(env, { platform: 'win32', existsSync });
  assert.equal(changed, true);
  assert.equal(Object.keys(env).filter(k => k.toLowerCase() === 'path').length, 1);
  assert.equal(env.CLAUDE_CODE_GIT_BASH_PATH, gitBash);
  const segs = env.PATH.split(';');
  assert.equal(segs[0], 'C:\\Users\\Dev\\AppData\\Local\\Programs\\Git\\bin');
  assert.ok(!segs.some(s => /windowsapps/i.test(s)), 'MSIX WindowsApps must be stripped from PATH');
  assert.ok(segs.some(s => /windowspowershell\\v1\.0/i.test(s)), 'native WindowsPowerShell must be present');

  const emptyEnv = {};
  assert.equal(sanitizeWindowsClaudeEnv(emptyEnv, { platform: 'win32', existsSync }), false);
  assert.deepEqual(emptyEnv, {});
});
