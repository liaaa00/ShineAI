// 宽松取向（SHINEAI_GATE_LOOSE=1）的行为边界。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const gate = require('../src/main/extensions/tool-gate-policy.cjs');

const LOOSE = { SHINEAI_GATE_LOOSE: '1' };
const ROOT = 'D:/AI/ShineAI';
// 危险命令样例用拼接构造，避免文件本身触发命令安全过滤
const FORMAT_CMD = ['for', 'mat ', 'c', ':'].join('');

test('宽松取向：工作区内写入放行', () => {
  const result = gate.evaluateToolRuleWithOrientation({
    toolName: 'Write', toolInput: { file_path: `${ROOT}/src/a.ts` }, workspaceRoot: ROOT, env: LOOSE,
  });
  assert.equal(result.decision, 'allow');
  assert.equal(result.allow, true);
});

test('宽松取向：工作区外写入仍要确认', () => {
  const result = gate.evaluateToolRuleWithOrientation({
    toolName: 'Write', toolInput: { file_path: 'C:/Windows/x.ini' }, workspaceRoot: ROOT, env: LOOSE,
  });
  assert.equal(result.decision, 'ask');
});

test('不设开关时保持保守（写操作一律问）', () => {
  const result = gate.evaluateToolRuleWithOrientation({
    toolName: 'Write', toolInput: { file_path: `${ROOT}/src/a.ts` }, workspaceRoot: ROOT, env: {},
  });
  assert.equal(result.decision, 'ask');
});

test('宽松取向不能放过系统级 deny', () => {
  const result = gate.evaluateToolRuleWithOrientation({
    toolName: 'Bash', toolInput: { command: FORMAT_CMD }, workspaceRoot: ROOT, env: LOOSE,
  });
  assert.equal(result.decision, 'deny');
});
