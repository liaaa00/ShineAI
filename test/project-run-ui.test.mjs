import test from 'node:test';
import assert from 'node:assert/strict';
import {
  projectRunKey,
  isPreferredCandidate,
  sortScanCandidates,
  runStateOf,
  stripAnsi,
  tailPlainText,
  clipName,
} from '../src/renderer/assets/dev-project-run.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { shellArgsForCommand } = require('../src/main/extensions/project-run.cjs');

test('projectRunKey normalises separators and strips the worktree suffix', () => {
  assert.equal(projectRunKey('D:\\a\\b\\'), 'D:/a/b');
  assert.equal(projectRunKey('D:\\a\\b\\.shineai-worktrees\\f'), 'D:/a/b');
  assert.equal(projectRunKey(''), '');
});

test('preferred candidates sort first but nothing is dropped', () => {
  const list = [{ name: 'lint' }, { name: 'dev' }, { name: 'App · http' }, { name: 'test' }];
  const sorted = sortScanCandidates(list);
  assert.equal(sorted.length, 4);
  assert.ok(isPreferredCandidate(sorted[0]));
  assert.ok(isPreferredCandidate(sorted[1]));
});

test('run state comes only from the real exit code', () => {
  assert.equal(runStateOf([], undefined), 'idle');
  assert.equal(runStateOf([{ id: 't', exitCode: undefined }], 't'), 'running');
  assert.equal(runStateOf([{ id: 't', exitCode: 0 }], 't'), 'ok');
  assert.equal(runStateOf([{ id: 't', exitCode: 1 }], 't'), 'failed');
  // A stopped run keeps a non-zero exit code but is not reported as a failure.
  assert.equal(runStateOf([{ id: 't', exitCode: 130 }], 't', { t: true }), 'stopped');
  // A tab that no longer exists reports idle rather than a stale result.
  assert.equal(runStateOf([], 'gone'), 'idle');
});

test('ANSI escapes are removed before quoting output to the model', () => {
  assert.equal(stripAnsi('\u001b[31merror\u001b[0m ok'), 'error ok');
  assert.equal(stripAnsi('progress\u001b[2Kdone'), 'progressdone');
});

test('tailPlainText keeps the tail and trims blank lines', () => {
  const text = tailPlainText(['a\n', 'b\n', '\n', 'c\n', '\n'], 60);
  assert.equal(text, 'a\nb\n\nc');
  const limited = tailPlainText(['1\n2\n3\n4\n5\n'], 2);
  assert.equal(limited, '4\n5');
  assert.equal(tailPlainText([]), '');
});

test('shell args follow the resolved shell family', () => {
  // Signature is (command, shellPath): the command comes first.
  assert.deepEqual(shellArgsForCommand('npm run dev', 'C:\\Windows\\System32\\cmd.exe'), ['/d', '/s', '/c', '"npm run dev"']);
  // PowerShell does not understand cmd's /d /s /c and needs -Command.
  assert.deepEqual(shellArgsForCommand('npm run dev', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-Command', 'npm run dev']);
  assert.deepEqual(shellArgsForCommand('npm run dev', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'), ['-NoProfile', '-Command', 'npm run dev']);
  assert.deepEqual(shellArgsForCommand('npm run dev', 'C:\\Program Files\\Git\\bin\\bash.exe'), ['-lc', 'npm run dev']);
  assert.deepEqual(shellArgsForCommand('   ', 'C:\\Windows\\System32\\cmd.exe'), []);
});

test('clipName trims and caps at the same limit the store enforces', () => {
  assert.equal(clipName('  dev  '), 'dev');
  assert.equal(clipName('x'.repeat(100)).length, 60);
});
