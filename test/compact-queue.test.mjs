import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { patchCompactQueueMain, patchCompactQueueRenderer } from '../scripts/patch-compact-queue.mjs';

// 真实的故障数据：activity_events 记录 "Auto compact started (28,290,161/1,000,000 tokens)"，
// 而同一会话 context_json 里真实 currentTokens 只有 251,172。
const poisoned = { currentTokens: 251172, inputTokens: 28290161, maxTokens: 1000000, metadata: { tokenUsage: { inputTokens: 123308 } } };

test('a context size larger than the model window is treated as billing noise, not context', () => {
  const source = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('["resolveAutoCompactObservedInputTokens"](a02,a03,a04){');
  assert.ok(start > 0, 'observed-input resolver must exist');
  const body = source.slice(start, source.indexOf('}["emitAutoCompactActivity"]', start));
  assert.ok(!body.includes('totalUsage'), 'cumulative totalUsage must never decide compaction');
  assert.ok(body.includes('limit*0x3'), 'values beyond the window must be rejected');
  assert.ok(!body.includes('limit*0x4'), 'a 4x bound is too loose: real usage reaches 1.46x the window');
  assert.equal(patchCompactQueueMain(source), source);
});

test('the compaction entry point rejects the same poisoned value callers pass in', () => {
  const source = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  assert.ok(
    source.includes('const saneCompact=v=>v>0x0&&v<a09*0x3'),
    'maybeScheduleAutoCompact must validate observedInputTokens itself',
  );
});

test('a compact-blocked enqueue reports compaction instead of a generic running session', () => {
  const source = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  assert.ok(
    source.includes(`const a0b=a03["autoCompact"]["inFlight"]||a03["autoCompact"]['pending'];return`),
    'reason must follow real compact state, not the interrupt strategy',
  );
});

test('queued-during-compaction messages say they send automatically', () => {
  const source = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');
  const hint = source.indexOf('if (dispatch2.reason === "deferred_for_compact") {');
  assert.ok(hint > 0, 'compaction queue hint must exist');
  const block = source.slice(hint, source.indexOf('return { state: "queue_after_turn"', hint));
  assert.ok(block.includes('整理完自动发送'));
  assert.ok(
    source.indexOf('if (dispatch2.strategy === "interrupt_now") {') < hint,
    'interrupt_now stays the more specific branch',
  );
  assert.equal(patchCompactQueueRenderer(source), source);
});

test('compaction patch refuses an unrecognised upstream layout', () => {
  assert.throws(() => patchCompactQueueMain('const nothingHere = 1;'), /Compact queue anchor changed/);
  assert.throws(() => patchCompactQueueRenderer('const nothingHere = 1;'), /Compact queue anchor changed/);
});

// 用真实数据验证判据本身，而不是只检查字面量存在。
// 数据来自 claudeops.db 全量会话：
//   合法单轮上下文最大 187,098/128,000 = 1.46 倍
//   累计计费污染最小 6,241,488/1,000,000 = 6.24 倍
test('the 3x bound separates real context from cumulative billing noise in measured data', () => {
  const source = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('["resolveAutoCompactObservedInputTokens"](a02,a03,a04){');
  assert.ok(start > 0);
  const bodyStart = source.indexOf('{', start) + 1;
  const bodyEnd = source.indexOf('}["emitAutoCompactActivity"]', start);
  // 混淆函数体本身是合法 JS，只依赖 Mz；a7z 是无副作用的调试标记，直接剔除
  const body = source.slice(bodyStart, bodyEnd).replace('const bpK=a7z,', '');
  const Mz = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
  const resolve = new Function('Mz', 'ctx', `return (function(a02,a03,a04){${body}})({context:ctx,id:'t'},{},{context:ctx,id:'t'});`);

  const one = (v, window) => resolve(Mz, { currentTokens: null, inputTokens: v, maxTokens: window, metadata: { tokenUsage: {} } });

  // 污染值必须被拒（返回 0 表示拿不到可信上下文，不压缩）
  assert.equal(one(28290161, 1000000), 0, '28,290,161 must be rejected');
  assert.equal(one(6241488, 1000000), 0, '6,241,488 must be rejected');
  assert.equal(one(56777528, 1000000), 0, '56,777,528 must be rejected');
  // 合法真实上下文必须放行（实测最大 1.46 倍、1.42 倍，都在 3 倍内）
  assert.equal(one(187098, 128000), 187098);
  assert.equal(one(1420631, 1000000), 1420631);
  // 窗口未知（limit=0）不得误杀
  assert.equal(one(505081, 0), 505081);
});
