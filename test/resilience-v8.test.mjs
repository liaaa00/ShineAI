import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { patchResilienceV8Main } from '../scripts/patch-resilience-v8.mjs';
import { patchWebLlmDriverSource } from '../scripts/patch-web-llm-driver.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const shellEncoding = require('../src/main/extensions/shell-encoding.cjs');
const collaboration = require('../src/main/extensions/session-collaboration.cjs');
const webLlmCal = require('../src/main/extensions/web-llm-calibration.cjs');
const { WebLlmAdapter } = require('../src/main/extensions/web-llm-adapter.cjs');
const webTools = require('../src/main/extensions/web-llm-tools.cjs');
const promptHygiene = require('../src/main/extensions/system-prompt-hygiene.cjs');
const tolerantEdit = require('../src/main/extensions/tolerant-edit.cjs');

test('shell-encoding decodes UTF-8 cleanly and falls back to GBK for Windows PowerShell CP936 stderr', () => {
  const utf8Buf = Buffer.from('正常中文输出 ✅ line 1', 'utf8');
  assert.equal(shellEncoding.decodeShellBuffer(utf8Buf, { platform: 'win32' }), '正常中文输出 ✅ line 1');

  // GBK bytes for "所在位置 行:1 字符: 353" (exact Windows zh-CN PowerShell error prefix)
  const gbkBuf = Buffer.from([
    0xcb, 0xf9, 0xd4, 0xda, 0xce, 0xbb, 0xd6, 0xc3, 0x20,
    0xd0, 0xd0, 0x3a, 0x31, 0x20,
    0xd7, 0xd6, 0xb7, 0xfb, 0x3a, 0x20, 0x33, 0x35, 0x33,
  ]);
  const decoded = shellEncoding.decodeShellBuffer(gbkBuf, { platform: 'win32' });
  assert.equal(decoded, '所在位置 行:1 字符: 353');
  assert.ok(!decoded.includes('\uFFFD'), 'GBK fallback must not leave UTF-8 replacement mojibake');

  // Split UTF-8 multi-byte character across two chunks
  const full = Buffer.from('测试切分汉字', 'utf8');
  const part1 = full.subarray(0, 4);
  const part2 = full.subarray(4);
  assert.equal(shellEncoding.decodeShellChunks([part1, part2], { platform: 'win32' }), '测试切分汉字');
});

test('shell-encoding prepends PowerShell UTF-8 encoding idempotently and deprioritizes WindowsApps PATH', () => {
  const once = shellEncoding.prependPowerShellUtf8('Write-Output "中文"');
  assert.ok(once.includes('[Console]::OutputEncoding=[System.Text.Encoding]::UTF8'));
  assert.equal(shellEncoding.prependPowerShellUtf8(once), once);

  const env = {
    Path: 'C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Python312;C:\\Windows\\System32',
  };
  shellEncoding.normalizeWindowsPathEnv(env, { platform: 'win32' });
  assert.equal(env.PYTHONUTF8, '1');
  assert.equal(env.PYTHONIOENCODING, 'utf-8');
  assert.equal(
    env.Path,
    'C:\\Python312;C:\\Windows\\System32;C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps',
  );

  // Non-Windows platforms remain untouched
  const linuxEnv = { PATH: '/usr/bin:/bin' };
  shellEncoding.normalizeWindowsPathEnv(linuxEnv, { platform: 'linux' });
  assert.equal(linuxEnv.PYTHONUTF8, undefined);
  assert.equal(linuxEnv.PATH, '/usr/bin:/bin');
});

test('shell-encoding appends targeted Windows diagnostics for python Exit code 49 and cmd mkdir -p', () => {
  const bare49 = shellEncoding.appendShellErrorHint('Exit code 49', {
    isError: true,
    platform: 'win32',
  });
  assert.match(bare49, /WindowsApps stub/);
  assert.match(bare49, /node/);

  const py49 = shellEncoding.appendShellErrorHint('（无输出）\n（退出码 49）', {
    command: 'python -I -c "import zipfile"',
    output: '',
    exitCode: 49,
    isError: true,
    platform: 'win32',
  });
  assert.match(py49, /退出码 49\/9009/);

  const mkdirErr = shellEncoding.appendShellErrorHint('命令语法不正确。\n（退出码 1）', {
    command: 'mkdir -p whale-breach-cinema/css whale-breach-cinema/js && node -v',
    output: '命令语法不正确。',
    exitCode: 1,
    isError: true,
    platform: 'win32',
    shellKind: 'cmd',
  });
  assert.match(mkdirErr, /cmd\.exe/);
  assert.match(mkdirErr, /Write 工具会自动创建父目录/);

  // No false positive on success
  const okOut = shellEncoding.appendShellErrorHint('v20.20.2', {
    command: 'python -c "print(1)"',
    output: '1',
    exitCode: 0,
    isError: false,
    platform: 'win32',
  });
  assert.equal(okOut, 'v20.20.2');
});

test('cleanUserMessage strips single and duplicated <memory-tools> prefixes without altering user text', () => {
  const memBlock = '<memory-tools>\n热记忆用量 0% — 0/3,500 字 · 0/18 条\n- 记忆是候选提示\n</memory-tools>';
  const realPrompt = '我在对你进行测试，请在新的文件夹里完成这个任务:制作一段写实电影质感的鲸鱼跃海动画';

  const single = collaboration.cleanUserMessage({
    role: 'user',
    content: `${memBlock}\n\n---\n\n${realPrompt}`,
  });
  assert.equal(single.content, realPrompt);

  const duplicated = collaboration.cleanUserMessage({
    role: 'user',
    content: `${memBlock}\n\n---\n\n${memBlock}\n\n---\n\n${realPrompt}`,
  });
  assert.equal(duplicated.content, realPrompt);

  const untouched = collaboration.cleanUserMessage({ role: 'assistant', content: `${memBlock}\n\n---\n\n说明` });
  assert.ok(untouched.content.includes('<memory-tools>'));
});

test('selectReusableWebLlmTab enforces strict per-conversation isolation and in-flight tab locking', () => {
  const site = { id: 'gemini', url: 'https://gemini.google.com/app', host: 'gemini.google.com' };
  const tabs = [
    { id: 'tab-conv-1', url: 'https://gemini.google.com/app/d1b956ec1d423840' },
    { id: 'tab-conv-2', url: 'https://gemini.google.com/app/8a299836a56d223e' },
    { id: 'tab-landing', url: 'https://gemini.google.com/app' },
  ];
  const busy = new Set();

  // Exact match for existing conversation URL
  assert.equal(
    webLlmCal.selectReusableWebLlmTab(tabs, site, 'https://gemini.google.com/app/d1b956ec1d423840', busy)?.id,
    'tab-conv-1',
  );

  // Unknown conversation URL must NOT hijack another conversation or landing tab
  assert.equal(
    webLlmCal.selectReusableWebLlmTab(tabs, site, 'https://gemini.google.com/app/brand-new-id', busy),
    null,
  );

  // New chat (no conversationUrl) only reuses bare landing tab, never an existing conversation tab
  assert.equal(
    webLlmCal.selectReusableWebLlmTab(tabs, site, undefined, busy)?.id,
    'tab-landing',
  );
  assert.equal(
    webLlmCal.selectReusableWebLlmTab(tabs.slice(0, 2), site, undefined, busy),
    null,
  );

  // In-flight tab lock prevents concurrent reuse
  busy.add('tab-landing');
  assert.equal(webLlmCal.selectReusableWebLlmTab(tabs, site, undefined, busy), null);
  busy.add('tab-conv-1');
  assert.equal(
    webLlmCal.selectReusableWebLlmTab(tabs, site, 'https://gemini.google.com/app/d1b956ec1d423840', busy),
    null,
  );
});

test('WebLlmAdapter routes foreground/extract transport notes to activity and skips tools on internal one-shots', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-v8-webllm-'));
  const calls = [];
  const replies = [
    {
      text: '```shineai-tool\n{"name":"LS","input":{"path":"."}}\n```',
      conversationUrl: 'https://gemini.google.com/app/conv-clean',
      note: '该站需要前台渲染，已临时切到浏览器面板前台',
      timedOut: false,
    },
    {
      text: '所有文件已就绪。',
      conversationUrl: 'https://gemini.google.com/app/conv-clean',
      note: '该站需要前台渲染，已临时切到浏览器面板前台；页面有变化，已自动改用新策略（extract）',
      timedOut: false,
    },
  ];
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
        DEFAULT_MAX_CHARS: 100000,
        readStore: () => store,
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: async (_site, opts) => {
          calls.push(opts);
          return replies.shift();
        },
      },
    }),
  });

  const messages = [];
  const activities = [];
  adapter.on('conversation-message', (_sid, msg) => messages.push(msg));
  adapter.on('event', (ev) => {
    if (ev.type === 'activity') activities.push(ev.data?.detail || '');
  });

  await adapter.startSession('clean-notes', {
    model: 'gemini',
    workingDirectory: dir,
    permissionMode: 'full_auto',
    initialPrompt: '列出当前目录',
  });

  const assistantMsgs = messages.filter((m) => m.role === 'assistant');
  assert.equal(assistantMsgs.length, 1, 'intermediate tool round must not emit a note-only assistant bubble');
  assert.equal(assistantMsgs[0].content, '所有文件已就绪。');
  assert.ok(activities.some((d) => d.includes('该站需要前台渲染')), 'transport note emitted as activity event');
  assert.ok(activities.some((d) => d.includes('已自动改用新策略')), 'strategy note emitted as activity event');

  // Internal one-shot sessions must not attach local tool protocol
  replies.push({
    text: '{"worthRemembering":false}',
    conversationUrl: 'https://gemini.google.com/app/oneshot',
    timedOut: false,
  });
  await adapter.startSession('internal-oneshot', {
    model: 'gemini',
    workingDirectory: dir,
    internal: true,
    initialPrompt: '评估这条记忆',
  });
  const lastPrompt = calls[calls.length - 1].prompt;
  assert.equal(lastPrompt, '评估这条记忆');
  assert.doesNotMatch(lastPrompt, /ShineAI 本地工具协议/);
});

test('web-llm-tools surfaces Windows cmd.exe guidance and diagnostic hints on mkdir -p / python 49', async () => {
  const prompt = webTools.protocolPrompt('d:/AI/ShineAI');
  if (process.platform === 'win32') {
    assert.match(prompt, /Windows cmd\.exe/);
    assert.match(prompt, /会自动创建父目录/);
  }

  // Mock spawn returning exit code 49 on python
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-v8-tools-'));
  const rt = webTools.createToolRuntime({
    workspaceRoot: dir,
    permissionMode: 'full_auto',
    spawn: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = 99999;
      process.nextTick(() => child.emit('close', 49));
      return child;
    },
  });
  const res = await rt.run({ name: 'Bash', input: { command: 'python -I -c "print(1)"' } });
  assert.equal(res.isError, true);
  if (process.platform === 'win32') {
    assert.match(res.content, /WindowsApps stub/);
  }
});

test('main bundle, presets driver, and compact shell rules carry all resilience v8 guards idempotently', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src', 'main', 'index.js'), 'utf8');
  for (const marker of [
    '/* shine-v8-memory-no-user-pollute */',
    '/* shine-v8-eval-skip-web-llm */',
    '/* shine-v8-stale-stream-guard-exit */',
    '/* shine-v8-stale-stream-guard-catch */',
    '/* shine-v8-arm-watchdog */',
    '/* shine-v8-resume-arm-watchdog */',
    '/* shine-v8-rebuild-arm-watchdog */',
    '/* shine-v8-ps-utf8 */',
    '/* shine-v8-bash-gbk-bufs */',
    '/* shine-v8-bash-gbk-finalize */',
    '/* shine-v8-bash-gbk-data */',
    '/* shine-v8-a2e-win-env */',
    '/* shine-v8-claude-win-env */',
    '/* shine-v8-x1e-err-hint */',
    '/* shine-v8-claude-err-hint */',
    '/* shine-v8-abort-hung-recovery */',
  ]) {
    assert.ok(mainSrc.includes(marker), `missing resilience v8 marker in main/index.js: ${marker}`);
  }
  assert.equal(patchResilienceV8Main(mainSrc).changed, false, 'patchResilienceV8Main must be idempotent');

  const presetsSrc = fs.readFileSync(path.join(root, 'src', 'main', 'upstream108', 'presets.cjs'), 'utf8');
  assert.ok(presetsSrc.includes('/* shine-web-llm-tab-isolation */'));
  assert.ok(presetsSrc.includes('/* shine-web-llm-tab-lock */'));
  assert.ok(presetsSrc.includes('/* shine-web-llm-wait-extract-v10 */'));
  assert.ok(!presetsSrc.includes('a5()+0xafc8'), 'Web-LLM retry wait must not impose a 45s cap mid-generation');
  assert.equal(patchWebLlmDriverSource(presetsSrc).changed, false, 'patchWebLlmDriverSource must be idempotent');

  const zhShell = promptHygiene.buildCompactShellRules('zh');
  const enShell = promptHygiene.buildCompactShellRules('en');
  assert.match(zhShell, /49\/9009/);
  assert.match(enShell, /49\/9009/);
});

test('Claude recovery aborts hung attempts, continues to all maxAttempts before exhausting, and blocks late zombie retries', async () => {
  const recovery = require('../src/main/extensions/transient-stream-recovery.cjs');
  const timers = [];
  const aborted = [];
  const fallbacks = [];
  const emitted = [];
  let turnCompletes = 0;

  const ctrl = recovery.createRecoveryController({
    maxAttempts: 3,
    delays: [5, 10, 15],
    claudeResponseTimeoutMs: 50,
    setTimeout: (fn, ms) => { const h = { fn, ms, cancelled: false }; timers.push(h); return h; },
    clearTimeout: (h) => { if (h) h.cancelled = true; },
  });

  const sessionObj = { status: 'running', messages: [] };
  let streamOpen = true;
  const ctx = {
    sessions: new Map([['s-502', sessionObj]]),
    inputStreams: new Map([['s-502', { enqueue: () => streamOpen }]]),
    softAbortSessions: new Set(),
    abortHungRecovery: (id) => { aborted.push(id); streamOpen = false; },
    sendInternalAutoContinue: async (_id, prompt) => { fallbacks.push(prompt); },
    emit: (type, id, payload) => emitted.push({ type, id, payload }),
  };

  // Trigger HTTP 502 -> schedules Attempt 1/3
  assert.equal(
    ctrl.handleClaudeResult(ctx, 's-502', sessionObj, { is_error: true, result: 'API Error: 502 Bad Gateway' }, { emitTurnComplete: () => { turnCompletes += 1; } }),
    'scheduled',
  );
  // Attempt 1 dispatches, then hangs until responseTimer fires -> must abort AND advance to Attempt 2/3
  await timers[0].fn();
  assert.equal(timers[1].ms, 50);
  timers[1].fn();
  assert.equal(aborted.length, 1);
  assert.equal(ctrl.snapshot('s-502').exhausted, false);
  assert.equal(ctrl.snapshot('s-502').attempt, 2);

  // Attempt 2 dispatches via sendInternalAutoContinue (old stream was aborted), then hangs -> advances to Attempt 3/3
  await timers[2].fn();
  assert.equal(fallbacks.length, 1);
  timers[3].fn();
  assert.equal(aborted.length, 2);
  assert.equal(ctrl.snapshot('s-502').exhausted, false);
  assert.equal(ctrl.snapshot('s-502').attempt, 3);

  // Attempt 3 dispatches, then hangs -> exhausts cleanly after ALL 3 attempts
  await timers[4].fn();
  assert.equal(fallbacks.length, 2);
  timers[5].fn();
  assert.equal(aborted.length, 3);
  assert.equal(ctrl.snapshot('s-502').exhausted, true);
  assert.equal(ctrl.snapshot('s-502').active, false);
  assert.equal(sessionObj.status, 'waiting_input');
  assert.equal(turnCompletes, 1);
  assert.equal(sessionObj.messages.length, 1);
  assert.match(sessionObj.messages[0].content, /已自动重试 3 次/);

  // Late zombie 502 arriving after exhaustion must NOT schedule a 4th retry or flip status back to running
  const lateRes = ctrl.handleClaudeResult(ctx, 's-502', sessionObj, { is_error: true, result: 'API Error: 502 Bad Gateway' });
  assert.equal(lateRes, 'exhausted');
  assert.equal(ctrl.snapshot('s-502').active, false);
  assert.equal(sessionObj.status, 'waiting_input');
  assert.equal(sessionObj.messages.length, 1, 'must not emit duplicate exhausted notice');
});

test('WebLlmAdapter formats clean timeout notices without leaking conversation_url', async () => {
  const store = {
    enabled: true,
    riskAcknowledgedAt: '2026-01-01T00:00:00Z',
    sites: [{ id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app', enabled: true, isDefault: true }],
  };
  const replies = [
    {
      text: '',
      conversationUrl: 'https://gemini.google.com/app/timeout-empty',
      timedOut: true,
      note: '等待超时，下面是目前已生成的部分；可稍后用同一 conversation_url 再问「继续」',
    },
    {
      text: '已生成前半段代码',
      conversationUrl: 'https://gemini.google.com/app/timeout-empty',
      timedOut: true,
      note: '等待超时，下面是目前已生成的部分；可稍后用同一 conversation_url 再问「继续」',
    },
  ];
  const adapter = new WebLlmAdapter({
    getRuntime: () => ({
      storePath: 'dummy.json',
      ensurePort: async () => 9222,
      presets: {
        DEFAULT_MAX_CHARS: 100000,
        readStore: () => store,
        pickDefaultSite: (s) => s.sites[0],
        withPresetDefaults: (_p, site) => site,
        assertLength: () => {},
        askSite: async () => replies.shift(),
      },
    }),
  });
  const msgs = [];
  adapter.on('conversation-message', (_sid, msg) => msgs.push(msg));

  await adapter.startSession('t-out', { model: 'gemini', initialPrompt: '开始' });
  const emptyReply = msgs.filter((m) => m.role === 'assistant')[0].content;
  assert.match(emptyReply, /暂未抽取到新回复/);
  assert.doesNotMatch(emptyReply, /conversation_url/);
  assert.doesNotMatch(emptyReply, /下面是目前已生成的部分/);

  await adapter.sendMessage('t-out', '继续');
  const partialReply = msgs.filter((m) => m.role === 'assistant')[1].content;
  assert.match(partialReply, /已生成前半段代码/);
  assert.match(partialReply, /以上是目前已生成的部分/);
  assert.doesNotMatch(partialReply, /conversation_url/);
});

test('Codex transient reconnect bubbles are omitted in main bundle while exhaustion handling remains intact', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes('/* shine-v8-omit-codex-reconnecting */'), 'main must omit transient Reconnecting 1/5..4/5 system bubbles');
  assert.ok(mainSrc.includes('/* shine-v8-omit-codex-stream-error-bubble */'), 'main must omit transient stream_error 1/x system bubbles');
  assert.ok(!mainSrc.includes('⚠️ Codex 连接中断，正在重连'), 'transient Codex reconnecting bubble text must be removed from main');
  assert.ok(mainSrc.includes('this["finalizeReconnectFailureTurn"](e,t,r,l)'), 'exhausted reconnect (s >= o) must still trigger recovery/finalization');
  assert.ok(mainSrc.includes('/* shine-v8-win-npm-timeout */'), 'main must include Windows npm/npx timeout floor adjustment');
  assert.ok(mainSrc.includes('/* shine-v8-active-output-grace */'), 'main must include active-output foreground finishing grace');
  assert.equal(patchResilienceV8Main(mainSrc).changed, false, 'patch-resilience-v8 must remain idempotent');
});

test('apply_patch matches exact whole lines without mid-line collision and resolves ordered multi-hunk patches via lookahead', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-patch-disambig-'));
  const pathGuard = {
    assertPathAllowed: async (p) => path.resolve(dir, p),
    getAllowedRoots: () => [dir],
  };

  // Scenario 1 (Screenshot 3): top-level `requestAnimationFrame(frame);` must NOT collide with indented `  requestAnimationFrame(frame);`
  const mainJs = path.join(dir, 'main.js');
  fs.writeFileSync(mainJs, [
    'function frame(now) {',
    '  requestAnimationFrame(frame);',
    '  renderCurrent();',
    '}',
    'let uiTick = 0;',
    'requestAnimationFrame(frame);',
    'window.__whaleApp = {};',
  ].join('\n'), 'utf8');

  const patch1 = [
    '*** Begin Patch',
    `*** Update File: ${mainJs}`,
    '@@',
    ' requestAnimationFrame(frame);',
    '+renderCurrent();',
    '+document.body.classList.add("loaded");',
    '*** End Patch',
  ].join('\n');

  const res1 = await tolerantEdit.executeApplyPatch(pathGuard, { patch: patch1 });
  assert.match(res1, /Patch applied successfully/);
  const updatedMain = fs.readFileSync(mainJs, 'utf8');
  assert.match(updatedMain, /function frame\(now\) \{\n  requestAnimationFrame\(frame\);\n  renderCurrent\(\);/);
  assert.match(updatedMain, /let uiTick = 0;\nrequestAnimationFrame\(frame\);\nrenderCurrent\(\);\ndocument\.body\.classList\.add\("loaded"\);/);

  // Scenario 2 (Screenshot 2): multi-hunk patch where Hunk #1 hits a duplicated block and Hunk #2 uniquely anchors at the 2nd occurrence
  const whaleJs = path.join(dir, 'whale.js');
  fs.writeFileSync(whaleJs, [
    'function makeFinGeometry() {',
    '  const halfChord = 0.36;',
    '  const maxT = 0.115;',
    '}',
    'function sampleFinWorld() {',
    '  const yoff = -0.52;',
    '  const halfChord = 0.36;',
    '  const maxT = 0.115;',
    '}',
  ].join('\n'), 'utf8');

  const patch2 = [
    '*** Begin Patch',
    `*** Update File: ${whaleJs}`,
    '@@',
    '-  const halfChord = 0.36;',
    '+  const halfChord = 0.025;',
    '-  const maxT = 0.115;',
    '+  const maxT = 0.02;',
    '@@',
    '-  const yoff = -0.52;',
    '+  const yoff = -0.46;',
    '-  const halfChord = 0.36;',
    '+  const halfChord = 0.025;',
    '-  const maxT = 0.115;',
    '+  const maxT = 0.02;',
    '*** End Patch',
  ].join('\n');

  const res2 = await tolerantEdit.executeApplyPatch(pathGuard, { patch: patch2 });
  assert.match(res2, /Patch applied successfully/);
  const updatedWhale = fs.readFileSync(whaleJs, 'utf8');
  assert.equal((updatedWhale.match(/const halfChord = 0\.025;/g) || []).length, 2);
  assert.equal((updatedWhale.match(/const maxT = 0\.02;/g) || []).length, 2);
  assert.match(updatedWhale, /const yoff = -0\.46;/);

  // Scenario 4 (Screenshot 1): pure context-only anchor hunk (0 `-`, 0 `+`) scopes the
  // immediately following ambiguous hunk to its first match inside the anchored function/call
  // (reproduces textures.js `makeDropletTexture` -> `return tex;\n}` across 5 functions and
  // particles.js `plume-fine` -> `renderOrder: 4,\n  }));`).
  const texturesJs = path.join(dir, 'textures.js');
  fs.writeFileSync(texturesJs, [
    'export function makeBodyTexture() {',
    '  const tex = createTex();',
    '  return tex;',
    '}',
    'export function makeFlukeTexture() {',
    '  const tex = createTex();',
    '  return tex;',
    '}',
    'export function makeDropletTexture() {',
    '  const tex = createTex();',
    '  return tex;',
    '}',
    'export function makeMistTexture() {',
    '  const tex = createTex();',
    '  return tex;',
    '}',
    'export function makeFoamTexture() {',
    '  const tex = createTex();',
    '  return tex;',
    '}',
  ].join('\n'), 'utf8');

  const patchContextAnchor = [
    '*** Begin Patch',
    `*** Update File: ${texturesJs}`,
    '@@',
    ' export function makeDropletTexture() {',
    '@@',
    '   return tex;',
    ' }',
    '+',
    '+export function makeStreakTexture() {',
    '+  return createTex();',
    '+}',
    '*** End Patch',
  ].join('\n');

  const resContextAnchor = await tolerantEdit.executeApplyPatch(pathGuard, { patch: patchContextAnchor });
  assert.match(resContextAnchor, /Patch applied successfully/);
  const updatedTextures = fs.readFileSync(texturesJs, 'utf8');
  assert.match(
    updatedTextures,
    /export function makeDropletTexture\(\) \{\n  const tex = createTex\(\);\n  return tex;\n\}\n\nexport function makeStreakTexture\(\) \{\n  return createTex\(\);\n\}\nexport function makeMistTexture\(\)/,
  );
  assert.equal((updatedTextures.match(/makeStreakTexture/g) || []).length, 1);

  // Scenario 5: explicit `@@ <anchor>` header (both Codex and unified-diff header form)
  // resolves to the first matching block after the anchor even when later functions share the same tail.
  const patchHeaderAnchor = [
    '*** Begin Patch',
    `*** Update File: ${texturesJs}`,
    '@@ -10,4 +10,7 @@ export function makeMistTexture() {',
    '   return tex;',
    ' }',
    '+export function makeSprayTexture() {',
    '+  return createTex();',
    '+}',
    '*** End Patch',
  ].join('\n');

  const resHeaderAnchor = await tolerantEdit.executeApplyPatch(pathGuard, { patch: patchHeaderAnchor });
  assert.match(resHeaderAnchor, /Patch applied successfully/);
  const updatedTextures2 = fs.readFileSync(texturesJs, 'utf8');
  assert.match(
    updatedTextures2,
    /export function makeMistTexture\(\) \{\n  const tex = createTex\(\);\n  return tex;\n\}\nexport function makeSprayTexture\(\) \{\n  return createTex\(\);\n\}\nexport function makeFoamTexture\(\)/,
  );

  // Scenario 6: once a context-only anchor is consumed by a mutating hunk, a LATER unanchored
  // ambiguous hunk MUST still refuse to guess.
  const patchConsumedAnchor = [
    '*** Begin Patch',
    `*** Update File: ${texturesJs}`,
    '@@',
    ' export function makeBodyTexture() {',
    '@@',
    '-  return tex;',
    '+  return tex; // body',
    '@@',
    '-  return tex;',
    '+  return tex; // ambiguous',
    '*** End Patch',
  ].join('\n');

  await assert.rejects(
    () => tolerantEdit.executeApplyPatch(pathGuard, { patch: patchConsumedAnchor }),
    /matched \d+ locations/,
  );

  // Scenario 3: genuinely ambiguous patch (Hunk #2 comes AFTER both occurrences of Hunk #1) must STILL refuse to guess
  const ambigJs = path.join(dir, 'ambig.js');
  fs.writeFileSync(ambigJs, [
    'const x = 1;',
    'const a = 0;',
    'const x = 1;',
    'const tail = 9;',
  ].join('\n'), 'utf8');
  const patchAmbig = [
    '*** Begin Patch',
    `*** Update File: ${ambigJs}`,
    '@@',
    '-const x = 1;',
    '+const x = 2;',
    '@@',
    '-const tail = 9;',
    '+const tail = 10;',
    '*** End Patch',
  ].join('\n');
  await assert.rejects(
    () => tolerantEdit.executeApplyPatch(pathGuard, { patch: patchAmbig }),
    /matched 2 locations/,
  );

  // Scenario 7: duplicate `*** Update File` blocks targeting the SAME file within one patch
  // must compose sequentially in memory (never overwrite block #1 with a stale disk re-read)
  // AND roll back atomically leaving disk untouched if block #2 fails.
  const oceanJs = path.join(dir, 'ocean.js');
  const oceanOriginal = [
    'const f = 2 + Math.floor(rnd() * 13);',
    'vec3 cloudDark = vec3(0.045, 0.068, 0.088);',
    'vec3 cloudLit = vec3(0.95, 0.56, 0.34);',
    'col = mix(col, ccol, cover * 0.86);',
  ].join('\n');
  fs.writeFileSync(oceanJs, oceanOriginal, 'utf8');

  const patchSameFileTwice = [
    '*** Begin Patch',
    `*** Update File: ${oceanJs}`,
    '@@',
    '-const f = 2 + Math.floor(rnd() * 13);',
    '+const f = 4 + Math.floor(rnd() * 30);',
    `*** Update File: ${oceanJs}`,
    '@@',
    '-vec3 cloudLit = vec3(0.95, 0.56, 0.34);',
    '+vec3 cloudLit = vec3(0.82, 0.41, 0.21);',
    '*** End Patch',
  ].join('\n');

  const resSameFile = await tolerantEdit.executeApplyPatch(pathGuard, { patch: patchSameFileTwice });
  assert.match(resSameFile, /Patch applied successfully/);
  const updatedOcean = fs.readFileSync(oceanJs, 'utf8');
  assert.match(updatedOcean, /const f = 4 \+ Math\.floor\(rnd\(\) \* 30\);/, 'block #1 edit must be preserved');
  assert.match(updatedOcean, /vec3 cloudLit = vec3\(0\.82, 0\.41, 0\.21\);/, 'block #2 edit must also apply');

  // If block #2 fails on a mismatched hunk, block #1 must NOT be partially written to disk
  fs.writeFileSync(oceanJs, oceanOriginal, 'utf8');
  const patchSameFileRollback = [
    '*** Begin Patch',
    `*** Update File: ${oceanJs}`,
    '@@',
    '-const f = 2 + Math.floor(rnd() * 13);',
    '+const f = 99;',
    `*** Update File: ${oceanJs}`,
    '@@',
    '-vec3 cloudLit = vec3(0.70, 0.36, 0.20);',
    '+vec3 cloudLit = vec3(0.82, 0.41, 0.21);',
    '*** End Patch',
  ].join('\n');
  await assert.rejects(
    () => tolerantEdit.executeApplyPatch(pathGuard, { patch: patchSameFileRollback }),
    /Patch hunk #1 failed/,
  );
  assert.equal(fs.readFileSync(oceanJs, 'utf8'), oceanOriginal, 'disk must stay untouched when second block fails');
});

test('shell-encoding speeds up Windows npm/npx env, lifts short npm timeouts to 180s, and appends npm timeout hint', () => {
  const env = shellEncoding.normalizeWindowsPathEnv({ PATH: 'C:\\Windows\\System32' }, { platform: 'win32' });
  assert.equal(env.npm_config_audit, 'false');
  assert.equal(env.npm_config_fund, 'false');
  assert.equal(env.npm_config_update_notifier, 'false');
  assert.equal(env.npm_config_progress, 'false');
  assert.equal(env.npm_config_prefer_offline, 'true');

  // Explicit user override is respected
  const customEnv = shellEncoding.normalizeWindowsPathEnv({ PATH: 'C:\\bin', npm_config_audit: 'true' }, { platform: 'win32' });
  assert.equal(customEnv.npm_config_audit, 'true');

  // Short model timeout (60s) on npm/npx is lifted to 180s on Windows foreground
  assert.equal(
    shellEncoding.adjustShellTimeoutMs('npm view three version; npx playwright --version', 60000, false, { platform: 'win32' }),
    180000,
  );
  // Tiny test timeouts (<= 10s), background jobs, non-Windows, and non-pkg commands are untouched
  assert.equal(shellEncoding.adjustShellTimeoutMs('npm --version', 2000, false, { platform: 'win32' }), 2000);
  assert.equal(shellEncoding.adjustShellTimeoutMs('npm i three', 60000, true, { platform: 'win32' }), 60000);
  assert.equal(shellEncoding.adjustShellTimeoutMs('npm i three', 60000, false, { platform: 'linux' }), 60000);
  assert.equal(shellEncoding.adjustShellTimeoutMs('node -v', 60000, false, { platform: 'win32' }), 60000);

  // Timeout error hint on npm/npx
  const hinted = shellEncoding.appendShellErrorHint('Error: command timed out after 60000ms', {
    command: 'npx playwright --version',
    isError: true,
    platform: 'win32',
  });
  assert.match(hinted, /Windows 上单次 npm\/npx 进程启动较慢/);
  assert.match(hinted, /npx --no-install/);
  assert.doesNotMatch(hinted, /browser\.close/);

  // Targeted ffmpeg-static timeout hint (replaces generic npm retry hint)
  const ffmpegHint = shellEncoding.appendShellErrorHint('Error: command timed out after 290000ms', {
    command: 'cd whale-breach && npm i ffmpeg-static@5 >ffmpeg_install.log 2>&1',
    isError: true,
    platform: 'win32',
  });
  assert.match(ffmpegHint, /ffmpeg-static/);
  assert.match(ffmpegHint, /GitHub Releases/);
  assert.match(ffmpegHint, /MediaRecorder/);
  assert.doesNotMatch(ffmpegHint, /合并为单条 npm i/);

  // Targeted headless browser script timeout hint (orphaned Chrome pipe hold behind `| head`)
  const browserHint = shellEncoding.appendShellErrorHint('Error: command timed out after 180000ms', {
    command: "cat > log.mjs <<'EOF'\nconst browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' });\nEOF\nnode log.mjs 2>&1 | head -40",
    isError: true,
    platform: 'win32',
  });
  assert.match(browserHint, /browser\.close/);
  assert.match(browserHint, /process\.exit\(0\)/);
});
