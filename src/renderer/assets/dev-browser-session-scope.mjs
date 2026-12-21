export const WEB_LLM_SESSION_ID = 'web-llm-settings';

export function normalizeSessionId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function getTabSessionId(tab) {
  if (!tab || typeof tab !== 'object') return null;
  const scoped = normalizeSessionId(tab.scopeSessionId);
  if (scoped) return scoped;
  if (tab.owner && tab.owner.kind === 'session') {
    return normalizeSessionId(tab.owner.sessionId);
  }
  return null;
}

export function collectSessionFamilyIds(sessionId, sessions, agentsMap) {
  const family = new Set();
  const rootId = normalizeSessionId(sessionId);
  if (!rootId) return family;
  family.add(rootId);

  const directAgents = agentsMap && typeof agentsMap === 'object' ? agentsMap[rootId] : null;
  if (Array.isArray(directAgents)) {
    for (const agent of directAgents) {
      const childId = normalizeSessionId(agent?.childSessionId);
      if (childId) family.add(childId);
    }
  }

  if (Array.isArray(sessions)) {
    // Include child sessions spawned under this session (two passes handle depth >= 1).
    let added = true;
    let passes = 0;
    while (added && passes < 4) {
      added = false;
      passes += 1;
      for (const session of sessions) {
        const sid = normalizeSessionId(session?.id);
        if (!sid || family.has(sid)) continue;
        const parentId = normalizeSessionId(session?.config?.parentSessionId);
        if (parentId && family.has(parentId)) {
          family.add(sid);
          added = true;
        }
      }
    }
  }

  return family;
}

export function shouldPinExternalActivation(tab, sessionId, policyTabId) {
  if (!tab || typeof tab !== 'object') return false;
  if (policyTabId && tab.tabId === policyTabId) return true;
  const tabSid = getTabSessionId(tab);
  if (tabSid === WEB_LLM_SESSION_ID) return true;
  // An explicit non-blank page opened without a session scope (e.g. external link from Settings)
  // should stay visible instead of vanishing underneath the active session filter.
  if (!tabSid && typeof tab.url === 'string' && tab.url.trim() && tab.url.trim() !== 'about:blank') {
    return true;
  }
  return false;
}

export function isTabVisibleInSession(tab, sessionId, options = {}) {
  const activeSid = normalizeSessionId(sessionId);
  if (!activeSid) return true;
  if (!tab || typeof tab !== 'object') return false;

  const { childSessionIds = null, isWebLlmSession = false, pinnedTabId = null } = options;
  if (pinnedTabId && tab.tabId === pinnedTabId) return true;

  const tabSid = getTabSessionId(tab);
  if (!tabSid) return false;
  if (tabSid === activeSid) return true;
  if (childSessionIds && typeof childSessionIds.has === 'function' && childSessionIds.has(tabSid)) {
    return true;
  }
  if (tabSid === WEB_LLM_SESSION_ID && isWebLlmSession) return true;
  return false;
}

export function filterTabsForSession(tabs, sessionId, options = {}) {
  if (!Array.isArray(tabs)) return [];
  const activeSid = normalizeSessionId(sessionId);
  if (!activeSid || options.scopeMode === 'all') return tabs;
  return tabs.filter((tab) => isTabVisibleInSession(tab, activeSid, options));
}

export function pickActiveTabForSession(visibleTabs, preferredTabId = null) {
  if (!Array.isArray(visibleTabs) || visibleTabs.length === 0) return null;
  if (preferredTabId && visibleTabs.some((tab) => tab?.tabId === preferredTabId)) {
    return preferredTabId;
  }
  for (let i = visibleTabs.length - 1; i >= 0; i -= 1) {
    const tab = visibleTabs[i];
    if (tab?.url && tab.url !== 'about:blank') return tab.tabId;
  }
  return visibleTabs[visibleTabs.length - 1]?.tabId ?? null;
}

export function countOtherSessionTabs(allTabs, visibleTabs) {
  const total = Array.isArray(allTabs) ? allTabs.length : 0;
  const shown = Array.isArray(visibleTabs) ? visibleTabs.length : 0;
  return Math.max(0, total - shown);
}
