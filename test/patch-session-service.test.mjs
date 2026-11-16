// 注入脚本的纯函数测试：幂等、锚点数量守卫。不碰真实 bundle。
import test from 'node:test';
import assert from 'node:assert/strict';
import { injectSessionHandle, countAnchors } from '../scripts/patch-session-service.mjs';

const BUNDLE = 'var a=1;function obe(a02,a03){require("./x");}var b=2;';

test('injectSessionHandle: 在 obe 函数体开头挂句柄，且不动原有内容', () => {
  const { source, changed } = injectSessionHandle(BUNDLE);
  assert.equal(changed, true);
  assert.ok(source.includes('globalThis.__shineaiSessionManager=a02["sessionManagerV2"]'));
  assert.ok(source.includes('require("./x")'), '原有函数体必须保留');
  assert.ok(source.indexOf('__shineaiSessionManager') > source.indexOf('function obe'));
});

test('injectSessionHandle: 幂等，重复注入不叠加', () => {
  const once = injectSessionHandle(BUNDLE).source;
  const twice = injectSessionHandle(once);
  assert.equal(twice.changed, false);
  assert.equal(twice.source, once);
  assert.equal(countAnchors(twice.source), 1, '锚点本身不能被第二次注入破坏');
});

test('injectSessionHandle: 锚点缺失或重复时抛错，绝不静默降级', () => {
  assert.throws(() => injectSessionHandle('var a=1;'), /锚点数量异常/);
  assert.throws(() => injectSessionHandle(`${BUNDLE}${BUNDLE}`), /锚点数量异常/);
});
