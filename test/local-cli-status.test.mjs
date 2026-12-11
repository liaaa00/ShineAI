import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cli = require('../src/main/extensions/local-cli-status.cjs');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('only CLI-backed adapters are probed', () => {
  assert.equal(cli.isLocalCliProvider({ adapterType: 'claude-sdk' }), true);
  assert.equal(cli.isLocalCliProvider({ adapterType: 'codex-appserver' }), true);
  assert.equal(cli.isLocalCliProvider({ adapterType: 'openai-api' }), false);
  assert.equal(cli.isLocalCliProvider({}), false);
  assert.equal(cli.isLocalCliProvider(null), false);
});

test('explicit command wins over the adapter default', () => {
  assert.equal(cli.cliCommand({ adapterType: 'claude-sdk' }), 'claude');
  assert.equal(cli.cliCommand({ adapterType: 'codex-appserver', command: '  my-codex  ' }), 'my-codex');
  assert.equal(cli.cliCommand({ adapterType: 'cursor-acp' }), '');
});

test('signature changes when the provider configuration changes', () => {
  const base = { adapterType: 'claude-sdk', command: 'claude' };
  assert.equal(cli.signatureOf(base), cli.signatureOf({ ...base }));
  assert.notEqual(cli.signatureOf(base), cli.signatureOf({ ...base, executablePath: '/tmp/claude' }));
  assert.notEqual(cli.signatureOf(base), cli.signatureOf({ ...base, command: 'other' }));
});

test('a manual absolute path resolves only when a real executable exists', t => {
  const dir = tempDir(t);
  const script = path.join(dir, 'claude');
  fs.writeFileSync(script, '#!/bin/sh\necho 1.2.3\n');
  fs.chmodSync(script, 0o755);
  assert.equal(cli.existingExecutable(script), script);
  assert.equal(cli.existingExecutable(path.join(dir, 'missing')), null);
  // A directory is not an executable.
  assert.equal(cli.existingExecutable(dir), null);
});

test('PATH search finds an executable and ignores directories', t => {
  const dir = tempDir(t);
  const name = process.platform === 'win32' ? 'shine-cli-probe.cmd' : 'shine-cli-probe';
  const file = path.join(dir, name);
  if (process.platform === 'win32') {
    // npm global installs place an extensionless POSIX shim next to the .cmd wrapper;
    // Windows PATH resolution must pick the executable PATHEXT wrapper, not the shim.
    fs.writeFileSync(path.join(dir, 'shine-cli-probe'), '#!/bin/sh\necho shim\n');
  }
  fs.writeFileSync(file, process.platform === 'win32' ? '@echo 9.9.9\r\n' : '#!/bin/sh\necho 9.9.9\n');
  if (process.platform !== 'win32') fs.chmodSync(file, 0o755);
  const env = { PATH: dir, PATHEXT: '.EXE;.CMD;.BAT' };
  const found = cli.searchPath(process.platform === 'win32' ? 'shine-cli-probe' : 'shine-cli-probe', env);
  assert.equal(found, file, 'expected the probe binary to be found on PATH');
  assert.equal(cli.searchPath('definitely-not-installed-cli', env), null);
});

test('status reports missing when no command can be resolved', async () => {
  const status = await cli.buildStatus({ id: 'p1', adapterType: 'cursor-acp' });
  assert.equal(status.providerId, 'p1');
  assert.equal(status.state, 'missing');
  assert.equal(status.resolvedPath, null);
  assert.equal(status.version, null);
  assert.equal(status.source, 'auto');
});

test('an unusable manual path is reported as invalid, not missing', async () => {
  const status = await cli.buildStatus({ id: 'p2', adapterType: 'claude-sdk', executablePath: '/nonexistent/claude' });
  assert.equal(status.state, 'invalid');
  assert.equal(status.source, 'manual');
  assert.equal(status.resolvedPath, '/nonexistent/claude');
});

test('an executable manual path becomes available', async t => {
  const dir = tempDir(t);
  const name = process.platform === 'win32' ? 'claude.cmd' : 'claude';
  const file = path.join(dir, name);
  fs.writeFileSync(file, process.platform === 'win32' ? '@echo 2.0.1\r\n' : '#!/bin/sh\necho 2.0.1\n');
  if (process.platform !== 'win32') fs.chmodSync(file, 0o755);
  const status = await cli.buildStatus({ id: 'p3', adapterType: 'claude-sdk', executablePath: file });
  assert.equal(status.state, 'available');
  assert.equal(status.resolvedPath, file);
  assert.equal(status.versionStatus, 'detected');
  assert.equal(status.version, '2.0.1');
});

test('a CLI that exits non-zero without a version banner is reported as error, not available', async t => {
  const dir = tempDir(t);
  const script = path.join(dir, 'broken-cli.js');
  fs.writeFileSync(script, 'console.error("missing runtime dependency"); process.exit(1);\n');
  const status = await cli.buildStatus({ id: 'p4', adapterType: 'codex-appserver', executablePath: script });
  assert.equal(status.state, 'error');
  assert.equal(status.resolvedPath, script);
  assert.equal(status.version, null);
  assert.equal(status.versionStatus, 'failed');
  assert.equal(status.exitCode, 1);
  assert.match(status.reason, /退出码 1/);
  assert.match(status.reason, /missing runtime dependency/);
});

test('a CLI that exits 0 without printing a version stays available with unknown version', async t => {
  const dir = tempDir(t);
  const script = path.join(dir, 'silent-cli.js');
  fs.writeFileSync(script, 'process.exit(0);\n');
  const status = await cli.buildStatus({ id: 'p5', adapterType: 'claude-sdk', executablePath: script });
  assert.equal(status.state, 'available');
  assert.equal(status.version, null);
  assert.equal(status.versionStatus, 'unknown');
  assert.equal(status.exitCode, 0);
});

test('a CLI that rejects --version with an unknown-option message is not falsely marked failed', async t => {
  const dir = tempDir(t);
  const script = path.join(dir, 'no-version-flag.js');
  fs.writeFileSync(script, 'console.error("Usage: demo <command>\\nUnknown option: --version"); process.exit(2);\n');
  const status = await cli.buildStatus({ id: 'p6', adapterType: 'cursor-acp', executablePath: script });
  assert.equal(status.state, 'available');
  assert.equal(status.version, null);
  assert.equal(status.versionStatus, 'unknown');
  assert.equal(status.exitCode, 2);
});

test('bundled CLI resolution detects claude-sdk and codex-appserver without relying on system PATH', async () => {
  for (const adapterType of ['claude-sdk', 'codex-appserver']) {
    const resolved = cli.resolveBundledCli(adapterType);
    assert.ok(resolved, `${adapterType} bundled CLI resolves on disk`);
    const status = await cli.buildStatus({ id: `bundled-${adapterType}`, adapterType });
    assert.equal(status.state, 'available');
    assert.equal(status.source, 'bundled');
    assert.equal(status.bundled, true);
    assert.ok(status.version, `${adapterType} reports detected version`);
  }
});
