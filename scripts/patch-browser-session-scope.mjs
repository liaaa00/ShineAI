import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Separate built-in browser tabs by session (`scopeSessionId`) while keeping shared user cookies
// and AI ownership semantics intact:
// 1. Main (`src/main/index.js`): store `scopeSessionId` on `tab.info` (defaulting to AI `owner.sessionId`
//    or IPC-passed `sessionId`), propagate it to popups / replacement blank tabs, and prefer a same-session
//    tab when closing the active tab.
// 2. Preload (`src/preload/index.js`): forward optional `{ sessionId }` on `browser.createTab` and
//    `browser.openWindow`.
// 3. Renderer (`src/renderer/assets/index-0LVJEr5c.js`): filter `BrowserTabStrip` to the selected session
//    (and its child sub-agents) by default, auto-switch or hide the native view when switching sessions,
//    preserve explicit `web-llm-settings` / policy / external reveals, and provide a 1-click "本会话 / 全部"
//    toggle pill.

const MARKER_MAIN_INFO = '/* shine-browser-tab-scope */';
const MARKER_MAIN_POPUP = '/* shine-browser-popup-scope */';
const MARKER_MAIN_CLOSE = '/* shine-browser-close-scope */';
const MARKER_MAIN_OPEN = '/* shine-browser-open-scope */';
const MARKER_MAIN_IPC_CREATE = '/* shine-browser-ipc-scope */';
const MARKER_MAIN_IPC_OPEN = '/* shine-browser-ipc-open-scope */';

const MARKER_PRELOAD_CREATE = '/* shine-browser-preload-create-scope */';
const MARKER_PRELOAD_OPEN = '/* shine-browser-preload-open-scope */';

const MARKER_RENDERER_IMPORT = 'from "./dev-browser-session-scope.mjs";';
const MARKER_RENDERER_OPEN_WIN = '/* shine-browser-open-session */';
const MARKER_RENDERER_HOOK = '/* shine-browser-chrome-scope */';
const MARKER_RENDERER_CREATE = '/* shine-browser-chrome-create-scope */';
const MARKER_RENDERER_OPENURL = '/* shine-browser-chrome-openurl-scope */';
const MARKER_RENDERER_RETURN = '/* shine-browser-chrome-return-scope */';
const MARKER_RENDERER_HOST = '/* shine-browser-host-scope */';
const MARKER_RENDERER_TRAILING = '/* shine-browser-scope-toggle */';
const MARKER_RENDERER_START = '/* shine-browser-start-scope-hint */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const idx = source.indexOf(from);
  if (idx === -1 || idx !== source.lastIndexOf(from)) {
    throw new Error(`Browser session scope anchor changed: ${label}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchBrowserScopeMainSource(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      `'zoomFactor':0x1,'owner':a05}`,
      `'zoomFactor':0x1,'owner':a05,'scopeSessionId':${MARKER_MAIN_INFO}(typeof a03["scopeSessionId"]==="string"&&a03["scopeSessionId"].trim()?a03["scopeSessionId"].trim():("session"===a05?.["kind"]&&typeof a05["sessionId"]==="string"&&a05["sessionId"].trim()?a05["sessionId"].trim():null))}`,
      MARKER_MAIN_INFO,
      'tab.info scopeSessionId',
    ],
    [
      `["popupTabOptions"](a02){const cej=a7z,a03=a02["info"]["owner"]??ehe;return{'owner':a03,'activate':"session"!==a03["kind"]};}`,
      `["popupTabOptions"](a02){const cej=a7z,a03=a02["info"]["owner"]??ehe;return{'owner':a03,'activate':"session"!==a03["kind"],'scopeSessionId':${MARKER_MAIN_POPUP}a02["info"]["scopeSessionId"]??null};}`,
      MARKER_MAIN_POPUP,
      'popupTabOptions scopeSessionId',
    ],
    [
      `,a04){const a05=this['tabs']["keys"]()["next"]();this["activeTabId"]=a05["done"]?null:a05["value"],this["attachActiveView"](),this["relayout"]();}if(this["emitState"](),0x0===this["tabs"]["size"]){if(this["embedWin"]){const a06="session"===a03["info"]["owner"]?.['kind']?a03['info']['owner']:void 0x0;this["createTab"](void 0x0,{'activate':a04,'owner':a06});}`,
      `,a04){${MARKER_MAIN_CLOSE}const aScope=a03["info"]["scopeSessionId"]??null;let aNextId=null;if(aScope){for(const [aK,aV] of this["tabs"])if((aV["info"]["scopeSessionId"]??null)===aScope){aNextId=aK;break;}}if(!aNextId){const a05=this['tabs']["keys"]()["next"]();aNextId=a05["done"]?null:a05["value"];}this["activeTabId"]=aNextId,this["attachActiveView"](),this["relayout"]();}if(this["emitState"](),0x0===this["tabs"]["size"]){if(this["embedWin"]){const a06="session"===a03["info"]["owner"]?.['kind']?a03['info']['owner']:void 0x0;this["createTab"](void 0x0,{'activate':a04,'owner':a06,'scopeSessionId':a03["info"]["scopeSessionId"]??null});}`,
      MARKER_MAIN_CLOSE,
      'closeTab same-session preference',
    ],
    [
      `["openWindow"](a02={}){const cdN=a7z;if(this["clearEmbedOpenQueue"](),this["embedWin"])return a02["tabId"]&&this["tabs"]['has'](a02["tabId"])?this["activateTab"](a02["tabId"]):a02["url"]?a02["newTab"]||!this["activeTabId"]?this["createTab"](a02["url"]):this["navigate"](this["activeTabId"],a02["url"]):this["activeTabId"]||this["createTab"](),void this["requestEmbedPane"]();this["win"]&&!this["win"]["isDestroyed"]()?this['win']["focus"]():this["createWindow"](),this['win']&&(a02['tabId']&&this['tabs']["has"](a02['tabId'])?this["activateTab"](a02["tabId"]):a02["url"]?a02["newTab"]?this["createTab"](a02["url"]):this["activeTabId"]?this['navigate'](this["activeTabId"],a02['url']):this["createTab"](a02["url"]):this["activeTabId"]||this["createTab"]());}`,
      `["openWindow"](a02={}){${MARKER_MAIN_OPEN}const cdN=a7z,aScopeOpt=typeof a02["scopeSessionId"]==="string"&&a02["scopeSessionId"].trim()?{'scopeSessionId':a02["scopeSessionId"].trim()}:{};if(this["clearEmbedOpenQueue"](),this["embedWin"])return a02["tabId"]&&this["tabs"]['has'](a02["tabId"])?this["activateTab"](a02["tabId"]):a02["url"]?a02["newTab"]||!this["activeTabId"]?this["createTab"](a02["url"],aScopeOpt):this["navigate"](this["activeTabId"],a02["url"]):this["activeTabId"]||this["createTab"](void 0x0,aScopeOpt),void this["requestEmbedPane"]();this["win"]&&!this["win"]["isDestroyed"]()?this['win']["focus"]():this["createWindow"](),this['win']&&(a02['tabId']&&this['tabs']["has"](a02['tabId'])?this["activateTab"](a02["tabId"]):a02["url"]?a02["newTab"]?this["createTab"](a02["url"],aScopeOpt):this["activeTabId"]?this['navigate'](this["activeTabId"],a02['url']):this["createTab"](a02["url"],aScopeOpt):this["activeTabId"]||this["createTab"](void 0x0,aScopeOpt));}`,
      MARKER_MAIN_OPEN,
      'openWindow scopeSessionId forwarding',
    ],
    [
      `r["ipcMain"]["handle"]("browser:create-tab",(a0d,a0f)=>a0b["createTab"](a0f?.["url"]))`,
      `r["ipcMain"]["handle"]("browser:create-tab",(a0d,a0f)=>a0b["createTab"](a0f?.["url"],${MARKER_MAIN_IPC_CREATE}typeof a0f?.["sessionId"]==="string"&&a0f["sessionId"].trim()?{'scopeSessionId':a0f["sessionId"].trim().slice(0,128)}:{}))`,
      MARKER_MAIN_IPC_CREATE,
      'IPC browser:create-tab sessionId',
    ],
    [
      `r["ipcMain"]['handle']("browser:open-window",(a0d,a0f)=>{const cvM=cvE;a0b["openWindow"]({'url':a0f?.["url"],'tabId':a0f?.["tabId"],'newTab':a0f?.['newTab']});})`,
      `r["ipcMain"]['handle']("browser:open-window",(a0d,a0f)=>{const cvM=cvE;a0b["openWindow"]({'url':a0f?.["url"],'tabId':a0f?.["tabId"],'newTab':a0f?.['newTab'],${MARKER_MAIN_IPC_OPEN}'scopeSessionId':typeof a0f?.["sessionId"]==="string"&&a0f["sessionId"].trim()?a0f["sessionId"].trim().slice(0,128):void 0x0});})`,
      MARKER_MAIN_IPC_OPEN,
      'IPC browser:open-window sessionId',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchBrowserScopePreloadSource(source) {
  let next = source;
  let changed = false;

  const p1 = replaceUnique(
    next,
    `createTab: (url) => electron.ipcRenderer.invoke(IPC.BROWSER_CREATE_TAB, { url }),`,
    `createTab: (url, opts) => electron.ipcRenderer.invoke(IPC.BROWSER_CREATE_TAB, { url, ${MARKER_PRELOAD_CREATE}sessionId: typeof opts?.sessionId === "string" ? opts.sessionId : void 0 }),`,
    MARKER_PRELOAD_CREATE,
    'preload browser.createTab sessionId',
  );
  next = p1.source;
  if (p1.changed) changed = true;

  const p2 = replaceUnique(
    next,
    `openWindow: (url, opts) => electron.ipcRenderer.invoke(IPC.BROWSER_OPEN_WINDOW, { url, newTab: opts?.newTab }),`,
    `openWindow: (url, opts) => electron.ipcRenderer.invoke(IPC.BROWSER_OPEN_WINDOW, { url, newTab: opts?.newTab, ${MARKER_PRELOAD_OPEN}sessionId: typeof opts?.sessionId === "string" ? opts.sessionId : void 0 }),`,
    MARKER_PRELOAD_OPEN,
    'preload browser.openWindow sessionId',
  );
  next = p2.source;
  if (p2.changed) changed = true;

  return { source: next, changed };
}

export function patchBrowserScopeRendererSource(source) {
  let next = source;
  let changed = false;

  if (!next.includes(MARKER_RENDERER_IMPORT)) {
    next = `import { filterTabsForSession, pickActiveTabForSession, collectSessionFamilyIds, shouldPinExternalActivation, countOtherSessionTabs } from "./dev-browser-session-scope.mjs";\n` + next;
    changed = true;
  }

  const patches = [
    [
      `function openInBuiltinBrowser(url) {\n  void window.shineAI?.browser?.openWindow?.(url, { newTab: true });\n}`,
      `function openInBuiltinBrowser(url) { ${MARKER_RENDERER_OPEN_WIN}\n  const sid = typeof useSessionStore !== "undefined" ? useSessionStore.getState?.()?.selectedSessionId : void 0;\n  void window.shineAI?.browser?.openWindow?.(url, { newTab: true, sessionId: sid || void 0 });\n}`,
      MARKER_RENDERER_OPEN_WIN,
      'openInBuiltinBrowser passes selectedSessionId',
    ],
    [
      `function useBrowserChrome() {\n  const copy2 = useBrowserCopy();\n  const [bridge, setBridge] = reactExports.useState(null);\n  const [state2, setState2] = reactExports.useState(EMPTY_STATE);\n  const [aiEvents, setAiEvents] = reactExports.useState([]);\n  const [panel2, setPanel] = reactExports.useState("none");\n  const [bookmarks, setBookmarks] = reactExports.useState([]);\n  const [addressError, setAddressError] = reactExports.useState(null);\n  const [copied, setCopied] = reactExports.useState(false);\n  const [nowTs, setNowTs] = reactExports.useState(() => Date.now());\n  const lastClosedUrls = reactExports.useRef([]);\n  const [canReopenClosed, setCanReopenClosed] = reactExports.useState(false);\n  const { tabs: tabs2, activeTabId, cdpPort } = state2;\n  const activeTab = reactExports.useMemo(() => tabs2.find((tab2) => tab2.tabId === activeTabId) ?? null, [tabs2, activeTabId]);`,
      `function useBrowserChrome(scopeOptions = {}) { ${MARKER_RENDERER_HOOK}\n  const { sessionId: scopeSessionId = null, childSessionIds = null, isWebLlmSession = false, scopeMode = "session" } = scopeOptions || {};\n  const copy2 = useBrowserCopy();\n  const [bridge, setBridge] = reactExports.useState(null);\n  const [state2, setState2] = reactExports.useState(EMPTY_STATE);\n  const [aiEvents, setAiEvents] = reactExports.useState([]);\n  const [panel2, setPanel] = reactExports.useState("none");\n  const [bookmarks, setBookmarks] = reactExports.useState([]);\n  const [addressError, setAddressError] = reactExports.useState(null);\n  const [copied, setCopied] = reactExports.useState(false);\n  const [nowTs, setNowTs] = reactExports.useState(() => Date.now());\n  const lastClosedUrls = reactExports.useRef([]);\n  const [canReopenClosed, setCanReopenClosed] = reactExports.useState(false);\n  const [pinnedTabId, setPinnedTabId] = reactExports.useState(null);\n  const lastTabBySessionRef = reactExports.useRef(/* @__PURE__ */ new Map());\n  const prevScopeSessionRef = reactExports.useRef(scopeSessionId);\n  const prevRawActiveRef = reactExports.useRef(null);\n  const { tabs: allTabs, activeTabId: rawActiveTabId, cdpPort } = state2;\n  const tabs2 = reactExports.useMemo(() => filterTabsForSession(allTabs, scopeSessionId, { childSessionIds, isWebLlmSession, scopeMode, pinnedTabId }), [allTabs, scopeSessionId, childSessionIds, isWebLlmSession, scopeMode, pinnedTabId]);\n  const allTabsCount = allTabs.length;\n  const otherSessionTabCount = reactExports.useMemo(() => countOtherSessionTabs(allTabs, tabs2), [allTabs, tabs2]);\n  const activeTab = reactExports.useMemo(() => tabs2.find((tab2) => tab2.tabId === rawActiveTabId) ?? null, [tabs2, rawActiveTabId]);\n  const activeTabId = activeTab?.tabId ?? null;\n  reactExports.useEffect(() => {\n    const sessionChanged = prevScopeSessionRef.current !== scopeSessionId;\n    const rawChanged = prevRawActiveRef.current !== rawActiveTabId;\n    prevScopeSessionRef.current = scopeSessionId;\n    prevRawActiveRef.current = rawActiveTabId;\n    if (!scopeSessionId || scopeMode === "all") {\n      if (pinnedTabId !== null) setPinnedTabId(null);\n      return;\n    }\n    if (sessionChanged) {\n      if (pinnedTabId !== null) setPinnedTabId(null);\n      const nextVisible = filterTabsForSession(allTabs, scopeSessionId, { childSessionIds, isWebLlmSession, scopeMode: "session", pinnedTabId: null });\n      const preferred = lastTabBySessionRef.current.get(scopeSessionId) ?? null;\n      const targetTabId = pickActiveTabForSession(nextVisible, preferred);\n      if (targetTabId && targetTabId !== rawActiveTabId && bridge?.activateTab) {\n        void bridge.activateTab(targetTabId).catch((err) => console.error("[useBrowserChrome] session switch activateTab failed:", err));\n      }\n      return;\n    }\n    const rawActiveTab = allTabs.find((tab2) => tab2.tabId === rawActiveTabId) ?? null;\n    if (!rawActiveTab) return;\n    const visibleWithoutPin = filterTabsForSession(allTabs, scopeSessionId, { childSessionIds, isWebLlmSession, scopeMode: "session", pinnedTabId: null });\n    if (visibleWithoutPin.some((tab2) => tab2.tabId === rawActiveTabId)) {\n      lastTabBySessionRef.current.set(scopeSessionId, rawActiveTabId);\n      if (pinnedTabId !== null) setPinnedTabId(null);\n      return;\n    }\n    if ((rawChanged || pinnedTabId === rawActiveTabId) && shouldPinExternalActivation(rawActiveTab, scopeSessionId, state2.policy?.tabId ?? null)) {\n      if (pinnedTabId !== rawActiveTabId) setPinnedTabId(rawActiveTabId);\n      return;\n    }\n    if (pinnedTabId !== null) setPinnedTabId(null);\n    const targetTabId = pickActiveTabForSession(visibleWithoutPin, lastTabBySessionRef.current.get(scopeSessionId) ?? null);\n    if (targetTabId && targetTabId !== rawActiveTabId && bridge?.activateTab) {\n      void bridge.activateTab(targetTabId).catch((err) => console.error("[useBrowserChrome] scope sync activateTab failed:", err));\n    }\n  }, [allTabs, bridge, childSessionIds, isWebLlmSession, pinnedTabId, rawActiveTabId, scopeMode, scopeSessionId, state2.policy?.tabId]);\n  reactExports.useEffect(() => {\n    if (!bridge?.onEnsurePane || !scopeSessionId || scopeMode === "all") return;\n    return bridge.onEnsurePane(() => {\n      const latest = state2.tabs.find((tab2) => tab2.tabId === state2.activeTabId) ?? null;\n      if (latest && shouldPinExternalActivation(latest, scopeSessionId, state2.policy?.tabId ?? null)) {\n        setPinnedTabId(latest.tabId);\n      }\n    });\n  }, [bridge, scopeMode, scopeSessionId, state2.activeTabId, state2.policy?.tabId, state2.tabs]);`,
      MARKER_RENDERER_HOOK,
      'useBrowserChrome session scope state',
    ],
    [
      `  const createTab = reactExports.useCallback(\n    (url) => {\n      void bridge?.createTab(url).catch((err) => console.error("[useBrowserChrome] createTab failed:", err));\n    },\n    [bridge]\n  );`,
      `  const createTab = reactExports.useCallback(\n    (url) => { ${MARKER_RENDERER_CREATE}\n      void bridge?.createTab(url, scopeSessionId ? { sessionId: scopeSessionId } : void 0).catch((err) => console.error("[useBrowserChrome] createTab failed:", err));\n    },\n    [bridge, scopeSessionId]\n  );`,
      MARKER_RENDERER_CREATE,
      'useBrowserChrome createTab passes sessionId',
    ],
    [
      `      try {\n        if (activeTabId) {\n          const result2 = await bridge.navigate(activeTabId, url);\n          if (!result2?.ok && result2?.error) setAddressError(result2.error);\n        } else {\n          await bridge.createTab(url);\n        }\n      } catch (err) {\n        console.error("[useBrowserChrome] navigate failed:", err);\n      }\n    },\n    [bridge, activeTabId]`,
      `      try { ${MARKER_RENDERER_OPENURL}\n        if (activeTabId) {\n          const result2 = await bridge.navigate(activeTabId, url);\n          if (!result2?.ok && result2?.error) setAddressError(result2.error);\n        } else {\n          await bridge.createTab(url, scopeSessionId ? { sessionId: scopeSessionId } : void 0);\n        }\n      } catch (err) {\n        console.error("[useBrowserChrome] navigate failed:", err);\n      }\n    },\n    [bridge, activeTabId, scopeSessionId]`,
      MARKER_RENDERER_OPENURL,
      'useBrowserChrome openUrl scopes new tab to session',
    ],
    [
      `    state: state2,\n    tabs: tabs2,\n    activeTabId,\n    activeTab,\n    cdpPort,`,
      `    state: state2,\n    tabs: tabs2,\n    allTabsCount,\n    otherSessionTabCount,\n    ${MARKER_RENDERER_RETURN}activeTabId,\n    activeTab,\n    cdpPort,`,
      MARKER_RENDERER_RETURN,
      'useBrowserChrome return counts',
    ],
    [
      `function BrowserPaneHost({ onClose, extraActions } = {}) {\n  const { t: t2 } = useTranslation("app");\n  const chrome2 = useBrowserChrome();\n  const isMac2 = reactExports.useMemo(() => isMacPlatform(), []);\n  const {\n    copy: copy2,\n    bridge,\n    tabs: tabs2,\n    activeTabId,\n    activeTab,`,
      `function BrowserPaneHost({ onClose, extraActions } = {}) { ${MARKER_RENDERER_HOST}\n  const { t: t2 } = useTranslation("app");\n  const selectedSessionId = useSessionStore((s) => s.selectedSessionId);\n  const allSessions = useSessionStore((s) => s.sessions);\n  const allAgents = useSessionStore((s) => s.agents);\n  const currentSessionProvider = reactExports.useMemo(() => {\n    if (!selectedSessionId || !Array.isArray(allSessions)) return null;\n    return allSessions.find((item) => item.id === selectedSessionId)?.config?.providerId ?? null;\n  }, [allSessions, selectedSessionId]);\n  const childSessionIds = reactExports.useMemo(() => collectSessionFamilyIds(selectedSessionId, allSessions, allAgents), [selectedSessionId, allSessions, allAgents]);\n  const [tabScopeMode, setTabScopeMode] = reactExports.useState("session");\n  const chrome2 = useBrowserChrome({ sessionId: selectedSessionId, childSessionIds, isWebLlmSession: currentSessionProvider === "web-llm", scopeMode: tabScopeMode });\n  const isMac2 = reactExports.useMemo(() => isMacPlatform(), []);\n  const {\n    copy: copy2,\n    bridge,\n    tabs: tabs2,\n    allTabsCount,\n    otherSessionTabCount,\n    activeTabId,\n    activeTab,`,
      MARKER_RENDERER_HOST,
      'BrowserPaneHost wires selectedSessionId scope',
    ],
    [
      `  const [addressDraft, setAddressDraft] = reactExports.useState(null);\n  const currentUrl = activeTab && activeTab.url !== "about:blank" ? activeTab.url : "";`,
      `  const [addressDraft, setAddressDraft] = reactExports.useState(null);\n  reactExports.useEffect(() => { setAddressDraft(null); }, [activeTabId, selectedSessionId]);\n  const currentUrl = activeTab && activeTab.url !== "about:blank" ? activeTab.url : "";`,
      'setAddressDraft(null); }, [activeTabId, selectedSessionId]);',
      'BrowserPaneHost clears stale addressDraft on session switch',
    ],
    [
      `        trailing: zoomControls || extraActions ? /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [\n          zoomControls,\n          extraActions\n        ] }) : void 0,`,
      `        trailing: /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [ ${MARKER_RENDERER_TRAILING}\n          selectedSessionId && (allTabsCount > 0 || tabScopeMode === "all") && /* @__PURE__ */ jsxRuntimeExports.jsx("button", {\n            type: "button",\n            "data-shine-browser-scope-toggle": tabScopeMode,\n            onClick: () => setTabScopeMode((prev) => prev === "session" ? "all" : "session"),\n            title: tabScopeMode === "session"\n              ? (instance.language.startsWith("zh") ? \`当前仅显示本会话标签（\${tabs2.length}/\${allTabsCount}），点击查看全部会话标签\` : \`Showing current session tabs (\${tabs2.length}/\${allTabsCount}). Click to show all.\`)\n              : (instance.language.startsWith("zh") ? \`正在显示全部会话标签（共 \${allTabsCount} 个），点击仅看本会话\` : \`Showing all \${allTabsCount} tabs. Click to filter to current session.\`),\n            className: cn(\n              "mr-1 flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium tabular-nums transition-colors",\n              tabScopeMode === "all"\n                ? "border-border bg-bg-hover text-text-primary"\n                : "border-border bg-bg-secondary text-text-secondary hover:bg-bg-hover hover:text-text-primary"\n            ),\n            children: tabScopeMode === "all"\n              ? (instance.language.startsWith("zh") ? \`全部 · \${allTabsCount}\` : \`All · \${allTabsCount}\`)\n              : (otherSessionTabCount > 0\n                ? (instance.language.startsWith("zh") ? \`本会话 \${tabs2.length}/\${allTabsCount}\` : \`Session \${tabs2.length}/\${allTabsCount}\`)\n                : (instance.language.startsWith("zh") ? "本会话" : "Session"))\n          }),\n          zoomControls,\n          extraActions\n        ] }),`,
      MARKER_RENDERER_TRAILING,
      'BrowserPaneHost scope toggle pill',
    ],
    [
      `        /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "text-xs text-text-muted max-w-[300px] text-center leading-relaxed", children: instance.language.startsWith("zh") ? "支持实时预览本地服务、浏览网页或直接把页面内容发给 AI 分析" : "Preview localhost apps, browse docs, or send page content straight to AI." }),`,
      `        /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "text-xs text-text-muted max-w-[300px] text-center leading-relaxed", children: instance.language.startsWith("zh") ? "支持实时预览本地服务、浏览网页或直接把页面内容发给 AI 分析" : "Preview localhost apps, browse docs, or send page content straight to AI." }),\n        ${MARKER_RENDERER_START}selectedSessionId && tabScopeMode === "session" && otherSessionTabCount > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("button", {\n          type: "button",\n          "data-shine-browser-show-all-hint": "true",\n          onClick: () => setTabScopeMode("all"),\n          className: "mt-1 rounded-md border border-border bg-bg-secondary px-2.5 py-1 text-[11.5px] text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary",\n          children: instance.language.startsWith("zh") ? \`本会话暂无标签 · 查看其他会话的 \${otherSessionTabCount} 个页面\` : \`No tabs in this session · View \${otherSessionTabCount} tab(s) from other sessions\`\n        }),`,
      MARKER_RENDERER_START,
      'BrowserPaneHost start screen other-session tabs hint',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchBrowserSessionScope() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let changed = false;

  const mainPath = path.join(root, 'src/main/index.js');
  const mainRes = patchBrowserScopeMainSource(fs.readFileSync(mainPath, 'utf8'));
  if (mainRes.changed) {
    fs.writeFileSync(mainPath, mainRes.source);
    changed = true;
  }

  const preloadPath = path.join(root, 'src/preload/index.js');
  const preloadRes = patchBrowserScopePreloadSource(fs.readFileSync(preloadPath, 'utf8'));
  if (preloadRes.changed) {
    fs.writeFileSync(preloadPath, preloadRes.source);
    changed = true;
  }

  const rendererPath = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  const rendererRes = patchBrowserScopeRendererSource(fs.readFileSync(rendererPath, 'utf8'));
  if (rendererRes.changed) {
    fs.writeFileSync(rendererPath, rendererRes.source);
    changed = true;
  }

  return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchBrowserSessionScope() ? 'patched browser session scope' : 'already patched');
}
