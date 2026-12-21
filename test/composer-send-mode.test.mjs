import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  resolveSendShortcutAction,
  getSendShortcutCopy,
  isMacPlatform,
} from '../src/renderer/assets/dev-composer-send-mode.mjs';
import { patchComposerSendMode } from '../scripts/patch-composer-send-mode.mjs';

test('resolveSendShortcutAction handles Enter and Ctrl+Enter modes cleanly', () => {
  // Default mode (useCtrlEnter = false): Enter sends, Shift+Enter inserts newline, Ctrl+Enter also sends
  assert.equal(resolveSendShortcutAction({ key: 'Enter', useCtrlEnter: false }), 'send');
  assert.equal(resolveSendShortcutAction({ key: 'Enter', shiftKey: true, useCtrlEnter: false }), 'newline');
  assert.equal(resolveSendShortcutAction({ key: 'Enter', ctrlKey: true, useCtrlEnter: false }), 'send');

  // Ctrl+Enter mode (useCtrlEnter = true): Enter inserts newline, Ctrl/Cmd+Enter sends
  assert.equal(resolveSendShortcutAction({ key: 'Enter', useCtrlEnter: true }), 'newline');
  assert.equal(resolveSendShortcutAction({ key: 'Enter', shiftKey: true, useCtrlEnter: true }), 'newline');
  assert.equal(resolveSendShortcutAction({ key: 'Enter', ctrlKey: true, useCtrlEnter: true }), 'send');
  assert.equal(resolveSendShortcutAction({ key: 'Enter', metaKey: true, useCtrlEnter: true }), 'send');

  // IME composing and non-Enter keys are ignored
  assert.equal(resolveSendShortcutAction({ key: 'Enter', isComposing: true, useCtrlEnter: false }), 'ignore');
  assert.equal(resolveSendShortcutAction({ key: 'Enter', isComposing: true, useCtrlEnter: true }), 'ignore');
  assert.equal(resolveSendShortcutAction({ key: 'Enter', altKey: true, useCtrlEnter: true }), 'ignore');
  assert.equal(resolveSendShortcutAction({ key: 'a', useCtrlEnter: true }), 'ignore');
});

test('getSendShortcutCopy renders clear zh/en badges, options, and platform labels', () => {
  assert.equal(isMacPlatform({ platform: 'MacIntel' }), true);
  assert.equal(isMacPlatform({ platform: 'Win32' }), false);

  const zhEnter = getSendShortcutCopy(false, 'zh-CN', false);
  assert.equal(zhEnter.badge, '↵');
  assert.equal(zhEnter.sendTitle('发送'), '发送 (Enter)');
  assert.equal(zhEnter.options[1].title, 'Ctrl+Enter 发送');
  assert.equal(zhEnter.options[1].desc, 'Enter 换行');

  const zhCtrl = getSendShortcutCopy(true, 'zh-CN', false);
  assert.equal(zhCtrl.badge, 'Ctrl+↵');
  assert.equal(zhCtrl.sendTitle('发送'), '发送 (Ctrl+Enter)');
  assert.match(zhCtrl.ariaLabel, /Enter 换行/);

  const macCtrl = getSendShortcutCopy(true, 'en-US', true);
  assert.equal(macCtrl.badge, '⌘↵');
  assert.equal(macCtrl.sendTitle('Send'), 'Send (⌘+Enter)');
});

test('dev-rich-composer handles bare Enter newline when parent onKeyDown leaves default unprevented', () => {
  const richSrc = fs.readFileSync(new URL('../src/renderer/assets/dev-rich-composer.mjs', import.meta.url), 'utf8');
  assert.ok(
    richSrc.includes("if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey)"),
    'RichComposerEditor must handle bare Enter newline when useCtrlEnter lets Enter pass through',
  );
});

test('patch-composer-send-mode is applied to renderer and idempotent', () => {
  assert.equal(patchComposerSendMode(), false, 'patch-composer-send-mode must be idempotent');
  const renderer = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');
  assert.ok(renderer.includes('ComposerSendModeButton'));
  assert.ok(renderer.includes('/* shine-composer-send-mode-btn */'));
  assert.ok(renderer.includes('/* shine-general-use-ctrl-enter */'));
  assert.ok(
    !renderer.includes('!isNoviceMode && /* @__PURE__ */ jsxRuntimeExports.jsx(\n        SettingRow,\n        {\n          title: t2("general.settings.useCtrlEnter.title")'),
    'general.settings.useCtrlEnter must not be hidden in novice mode',
  );
});
