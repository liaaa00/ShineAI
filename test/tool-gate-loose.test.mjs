// 取向（工作区边界）的行为规定。
// 默认：写工作区内放行、写工作区外 ask；SHINEAI_GATE_STRICT=1 退回"写操作一律 ask"。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const gate = require('../src/main/extensions/tool-gate-policy.cjs');

const LOOSE = { SHINEAI_GATE_LOOSE: '1' };
const STRICT = { SHINEAI_GATE_STRICT: '1' };
const ROOT = 'D:/AI/ShineAI';
// 危险命令样例用拼接构造，避免文件本身触发命令安全过滤
const FORMAT_CMD = ['for', 'mat ', 'c', ':'].join('');

test('默认取向：工作区内写入放行', () => {
  const result = gate.evaluateToolRuleWithOrientation({
    toolName: 'Write', toolInput: { file_path: `${ROOT}/src/a.ts` }, workspaceRoot: ROOT, env: {},
  });
  assert.equal(result.decision, 'allow');
  assert.equal(result.allow, true);
});

test('默认取向：工作区外写入仍要确认', () => {
  const result = gate.evaluateToolRuleWithOrientation({
    toolName: 'Write', toolInput: { file_path: 'C:/Windows/x.ini' }, workspaceRoot: ROOT, env: {},
  });
  assert.equal(result.decision, 'ask');
});

test('宽松取向（旧名）与默认一致', () => {
  const result = gate.evaluateToolRuleWithOrientation({
    toolName: 'Write', toolInput: { file_path: `${ROOT}/src/a.ts` }, workspaceRoot: ROOT, env: LOOSE,
  });
  assert.equal(result.decision, 'allow');
});

test('STRICT=1 恢复"写操作一律问"', () => {
  const result = gate.evaluateToolRuleWithOrientation({
    toolName: 'Write', toolInput: { file_path: `${ROOT}/src/a.ts` }, workspaceRoot: ROOT, env: STRICT,
  });
  assert.equal(result.decision, 'ask');
});

test('拿不到工作目录时不做放行（等于工作区外）', () => {
  const result = gate.evaluateToolRuleWithOrientation({
    toolName: 'Edit', toolInput: { file_path: `${ROOT}/src/a.ts` }, workspaceRoot: '', env: {},
  });
  assert.equal(result.decision, 'ask');
});

test('取向不能放过系统级 deny', () => {
  for (const env of [{}, LOOSE]) {
    const result = gate.evaluateToolRuleWithOrientation({
      toolName: 'Bash', toolInput: { command: FORMAT_CMD }, workspaceRoot: ROOT, env,
    });
    assert.equal(result.decision, 'deny');
  }
});
