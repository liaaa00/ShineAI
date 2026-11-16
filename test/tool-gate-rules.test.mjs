// 门禁规则表：逐条钉死"什么工具 + 什么参数 → 什么裁决"。
// 取向保守：写操作 ask、只读 allow、系统级不可逆 deny、未知工具 ask。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const gate = require('../src/main/extensions/tool-gate-policy.cjs');

const verdict = (tool, input) => gate.ruleDecision(tool, input).decision;

test('写文件类工具一律 ask，并带上目标路径', () => {
  for (const tool of ['Write', 'Edit', 'MultiEdit', 'write_file', 'edit_file', 'create_file']) {
    assert.equal(verdict(tool, { file_path: 'd:/AI/x.ts' }), 'ask', tool);
  }
  assert.match(gate.ruleDecision('Write', { file_path: 'd:/AI/x.ts' }).reason, /x\.ts/);
});

test('只读工具直接放行', () => {
  for (const tool of ['Read', 'Grep', 'Glob', 'WebFetch', 'TodoWrite']) {
    assert.equal(verdict(tool, {}), 'allow', tool);
  }
});

test('只读 shell 放行，git 只读子命令放行，其他 git 子命令要问', () => {
  assert.equal(verdict('Bash', { command: 'ls -la' }), 'allow');
  assert.equal(verdict('Bash', { command: 'rg "foo" src/' }), 'allow');
  assert.equal(verdict('Bash', { command: 'git status' }), 'allow');
  assert.equal(verdict('Bash', { command: 'git diff HEAD~1' }), 'allow');
  assert.equal(verdict('Bash', { command: 'git push origin main' }), 'ask');
});

test('危险但不至于系统级：ask（推送、硬重置、删库、递归删除、发布）', () => {
  const cases = [
    'git push --force',
    'git reset --hard HEAD~3',
    'git clean -fd',
    'psql -c "DROP TABLE users"',
    'npm publish',
    'rm -rf ./dist',
  ];
  for (const command of cases) assert.equal(verdict('Bash', { command }), 'ask', command);
});

test('系统级不可逆：deny，且不能靠"允许一次"绕过', () => {
  const cases = ['mkfs.ext4 sda1', 'format c:', 'reg delete HKLM\\Software\\X', 'diskpart'];
  for (const command of cases) assert.equal(verdict('Bash', { command }), 'deny', command);
  const decided = gate.evaluateToolRule('Bash', { command: 'format c:' });
  assert.equal(decided.allow, false);
  assert.equal(decided.decision, 'deny');
});

test('未知工具兜底 ask，绝不默认放行', () => {
  assert.equal(verdict('SomeUnknownTool', {}), 'ask');
  assert.equal(verdict('', {}), 'ask');
});

test('规则与其他策略来源聚合时，deny 依然最优先', () => {
  const merged = gate.evaluateToolRule('Read', {}, ['deny']);
  assert.equal(merged.decision, 'deny');
  assert.equal(merged.allow, false);
  const granted = gate.evaluateToolRule('Read', {}, ['allow']);
  assert.equal(granted.decision, 'allow');
});

test('串联命令只按第一段判只读，避免后段破坏被当成只读', () => {
  assert.equal(verdict('Bash', { command: 'ls && rm -rf ./build' }), 'ask');
  assert.equal(verdict('Bash', { command: 'git status | head -20' }), 'allow');
});
