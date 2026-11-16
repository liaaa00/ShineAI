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
