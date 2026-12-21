import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { patchBashCommandGuard } from '../scripts/patch-bash-command-guard.mjs';

const require = createRequire(import.meta.url);
const {
  assertSafeBashCommand,
  splitShellSegments,
} = require('../src/main/extensions/bash-command-guard.cjs');

const HOST_PIDS = [10616, 4000];

test('splitShellSegments splits chained commands while preserving quotes and fd redirects', () => {
  const segs = splitShellSegments(
    'taskkill //F //PID 32508 //T 2>&1 | head -5; sleep 1; cd "c:/Users/Asus/ShineAI/scratch/20261219/proj" && ps -W | rg -c "node.exe"',
  );
  assert.deepEqual(segs, [
    'taskkill //F //PID 32508 //T 2>&1',
    'head -5',
    'sleep 1',
    'cd "c:/Users/Asus/ShineAI/scratch/20261219/proj"',
    'ps -W',
    'rg -c "node.exe"',
  ]);
});

test('allows killing child worker PIDs even when chained commands mention ShineAI workspace paths', () => {
  // Exact real-world command that previously triggered a false positive:
  assert.doesNotThrow(() =>
    assertSafeBashCommand(
      'taskkill //F //PID 32508 //T 2>&1 | head -5; sleep 1; cd "c:/Users/Asus/ShineAI/scratch/20261219-134913-9e7icq/whale-breach-cinematic" && ps -W 2>/dev/null | rg -c "node.exe"',
      { hostPids: HOST_PIDS },
    ),
  );
  assert.doesNotThrow(() =>
    assertSafeBashCommand('kill -9 32508; cd "c:/Users/Asus/ShineAI/scratch/proj" && ls', { hostPids: HOST_PIDS }),
  );
  assert.doesNotThrow(() =>
    assertSafeBashCommand('taskkill /F /IM node.exe && cd "c:/Users/Asus/ShineAI/scratch/proj"', { hostPids: HOST_PIDS }),
  );
  assert.doesNotThrow(() =>
    assertSafeBashCommand('pkill -f "c:/Users/Asus/ShineAI/scratch/proj/render.mjs"', { hostPids: HOST_PIDS }),
  );
  assert.doesNotThrow(() =>
    assertSafeBashCommand('git log --format=%H "c:/Users/Asus/ShineAI/scratch/proj"', { hostPids: HOST_PIDS }),
  );
});

test('blocks genuine attempts to kill ShineAI/Electron host process or dangerous system commands', () => {
  for (const dangerous of [
    'taskkill /F /IM ShineAI.exe',
    'taskkill //F //IM electron.exe',
    'taskkill /F /PID 10616 /T',
    'taskkill //F //PID 10616 //T',
    'kill -9 10616',
    'kill 4000',
    'kill $(pgrep electron)',
    'pkill -f Electron',
    'pkill -9 ShineAI',
    'killall Electron',
    'Stop-Process -Name ShineAI -Force',
    'Stop-Process -Id 10616 -Force',
  ]) {
    assert.throws(
      () => assertSafeBashCommand(dangerous, { hostPids: HOST_PIDS }),
      /禁止 kill ShineAI\/Electron 宿主进程/,
      `must block: ${dangerous}`,
    );
  }

  assert.throws(() => assertSafeBashCommand('rm -rf /', { hostPids: HOST_PIDS }), /破坏整个文件系统/);
  assert.throws(() => assertSafeBashCommand('format C:', { hostPids: HOST_PIDS }), /破坏整个文件系统/);
  assert.throws(() => assertSafeBashCommand('shutdown /r /t 0', { hostPids: HOST_PIDS }), /关机\/重启/);
  assert.throws(() => assertSafeBashCommand('sudo reboot', { hostPids: HOST_PIDS }), /关机\/重启/);
});

test('patch-bash-command-guard is applied to main bundle and idempotent', () => {
  assert.equal(patchBashCommandGuard(), false, 'patch-bash-command-guard must be idempotent');
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  assert.ok(main.includes('/* shine-bash-command-guard */'));
  assert.ok(main.includes('/* shine-bash-polling-hint */'));
});
