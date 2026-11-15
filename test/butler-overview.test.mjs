import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describeButlerSession as describe, describeButlerTeam, getButlerOverviewCopy } from '../src/renderer/assets/dev-butler-overview.mjs';
import { FLOAT_ENTRY_SIZE, getFloatEntryLabel, bindFloatDismiss, bindFloatHitTest } from '../src/renderer/assets/dev-butler-float.mjs';
import { patchButlerRenderer, patchButlerHtml, patchButlerFloat } from '../scripts/patch-butler-overview.mjs';

test('normal waiting for another message is idle; actual outstanding actions require attention', () => {
  const ready = { status: 'waiting_input', needsAttention: false, startedAt: new Date(0).toISOString() };
  assert.equal(describe(ready).statusKind, 'idle');
  assert.equal(describe(ready).statusLabel, '等待新消息');
  assert.equal(describe(ready).isWaiting, false);
  assert.equal(describe(ready, 1).statusKind, 'waiting');
  assert.equal(describe({ ...ready, needsAttention: true }).statusKind, 'waiting');
  for (const status of ['waiting_approval', 'waiting_question', 'waiting_permission', 'waiting_confirmation', 'waiting_user']) assert.equal(describe({ status }).statusKind, 'waiting', status);
  assert.equal(describe({ status: 'waiting_input', currentDetection: { reason: 'question' } }).statusKind, 'waiting');
  assert.equal(describe({ ...ready, currentDetection: { reason: 'question' } }).statusKind, 'idle', 'cleared attention must not reappear from an old detection');
  assert.equal(describe({ status: 'waiting_input', currentDetection: { resolved: true } }).statusKind, 'idle');
});
test('terminal outcomes override stale pending events; stopped and unknown states never look running', () => {
  assert.equal(describe({ status: 'failed', needsAttention: true }, 2).statusKind, 'error');
  assert.equal(describe({ status: 'completed', needsAttention: true }, 2).statusKind, 'completed');
  for (const status of ['interrupted', 'stopped', 'cancelled', 'paused', 'unrecognized']) assert.equal(describe({ status }).statusKind, 'idle');
  assert.equal(describe({ status: 'waiting_input' }, 0, 'en').statusLabel, 'Ready for a message');
  assert.equal(describeButlerTeam({ status: 'running' }).statusKind, 'running');
});
test('percentages come only from actual numeric evidence or confirmed completion', () => {
  for (const status of ['running', 'starting', 'waiting_input', 'failed', 'paused', 'waiting_user']) {
    assert.equal(describe({ status, runningTime: 999999999 }).progress, null, status);
    assert.equal(describeButlerTeam({ status }).progressLabel, '');
  }
  assert.equal(describe({ status: 'running', progress: 0 }).progress, 0);
  assert.equal(describe({ status: 'running', progressPercent: 42 }).progressLabel, '42%');
  for (const progress of [undefined, null, '70', -1, 101, NaN, Infinity]) assert.equal(describe({ status: 'running', progress }).progress, null);
  assert.equal(describe({ status: 'completed' }).progress, 100);
  assert.equal(describeButlerTeam({ status: 'completed' }).progress, 100);
});
test('compact entry names actionable work without inventing progress', () => {
  // The collapsed window is the pet itself, so it keeps the pet artwork's box.
  assert.deepEqual(FLOAT_ENTRY_SIZE, { width: 80, height: 80, windowHeight: 80 });
  assert.equal(getFloatEntryLabel(2, 3), '2 待处理');
  assert.equal(getFloatEntryLabel(0, 3), '3 运行中');
  assert.equal(getFloatEntryLabel(), '任务');
  assert.equal(getFloatEntryLabel(200, 0, 'en'), '99+ pending');
  const copy = getButlerOverviewCopy({ waiting: 2, all: 5 }, 3);
  assert.equal(copy.title, '需要你处理 · 2 项任务');
  assert.equal(copy.pending, '3 条待处理事件');
  assert.doesNotMatch(JSON.stringify(copy), /%/);
});
test('Escape and outside blur collapse the view only, with draft protection and listener cleanup', () => {
  const win = new EventTarget();
  const doc = new EventTarget();
  let collapsed = 0;
  const cleanup = bindFloatDismiss({ window: win, document: doc, collapse: () => collapsed++ });
  const key = new Event('keydown', { cancelable: true });
  Object.defineProperty(key, 'key', { value: 'Escape' });
  win.dispatchEvent(key); assert.equal(collapsed, 1); assert.equal(key.defaultPrevented, true);
  doc.activeElement = { matches: () => true };
  win.dispatchEvent(new Event('blur')); assert.equal(collapsed, 1);
  doc.activeElement = { matches: () => false };
  win.dispatchEvent(new Event('blur')); assert.equal(collapsed, 2);
  doc.dispatchEvent(new Event('pointerdown')); assert.equal(collapsed, 3);
  cleanup(); win.dispatchEvent(new Event('blur')); doc.dispatchEvent(new Event('pointerdown'));
  assert.equal(collapsed, 3);
  const chunk = fs.readFileSync(new URL('../src/renderer/assets/ButlerFloatWindow-zp2h9K2r.js', import.meta.url), 'utf8');
  const dismissed = chunk.slice(chunk.indexOf('  const handleToastDismiss'), chunk.indexOf('  const handleToastMute'));
  assert.doesNotMatch(dismissed, /dismissIntervention\(/);
  const confirmed = chunk.slice(chunk.indexOf('  const handleToastConfirm'), chunk.indexOf('  const handleToastDismiss'));
  assert.match(confirmed, /respondToIntervention\(/);
  assert.match(chunk, /onOpenInterventions: \(\) => handleSelectTab\("light"\)/);
  assert.match(chunk, /event.target === event.currentTarget/);
  assert.match(chunk, /bindFloatHitTest\(/);
  assert.doesNotMatch(chunk, /hasInteractiveContent/);
  assert.match(chunk, /"data-butler-toast": true/);
});
test('float mouse hit testing passes through transparent space and retains active controls', async () => {
  class FakeTarget extends EventTarget {
    constructor() { super(); this.listeners = new Map(); }
    addEventListener(type, listener, options) {
      this.listeners.set(`${type}:${listener.name}`, listener);
      super.addEventListener(type, listener, options);
    }
    removeEventListener(type, listener, options) {
      for (const [key, value] of this.listeners) if (value === listener) this.listeners.delete(key);
      super.removeEventListener(type, listener, options);
    }
  }
  const win = new FakeTarget();
  win.MutationObserver = class { observe() {} disconnect() {} };
  const root = {};
  const surface = { closest: selector => selector.includes('data-butler-panel') ? surface : null };
  const document = new FakeTarget();
  document.documentElement = root;
  document.activeElement = {};
  document.hasFocus = () => true;
  document.elementFromPoint = () => null;
  const transitions = [];
  let dragging = false;
  const hitTest = bindFloatHitTest({ window: win, document, requestIgnoreMouse: value => transitions.push(value), isDragging: () => dragging });
  assert.equal(transitions.at(-1), true, 'transparent space passes through');
  const move = new Event('mousemove');
  Object.defineProperties(move, { clientX: { value: 12 }, clientY: { value: 18 } });
  document.elementFromPoint = () => surface;
  document.dispatchEvent(move);
  assert.equal(transitions.at(-1), false, 'a visible panel receives input');
  const down = new Event('pointerdown');
  Object.defineProperties(down, { clientX: { value: 12 }, clientY: { value: 18 }, pointerId: { value: 1 }, target: { value: surface } });
  document.dispatchEvent(down);
  document.elementFromPoint = () => null;
  hitTest.refresh();
  assert.equal(transitions.at(-1), false, 'pressed controls retain input while pointer is captured');
  const up = new Event('pointerup');
  Object.defineProperties(up, { clientX: { value: 12 }, clientY: { value: 18 }, pointerId: { value: 1 } });
  win.dispatchEvent(up);
  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(transitions.at(-1), true, 'release restores pass-through when no control is under pointer');
  dragging = true;
  win.dispatchEvent(new Event('butler-float-drag-change'));
  assert.equal(transitions.at(-1), false, 'dragging retains native input');
  dragging = false;
  win.dispatchEvent(new Event('butler-float-drag-change'));
  assert.equal(transitions.at(-1), true, 'ending drag re-evaluates hit target');
  hitTest.dispose();
  const count = transitions.length;
  document.dispatchEvent(move);
  assert.equal(transitions.length, count, 'dispose removes listeners');
});

test('integration patches are repeatable for the main bundle, float chunk and initial HTML', () => {
  for (const [file, patch] of [['assets/index-0LVJEr5c.js', patchButlerRenderer], ['assets/ButlerFloatWindow-zp2h9K2r.js', patchButlerFloat], ['index.html', patchButlerHtml]]) {
    const source = fs.readFileSync(new URL('../src/renderer/' + file, import.meta.url), 'utf8');
    assert.equal(patch(source), source, file);
  }
});
