'use strict';

// Smart non-intrusive browser tab access policy (Option 1: 智能免打扰).
//
// Principles:
// 1. Blank tabs (about:blank, newtab) and local dev/preview origins
//    (file://, localhost, 127.0.0.1, [::1], 0.0.0.0) are auto-allowed for AI
//    sessions without popping the user-tab confirmation banner.
// 2. If a session claims a blank user tab and navigates it, keep that blank
//    tab auto-allowed for the same session so follow-up interactions on the
//    navigated page do not unexpectedly pop a confirmation mid-task.
// 3. External user-opened websites (e.g. logged-in email/admin/web apps)
//    remain protected:
//    - Session default target resolution (`ensureSessionTarget`) NEVER reuses
//      a user/orphan tab; it only reuses a tab genuinely owned by the session
//      (or opens a new session tab).
//    - `browser_navigate` targeting an unleased external user tab silently
//      redirects to the session's own tab instead of hijacking the user's tab
//      or leaving an orphaned confirmation banner.
//    - Explicit interaction/inspection on an external user webpage still
//      triggers `noteUserTabLease` so the user stays in control.

const BLANK_TAB_RE = /^(?:about:blank|about:newtab|(?:chrome|edge|brave|arc):\/\/newtab(?:[/?#].*)?)$/i;
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

function isBlankTabUrl(rawUrl) {
  const text = String(rawUrl ?? '').trim();
  if (!text) return true;
  return BLANK_TAB_RE.test(text);
}

function isLocalPreviewUrl(rawUrl) {
  const text = String(rawUrl ?? '').trim();
  if (!text) return false;
  if (/^(?:file|shineai-html):\/\//i.test(text)) return true;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isAutoAllowedUserTabUrl(rawUrl) {
  return isBlankTabUrl(rawUrl) || isLocalPreviewUrl(rawUrl);
}

function isOwnedBySession(tabId, sessionId, deps) {
  if (!tabId || !sessionId || typeof deps?.getTabOwner !== 'function') return false;
  const owner = deps.getTabOwner(tabId);
  return owner?.kind === 'session' && owner.sessionId === String(sessionId);
}

function findTabById(deps, tabId) {
  if (!tabId || typeof deps?.listTabs !== 'function') return null;
  const tabs = deps.listTabs();
  if (!Array.isArray(tabs)) return null;
  return tabs.find((tab) => tab && tab.tabId === tabId) || null;
}

/**
 * Determine whether a user/orphan tab is auto-allowed without prompting:
 * - Blank/newtab pages (also remembered per-facade in `_shineClaimedBlankTabs`
 *   so navigating that blank tab to an external URL does not re-lock on step 2).
 * - Local preview pages (`file://`, `localhost`, `127.0.0.1`, `[::1]`, `0.0.0.0`).
 */
function isAutoAllowedUserTab(facade, tabId) {
  if (!facade || !tabId) return false;
  if (typeof facade.isProtectedTab === 'function' && !facade.isProtectedTab(tabId)) {
    return false;
  }
  const tab = findTabById(facade.deps, tabId);
  if (!tab) {
    facade._shineClaimedBlankTabs?.delete(tabId);
    return false;
  }
  if (isAutoAllowedUserTabUrl(tab.url)) {
    if (isBlankTabUrl(tab.url) && facade.sessionId) {
      if (!facade._shineClaimedBlankTabs) facade._shineClaimedBlankTabs = new Set();
      facade._shineClaimedBlankTabs.add(tabId);
    }
    return true;
  }
  if (facade._shineClaimedBlankTabs?.has(tabId)) {
    return true;
  }
  return false;
}

/**
 * Used inside `K5e.ensureSessionTarget()` so cached user/orphan tabs in
 * `targetToTab` are never mistaken for the current session's own tab.
 */
function pickReusableSessionTarget(facade) {
  if (!facade || !facade.sessionId || !facade.targetToTab) return null;
  const liveTabs = typeof facade.deps?.listTabs === 'function' ? facade.deps.listTabs() : null;
  const liveIds = Array.isArray(liveTabs) ? new Set(liveTabs.map((t) => t?.tabId).filter(Boolean)) : null;

  const owned = [];
  for (const [targetId, tabId] of facade.targetToTab.entries()) {
    if (!targetId || !tabId) continue;
    if (!isOwnedBySession(tabId, facade.sessionId, facade.deps)) continue;
    if (liveIds && !liveIds.has(tabId)) {
      facade.targetToTab.delete(targetId);
      continue;
    }
    owned.push(targetId);
  }
  return owned.length > 0 ? owned[owned.length - 1] : null;
}

function isNavigateToolCall(toolName, args) {
  const name = String(toolName || '').trim();
  if (name === 'browser_navigate') return true;
  if (name === 'browser_execute_action') {
    const type = String(args?.action?.type || '').trim().toLowerCase();
    return type === 'navigate';
  }
  return false;
}

/**
 * Evaluate a WebSocket CDP write (`Page.navigate`, `Page.reload`,
 * `Page.navigateToHistoryEntry`, `Input.*`) on a protected user tab.
 *
 * Returns `{ blocked: boolean, promptUser: boolean }`:
 * - Blank / local preview / claimed-blank / leased tabs -> `{ blocked: false, promptUser: false }`.
 * - External user tab + `Page.navigate` -> `{ blocked: true, promptUser: false }`
 *   (protects user's external tab; `BrowserDomCdpProvider.navigateUrl` cleanly
 *    falls back to opening a dedicated session tab without leaving an orphaned
 *    confirmation banner behind).
 * - External user tab + in-place interaction (`Input.*`, reload, history) ->
 *   `{ blocked: true, promptUser: true }` (calls `noteUserTabLease` so the user
 *   can explicitly allow once or deny).
 */
function evaluateProtectedPageWrite(facade, tabId, method) {
  if (!facade || !tabId) return { blocked: false, promptUser: false };
  if (typeof facade.isProtectedTab === 'function' && !facade.isProtectedTab(tabId)) {
    return { blocked: false, promptUser: false };
  }
  if (facade.sessionId && facade.deps?.policyGate?.canWriteUserTab?.(tabId, facade.sessionId)) {
    return { blocked: false, promptUser: false };
  }
  if (isAutoAllowedUserTab(facade, tabId)) {
    return { blocked: false, promptUser: false };
  }
  if (method === 'Page.navigate') {
    return { blocked: true, promptUser: false };
  }
  return { blocked: true, promptUser: true };
}

/**
 * Evaluate an explicit `targetId` reference from MCP browser tool routing.
 * Returns:
 * - `'allow'`: safe to proceed on this targetId.
 * - `'redirect_session_tab'`: `browser_navigate` targeted an unleased external
 *   user tab — caller should route to `ensureSessionTarget` instead of popping
 *   a lease banner or overwriting the user's tab.
 * - `'deny_foreign_session'`: belongs to another AI session (strict isolation).
 * - `'deny_user_tab'`: non-navigate access to an unleased external user tab
 *   (already called `noteUserTabLease` so the user can allow once or deny).
 */
async function evaluateExplicitTargetAccess(facade, targetId, options = {}) {
  if (!facade || !facade.sessionId || !targetId) return 'allow';
  const cachedTabId = facade.targetToTab?.get?.(targetId) || '';
  const tabId = cachedTabId || await facade.tabIdOfTarget(targetId).catch(() => '');
  if (!tabId) return 'allow';
  if (facade.isForeignTab(tabId)) return 'deny_foreign_session';
  if (!facade.isProtectedTab(tabId)) return 'allow';
  if (facade.deps?.policyGate?.canWriteUserTab?.(tabId, facade.sessionId)) return 'allow';
  if (isAutoAllowedUserTab(facade, tabId)) return 'allow';
  if (options.isNavigate) return 'redirect_session_tab';
  facade.noteUserTabLease(tabId);
  return 'deny_user_tab';
}

function makeProtectedUserTabError(targetId) {
  return new Error(
    `该标签页为用户手动打开的受保护外部网页（targetId: ${targetId}），需用户在内置浏览器确认「允许本次」后才可操作；若无需操作该页，请调用 browser_new_tab 或省略 target。`,
  );
}

/**
 * Convenience helper for `J5e` session facade manager + MCP browser tool router.
 * Mutates a shallow copy of `args` to redirect `browser_navigate` onto a clean
 * session tab when it would otherwise hit an unleased external user tab.
 */
async function resolveMcpBrowserTarget({ facadeManager, sessionId, toolName, args, makeForeignTargetError }) {
  const targetId = args?.target && typeof args.target === 'object' && typeof args.target.targetId === 'string'
    ? args.target.targetId
    : '';
  if (!targetId || !facadeManager) return args;

  const isNav = isNavigateToolCall(toolName, args);
  let verdict = 'allow';
  if (typeof facadeManager.checkTargetAccess === 'function') {
    verdict = await facadeManager.checkTargetAccess(sessionId, targetId, { isNavigate: isNav }).catch(() => 'allow');
  } else if (typeof facadeManager.isForeignTargetId === 'function') {
    const denied = await facadeManager.isForeignTargetId(sessionId, targetId).catch(() => false);
    verdict = denied ? 'deny_foreign_session' : 'allow';
  }

  if (verdict === 'deny_user_tab') {
    throw makeProtectedUserTabError(targetId);
  }

  if (verdict === 'deny_foreign_session' || verdict === 'deny') {
    const err = typeof makeForeignTargetError === 'function'
      ? makeForeignTargetError(targetId)
      : new Error(`Target ${targetId} belongs to another session`);
    throw err;
  }

  if (verdict === 'redirect_session_tab') {
    const sessionTargetId = typeof facadeManager.ensureSessionTarget === 'function'
      ? await facadeManager.ensureSessionTarget(sessionId).catch(() => null)
      : null;
    const nextArgs = { ...args };
    if (sessionTargetId) {
      nextArgs.target = { targetId: sessionTargetId };
    } else {
      delete nextArgs.target;
    }
    return nextArgs;
  }

  return args;
}

module.exports = {
  isBlankTabUrl,
  isLocalPreviewUrl,
  isAutoAllowedUserTabUrl,
  isOwnedBySession,
  isAutoAllowedUserTab,
  pickReusableSessionTarget,
  isNavigateToolCall,
  evaluateProtectedPageWrite,
  evaluateExplicitTargetAccess,
  resolveMcpBrowserTarget,
};
