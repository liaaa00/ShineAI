const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  isJsCliPath,
  resolveSdkBundledCliPath,
  buildCliSpawnSpec,
  resolveSdkModuleEntry,
  loadBundledClaudeSdk,
} = require('../src/main/extensions/claude-bundled-cli.cjs');

test('resolveSdkBundledCliPath prefers native platform binary and falls back to legacy cli.js', () => {
  const root = path.resolve(__dirname, '..');
  const resolved = resolveSdkBundledCliPath({ cwd: root });
  assert.ok(resolved, 'must resolve bundled Claude CLI in workspace');
  assert.equal(fs.existsSync(resolved), true);
  if (process.platform === 'win32') {
    assert.match(resolved.toLowerCase(), /@anthropic-ai[\\/]claude-agent-sdk-win32-x64[\\/]claude\.exe$/);
  }

  const fakeNative = path.resolve('/app/node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe');
  const fakeLegacy = path.resolve('/app/node_modules/@anthropic-ai/claude-agent-sdk/cli.js');
  const existing = new Set([fakeNative, fakeLegacy]);
  const pickNative = resolveSdkBundledCliPath({
    platform: 'win32',
    arch: 'x64',
    cwd: '/app',
    dirname: '/app/src/main/extensions',
    resourcesPath: '',
    resolve: () => { throw new Error('skip'); },
    existsSync: (p) => existing.has(path.resolve(p)),
  });
  assert.equal(pickNative, fakeNative);

  existing.delete(fakeNative);
  const pickLegacy = resolveSdkBundledCliPath({
    platform: 'win32',
    arch: 'x64',
    cwd: '/app',
    dirname: '/app/src/main/extensions',
    resourcesPath: '',
    resolve: () => { throw new Error('skip'); },
    existsSync: (p) => existing.has(path.resolve(p)),
  });
  assert.equal(pickLegacy, fakeLegacy);
});

test('buildCliSpawnSpec runs native binaries directly without ELECTRON_RUN_AS_NODE and JS CLIs via node', () => {
  assert.equal(isJsCliPath('D:/a/cli.js'), true);
  assert.equal(isJsCliPath('D:/a/claude.exe'), false);

  const nativeSpec = buildCliSpawnSpec('D:/a/claude.exe', ['auth', 'login'], {
    env: { FOO: '1', ELECTRON_RUN_AS_NODE: '1' },
    nodeExecutable: 'D:/electron.exe',
    electronAsNode: true,
  });
  assert.equal(nativeSpec.command, 'D:/a/claude.exe');
  assert.deepEqual(nativeSpec.args, ['auth', 'login']);
  assert.equal(nativeSpec.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(nativeSpec.isJs, false);

  const jsSpec = buildCliSpawnSpec('D:/a/cli.js', ['auth', 'login'], {
    env: { FOO: '1' },
    nodeExecutable: 'D:/electron.exe',
    electronAsNode: true,
  });
  assert.equal(jsSpec.command, 'D:/electron.exe');
  assert.deepEqual(jsSpec.args, ['D:/a/cli.js', 'auth', 'login']);
  assert.equal(jsSpec.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(jsSpec.isJs, true);
});

test('loadBundledClaudeSdk loads upgraded @anthropic-ai/claude-agent-sdk sdk.mjs with query export', async () => {
  const entry = resolveSdkModuleEntry({ cwd: path.resolve(__dirname, '..') });
  assert.ok(entry && entry.endsWith('sdk.mjs'), 'should locate sdk.mjs: ' + entry);
  const sdk = await loadBundledClaudeSdk(() => { throw new Error('fallback should not be called'); });
  assert.equal(typeof sdk.query, 'function');
});
