import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { formatInlineChipLabel } from '../src/renderer/assets/dev-rich-composer.mjs';
import { patchCollaborationRenderer } from '../scripts/patch-session-collaboration.mjs';
import { patchChatNoiseRenderer } from '../scripts/patch-chat-noise.mjs';
import { patchChatImagesRenderer } from '../scripts/patch-chat-images.mjs';
import { patchRunningInputRenderer } from '../scripts/patch-running-input.mjs';

const readingCss = fs.readFileSync(new URL('../src/renderer/assets/dev-chat-reading.css', import.meta.url), 'utf8');
const shellCss = fs.readFileSync(new URL('../src/renderer/assets/dev-desktop-shell.css', import.meta.url), 'utf8');
const composerCss = fs.readFileSync(new URL('../src/renderer/assets/dev-composer.css', import.meta.url), 'utf8');
const richComposerJs = fs.readFileSync(new URL('../src/renderer/assets/dev-rich-composer.mjs', import.meta.url), 'utf8');
const runningInputJs = fs.readFileSync(new URL('../src/renderer/assets/dev-running-input.mjs', import.meta.url), 'utf8');
const rendererJs = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');

const polishCss = fs.readFileSync(new URL('../src/renderer/assets/dev-design-polish.css', import.meta.url), 'utf8');

test('dev-chat-reading.css keeps balanced desktop typography and covers rich composer editor', () => {
  assert.match(readingCss, /--wbr-max:\s*840px;/);
  assert.match(readingCss, /--wbr-body-size:\s*calc\(var\(--font-size-base,\s*14px\)\s*\*\s*14\s*\/\s*14\)/);
  assert.match(readingCss, /\[data-shine-composer\]\s*:is\(textarea,\s*\[data-shine-composer-editor\]\)/);
  assert.match(readingCss, /\.text-caption\s*\{[^}]*11\.5\s*\/\s*14/);
  assert.match(readingCss, /\.text-tiny\s*\{[^}]*11\s*\/\s*14/);
  assert.match(readingCss, /\.text-micro\s*\{[^}]*10\.5px/);
  for (const sheet of [readingCss, polishCss]) {
    const stack = sheet.match(/--shine-font-sans:\s*([^;]+);/)?.[1] || '';
    const segoeIdx = stack.indexOf('Segoe UI Variable');
    const yaheiIdx = stack.indexOf('Microsoft YaHei');
    assert.ok(segoeIdx !== -1 && yaheiIdx !== -1 && segoeIdx < yaheiIdx, 'Latin Segoe UI Variable must precede Microsoft YaHei so English/digits stay crisp on Windows');
  }
  assert.doesNotMatch(polishCss, /body\s*\{[^}]*letter-spacing:\s*-0\.005em/);
});

test('dev-desktop-shell.css hides secondary header details, calibrates rail, and fixes narrow browser toolbar', () => {
  assert.match(shellCss, /\[data-shine-session-header\]\s+\[data-shine-header-detail="true"\]\s*\{\s*display:\s*none\s*!important;/);
  assert.match(shellCss, /\[data-tour="activity-bar"\]\s*\{[^}]*width:\s*58px\s*!important;/);
  assert.match(shellCss, /\[data-tour="activity-bar"\]\s+button\s+\.text-micro\s*\{[^}]*font-size:\s*11px\s*!important;/);
  assert.match(shellCss, /\[data-shine-browser-pane="true"\]\s*\{[^}]*container-name:\s*shine-browser;/);
  assert.match(shellCss, /@container\s+shine-browser\s*\(max-width:\s*640px\)/);
  assert.match(composerCss, /\[data-shine-collaboration-chip\]\s*\{[^}]*height:\s*26px;/);
  assert.match(composerCss, /\[data-shine-composer\]\s+\[data-composer-toolbar\]\s*\{[^}]*flex-wrap:\s*nowrap;/);
  assert.match(composerCss, /button\[data-testid="composer-attach-file"\]\s*>\s*span\s*\{\s*display:\s*none;/);
  assert.match(composerCss, /\[data-composer-send\]:disabled\s*\{\s*opacity:\s*0\.45\s*!important;/);
  assert.match(composerCss, /\.shine-inline-pill\s*\{[^}]*border-radius:\s*999px;/);
  assert.match(composerCss, /\.shine-inline-pill--file\s*\{/);
  assert.match(composerCss, /\.shine-inline-pill--image\s*\{/);
  assert.match(composerCss, /@container\s+shine-composer\s*\(max-width:\s*460px\)/);
  assert.match(composerCss, /@container\s+shine-composer\s*\(max-width:\s*680px\)/);
  const desktopIdx = composerCss.indexOf('[data-shine-composer] [data-composer-toolbar]');
  const containerIdx = composerCss.indexOf('@container shine-composer (max-width: 680px)');
  assert.ok(desktopIdx !== -1 && containerIdx > desktopIdx, '@container narrow rules must come after desktop toolbar rules');
  assert.match(runningInputJs, /const\s+\[collapsedQueue,setCollapsedQueue\]=React\.useState\(null\)/);
});

test('rich composer preserves caret across external picker clicks and drop points', () => {
  assert.match(richComposerJs, /lastSelectionRef\s*=\s*React\.useRef\(null\)/);
  assert.match(richComposerJs, /setCaretFromPoint\s*:\s*\{/);
  assert.match(richComposerJs, /document\.addEventListener\('selectionchange'/);
  assert.equal(formatInlineChipLabel({ kind: 'image', name: 'shineai_img_20261211_1796958743512.png', path: 'C:/tmp/shineai_img_20261211_1796958743512.png' }, 1, 1), '图片');
  assert.equal(formatInlineChipLabel({ kind: 'image', name: 'shineai_img_a.png', path: 'C:/tmp/shineai_img_a.png' }, 1, 2), '图片 1');
  assert.equal(formatInlineChipLabel({ kind: 'image', name: 'shineai_img_b.png', path: 'C:/tmp/shineai_img_b.png' }, 2, 2), '图片 2');
  assert.equal(formatInlineChipLabel({ kind: 'file', name: '《1988》.docx', path: 'D:/work/《1988》.docx' }, 0, 2), '《1988》.docx');
});

test('renderer bundle fixes browser bar, inline bubble chips, portaled context menus, and keeps existing patches idempotent', () => {
  assert.ok(rendererJs.includes('"data-shine-header-detail": keepModeVisible ? void 0 : "true"'));
  assert.ok(rendererJs.includes('projectRoot && /* @__PURE__ */ jsxRuntimeExports.jsxs("div"'));
  assert.ok(rendererJs.includes('"data-shine-browser-toolbar": "true"'));
  assert.ok(rendererJs.includes('overflow-hidden rounded-md border bg-bg-secondary px-2'));
  assert.ok(rendererJs.includes('hasSessionsTab && /* @__PURE__ */ jsxRuntimeExports.jsx('));
  assert.ok(rendererJs.includes('const rawImagePaths = resolveImagePaths(message2);'));
  assert.ok(rendererJs.includes('pillLabel = ""'));
  assert.ok(rendererJs.includes('pillLabel: isImgChip ? (totalImages > 1 ? `图片 ${imageIdx}` : "图片") : baseName'));
  assert.ok(!rendererJs.includes('void handleTranslateCompose();'));
  assert.ok(rendererJs.includes('!(typeof window !== "undefined" && window.development?.inputFlow) && liveInsertedItems.length > 0'));
  assert.ok(rendererJs.includes('ref: menuRef,\n        role: "menu",\n        "data-shine-floating": "true",\n        className: "fixed z-[10000] min-w-[180px]') || rendererJs.includes('ref: menuRef,\r\n        role: "menu",\r\n        "data-shine-floating": "true",\r\n        className: "fixed z-[10000] min-w-[180px]'));
  assert.ok(rendererJs.includes('ref: dirMenuRef,\n        role: "menu",\n        "data-shine-floating": "true",\n        className: "fixed z-[10000] min-w-[160px]') || rendererJs.includes('ref: dirMenuRef,\r\n        role: "menu",\r\n        "data-shine-floating": "true",\r\n        className: "fixed z-[10000] min-w-[160px]'));
  assert.ok(rendererJs.includes('role: "dialog", "aria-modal": true, "data-shine-floating": "true", className: "fixed inset-0 z-[10000]'));
  assert.ok(rendererJs.includes('ref,\n        role: "menu",\n        "data-shine-floating": "true",\n        className: "fixed z-[10000] min-w-[160px]') || rendererJs.includes('ref,\r\n        role: "menu",\r\n        "data-shine-floating": "true",\r\n        className: "fixed z-[10000] min-w-[160px]'));
  assert.ok(rendererJs.includes('el2.dataset?.shineComposerEditor === "true"'));
  assert.equal(patchCollaborationRenderer(rendererJs), rendererJs);
  assert.equal(patchChatNoiseRenderer(rendererJs), rendererJs);
  assert.equal(patchChatImagesRenderer(rendererJs), rendererJs);
  assert.equal(patchRunningInputRenderer(rendererJs), rendererJs);
});
