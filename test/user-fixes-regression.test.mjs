import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { localCliTone, localCliStateCopy } from '../src/renderer/assets/dev-local-cli.mjs';

const require = createRequire(import.meta.url);
const root = new URL('..', import.meta.url);
const bundle = fs.readFileSync(new URL('src/renderer/assets/index-0LVJEr5c.js', root), 'utf8');

test('local CLI panel treats uninstalled as muted and errors as warnings without red alarming copy', () => {
  assert.equal(localCliTone('missing'), 'muted');
  assert.equal(localCliTone('error'), 'warn');
  assert.equal(localCliTone('available'), 'ok');
  assert.equal(localCliStateCopy('missing', true), '未安装');
});

test('inline file and inline image tokens convert cleanly for prose while keeping code fences literal', () => {
  const start = bundle.indexOf('function preprocessUserInlineProse(');
  const end = bundle.indexOf('function resolveImagePaths(', start);
  assert.ok(start > 0 && end > start);
  const fn = vm.runInNewContext(
    bundle.slice(start, end) + ';({ preprocessUserInlineProse, renderUserInlineProseNodes })',
    { jsxRuntimeExports: { jsx: (type, props, key) => ({ type, props, key }) }, FilePathLink: 'FilePathLink' }
  );
  const pre = fn.preprocessUserInlineProse('请对比 [文件: D:/work/a b.md] 和 [图片: D:/work/shot.png] 的差异\n[图片: D:/work/shot2.png]');
  assert.match(pre, /\[__INLINE_IMG__:D:\/work\/shot\.png\]/);
  assert.match(pre, /\[__INLINE_IMG__:D:\/work\/shot2\.png\]/);
  const standalone = fn.preprocessUserInlineProse('[图片: D:/work/gallery.png]');
  assert.equal(standalone, '[图片: D:/work/gallery.png]', 'standalone image-only message stays intact for gallery extraction');
  const nodes = fn.renderUserInlineProseNodes(pre);
  assert.ok(Array.isArray(nodes));
  const chips = nodes.filter((n) => n && typeof n === 'object');
  assert.equal(chips.length, 3);
  assert.equal(chips[0].props.display, '📎 a b.md');
  assert.equal(chips[0].props.filePath, 'D:/work/a b.md');
  assert.equal(chips[1].props.display, '🖼️ shot.png');
  assert.equal(chips[1].props.filePath, 'D:/work/shot.png');
  assert.equal(chips[2].props.display, '🖼️ shot2.png');
  assert.equal(chips[2].props.filePath, 'D:/work/shot2.png');
});

test('renderer bundle retains key UX regression guards across all 11 fixes', () => {
  assert.ok(bundle.includes('wasInSettingsRef'), 'clears stale settingsInitialTab on exit');
  assert.ok(bundle.includes('canRecallHistory'), 'ArrowUp history gated on empty/history/Alt');
  assert.ok(bundle.includes('"data-all-failed": allFailed ? "true" : "false"'), 'separates partial vs full tool-group failure styling');
  assert.ok(bundle.includes('TEST_WATCHDOG_MS = 32e3'), 'extended direct probe timeout');
  assert.ok(bundle.includes('executeProviderTest('), 'unified provider test with CLI fallback');
  assert.ok(bundle.includes('data-testid": "turn-completed-indicator"'), 'settled turn displays completion row');
  assert.ok(bundle.includes('collapseHeader.mode === "collapsible"'), 'no live/duration-only turn header mid-steps');
  assert.ok(bundle.includes('fallbackMode: isUser ? "filename" : "error"'), 'user attachments fall back to filename while assistant images keep explicit missing error');
  assert.ok(bundle.includes('"data-testid": "composer-attach-file"'), 'composer has explicit attach file button');
  assert.ok(bundle.includes('legacyVisibleQueue = typeof window !== "undefined" && window.development?.inputFlow ? queuedMessages.filter(isInternalQueuedMessage) : queuedMessages'), 'legacy scheduled-queue hides user queued items handled by InputFlowStatus');
});

test('local CLI panel defaults collapsed, built-in Gemini CLI is removed, and Capabilities Skills layout prevents right-edge clipping', () => {
  const cliUi = fs.readFileSync(new URL('src/renderer/assets/dev-local-cli.mjs', root), 'utf8');
  assert.match(cliUi, /const \[expanded, setExpanded\] = reactExports\.useState\(false\);/);
  const builtinStart = bundle.indexOf('const BUILTIN_PROVIDERS = [');
  const builtinEnd = bundle.indexOf('];', builtinStart);
  assert.ok(builtinStart > 0 && builtinEnd > builtinStart);
  assert.equal(bundle.slice(builtinStart, builtinEnd).includes('BUILTIN_GEMINI_PROVIDER'), false);
  assert.ok(bundle.includes('w-full min-w-0 mx-auto px-8'), 'settings content wrapper constrains width to prevent horizontal clipping');
  assert.ok(bundle.includes('"data-testid": "skills-provider-filter"'), 'skills provider filter uses compact select control');
  assert.ok(bundle.includes('"data-testid": "skill-card"'), 'skills card uses aligned min-w-0 layout');
});
