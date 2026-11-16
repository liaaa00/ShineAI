// resident 默认关闭开关：幂等 + 锚点守卫（不碰真实产物）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { injectResidentFlag, countAnchors } from '../scripts/patch-resident-flag.mjs';

const BUNDLE = 'x();const residentRuntime=require("./extensions/resident.cjs").register(residentCtx);if(residentRuntime&&residentRuntime.tick){y()}z();';

test('injectResidentFlag: 默认关闭，保留原有 tick 逻辑', () => {
  const { source, changed } = injectResidentFlag(BUNDLE);
  assert.equal(changed, true);
  assert.ok(source.includes('SHINEAI_RESIDENT==="1"'));
  assert.ok(source.includes('?require("./extensions/resident.cjs").register(residentCtx):null'));
  assert.ok(source.includes('residentRuntime.tick'), '原 tick 判断必须保留');
});

test('injectResidentFlag: 幂等', () => {
  const once = injectResidentFlag(BUNDLE).source;
  const twice = injectResidentFlag(once);
  assert.equal(twice.changed, false);
  assert.equal(twice.source, once);
  assert.equal(countAnchors(twice.source), 0, '注入后原锚点已被替换掉');
});

test('injectResidentFlag: 锚点缺失或重复时抛错', () => {
  assert.throws(() => injectResidentFlag('var a=1;'), /锚点数量异常/);
  assert.throws(() => injectResidentFlag(`${BUNDLE}${BUNDLE}`), /锚点数量异常/);
});
