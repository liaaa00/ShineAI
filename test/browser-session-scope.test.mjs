import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  WEB_LLM_SESSION_ID,
  getTabSessionId,
  collectSessionFamilyIds,
  shouldPinExternalActivation,
  isTabVisibleInSession,
  filterTabsForSession,
  pickActiveTabForSession,
  countOtherSessionTabs,
} from '../src/renderer/assets/dev-browser-session-scope.mjs';
import {
  patchBrowserScopeMainSource,
  patchBrowserScopePreloadSource,
  patchBrowserScopeRendererSource,
} from '../scripts/patch-browser-session-scope.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('getTabSessionId prefers scopeSessionId and falls back to AI session owner', () => {
  assert.equal(getTabSessionId({ scopeSessionId: 's-1', owner: { kind: 'user' } }), 's-1');
  assert.equal(getTabSessionId({ owner: { kind: 'session', sessionId: 's-ai' } }), 's-ai');
  assert.equal(getTabSessionId({ owner: { kind: 'user' } }), null);
  assert.equal(getTabSessionId({ scopeSessionId: '  ', owner: { kind: 'user' } }), null);
});

test('filterTabsForSession separates sessions, includes child agents, and scopes web-llm-settings', () => {
  const tabs = [
    { tabId: 't-a1', url: 'http://localhost:3000', scopeSessionId: 's-a', owner: { kind: 'user' } },
    { tabId: 't-a-sub', url: 'http://localhost:3000/docs', owner: { kind: 'session', sessionId: 's-a-child' } },
    { tabId: 't-b1', url: 'https://github.com', scopeSessionId: 's-b', owner: { kind: 'user' } },
    { tabId: 't-wl', url: 'https://gemini.google.com/app', owner: { kind: 'session', sessionId: WEB_LLM_SESSION_ID } },
    { tabId: 't-blank', url: 'about:blank', owner: { kind: 'user' } },
  ];
  const familyA = collectSessionFamilyIds(
    's-a',
    [{ id: 's-a' }, { id: 's-a-child', config: { parentSessionId: 's-a' } }, { id: 's-b' }],
    {},
  );

  const visibleA = filterTabsForSession(tabs, 's-a', { childSessionIds: familyA, isWebLlmSession: false });
  assert.deepEqual(visibleA.map((t) => t.tabId), ['t-a1', 't-a-sub']);
  assert.equal(countOtherSessionTabs(tabs, visibleA), 3);

  const visibleB = filterTabsForSession(tabs, 's-b', { isWebLlmSession: false });
  assert.deepEqual(visibleB.map((t) => t.tabId), ['t-b1']);

  const visibleC = filterTabsForSession(tabs, 's-c', { isWebLlmSession: false });
  assert.deepEqual(visibleC, []);

  // Web LLM sessions automatically include web-llm-settings tabs.
  const visibleWebLlm = filterTabsForSession(tabs, 's-c', { isWebLlmSession: true });
  assert.deepEqual(visibleWebLlm.map((t) => t.tabId), ['t-wl']);

  // Pinned login/handoff tab stays visible even in a non-web-llm session.
  const visibleWithPin = filterTabsForSession(tabs, 's-a', {
    childSessionIds: familyA,
    isWebLlmSession: false,
    pinnedTabId: 't-wl',
  });
  assert.deepEqual(visibleWithPin.map((t) => t.tabId), ['t-a1', 't-a-sub', 't-wl']);

  // "all" scope mode shows every tab across sessions.
  const visibleAll = filterTabsForSession(tabs, 's-a', { scopeMode: 'all' });
  assert.equal(visibleAll.length, tabs.length);

  // Without an active session (standalone window), every tab remains visible.
  assert.equal(isTabVisibleInSession(tabs[2], null), true);
});

test('shouldPinExternalActivation pins web-llm, policy handoff, and external non-blank tabs only', () => {
  assert.equal(
    shouldPinExternalActivation({ tabId: 't-wl', url: 'https://gemini.google.com', owner: { kind: 'session', sessionId: WEB_LLM_SESSION_ID } }, 's-a', null),
    true,
  );
  assert.equal(
    shouldPinExternalActivation({ tabId: 't-p', url: 'https://x.com', scopeSessionId: 's-b' }, 's-a', 't-p'),
    true,
  );
  assert.equal(
    shouldPinExternalActivation({ tabId: 't-ext', url: 'https://docs.example.com', owner: { kind: 'user' } }, 's-a', null),
    true,
  );
  assert.equal(
    shouldPinExternalActivation({ tabId: 't-blank', url: 'about:blank', owner: { kind: 'user' } }, 's-a', null),
    false,
  );
  assert.equal(
    shouldPinExternalActivation({ tabId: 't-b', url: 'https://github.com', scopeSessionId: 's-b', owner: { kind: 'user' } }, 's-a', null),
    false,
    'must never pin another session tab when switching sessions',
  );
});

test('pickActiveTabForSession honors preferred tab or picks latest non-blank tab', () => {
  const tabs = [
    { tabId: 't-1', url: 'https://a.com' },
    { tabId: 't-2', url: 'https://b.com' },
    { tabId: 't-3', url: 'about:blank' },
  ];
  assert.equal(pickActiveTabForSession(tabs, 't-1'), 't-1');
  assert.equal(pickActiveTabForSession(tabs, 'missing'), 't-2');
  assert.equal(pickActiveTabForSession([{ tabId: 't-3', url: 'about:blank' }]), 't-3');
  assert.equal(pickActiveTabForSession([]), null);
});

test('browser session scope patches are applied and idempotent across main, preload, and renderer', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes('/* shine-browser-tab-scope */'));
  assert.ok(mainSrc.includes('/* shine-browser-close-scope */'));
  assert.ok(mainSrc.includes('/* shine-browser-ipc-scope */'));
  assert.equal(patchBrowserScopeMainSource(mainSrc).changed, false);

  const preloadSrc = fs.readFileSync(path.join(root, 'src/preload/index.js'), 'utf8');
  assert.ok(preloadSrc.includes('/* shine-browser-preload-create-scope */'));
  assert.ok(preloadSrc.includes('/* shine-browser-preload-open-scope */'));
  assert.equal(patchBrowserScopePreloadSource(preloadSrc).changed, false);

  const rendererSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(rendererSrc.includes('/* shine-browser-chrome-scope */'));
  assert.ok(rendererSrc.includes('/* shine-browser-scope-toggle */'));
  assert.equal(patchBrowserScopeRendererSource(rendererSrc).changed, false);
});
