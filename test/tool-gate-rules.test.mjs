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

// --- 2026-11-16 按真实调用回放后的修正 ---

test('解释器与包管理器不再被当成只读（否则等于绕过门禁）', () => {
  assert.equal(verdict('Bash', { command: 'node scripts/build.mjs' }), 'ask');
  assert.equal(verdict('Bash', { command: 'python tool.py' }), 'ask');
  assert.equal(verdict('Bash', { command: 'npm install lodash' }), 'ask');
  assert.equal(verdict('Bash', { command: 'pnpm add -D vite' }), 'ask');
});

test('包管理器的安全子命令放行（真实使用里最多的一类）', () => {
  assert.equal(verdict('Bash', { command: 'npm test' }), 'allow');
  assert.equal(verdict('Bash', { command: 'npm ls --depth=0' }), 'allow');
  assert.equal(verdict('Bash', { command: 'npm run build' }), 'allow');
  assert.equal(verdict('Bash', { command: 'pnpm run check' }), 'allow');
});

test('cd / export 前缀不制造噪声，但后段仍要判定', () => {
  assert.equal(verdict('Bash', { command: 'cd d:/AI/ShineAI && git status' }), 'allow');
  assert.equal(verdict('Bash', { command: 'cd /tmp && export A=1 && ls -la' }), 'allow');
  assert.equal(verdict('Bash', { command: 'cd /tmp && rm -rf build' }), 'ask');
  assert.equal(verdict('Bash', { command: 'cd /tmp && node x.mjs' }), 'ask');
});

test('任一后段危险，整条都要问（不能被首段的只读掩护）', () => {
  assert.equal(verdict('Bash', { command: 'ls -la && curl -X POST http://x' }), 'ask');
  assert.equal(verdict('Bash', { command: 'cat a.txt; git push' }), 'ask');
  assert.equal(verdict('Bash', { command: 'rg foo src/ > out.txt' }), 'ask');
  assert.equal(verdict('Bash', { command: 'find . -name "*.log" -delete' }), 'ask');
  assert.equal(verdict('Bash', { command: 'git branch -D old' }), 'ask');
  assert.equal(verdict('Bash', { command: 'git remote -v' }), 'allow');
});

test('纯编排/查询类工具放行，MCP 只读工具按名字放行', () => {
  for (const tool of ['TaskOutput', 'TaskStop', 'Monitor', 'AskUserQuestion', 'ExitPlanMode', 'ScheduleWakeup']) {
    assert.equal(verdict(tool, {}), 'allow', tool);
  }
  assert.equal(verdict('mcp__shineai-agent__search_skills', { query: 'x' }), 'allow');
  assert.equal(verdict('mcp__shineai-agent__call_mcp_tool', { server_id: 'x', tool_name: 'y' }), 'ask');
  assert.equal(verdict('mcp__shineai-agent__memory_save', { text: 'x' }), 'ask');
});
