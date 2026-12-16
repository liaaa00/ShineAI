import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCommandSummary } from '../src/renderer/assets/dev-tool-summary.mjs';
import { formatOperationStepLabel } from '../src/renderer/assets/dev-task-progress.mjs';

test('formatCommandSummary strips long Windows executable prefixes and shell wrappers so commands stay distinct', () => {
  const c1 = '"C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps\\python3.exe" parse_a.py --sheet 1';
  const c2 = '"C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WindowsApps\\python3.exe" parse_b.py --sheet 2';
  const s1 = formatCommandSummary(c1);
  const s2 = formatCommandSummary(c2);
  assert.equal(s1, 'python3.exe parse_a.py --sheet 1');
  assert.equal(s2, 'python3.exe parse_b.py --sheet 2');
  assert.notEqual(s1, s2);

  const ps = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "C:\\Users\\Asus\\AppData\\Local\\Microsoft\\WinGet\\node.exe verify.mjs"';
  assert.equal(formatCommandSummary(ps), 'node.exe verify.mjs');

  assert.equal(formatOperationStepLabel({ name: 'Bash', input: { command: c1 } }, true), '执行命令 · python3.exe parse_a.py --sheet 1');
  assert.equal(formatOperationStepLabel({ name: 'Bash', input: { command: c2 } }, true), '执行命令 · python3.exe parse_b.py --sheet 2');
});
