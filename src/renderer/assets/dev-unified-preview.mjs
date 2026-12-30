/**
 * Antigravity-style Unified Preview Workbench (`dev-unified-preview.mjs`)
 *
 * Unifies local file previews (Monaco code editor, Markdown, HTML, images, video,
 * PDF, Office) and the built-in Chromium browser (`WebContentsView`) into a single
 * right-hand workbench pane with one mixed tab bar and seamless native view occlusion.
 */

const UNIFIED_KINDS = new Set(['files', 'browser']);

export function isUnifiedPreviewKind(kind) {
  return UNIFIED_KINDS.has(kind);
}

export function isPureUnifiedPreviewPane(pane) {
  return Boolean(
    pane &&
    pane.id !== 'main' &&
    Array.isArray(pane.tabs) &&
    pane.tabs.length > 0 &&
    pane.tabs.every((tab) => isUnifiedPreviewKind(tab?.kind))
  );
}

/**
 * Collapses duplicate `files` + `browser` entries inside a secondary pane so
 * at most one UnifiedPreviewWorkbench instance is ever mounted per pane.
 */
export function dedupeUnifiedPaneTabs(tabs) {
  if (!Array.isArray(tabs)) return [];
  const out = [];
  let sawUnified = false;
  for (const tab of tabs) {
    if (!tab) continue;
    if (isUnifiedPreviewKind(tab.kind)) {
      if (sawUnified) continue;
      sawUnified = true;
      out.push({ ...tab, __unifiedPreviewSlot: true });
    } else {
      out.push(tab);
    }
  }
  return out;
}

export function isBlankBrowserTab(tab) {
  if (!tab) return true;
  const url = typeof tab.url === 'string' ? tab.url.trim() : '';
  return !url || url === 'about:blank';
}

export function formatBrowserTabLabel(tab, zh = true) {
  if (isBlankBrowserTab(tab)) {
    return zh ? '新标签页' : 'New Tab';
  }
  const title = typeof tab.title === 'string' ? tab.title.trim() : '';
  if (title && title.toLowerCase() !== 'about:blank') {
    return title;
  }
  const url = typeof tab.url === 'string' ? tab.url.trim() : '';
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
      return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    }
    if (parsed.protocol === 'shineai-html:') {
      const seg = parsed.pathname.split('/').filter(Boolean).pop();
      return seg ? decodeURIComponent(seg) : 'HTML';
    }
    return parsed.hostname || url;
  } catch {
    return url || (zh ? '网页' : 'Web Page');
  }
}

export function normalizeQuickUrlInput(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) return text;
  if (/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/|$)/i.test(text)) {
    return `http://${text}`;
  }
  if (/^:\d+(?:\/|$)/.test(text)) {
    return `http://localhost${text}`;
  }
  if (!/\s/.test(text) && text.includes('.')) {
    return `https://${text}`;
  }
  return `https://www.bing.com/search?q=${encodeURIComponent(text)}`;
}

/**
 * Filters browser tabs for display in the unified mixed tab bar.
 * Implicit `about:blank` placeholder tabs auto-created by Electron `attachEmbed`
 * or `closeTab` are hidden unless the user explicitly asked for a new blank tab.
 */
export function filterVisibleBrowserTabs({ browserTabs = [], fileTabsCount = 0, allowImplicitBlank = false } = {}) {
  if (!Array.isArray(browserTabs) || browserTabs.length === 0) return [];
  const out = [];
  for (const tab of browserTabs) {
    if (!tab || !tab.tabId) continue;
    const blank = isBlankBrowserTab(tab);
    const hasError = typeof tab.errorText === 'string' && tab.errorText.trim().length > 0;
    const isAiOwned = tab.owner?.kind === 'session';
    if (!blank || hasError || isAiOwned) {
      out.push(tab);
      continue;
    }
    if (allowImplicitBlank) {
      out.push(tab);
    }
  }
  void fileTabsCount;
  return out;
}

/**
 * Produces a stable ordered mixed list of open file tabs and visible browser tabs.
 */
export function mergeUnifiedTabs({ fileTabs = [], browserTabs = [], tabOrder = [], zh = true } = {}) {
  const byKey = new Map();
  const discoveredOrder = [];

  for (const ft of Array.isArray(fileTabs) ? fileTabs : []) {
    if (!ft || !ft.id) continue;
    const key = `file:${ft.id}`;
    discoveredOrder.push(key);
    byKey.set(key, {
      key,
      kind: 'file',
      id: ft.id,
      title: ft.name || ft.path || (zh ? '未命名文件' : 'Untitled'),
      subtitle: ft.path || '',
      path: ft.path || '',
      language: ft.language || '',
      previewMode: ft.previewMode || '',
      isDirty: Boolean(ft.isDirty),
      isEditable: ft.isEditable !== false,
      isLoading: Boolean(ft.isLoading),
      hasError: Boolean(ft.error),
    });
  }

  for (const bt of Array.isArray(browserTabs) ? browserTabs : []) {
    if (!bt || !bt.tabId) continue;
    const key = `browser:${bt.tabId}`;
    discoveredOrder.push(key);
    const blank = isBlankBrowserTab(bt);
    byKey.set(key, {
      key,
      kind: 'browser',
      id: bt.tabId,
      title: formatBrowserTabLabel(bt, zh),
      subtitle: blank ? '' : (bt.url || ''),
      url: bt.url || '',
      favicon: bt.favicon || '',
      isLoading: Boolean(bt.isLoading),
      hasError: typeof bt.errorText === 'string' && bt.errorText.trim().length > 0,
      owner: bt.owner || null,
      isBlank: blank,
    });
  }

  const nextOrder = [];
  const seen = new Set();
  for (const key of Array.isArray(tabOrder) ? tabOrder : []) {
    if (byKey.has(key) && !seen.has(key)) {
      seen.add(key);
      nextOrder.push(key);
    }
  }
  for (const key of discoveredOrder) {
    if (!seen.has(key)) {
      seen.add(key);
      nextOrder.push(key);
    }
  }

  const items = nextOrder.map((key) => byKey.get(key));
  return { items, nextOrder };
}

/**
 * Resolves the active unified tab key given current state and intent signals.
 */
export function resolveActiveUnifiedKey({
  currentKey = null,
  items = [],
  preferredKind = null,
  activeFileTabId = null,
  activeBrowserTabId = null,
} = {}) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const hasKey = (key) => Boolean(key) && items.some((item) => item.key === key);

  if (preferredKind === 'file') {
    const fileKey = activeFileTabId ? `file:${activeFileTabId}` : null;
    if (hasKey(fileKey)) return fileKey;
    const firstFile = items.find((item) => item.kind === 'file');
    if (firstFile) return firstFile.key;
  }

  if (preferredKind === 'browser') {
    const browserKey = activeBrowserTabId ? `browser:${activeBrowserTabId}` : null;
    if (hasKey(browserKey)) return browserKey;
    const firstBrowser = items.find((item) => item.kind === 'browser');
    if (firstBrowser) return firstBrowser.key;
  }

  if (hasKey(currentKey)) return currentKey;

  const fallbackFile = activeFileTabId ? `file:${activeFileTabId}` : null;
  if (hasKey(fallbackFile)) return fallbackFile;
  const fallbackBrowser = activeBrowserTabId ? `browser:${activeBrowserTabId}` : null;
  if (hasKey(fallbackBrowser)) return fallbackBrowser;

  return items[0].key;
}

/**
 * Picks the adjacent surviving tab key (right neighbor preferred, else left)
 * when closing an active tab, crossing file/browser boundaries naturally.
 */
export function resolveNextKeyAfterClose(items = [], closingKey = null) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const idx = items.findIndex((item) => item.key === closingKey);
  const remaining = items.filter((item) => item.key !== closingKey);
  if (remaining.length === 0) return null;
  if (idx < 0) return remaining[0].key;
  return remaining[Math.min(idx, remaining.length - 1)].key;
}

/**
 * Computes the single top-bar "预览" button action for the Antigravity-style
 * unified right workbench pane.
 */
export function resolveToggleUnifiedPaneAction({
  secPane = null,
  secOpen = false,
  activeFileCount = 0,
  activeBrowserCount = 0,
} = {}) {
  const secIsUnified = Boolean(secPane && isUnifiedPreviewKind(secPane.active));
  if (secOpen && secIsUnified) {
    return { action: 'collapse', paneId: secPane.id };
  }
  if (secPane && secIsUnified) {
    return { action: 'expand', paneId: secPane.id };
  }
  const kind = activeFileCount === 0 && activeBrowserCount > 0 ? 'browser' : 'files';
  return { action: 'open', kind };
}

// ---------------------------------------------------------------------------
// Lightweight Intent Bus (links openViewBesideMain('files'|'browser') -> pane)
// ---------------------------------------------------------------------------

let intentSeq = 0;
let latestIntent = { kind: null, seq: 0, allowBlank: false };
const intentListeners = new Set();

export function notifyUnifiedSurfaceIntent(kind, { allowBlank = false } = {}) {
  if (kind !== 'file' && kind !== 'browser') return;
  intentSeq += 1;
  latestIntent = { kind, seq: intentSeq, allowBlank: Boolean(allowBlank) };
  for (const listener of [...intentListeners]) {
    try {
      listener(latestIntent);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function getUnifiedSurfaceIntent() {
  return latestIntent;
}

export function subscribeUnifiedSurfaceIntent(listener) {
  if (typeof listener !== 'function') return () => {};
  intentListeners.add(listener);
  return () => {
    intentListeners.delete(listener);
  };
}

export function clearUnifiedSurfaceIntentForTests() {
  intentSeq = 0;
  latestIntent = { kind: null, seq: 0, allowBlank: false };
  intentListeners.clear();
}

/**
 * Opens a local HTML file directly inside the unified right Preview & Browser Workbench
 * (resolving via shineai-html:// preview URL, reusing an existing tab for the same URL
 * or a lone blank placeholder tab). Returns false if preview URL or browser bridge is
 * unavailable so callers can cleanly fall back to modal preview.
 */
export async function openHtmlFileInUnifiedPreview({
  filePath,
  useUIStore,
  useSessionStore,
  getBrowserBridge,
  htmlPreviewUrl,
} = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  try {
    const resolveUrl = typeof htmlPreviewUrl === 'function'
      ? htmlPreviewUrl
      : window?.shineAI?.fileManager?.htmlPreviewUrl;
    if (typeof resolveUrl !== 'function') return false;
    const res = await resolveUrl(filePath);
    const previewUrl = res?.success && typeof res.url === 'string' && res.url.trim() ? res.url.trim() : '';
    if (!previewUrl) return false;

    const bridge = typeof getBrowserBridge === 'function' ? getBrowserBridge() : null;
    if (!bridge) return false;

    const selectedSessionId = useSessionStore?.getState?.()?.selectedSessionId || null;
    notifyUnifiedSurfaceIntent('browser');
    useUIStore?.getState?.()?.openViewBesideMain?.('browser');

    const latest = await bridge.getState?.().catch(() => null);
    const tabs = Array.isArray(latest?.tabs) ? latest.tabs : [];
    const existingSame = tabs.find((t) => t && t.url === previewUrl);
    if (existingSame?.tabId) {
      await bridge.activateTab?.(existingSame.tabId);
      return true;
    }

    const sessionTabs = selectedSessionId
      ? tabs.filter((t) => !t?.scopeSessionId || t.scopeSessionId === selectedSessionId)
      : tabs;
    const loneBlank = sessionTabs.length === 1 && isBlankBrowserTab(sessionTabs[0]) ? sessionTabs[0] : null;
    if (loneBlank?.tabId && typeof bridge.navigate === 'function') {
      await bridge.activateTab?.(loneBlank.tabId);
      await bridge.navigate(loneBlank.tabId, previewUrl);
      return true;
    }

    const opts = selectedSessionId ? { sessionId: selectedSessionId } : undefined;
    await bridge.createTab?.(previewUrl, opts);
    return true;
  } catch {
    return false;
  }
}

const QUICK_LAUNCH_ENTRIES = [
  { label: 'localhost:3000', url: 'http://localhost:3000' },
  { label: 'localhost:5173', url: 'http://localhost:5173' },
  { label: 'localhost:8080', url: 'http://localhost:8080' },
  { label: 'GitHub', url: 'https://github.com' },
  { label: 'DeepSeek', url: 'https://chat.deepseek.com' },
  { label: 'Kimi', url: 'https://kimi.moonshot.cn' },
  { label: '豆包', url: 'https://www.doubao.com' },
];

// ---------------------------------------------------------------------------
// React UI Factory
// ---------------------------------------------------------------------------

export function createUnifiedPreviewUI({
  React,
  jsxRuntime,
  useUIStore,
  useFileTabStore,
  useFileManagerStore,
  useSessionStore,
  FilePane,
  BrowserPaneHost,
  FileIcon,
  ContextMenu,
  Icons,
  getBrowserBridge,
  filterTabsForSession,
  collectSessionFamilyIds,
  countOtherSessionTabs,
  useEmbeddedBrowserSuppression,
  openInBuiltinBrowser,
  toPlatformShortcutLabel,
  getLanguage,
  tFileManager,
  tKanban,
}) {
  const { jsx, jsxs, Fragment } = jsxRuntime;
  const UnifiedPreviewContext = React.createContext(null);

  function useUnifiedPreviewHost() {
    return React.useContext(UnifiedPreviewContext);
  }

  function UnifiedPreviewWorkbench({
    paneId,
    paneActiveKind = 'files',
    paneCollapsed = false,
    isVisible = true,
    showPaneControls = false,
    showCollapse = false,
    onToggleCollapse,
    showMaximize = false,
    onMaximize,
    showClosePane = false,
    onClosePane,
  } = {}) {
    const lang = typeof getLanguage === 'function' ? getLanguage() : 'zh-CN';
    const zh = String(lang || '').startsWith('zh');

    const {
      tabs: fileTabs,
      activeTabId: activeFileTabId,
      setActiveTab: setActiveFileTab,
      closeTab: closeFileTab,
      closeOtherTabs: closeOtherFileTabs,
      closeTabsToLeft: closeFileTabsToLeft,
      closeTabsToRight: closeFileTabsToRight,
      closeSavedTabs: closeSavedFileTabs,
      closeAllTabs: closeAllFileTabs,
    } = useFileTabStore();
    const revealPathInTree = useFileManagerStore((s) => s.revealPathInTree);

    const selectedSessionId = useSessionStore((s) => s.selectedSessionId);
    const allSessions = useSessionStore((s) => s.sessions);
    const allAgents = useSessionStore((s) => s.agents);
    const currentSessionProvider = React.useMemo(() => {
      if (!selectedSessionId || !Array.isArray(allSessions)) return null;
      return allSessions.find((item) => item.id === selectedSessionId)?.config?.providerId ?? null;
    }, [allSessions, selectedSessionId]);
    const childSessionIds = React.useMemo(
      () => collectSessionFamilyIds(selectedSessionId, allSessions, allAgents),
      [selectedSessionId, allSessions, allAgents]
    );

    const [scopeMode, setScopeMode] = React.useState('session');
    const [rawBrowserState, setRawBrowserState] = React.useState({
      tabs: [],
      activeTabId: null,
      policy: null,
    });
    const [browserHostMeta, setBrowserHostMeta] = React.useState({
      aiActiveTabIds: new Set(),
      canReopenClosed: false,
      zoomFactor: 1,
      canZoom: false,
      ready: false,
    });
    const browserActionsRef = React.useRef(null);

    // Lightweight subscription to main browser bridge even before BrowserPaneHost mounts
    React.useEffect(() => {
      const bridge = getBrowserBridge?.();
      if (!bridge) return undefined;
      let disposed = false;
      void bridge.getState?.().then((st) => {
        if (!disposed && st && Array.isArray(st.tabs)) {
          setRawBrowserState({
            tabs: st.tabs,
            activeTabId: st.activeTabId ?? null,
            policy: st.policy ?? null,
          });
        }
      }).catch(() => {});
      const off = bridge.onStateChanged?.((st) => {
        if (!disposed && st && Array.isArray(st.tabs)) {
          setRawBrowserState({
            tabs: st.tabs,
            activeTabId: st.activeTabId ?? null,
            policy: st.policy ?? null,
          });
        }
      });
      // When main-process BrowserManager asks to reveal the embedded browser
      // (e.g. AI browser tool navigating an existing tab while user is viewing a file tab),
      // immediately focus the browser tab inside the unified mixed strip.
      const offEnsure = bridge.onEnsurePane?.((payload) => {
        if (disposed || payload?.background) return;
        setAllowImplicitBlank(true);
        setBrowserMounted(true);
        notifyUnifiedSurfaceIntent('browser', { allowBlank: true });
      });
      return () => {
        disposed = true;
        off?.();
        offEnsure?.();
      };
    }, []);

    const scopedBrowserTabs = React.useMemo(
      () => filterTabsForSession(rawBrowserState.tabs, selectedSessionId, {
        childSessionIds,
        isWebLlmSession: currentSessionProvider === 'web-llm',
        scopeMode,
        pinnedTabId: null,
      }),
      [rawBrowserState.tabs, selectedSessionId, childSessionIds, currentSessionProvider, scopeMode]
    );
    const allBrowserTabsCount = rawBrowserState.tabs.length;
    const otherSessionTabCount = React.useMemo(
      () => countOtherSessionTabs(rawBrowserState.tabs, scopedBrowserTabs),
      [rawBrowserState.tabs, scopedBrowserTabs]
    );

    const [allowImplicitBlank, setAllowImplicitBlank] = React.useState(() => paneActiveKind === 'browser');
    const visibleBrowserTabs = React.useMemo(
      () => filterVisibleBrowserTabs({
        browserTabs: scopedBrowserTabs,
        fileTabsCount: fileTabs.length,
        allowImplicitBlank,
      }),
      [scopedBrowserTabs, fileTabs.length, allowImplicitBlank]
    );

    const activeScopedBrowserTabId = React.useMemo(() => {
      if (visibleBrowserTabs.some((t) => t.tabId === rawBrowserState.activeTabId)) {
        return rawBrowserState.activeTabId;
      }
      return visibleBrowserTabs[0]?.tabId ?? null;
    }, [visibleBrowserTabs, rawBrowserState.activeTabId]);

    const tabOrderRef = React.useRef([]);
    const { items, nextOrder } = React.useMemo(
      () => mergeUnifiedTabs({
        fileTabs,
        browserTabs: visibleBrowserTabs,
        tabOrder: tabOrderRef.current,
        zh,
      }),
      [fileTabs, visibleBrowserTabs, zh]
    );
    tabOrderRef.current = nextOrder;

    const [activeKey, setActiveKey] = React.useState(() => resolveActiveUnifiedKey({
      currentKey: null,
      items,
      preferredKind: paneActiveKind === 'browser' ? 'browser' : 'file',
      activeFileTabId,
      activeBrowserTabId: activeScopedBrowserTabId,
    }));

    const [browserMounted, setBrowserMounted] = React.useState(() => (
      paneActiveKind === 'browser' || visibleBrowserTabs.length > 0
    ));
    const [quickUrl, setQuickUrl] = React.useState('');
    const [ctxMenu, setCtxMenu] = React.useState({ visible: false, x: 0, y: 0, item: null });
    const [openingHtmlInBrowser, setOpeningHtmlInBrowser] = React.useState(false);

    // Track previous values to detect newly opened files or browser tabs without stealing focus on routine updates
    const prevFileActiveRef = React.useRef(activeFileTabId);
    const prevFileIdsRef = React.useRef(new Set(fileTabs.map((t) => t.id)));
    const prevBrowserIdsRef = React.useRef(new Set(visibleBrowserTabs.map((t) => t.tabId)));
    const prevIntentSeqRef = React.useRef(getUnifiedSurfaceIntent().seq);
    const prevPaneActiveKindRef = React.useRef(paneActiveKind);

    // 1. React to external file open / file activation (never steal focus when closing an inactive file tab)
    React.useEffect(() => {
      const prevIds = prevFileIdsRef.current;
      const curIds = new Set(fileTabs.map((t) => t.id));
      const addedFile = fileTabs.find((t) => !prevIds.has(t.id));
      const removedFile = curIds.size < prevIds.size;
      const activeChanged = activeFileTabId && activeFileTabId !== prevFileActiveRef.current;
      prevFileIdsRef.current = curIds;
      prevFileActiveRef.current = activeFileTabId;

      if (addedFile) {
        setActiveKey(`file:${addedFile.id}`);
      } else if (activeChanged && !removedFile) {
        setActiveKey(`file:${activeFileTabId}`);
      }
    }, [fileTabs, activeFileTabId]);

    // 2. React to newly created/navigated visible browser tabs
    React.useEffect(() => {
      const prevIds = prevBrowserIdsRef.current;
      const curIds = new Set(visibleBrowserTabs.map((t) => t.tabId));
      const addedBrowser = visibleBrowserTabs.find((t) => !prevIds.has(t.tabId));
      prevBrowserIdsRef.current = curIds;

      if (visibleBrowserTabs.length > 0 && !browserMounted) {
        setBrowserMounted(true);
      }
      if (addedBrowser) {
        setActiveKey(`browser:${addedBrowser.tabId}`);
      }
    }, [visibleBrowserTabs, browserMounted]);

    // 3. React to explicit paneActiveKind transitions (e.g. openViewBesideMain('files'|'browser'))
    React.useEffect(() => {
      if (paneActiveKind === prevPaneActiveKindRef.current) return;
      prevPaneActiveKindRef.current = paneActiveKind;
      if (paneActiveKind === 'browser') {
        setAllowImplicitBlank(true);
        setBrowserMounted(true);
        const target = resolveActiveUnifiedKey({
          currentKey: activeKey,
          items,
          preferredKind: 'browser',
          activeFileTabId,
          activeBrowserTabId: activeScopedBrowserTabId,
        });
        if (target) setActiveKey(target);
      } else if (paneActiveKind === 'files' && fileTabs.length > 0) {
        const target = resolveActiveUnifiedKey({
          currentKey: activeKey,
          items,
          preferredKind: 'file',
          activeFileTabId,
          activeBrowserTabId: activeScopedBrowserTabId,
        });
        if (target) setActiveKey(target);
      }
    }, [paneActiveKind, activeKey, items, fileTabs.length, activeFileTabId, activeScopedBrowserTabId]);

    // 4. React to monotonic intent bus (handles repeated openViewBesideMain('files') or ('browser'))
    React.useEffect(() => {
      const applyIntent = (intent) => {
        if (!intent || intent.seq <= prevIntentSeqRef.current) return;
        prevIntentSeqRef.current = intent.seq;
        if (intent.kind === 'browser') {
          if (intent.allowBlank) setAllowImplicitBlank(true);
          setBrowserMounted(true);
          setActiveKey((prev) => resolveActiveUnifiedKey({
            currentKey: prev,
            items,
            preferredKind: 'browser',
            activeFileTabId,
            activeBrowserTabId: activeScopedBrowserTabId,
          }) ?? prev);
        } else if (intent.kind === 'file') {
          setActiveKey((prev) => resolveActiveUnifiedKey({
            currentKey: prev,
            items,
            preferredKind: 'file',
            activeFileTabId,
            activeBrowserTabId: activeScopedBrowserTabId,
          }) ?? prev);
        }
      };
      applyIntent(getUnifiedSurfaceIntent());
      return subscribeUnifiedSurfaceIntent(applyIntent);
    }, [items, activeFileTabId, activeScopedBrowserTabId]);

    // 5. Keep resolvedActiveKey valid whenever items change (e.g. session switch or external close)
    const resolvedActiveKey = React.useMemo(
      () => resolveActiveUnifiedKey({
        currentKey: activeKey,
        items,
        preferredKind: null,
        activeFileTabId,
        activeBrowserTabId: activeScopedBrowserTabId,
      }),
      [activeKey, items, activeFileTabId, activeScopedBrowserTabId]
    );

    React.useEffect(() => {
      if (resolvedActiveKey !== activeKey) {
        setActiveKey(resolvedActiveKey);
      }
    }, [resolvedActiveKey, activeKey]);

    const activeItem = React.useMemo(
      () => items.find((item) => item.key === resolvedActiveKey) ?? null,
      [items, resolvedActiveKey]
    );
    const activeKind = activeItem?.kind ?? (items.length === 0 ? 'empty' : 'file');

    // Keep main-process active browser tab aligned when unified active tab falls back
    // to a browser tab automatically (e.g. after "Close all files").
    React.useEffect(() => {
      if (paneCollapsed || !isVisible || activeItem?.kind !== 'browser') return;
      if (rawBrowserState.activeTabId && rawBrowserState.activeTabId === activeItem.id) return;
      const activate = browserActionsRef.current?.activateTab || getBrowserBridge?.()?.activateTab;
      if (activate) {
        void Promise.resolve(activate(activeItem.id)).catch(() => {});
      }
    }, [paneCollapsed, isVisible, activeItem?.kind, activeItem?.id, rawBrowserState.activeTabId]);

    // Sync underlying store / bridge when user selects a tab
    const selectUnifiedItem = React.useCallback((item) => {
      if (!item) return;
      setActiveKey(item.key);
      if (item.kind === 'file') {
        setActiveFileTab(item.id);
      } else if (item.kind === 'browser') {
        setBrowserMounted(true);
        const activate = browserActionsRef.current?.activateTab || getBrowserBridge?.()?.activateTab;
        if (activate) {
          void Promise.resolve(activate(item.id)).catch(() => {});
        }
      }
    }, [setActiveFileTab]);

    // Open a new blank or URL browser tab from `+` or unified empty start view.
    // Always ensure `attachEmbed()` has claimed the main window BEFORE `createTab()`
    // so main-process `ensureWindow()` never flashes a standalone floating browser window.
    const handleOpenNewBrowserTab = React.useCallback(async (rawUrl) => {
      const normalized = rawUrl ? normalizeQuickUrlInput(rawUrl) : void 0;
      if (!normalized) {
        setAllowImplicitBlank(true);
      }
      const bridge = getBrowserBridge?.();
      if (!bridge) {
        setBrowserMounted(true);
        return;
      }
      try {
        if (!browserMounted && typeof bridge.attachEmbed === 'function') {
          await bridge.attachEmbed();
        }
        const latestState = await bridge.getState?.().catch(() => null);
        const latestTabs = Array.isArray(latestState?.tabs) ? latestState.tabs : scopedBrowserTabs;
        const latestScoped = filterTabsForSession(latestTabs, selectedSessionId, {
          childSessionIds,
          isWebLlmSession: currentSessionProvider === 'web-llm',
          scopeMode,
          pinnedTabId: null,
        });
        // Reuse an empty `about:blank` tab already present in this session (e.g. created by attachEmbed or closeTab)
        const existingBlank = latestScoped.find((t) => isBlankBrowserTab(t))
          || (!browserMounted ? latestTabs.find((t) => isBlankBrowserTab(t) && !t.scopeSessionId) : null);

        if (!normalized) {
          if (existingBlank) {
            await bridge.activateTab?.(existingBlank.tabId);
            setBrowserMounted(true);
            setActiveKey(`browser:${existingBlank.tabId}`);
            return;
          }
          const opts = selectedSessionId ? { sessionId: selectedSessionId } : void 0;
          const created = await bridge.createTab?.(void 0, opts);
          const createdId = typeof created === 'string' ? created : (created?.tabId || created?.id || null);
          setBrowserMounted(true);
          if (createdId) setActiveKey(`browser:${createdId}`);
          return;
        }

        // Navigating to an explicit URL: reuse a lone hidden blank placeholder tab so no stray "新标签页" appears
        if (existingBlank && latestScoped.length <= 1 && !allowImplicitBlank) {
          await bridge.activateTab?.(existingBlank.tabId);
          await bridge.navigate?.(existingBlank.tabId, normalized);
          setBrowserMounted(true);
          setActiveKey(`browser:${existingBlank.tabId}`);
          return;
        }

        const opts = selectedSessionId ? { sessionId: selectedSessionId } : void 0;
        const created = await bridge.createTab?.(normalized, opts);
        const createdId = typeof created === 'string' ? created : (created?.tabId || created?.id || null);
        setBrowserMounted(true);
        if (createdId) {
          setActiveKey(`browser:${createdId}`);
        }
      } catch (err) {
        setBrowserMounted(true);
        console.error('[UnifiedPreview] create browser tab failed:', err);
      }
    }, [browserMounted, allowImplicitBlank, scopedBrowserTabs, selectedSessionId, childSessionIds, currentSessionProvider, scopeMode]);

    const handleCloseUnifiedItem = React.useCallback((item) => {
      if (!item) return;
      const isClosingActive = resolvedActiveKey === item.key;
      const nextKey = isClosingActive ? resolveNextKeyAfterClose(items, item.key) : resolvedActiveKey;

      if (item.kind === 'file') {
        if (isClosingActive && nextKey) {
          setActiveKey(nextKey);
          if (nextKey.startsWith('browser:')) {
            const nextBrowserId = nextKey.slice('browser:'.length);
            const activate = browserActionsRef.current?.activateTab || getBrowserBridge?.()?.activateTab;
            if (activate) void Promise.resolve(activate(nextBrowserId)).catch(() => {});
          }
        }
        closeFileTab(item.id);
        return;
      }

      if (item.kind === 'browser') {
        const remainingVisibleBrowsers = visibleBrowserTabs.filter((t) => t.tabId !== item.id);
        if (remainingVisibleBrowsers.length === 0) {
          // Suppress main-process auto-created replacement `about:blank` placeholder
          setAllowImplicitBlank(false);
        }
        if (isClosingActive) {
          setActiveKey(nextKey);
          if (nextKey && nextKey.startsWith('file:')) {
            setActiveFileTab(nextKey.slice('file:'.length));
          } else if (nextKey && nextKey.startsWith('browser:')) {
            const nextBrowserId = nextKey.slice('browser:'.length);
            const activate = browserActionsRef.current?.activateTab || getBrowserBridge?.()?.activateTab;
            if (activate) void Promise.resolve(activate(nextBrowserId)).catch(() => {});
          }
        }
        const closeFn = browserActionsRef.current?.closeTab || getBrowserBridge?.()?.closeTab;
        if (closeFn) {
          void Promise.resolve(closeFn(item.id)).catch(() => {});
        }
      }
    }, [resolvedActiveKey, items, visibleBrowserTabs, closeFileTab, setActiveFileTab]);

    const handleOpenHtmlInBrowser = React.useCallback(async (filePath) => {
      if (!filePath || openingHtmlInBrowser) return;
      setOpeningHtmlInBrowser(true);
      try {
        const res = await window.shineAI?.fileManager?.htmlPreviewUrl?.(filePath);
        if (res?.success && res.url) {
          await handleOpenNewBrowserTab(res.url);
        } else if (typeof openInBuiltinBrowser === 'function') {
          openInBuiltinBrowser(`file:///${filePath.replaceAll('\\', '/')}`);
        }
      } finally {
        setOpeningHtmlInBrowser(false);
      }
    }, [openingHtmlInBrowser, handleOpenNewBrowserTab]);

    // Horizontal wheel scroll & active tab scroll-into-view on the unified mixed strip
    const scrollerRef = React.useRef(null);
    React.useEffect(() => {
      const el = scrollerRef.current;
      if (!el) return undefined;
      const onWheel = (ev) => {
        if (ev.ctrlKey) return;
        if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
        if (el.scrollWidth <= el.clientWidth + 2) return;
        ev.preventDefault();
        el.scrollBy({ left: ev.deltaY });
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, []);

    React.useEffect(() => {
      if (!resolvedActiveKey) return;
      const el = scrollerRef.current?.querySelector('[role="tab"][aria-selected="true"]');
      el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [resolvedActiveKey, items.length]);

    // Context menu suppresses native WebContentsView while open
    useEmbeddedBrowserSuppression(ctxMenu.visible);

    const reportBrowserHost = React.useCallback((payload) => {
      if (!payload) return;
      browserActionsRef.current = payload.actions || null;
      setBrowserHostMeta((prev) => {
        const nextAiKey = payload.aiActiveTabIds ? [...payload.aiActiveTabIds].sort().join(',') : '';
        const prevAiKey = prev.aiActiveTabIds ? [...prev.aiActiveTabIds].sort().join(',') : '';
        if (
          prev.ready === true &&
          prevAiKey === nextAiKey &&
          prev.canReopenClosed === Boolean(payload.canReopenClosed) &&
          prev.zoomFactor === (payload.zoomFactor ?? 1) &&
          prev.canZoom === Boolean(payload.canZoom)
        ) {
          return prev;
        }
        return {
          aiActiveTabIds: payload.aiActiveTabIds ? new Set(payload.aiActiveTabIds) : new Set(),
          canReopenClosed: Boolean(payload.canReopenClosed),
          zoomFactor: payload.zoomFactor ?? 1,
          canZoom: Boolean(payload.canZoom),
          ready: true,
        };
      });
    }, []);

    // CRITICAL: suppress native Chromium WebContentsView whenever NOT showing a browser tab
    const suppressBrowser = paneCollapsed || !isVisible || activeKind !== 'browser' || ctxMenu.visible;

    const contextValue = React.useMemo(() => ({
      unified: true,
      hideTabStrip: true,
      suppressBrowser,
      scopeMode,
      setScopeMode,
      reportBrowserHost,
    }), [suppressBrowser, scopeMode, reportBrowserHost]);

    // Build unified context menu items (file-specific or browser-specific)
    const contextMenuItems = React.useMemo(() => {
      const item = ctxMenu.item;
      if (!ctxMenu.visible || !item) return [];
      const closeMenu = () => setCtxMenu((m) => ({ ...m, visible: false }));
      if (item.kind === 'file') {
        const fileIdx = fileTabs.findIndex((t) => t.id === item.id);
        const isFirst = fileIdx <= 0;
        const isLast = fileIdx < 0 || fileIdx >= fileTabs.length - 1;
        const hasSaved = fileTabs.some((t) => !t.isDirty);
        const isHtmlFile = item.language === 'html' || /\.html?$/i.test(item.path || item.title || '');
        return [
          ...(isHtmlFile ? [{
            key: 'open-in-browser',
            label: zh ? '在内置浏览器标签中运行' : 'Run in Browser tab',
            icon: jsx(Icons.Globe, { size: 13 }),
            onClick: () => { closeMenu(); void handleOpenHtmlInBrowser(item.path); },
          }] : []),
          {
            key: 'copy-path',
            label: tFileManager ? tFileManager('tabs.copyFilePath') : (zh ? '复制文件路径' : 'Copy File Path'),
            icon: jsx(Icons.Copy, { size: 13 }),
            onClick: () => { closeMenu(); void navigator.clipboard?.writeText?.(item.path); },
          },
          {
            key: 'reveal-in-tree',
            label: tFileManager ? tFileManager('tabs.revealInTree') : (zh ? '在文件树中定位' : 'Reveal in Explorer'),
            icon: jsx(Icons.FolderOpen, { size: 13 }),
            onClick: () => {
              closeMenu();
              selectUnifiedItem(item);
              const ui = useUIStore.getState();
              ui.setProjectSidebarTab?.('explorer');
              ui.setProjectLeftPaneCollapsed?.(false);
              void revealPathInTree?.(item.path);
            },
          },
          { key: 'div-1', type: 'divider' },
          {
            key: 'close',
            label: zh ? '关闭标签页' : 'Close',
            icon: jsx(Icons.X, { size: 13 }),
            shortcut: toPlatformShortcutLabel ? toPlatformShortcutLabel('Ctrl+W') : 'Ctrl+W',
            onClick: () => { closeMenu(); handleCloseUnifiedItem(item); },
          },
          {
            key: 'close-others',
            label: zh ? '关闭其他文件标签' : 'Close Other Files',
            icon: jsx(Icons.SquareX, { size: 13 }),
            disabled: fileTabs.length <= 1,
            onClick: () => { closeMenu(); closeOtherFileTabs(item.id); },
          },
          {
            key: 'close-left',
            label: zh ? '关闭左侧文件' : 'Close Files to Left',
            disabled: isFirst,
            onClick: () => { closeMenu(); closeFileTabsToLeft(item.id); },
          },
          {
            key: 'close-right',
            label: zh ? '关闭右侧文件' : 'Close Files to Right',
            disabled: isLast,
            onClick: () => { closeMenu(); closeFileTabsToRight(item.id); },
          },
          { key: 'div-2', type: 'divider' },
          {
            key: 'close-saved',
            label: zh ? '关闭已保存文件' : 'Close Saved Files',
            disabled: !hasSaved,
            onClick: () => { closeMenu(); closeSavedFileTabs(); },
          },
          {
            key: 'close-all',
            label: zh ? '关闭全部文件' : 'Close All Files',
            danger: true,
            onClick: () => { closeMenu(); closeAllFileTabs(); },
          },
        ];
      }

      // Browser tab context menu
      const actions = browserActionsRef.current;
      const bIdx = visibleBrowserTabs.findIndex((t) => t.tabId === item.id);
      const hasRightBrowser = bIdx >= 0 && bIdx < visibleBrowserTabs.length - 1;
      return [
        {
          key: 'new-web',
          label: zh ? '新建网页标签' : 'New Browser Tab',
          icon: jsx(Icons.Plus, { size: 13 }),
          onClick: () => { closeMenu(); void handleOpenNewBrowserTab(); },
        },
        {
          key: 'reload-web',
          label: zh ? '重新加载' : 'Reload',
          icon: jsx(Icons.RefreshCw, { size: 13 }),
          onClick: () => { closeMenu(); actions?.reloadTab?.(item.id); },
        },
        {
          key: 'dup-web',
          label: zh ? '复制标签页' : 'Duplicate Tab',
          icon: jsx(Icons.Copy, { size: 13 }),
          onClick: () => { closeMenu(); actions?.duplicateTab?.(item.id); },
        },
        { key: 'div-b1', type: 'divider' },
        {
          key: 'close-web',
          label: zh ? '关闭标签页' : 'Close Tab',
          icon: jsx(Icons.X, { size: 13 }),
          onClick: () => { closeMenu(); handleCloseUnifiedItem(item); },
        },
        {
          key: 'close-other-web',
          label: zh ? '关闭其他网页标签' : 'Close Other Web Tabs',
          disabled: visibleBrowserTabs.length <= 1,
          onClick: () => { closeMenu(); actions?.closeOtherTabs?.(item.id); },
        },
        {
          key: 'close-right-web',
          label: zh ? '关闭右侧网页标签' : 'Close Web Tabs to Right',
          disabled: !hasRightBrowser,
          onClick: () => { closeMenu(); actions?.closeTabsToRight?.(item.id); },
        },
        ...(browserHostMeta.canReopenClosed ? [
          { key: 'div-b2', type: 'divider' },
          {
            key: 'reopen-web',
            label: zh ? '重新打开关闭的网页' : 'Reopen Closed Tab',
            onClick: () => {
              closeMenu();
              setAllowImplicitBlank(true);
              setBrowserMounted(true);
              actions?.reopenClosedTab?.();
            },
          },
        ] : []),
      ];
    }, [
      ctxMenu,
      fileTabs,
      visibleBrowserTabs,
      browserHostMeta.canReopenClosed,
      zh,
      Icons,
      tFileManager,
      toPlatformShortcutLabel,
      handleOpenHtmlInBrowser,
      selectUnifiedItem,
      useUIStore,
      revealPathInTree,
      handleCloseUnifiedItem,
      closeOtherFileTabs,
      closeFileTabsToLeft,
      closeFileTabsToRight,
      closeSavedFileTabs,
      closeAllFileTabs,
      handleOpenNewBrowserTab,
    ]);

    const activeIsHtmlFile = Boolean(
      activeItem &&
      activeItem.kind === 'file' &&
      (activeItem.language === 'html' || /\.html?$/i.test(activeItem.path || activeItem.title || ''))
    );

    const openFileExplorer = () => {
      const ui = useUIStore.getState();
      ui.setProjectSidebarTab?.('explorer');
      ui.setProjectLeftPaneCollapsed?.(false);
    };

    const submitQuickUrl = (ev) => {
      ev.preventDefault();
      const target = normalizeQuickUrlInput(quickUrl);
      if (!target) return;
      setQuickUrl('');
      void handleOpenNewBrowserTab(target);
    };

    return jsx(UnifiedPreviewContext.Provider, {
      value: contextValue,
      children: jsxs('div', {
        'data-appearance-surface': 'shell',
        'data-shine-unified-workbench': 'true',
        'data-shine-unified-mode': activeKind,
        className: 'shine-unified-workbench flex h-full min-h-0 flex-col bg-bg-primary',
        children: [
          // Row 1: Antigravity-style Unified Mixed Tab Bar
          jsxs('div', {
            'data-appearance-surface': 'chrome',
            'data-testid': 'unified-preview-tabbar',
            className: 'shine-unified-tabbar flex h-9 shrink-0 items-center border-b border-border/60 bg-bg-primary px-1.5',
            children: [
              // Scrollable mixed file + browser tab strip
              jsxs('div', {
                ref: scrollerRef,
                role: 'tablist',
                'aria-label': zh ? '预览与浏览器统一标签栏' : 'Unified Preview & Browser Tabs',
                className: 'shine-unified-tabs-scroll flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto',
                children: [
                  items.length === 0 && jsx('span', {
                    className: 'px-2 text-xs font-medium text-text-muted select-none',
                    children: zh ? '预览工作台' : 'Preview',
                  }),
                  items.map((item) => {
                    const isActive = item.key === resolvedActiveKey;
                    const isAiActive = item.kind === 'browser' && browserHostMeta.aiActiveTabIds.has(item.id);
                    return jsxs('div', {
                      role: 'tab',
                      tabIndex: isActive ? 0 : -1,
                      'aria-selected': isActive,
                      'data-unified-tab-kind': item.kind,
                      'data-unified-tab-key': item.key,
                      title: item.subtitle || item.title,
                      onClick: () => selectUnifiedItem(item),
                      onAuxClick: (ev) => {
                        if (ev.button === 1) {
                          ev.preventDefault();
                          handleCloseUnifiedItem(item);
                        }
                      },
                      onKeyDown: (ev) => {
                        if (ev.key === 'Enter' || ev.key === ' ') {
                          ev.preventDefault();
                          selectUnifiedItem(item);
                        }
                      },
                      onContextMenu: (ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        setCtxMenu({ visible: true, x: ev.clientX, y: ev.clientY, item });
                      },
                      className: `shine-unified-tab group ${isActive ? 'is-active' : ''} ${item.kind === 'browser' ? 'is-browser' : 'is-file'}`,
                      children: [
                        // Tab leading icon
                        item.kind === 'file'
                          ? jsx(FileIcon, { name: item.title, size: 13, className: 'shrink-0 opacity-80' })
                          : isAiActive
                            ? jsx('span', {
                              className: 'shine-unified-ai-dot shrink-0',
                              title: zh ? 'AI 正在操作此网页' : 'AI active on this tab',
                            })
                            : item.isLoading
                              ? jsx(Icons.RefreshCw, { size: 12, className: 'shrink-0 animate-spin text-accent-blue' })
                              : item.favicon
                                ? jsx('img', {
                                  src: item.favicon,
                                  alt: '',
                                  className: 'h-3.5 w-3.5 shrink-0 rounded-[3px] object-contain',
                                  onError: (ev) => { ev.currentTarget.style.display = 'none'; },
                                })
                                : jsx(Icons.Globe, { size: 12.5, className: 'shrink-0 opacity-75' }),

                        // Tab title
                        jsx('span', {
                          className: 'min-w-0 flex-1 truncate text-xs',
                          children: item.title,
                        }),

                        // Dirty dot for modified files (hides on hover to reveal close x)
                        item.kind === 'file' && item.isDirty && jsx(Icons.Circle, {
                          size: 6,
                          className: 'shine-unified-dirty-dot shrink-0 fill-current text-accent-blue',
                        }),

                        // Close button
                        jsx('button', {
                          type: 'button',
                          'aria-label': zh ? `关闭 ${item.title}` : `Close ${item.title}`,
                          onClick: (ev) => {
                            ev.stopPropagation();
                            handleCloseUnifiedItem(item);
                          },
                          className: 'shine-unified-tab-close',
                          children: jsx(Icons.X, { size: 11 }),
                        }),
                      ],
                    }, item.key);
                  }),

                  // Inline `+` button right after tabs: create a new browser tab
                  jsx('button', {
                    type: 'button',
                    'data-testid': 'unified-preview-new-web-tab',
                    title: zh ? '新建网页标签（访问 localhost 或任意网页）' : 'New browser tab (localhost or web URL)',
                    'aria-label': zh ? '新建网页标签' : 'New browser tab',
                    onClick: () => void handleOpenNewBrowserTab(),
                    className: 'shine-unified-icon-btn ml-0.5 shrink-0',
                    children: jsx(Icons.Plus, { size: 13.5 }),
                  }),
                ],
              }),

              // Right-side contextual controls & window controls
              jsxs('div', {
                className: 'ml-1 flex shrink-0 items-center gap-1',
                children: [
                  // 1-click "Run in Browser" bridge when previewing a local HTML file
                  activeIsHtmlFile && activeItem?.path && jsxs('button', {
                    type: 'button',
                    'data-testid': 'unified-open-html-browser',
                    disabled: openingHtmlInBrowser,
                    onClick: () => void handleOpenHtmlInBrowser(activeItem.path),
                    title: zh ? '在内置浏览器标签中运行此 HTML（完整 Chromium / 发给 AI）' : 'Open this HTML in a full Browser tab',
                    className: 'shine-unified-pill-btn',
                    children: [
                      jsx(Icons.ExternalLink, { size: 11.5 }),
                      jsx('span', { children: zh ? '浏览器打开' : 'Browser' }),
                    ],
                  }),

                  // Browser session scope toggle when browser tab is active (or other sessions have tabs)
                  activeKind === 'browser' && selectedSessionId && (allBrowserTabsCount > 0 || scopeMode === 'all') && jsx('button', {
                    type: 'button',
                    'data-shine-browser-scope-toggle': scopeMode,
                    onClick: () => setScopeMode((prev) => (prev === 'session' ? 'all' : 'session')),
                    title: scopeMode === 'session'
                      ? (zh ? `当前仅显示本会话网页标签（${scopedBrowserTabs.length}/${allBrowserTabsCount}），点击查看全部` : `Showing current session web tabs (${scopedBrowserTabs.length}/${allBrowserTabsCount}). Click for all.`)
                      : (zh ? `正在显示全部会话网页标签（共 ${allBrowserTabsCount} 个），点击仅看本会话` : `Showing all ${allBrowserTabsCount} web tabs. Click for session only.`),
                    className: `shine-unified-pill-btn ${scopeMode === 'all' ? 'is-active' : ''}`,
                    children: scopeMode === 'all'
                      ? (zh ? `全部 · ${allBrowserTabsCount}` : `All · ${allBrowserTabsCount}`)
                      : (otherSessionTabCount > 0
                        ? (zh ? `本会话 ${scopedBrowserTabs.length}/${allBrowserTabsCount}` : `Session ${scopedBrowserTabs.length}/${allBrowserTabsCount}`)
                        : (zh ? '本会话' : 'Session')),
                  }),

                  // Browser zoom reset pill when zoomed away from 100%
                  activeKind === 'browser' && browserHostMeta.canZoom && Math.abs((browserHostMeta.zoomFactor || 1) - 1) > 0.01 && jsx('button', {
                    type: 'button',
                    onClick: () => browserActionsRef.current?.resetZoom?.(),
                    title: zh ? '点击重置页面缩放至 100%' : 'Click to reset zoom to 100%',
                    className: 'shine-unified-pill-btn tabular-nums',
                    children: `${Math.round((browserHostMeta.zoomFactor || 1) * 100)}%`,
                  }),

                  // Pane collapse / maximize / close controls (when outer PaneContainer chrome is hidden)
                  showPaneControls && (showCollapse || showMaximize || showClosePane) && jsx('span', {
                    className: 'mx-0.5 h-3.5 w-px bg-border/60',
                    'aria-hidden': true,
                  }),
                  showPaneControls && showCollapse && onToggleCollapse && jsx('button', {
                    type: 'button',
                    'aria-label': zh ? '收起预览栏' : 'Collapse preview pane',
                    title: tKanban ? tKanban('pane.collapseHint') : (zh ? '收起右侧预览栏' : 'Collapse preview pane'),
                    onClick: () => onToggleCollapse(paneId),
                    className: 'shine-unified-icon-btn',
                    children: jsx(Icons.ChevronsRight, { size: 13.5 }),
                  }),
                  showPaneControls && showMaximize && onMaximize && jsx('button', {
                    type: 'button',
                    'aria-label': tKanban ? tKanban('pane.maximize') : (zh ? '最大化' : 'Maximize'),
                    title: tKanban ? tKanban('pane.maximizeHint') : (zh ? '最大化面板' : 'Maximize pane'),
                    onClick: () => onMaximize(paneId),
                    className: 'shine-unified-icon-btn',
                    children: jsx(Icons.Maximize2, { size: 12.5 }),
                  }),
                  showPaneControls && showClosePane && onClosePane && jsx('button', {
                    type: 'button',
                    'aria-label': tKanban ? tKanban('pane.closeThisPane') : (zh ? '关闭面板' : 'Close pane'),
                    title: tKanban ? tKanban('pane.closeThisPane') : (zh ? '关闭右侧预览栏' : 'Close preview pane'),
                    onClick: () => onClosePane(paneId),
                    className: 'shine-unified-icon-btn hover:text-accent-red',
                    children: jsx(Icons.X, { size: 13.5 }),
                  }),
                ],
              }),
            ],
          }),

          // Row 2: Unified Content Surface
          jsxs('div', {
            className: 'relative min-h-0 flex-1 overflow-hidden',
            children: [
              // Unified Empty State (when 0 files and 0 visible browser tabs are open)
              items.length === 0 && jsxs('div', {
                'data-testid': 'unified-preview-empty',
                className: 'shine-unified-empty flex h-full flex-col items-center justify-center gap-3 px-6 text-center select-none',
                children: [
                  jsx('div', {
                    className: 'shine-empty-emblem',
                    'aria-hidden': 'true',
                    children: jsx(Icons.PanelRightOpen, { className: 'h-5 w-5' }),
                  }),
                  jsx('h3', {
                    className: 'text-sm font-medium text-text-primary',
                    children: zh ? '预览与浏览器' : 'Preview & Browser',
                  }),
                  jsx('p', {
                    className: 'max-w-[340px] text-xs leading-relaxed text-text-muted',
                    children: zh
                      ? '代码、Markdown、HTML、图片与实时网页 / localhost 服务，在同一组标签页里无缝切换'
                      : 'Code, Markdown, HTML, images, and live localhost or web pages in one unified tab bar.',
                  }),
                  jsxs('form', {
                    onSubmit: submitQuickUrl,
                    className: 'shine-unified-empty-urlform mt-1 flex w-full max-w-[360px] items-center gap-1.5',
                    children: [
                      jsx(Icons.Globe, { size: 14, className: 'ml-2.5 shrink-0 text-text-muted' }),
                      jsx('input', {
                        type: 'text',
                        value: quickUrl,
                        onChange: (ev) => setQuickUrl(ev.target.value),
                        placeholder: zh ? '输入网址或 localhost:5173，回车打开...' : 'Enter URL or localhost:5173...',
                        spellCheck: false,
                        className: 'h-8 min-w-0 flex-1 bg-transparent px-1 text-xs text-text-primary outline-none placeholder:text-text-muted',
                      }),
                      jsx('button', {
                        type: 'submit',
                        disabled: !quickUrl.trim(),
                        className: 'shine-unified-empty-go mr-1',
                        children: zh ? '打开' : 'Go',
                      }),
                    ],
                  }),
                  jsx('div', {
                    className: 'shine-ag-browser-quick-section',
                    children: QUICK_LAUNCH_ENTRIES.map((entry) => jsx('button', {
                      type: 'button',
                      className: 'shine-ag-browser-chip',
                      onClick: () => void handleOpenNewBrowserTab(entry.url),
                      children: entry.label,
                    }, entry.url)),
                  }),
                  jsxs('div', {
                    className: 'mt-1 flex flex-wrap items-center justify-center gap-2',
                    children: [
                      jsxs('button', {
                        type: 'button',
                        onClick: openFileExplorer,
                        className: 'shine-unified-empty-secondary',
                        children: [
                          jsx(Icons.FolderTree, { size: 13 }),
                          jsx('span', { children: zh ? '打开左侧文件树' : 'Open file explorer' }),
                        ],
                      }),
                      selectedSessionId && scopeMode === 'session' && otherSessionTabCount > 0 && jsx('button', {
                        type: 'button',
                        'data-shine-browser-show-all-hint': 'true',
                        onClick: () => {
                          setScopeMode('all');
                          setBrowserMounted(true);
                        },
                        className: 'shine-unified-empty-secondary',
                        children: zh
                          ? `查看其他会话的 ${otherSessionTabCount} 个网页`
                          : `View ${otherSessionTabCount} web tab(s) from other sessions`,
                      }),
                    ],
                  }),
                ],
              }),

              // Keep-alive File Preview Layer (mounted whenever >= 1 file tab exists)
              fileTabs.length > 0 && jsx('div', {
                'data-unified-layer': 'file',
                className: 'absolute inset-0 flex flex-col',
                style: { display: activeKind === 'file' ? 'flex' : 'none' },
                children: jsx(FilePane, {}),
              }),

              // Lazy-mounted, keep-alive Built-in Browser Layer
              browserMounted && jsx('div', {
                'data-unified-layer': 'browser',
                className: 'absolute inset-0 flex flex-col',
                style: { display: activeKind === 'browser' ? 'flex' : 'none' },
                children: jsx(BrowserPaneHost, {}),
              }),
            ],
          }),

          // Shared Right-Click Context Menu for both File and Browser tabs
          ContextMenu && jsx(ContextMenu, {
            visible: ctxMenu.visible,
            x: ctxMenu.x,
            y: ctxMenu.y,
            items: contextMenuItems,
            onClose: () => setCtxMenu((m) => ({ ...m, visible: false })),
          }),
        ],
      }),
    });
  }

  return {
    UnifiedPreviewContext,
    useUnifiedPreviewHost,
    UnifiedPreviewWorkbench,
  };
}
