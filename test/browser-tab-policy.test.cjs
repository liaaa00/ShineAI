'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const policy = require('../src/main/extensions/browser-tab-policy.cjs');

test('URL classification auto-allows blank/newtab and local preview origins while protecting external and LAN pages', () => {
  // Blank / newtab
  assert.equal(policy.isBlankTabUrl(''), true);
  assert.equal(policy.isBlankTabUrl('about:blank'), true);
  assert.equal(policy.isBlankTabUrl('ABOUT:NEWTAB'), true);
  assert.equal(policy.isBlankTabUrl('chrome://newtab/'), true);
  assert.equal(policy.isBlankTabUrl('edge://newtab'), true);
  assert.equal(policy.isAutoAllowedUserTabUrl('about:blank'), true);

  // Local preview origins (including ShineAI's built-in shineai-html:// preview protocol)
  assert.equal(policy.isLocalPreviewUrl('file:///D:/AI/ShineAI/preview.html'), true);
  assert.equal(policy.isLocalPreviewUrl('shineai-html://f99f9bc217d77c72/index.html'), true);
  assert.equal(policy.isAutoAllowedUserTabUrl('shineai-html://abc123/index.html?t=1'), true);
  assert.equal(policy.isLocalPreviewUrl('http://localhost:5173/app'), true);
  assert.equal(policy.isLocalPreviewUrl('https://localhost/'), true);
  assert.equal(policy.isLocalPreviewUrl('http://127.0.0.1:8080/index.html'), true);
  assert.equal(policy.isLocalPreviewUrl('http://[::1]:3000/'), true);
  assert.equal(policy.isLocalPreviewUrl('http://0.0.0.0:4173/'), true);
  assert.equal(policy.isAutoAllowedUserTabUrl('file:///C:/Users/test/demo.html'), true);

  // External & LAN & internal browser settings stay protected
  for (const url of [
    'https://github.com/settings',
    'https://mail.qq.com/',
    'http://192.168.1.1/admin',
    'http://10.0.0.5:8080/',
    'http://localhost.evil.com/',
    'chrome://settings',
    'devtools://devtools/bundled/inspector.html',
  ]) {
    assert.equal(policy.isAutoAllowedUserTabUrl(url), false, `expected protected URL: ${url}`);
  }
});

function makeFacade({ sessionId = 's1', tabs = [], owners = {}, leased = new Set() } = {}) {
  const leasePrompts = [];
  const tabMap = new Map(tabs.map((t) => [t.tabId, { ...t }]));
  const facade = {
    sessionId,
    targetToTab: new Map(),
    leasePrompts,
    deps: {
      listTabs: () => [...tabMap.values()],
      getTabOwner: (tabId) => owners[tabId] ?? { kind: 'user' },
      policyGate: {
        canWriteUserTab: (tabId, sid) => leased.has(`${tabId}:${sid}`),
      },
    },
    isForeignTab(tabId) {
      const owner = this.deps.getTabOwner(tabId);
      return owner?.kind === 'session' && owner.sessionId !== this.sessionId;
    },
    isProtectedTab(tabId) {
      const owner = this.deps.getTabOwner(tabId);
      return owner?.kind === 'user' || owner?.kind === 'orphan';
    },
    noteUserTabLease(tabId) {
      leasePrompts.push(tabId);
    },
    async tabIdOfTarget(targetId) {
      return this.targetToTab.get(targetId) || '';
    },
    setTabUrl(tabId, nextUrl) {
      const t = tabMap.get(tabId);
      if (t) t.url = nextUrl;
    },
    removeTab(tabId) {
      tabMap.delete(tabId);
    },
  };
  return facade;
}

test('blank and local preview user tabs are auto-allowed without prompting, and claimed blank tabs stay allowed after navigation', () => {
  const facade = makeFacade({
    sessionId: 's1',
    tabs: [
      { tabId: 'tab-blank', url: 'about:blank' },
      { tabId: 'tab-local', url: 'http://127.0.0.1:5173/index.html' },
      { tabId: 'tab-file', url: 'file:///D:/demo.html' },
      { tabId: 'tab-ext', url: 'https://mail.example.com/inbox' },
    ],
  });

  // Blank tab allowed on Page.navigate, then stays allowed for Input.dispatchMouseEvent after moving to external URL
  assert.deepEqual(policy.evaluateProtectedPageWrite(facade, 'tab-blank', 'Page.navigate'), { blocked: false, promptUser: false });
  facade.setTabUrl('tab-blank', 'https://example.org/loaded');
  assert.deepEqual(policy.evaluateProtectedPageWrite(facade, 'tab-blank', 'Input.dispatchMouseEvent'), { blocked: false, promptUser: false });

  // Local preview tabs allowed on both navigate and input
  assert.deepEqual(policy.evaluateProtectedPageWrite(facade, 'tab-local', 'Input.dispatchKeyEvent'), { blocked: false, promptUser: false });
  assert.deepEqual(policy.evaluateProtectedPageWrite(facade, 'tab-file', 'Page.reload'), { blocked: false, promptUser: false });

  // External user tab: Page.navigate is blocked WITHOUT prompting (provider falls back to session tab cleanly)
  assert.deepEqual(policy.evaluateProtectedPageWrite(facade, 'tab-ext', 'Page.navigate'), { blocked: true, promptUser: false });
  // External user tab: Input.* / Page.reload IS blocked WITH user confirmation prompt
  assert.deepEqual(policy.evaluateProtectedPageWrite(facade, 'tab-ext', 'Input.dispatchMouseEvent'), { blocked: true, promptUser: true });
  assert.deepEqual(policy.evaluateProtectedPageWrite(facade, 'tab-ext', 'Page.reload'), { blocked: true, promptUser: true });
  assert.equal(facade.leasePrompts.length, 0);
});

test('pickReusableSessionTarget never leaks cached user tabs or dead tabs as session targets', () => {
  const facade = makeFacade({
    sessionId: 's1',
    tabs: [
      { tabId: 'user-tab', url: 'https://github.com/' },
      { tabId: 'other-session-tab', url: 'https://news.ycombinator.com/' },
      { tabId: 'own-tab', url: 'https://example.com/' },
    ],
    owners: {
      'user-tab': { kind: 'user' },
      'other-session-tab': { kind: 'session', sessionId: 's2' },
      'own-tab': { kind: 'session', sessionId: 's1' },
    },
  });

  // Even when a user tab was cached later in targetToTab, pickReusableSessionTarget ignores it
  facade.targetToTab.set('T-own', 'own-tab');
  facade.targetToTab.set('T-other', 'other-session-tab');
  facade.targetToTab.set('T-user', 'user-tab');
  assert.equal(policy.pickReusableSessionTarget(facade), 'T-own');

  // If the owned tab closes, returns null (so ensureSessionTarget creates a fresh session tab)
  facade.removeTab('own-tab');
  assert.equal(policy.pickReusableSessionTarget(facade), null);
});

test('evaluateExplicitTargetAccess and resolveMcpBrowserTarget redirect browser_navigate away from external user tabs without nagging, while still protecting explicit interaction', async () => {
  const facade = makeFacade({
    sessionId: 's1',
    tabs: [
      { tabId: 'user-ext', url: 'https://bank.example.com/' },
      { tabId: 'user-local', url: 'http://localhost:3000/' },
      { tabId: 'user-preview', url: 'shineai-html://f99f9bc217d77c72/index.html' },
      { tabId: 'other-sess', url: 'https://other.example.com/' },
    ],
    owners: {
      'user-ext': { kind: 'user' },
      'user-local': { kind: 'user' },
      'user-preview': { kind: 'user' },
      'other-sess': { kind: 'session', sessionId: 's2' },
    },
  });
  facade.targetToTab.set('T-ext', 'user-ext');
  facade.targetToTab.set('T-local', 'user-local');
  facade.targetToTab.set('T-preview', 'user-preview');
  facade.targetToTab.set('T-other', 'other-sess');

  const facadeManager = {
    checkTargetAccess: (_sid, targetId, opts) => policy.evaluateExplicitTargetAccess(facade, targetId, opts),
    ensureSessionTarget: async () => 'T-new-session',
  };

  // 1. Local preview user tabs (localhost AND shineai-html://) are allowed for any tool with zero prompt
  const localArgs = await policy.resolveMcpBrowserTarget({
    facadeManager,
    sessionId: 's1',
    toolName: 'browser_screenshot',
    args: { target: { targetId: 'T-local' } },
  });
  assert.equal(localArgs.target.targetId, 'T-local');
  const previewDiagArgs = await policy.resolveMcpBrowserTarget({
    facadeManager,
    sessionId: 's1',
    toolName: 'browser_get_diagnostics',
    args: { target: { targetId: 'T-preview' } },
  });
  assert.equal(previewDiagArgs.target.targetId, 'T-preview');
  assert.equal(facade.leasePrompts.length, 0);

  // 2. browser_navigate on unleased external user tab: silently redirects to session tab, zero prompt!
  const navArgs = await policy.resolveMcpBrowserTarget({
    facadeManager,
    sessionId: 's1',
    toolName: 'browser_navigate',
    args: { url: 'https://docs.example.com', target: { targetId: 'T-ext' } },
  });
  assert.equal(navArgs.target.targetId, 'T-new-session');
  assert.equal(facade.leasePrompts.length, 0);

  // 3. browser_execute_action with action.type='navigate' also redirects cleanly
  const execNavArgs = await policy.resolveMcpBrowserTarget({
    facadeManager,
    sessionId: 's1',
    toolName: 'browser_execute_action',
    args: { action: { type: 'navigate', url: 'https://docs.example.com' }, target: { targetId: 'T-ext' } },
  });
  assert.equal(execNavArgs.target.targetId, 'T-new-session');
  assert.equal(facade.leasePrompts.length, 0);

  // 4. Non-navigate explicit interaction on external user tab STILL denies with clear user-tab message (NOT foreign session) and triggers lease prompt
  await assert.rejects(
    () => policy.resolveMcpBrowserTarget({
      facadeManager,
      sessionId: 's1',
      toolName: 'browser_execute_action',
      args: { action: { type: 'click' }, target: { targetId: 'T-ext' } },
      makeForeignTargetError: (id) => new Error(`FOREIGN:${id}`),
    }),
    /受保护外部网页.*T-ext/,
  );
  assert.deepEqual(facade.leasePrompts, ['user-ext']);

  // 5. Foreign session tab is ALWAYS denied with makeForeignTargetError (even on browser_navigate)
  await assert.rejects(
    () => policy.resolveMcpBrowserTarget({
      facadeManager,
      sessionId: 's1',
      toolName: 'browser_navigate',
      args: { url: 'https://docs.example.com', target: { targetId: 'T-other' } },
      makeForeignTargetError: (id) => new Error(`FOREIGN:${id}`),
    }),
    /FOREIGN:T-other/,
  );
});
