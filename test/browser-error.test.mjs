import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { patchBrowserErrorRenderer } from '../scripts/patch-browser-error.mjs';

const bundle = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');
const paneHost = () => {
  const start = bundle.indexOf('function BrowserPaneHost(');
  const end = bundle.indexOf('\nfunction ', start + 10);
  assert.ok(start > 0 && end > start, 'BrowserPaneHost must exist');
  return bundle.slice(start, end);
};

test('the embedded pane stops covering the page with an empty native view when loading fails', () => {
  const body = paneHost();
  assert.match(body, /const activeError = typeof activeTab\?\.errorText === "string" && activeTab\.errorText\.trim\(\) \? activeTab\.errorText\.trim\(\) : null;/);
  // 原生 view 必须让位，否则错误说明会被白板盖住；同时使用 ref 避免 activeError 变化反复触发 detachEmbed/attachEmbed 闪烁。
  assert.ok(
    body.includes('if (activeErrorRef.current) {\n      sendRect(null);\n      return;\n    }')
    || body.includes('if (activeError) {\n      sendRect(null);\n      return;\n    }'),
    'the native view must collapse before any rect is sent'
  );
  assert.ok(
    body.includes('[isBlankPage, activeError, report2]') || body.includes('[activeError, bridge, isHostOccluded, sendRect]'),
    'the rect reporter must react to error changes'
  );
});

test('the failed page explains itself and offers a way out', () => {
  const body = paneHost();
  assert.ok(body.includes('"data-testid": "browser-page-error"'));
  assert.ok(body.includes('t2("browser.errorTitle")'));
  assert.ok(body.includes('t2("browser.errorHint")'));
  // 原始错误码要露出来，用户才能区分 DNS、证书还是端口问题。
  assert.ok(body.includes('children: activeError'));
  assert.ok(body.includes('onClick: () => reload()'), 'retry must reload the tab');
  assert.ok(body.includes('void bridge?.back(activeTabId)'), 'going back must remain possible');
  assert.ok(body.includes('void bridge?.openInSystem?.(activeTab.url)'), 'a blocked page must still be reachable externally via bridge.openInSystem');
});

test('the error view only renders when the tab actually failed', () => {
  const body = paneHost();
  assert.ok(body.includes('activeError && /* @__PURE__ */'), 'panel must be conditional');
  // 空字符串、纯空白不算失败。
  assert.ok(body.includes('.trim() ? activeTab.errorText.trim() : null'));
});

test('the patch is idempotent and refuses an unrecognised layout', () => {
  assert.equal(patchBrowserErrorRenderer(bundle), bundle);
  // 没有 BrowserPaneHost 的输入直接拒绝，绝不静默放过。
  assert.throws(() => patchBrowserErrorRenderer('function somethingElse() { return 1; }\n'), /Missing BrowserPaneHost/);
  assert.throws(
    () => patchBrowserErrorRenderer('function BrowserPaneHost() {\n  const activeError = null;\n}\nfunction nextOne() {}\n'),
    /Missing anchor/
  );
});