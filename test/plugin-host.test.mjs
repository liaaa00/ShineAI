// P0：插件宿主的加载/卸载行为（不启动 Electron，直接用 vendored cordis）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const host = require('../src/main/runtime/plugin-host.cjs');

function tempPluginDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-plugins-'));
  for (const [name, source] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), source);
  return dir;
}

test('startPluginHost: 加载插件、依赖就绪、apply 生效', async () => {
  const dir = tempPluginDir({
    'a-greeter.mjs': `
export const name = 'greeter'
export const inject = ['log']
export function apply(ctx) {
  ctx.effect(() => { ctx.log.info('greeter up'); return () => ctx.log.info('greeter down') })
}`,
  });
  const lines = [];
  const original = { log: console.log, warn: console.warn };
  console.log = (...args) => lines.push(args.join(' '));
  console.warn = (...args) => lines.push(args.join(' '));
  try {
    const result = await host.startPluginHost({ pluginDir: dir, env: {} });
    assert.equal(result.ok, true);
    assert.deepEqual(result.loaded, ['greeter']);
    assert.ok(lines.some((line) => line.includes('greeter up')), `expected greeter up in ${JSON.stringify(lines)}`);
    const stopped = await host.stopPluginHost();
    assert.equal(stopped.stopped, true);
    assert.ok(lines.some((line) => line.includes('greeter down')), 'dispose 必须执行');
  } finally {
    console.log = original.log;
    console.warn = original.warn;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startPluginHost: 一个插件抛错不影响其他插件，也不抛给调用方', async () => {
  const dir = tempPluginDir({
    'a-broken.mjs': `export function apply() { throw new Error('boom') }`,
    'b-good.mjs': `export const inject = ['log']\nexport function apply(ctx) { ctx.effect(() => { ctx.log.info('good up'); return () => {} }) }`,
  });
  const lines = [];
  const original = { log: console.log, warn: console.warn };
  console.log = (...args) => lines.push(args.join(' '));
  console.warn = (...args) => lines.push(args.join(' '));
  try {
    const result = await host.startPluginHost({ pluginDir: dir, env: {} });
    assert.equal(result.ok, true);
    // apply 在 cordis 内部异步执行，抛错不会冒泡到这里；关键是宿主仍然成功、好插件仍在。
    assert.equal(result.ok, true);
    assert.ok(result.loaded.includes('b-good'), JSON.stringify(result.loaded));
    await host.stopPluginHost();
  } finally {
    console.log = original.log;
    console.warn = original.warn;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startPluginHost: SHINEAI_PLUGINS=0 时整体跳过；重复启动是幂等的', async () => {
  const skipped = await host.startPluginHost({ env: { SHINEAI_PLUGINS: '0' } });
  assert.equal(skipped.skipped, true);
  const first = await host.startPluginHost({ pluginDir: tempPluginDir({}), env: {} });
  assert.equal(first.ok, true);
  const second = await host.startPluginHost({ pluginDir: tempPluginDir({}), env: {} });
  assert.equal(second.already, true, '第二次启动应复用已有宿主');
  await host.stopPluginHost();
});

test('startPluginHost: SHINEAI_PLUGINS_DISABLED 按插件 id 跳过，不影响其他插件', async () => {
  const dir = tempPluginDir({
    'a-resident.mjs': `export const name = 'resident'\nexport function apply() {}`,
    'b-image.mjs': `export const name = 'image'\nexport function apply() {}`,
  });
  try {
    const result = await host.startPluginHost({ pluginDir: dir, env: { SHINEAI_PLUGINS_DISABLED: 'resident' } });
    assert.deepEqual(result.loaded, ['image']);
    assert.deepEqual(result.skipped, ['resident']);
    await host.stopPluginHost();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startPluginHost: plugins.json 的 disabled 与 env 取并集', async () => {
  const dir = tempPluginDir({
    'a-resident.mjs': `export const name = 'resident'\nexport function apply() {}`,
    'b-pet.mjs': `export const name = 'pet'\nexport function apply() {}`,
    'c-image.mjs': `export const name = 'image'\nexport function apply() {}`,
  });
  fs.writeFileSync(path.join(dir, 'plugins.json'), JSON.stringify({ disabled: ['pet'] }));
  try {
    const result = await host.startPluginHost({ pluginDir: dir, env: { SHINEAI_PLUGINS_DISABLED: 'resident' } });
    assert.deepEqual(result.loaded, ['image']);
    assert.deepEqual(result.skipped.sort(), ['pet', 'resident']);
    await host.stopPluginHost();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startPluginHost: 已禁用插件在 import 前即被跳过，不执行顶层副作用', async () => {
  const dir = tempPluginDir({
    'a-side-effect.mjs': `
import fs from 'node:fs'
export const name = 'noisy'
fs.writeFileSync(new URL('./imported.flag', import.meta.url), 'ran')
export function apply() {}`,
    'b-clean.mjs': `export const name = 'clean'\nexport function apply() {}`,
  });
  try {
    const result = await host.startPluginHost({ pluginDir: dir, env: { SHINEAI_PLUGINS_DISABLED: 'noisy' } });
    assert.deepEqual(result.loaded, ['clean']);
    assert.deepEqual(result.skipped, ['noisy']);
    assert.equal(fs.existsSync(path.join(dir, 'imported.flag')), false, '禁用插件的顶层代码不应执行');
    await host.stopPluginHost();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sessions/team 服务 invoke 明确区分 unavailable、unsupported 与 ok', async () => {
  const prevManager = globalThis.__shineaiSessionManager;
  const prevCtx = globalThis.__shineaiAppContext;
  try {
    globalThis.__shineaiSessionManager = null;
    globalThis.__shineaiAppContext = null;
    const sessions = host.createSessionsService();
    const team = host.createTeamService();

    assert.equal(sessions.status, 'unavailable');
    assert.equal(sessions.invoke('createSession', {}).status, 'unavailable');
    assert.equal(team.status, 'unavailable');
    assert.equal(team.invoke('startTeam', {}).status, 'unavailable');

    globalThis.__shineaiSessionManager = {
      sessions: new Map(),
      createSession: () => undefined,
      sendMessage: async () => 'sent',
    };
    globalThis.__shineaiAppContext = {
      teamManager: {
        startTeam: () => ({ id: 't1' }),
      },
    };

    assert.equal(sessions.status, 'ready');
    assert.equal(sessions.supports('createSession'), true);
    assert.equal(sessions.supports('nonExistentMethod'), false);
    assert.deepEqual(sessions.invoke('createSession', {}), {
      ok: true,
      status: 'ok',
      method: 'createSession',
      value: undefined,
    });
    assert.equal(sessions.invoke('nonExistentMethod').status, 'unsupported');
    assert.equal((await sessions.invoke('sendMessage', 's1', 'hi')).value, 'sent');
    assert.equal(team.invoke('startTeam', {}).status, 'ok');
    assert.equal(team.invoke('missingAction').status, 'unsupported');
  } finally {
    globalThis.__shineaiSessionManager = prevManager;
    globalThis.__shineaiAppContext = prevCtx;
  }
});

test('adapter-claude-code 自测并行出现用户会话时只清理自测会话，不误杀用户会话', async () => {
  const { runAdapterSmoke } = await import('../src/main/plugins/adapter-claude-code.mjs');
  const prevManager = globalThis.__shineaiSessionManager;
  const live = new Map([
    ['existing-1', { id: 'existing-1', name: '旧会话', config: { workingDirectory: 'D:/work/old' } }],
  ]);
  const terminatedIds = [];
  try {
    globalThis.__shineaiSessionManager = {
      sessions: live,
      createSession(config) {
        // 模拟用户几乎同时新建了自己的会话，且先于自测会话进入列表；createSession 返回 undefined。
        live.set('user-new-1', { id: 'user-new-1', name: '用户的真实会话', config: { workingDirectory: 'D:/work/user' } });
        live.set('smoke-new-2', { id: 'smoke-new-2', name: config.name, config: { workingDirectory: config.workingDirectory } });
        return undefined;
      },
      sendMessage() {},
      terminateSession(id) {
        terminatedIds.push(id);
        live.delete(id);
      },
    };
    const sessions = host.createSessionsService();
    const outcome = await runAdapterSmoke({
      sessions,
      log: { info: () => {}, warn: () => {} },
    });
    assert.equal(outcome.status, 'ok');
    assert.equal(outcome.createdId, 'smoke-new-2');
    assert.equal(outcome.terminated, true);
    assert.deepEqual(terminatedIds, ['smoke-new-2']);
    assert.equal(live.has('user-new-1'), true, '用户并行新建的会话必须保留');
    assert.equal(live.has('existing-1'), true);
  } finally {
    globalThis.__shineaiSessionManager = prevManager;
  }
});

test('adapter-claude-code 自测无法唯一确认会话归属时跳过清理，不误杀用户会话', async () => {
  const { runAdapterSmoke } = await import('../src/main/plugins/adapter-claude-code.mjs');
  const prevManager = globalThis.__shineaiSessionManager;
  const live = new Map();
  const terminatedIds = [];
  try {
    globalThis.__shineaiSessionManager = {
      sessions: live,
      createSession() {
        // 仅出现一个与自测标识和临时目录均无关的用户会话。
        live.set('user-only', { id: 'user-only', name: '用户任务', config: { workingDirectory: 'D:/work/other' } });
        return undefined;
      },
      sendMessage() {},
      terminateSession(id) {
        terminatedIds.push(id);
        live.delete(id);
      },
    };
    const sessions = host.createSessionsService();
    const outcome = await runAdapterSmoke({
      sessions,
      log: { info: () => {}, warn: () => {} },
    });
    assert.equal(outcome.status, 'unverified-id');
    assert.equal(outcome.createdId, null);
    assert.equal(outcome.terminated, false);
    assert.deepEqual(terminatedIds, []);
    assert.equal(live.has('user-only'), true);
  } finally {
    globalThis.__shineaiSessionManager = prevManager;
  }
});
