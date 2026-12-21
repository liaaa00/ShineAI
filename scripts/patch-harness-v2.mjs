import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const M_VIEW_IMG_LIST = '/* shine-view-image-list */';
const M_VIEW_IMG_DEF = '/* shine-view-image-def */';
const M_VIEW_IMG_LOCK = '/* shine-view-image-lock */';
const M_VIEW_IMG_EXEC = '/* shine-view-image-exec */';
const M_EARLY_IMGS_START = '/* shine-early-tool-images-start */';
const M_EARLY_IMGS_CONSUME = '/* shine-early-tool-images-consume */';
const M_MODEL_CTX = '/* shine-modern-model-ctx-v2 */';
const M_WORKDIR_COMPACT = '/* shine-harness-workdir-compact-v2 */';
const M_WORKDIR_CALL = '/* shine-harness-workdir-call-v2 */';
const M_WORKDIR_WAVE = '/* shine-harness-workdir-wave-v2 */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  if (source.indexOf(from) === -1 || source.indexOf(from) !== source.lastIndexOf(from)) {
    throw new Error(`Harness v2 anchor changed (${label})`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchHarnessV2Main(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      'const I2e=["read_file","write_file","edit_file",\'bash\',"glob","grep","update_plan","ask_user_question"]',
      `const I2e=["read_file","write_file","edit_file",'bash',"glob","grep","view_image","update_plan","ask_user_question"]${M_VIEW_IMG_LIST}`,
      M_VIEW_IMG_LIST,
      'I2e built-in tool names include view_image',
    ],
    [
      'return this["isWebSearchEnabled"]()&&a02["push"](E2e),',
      `${M_VIEW_IMG_DEF}a02["push"](require("./extensions/openai-view-image.cjs").VIEW_IMAGE_TOOL_DEF);return this["isWebSearchEnabled"]()&&a02["push"](E2e),`,
      M_VIEW_IMG_DEF,
      'T2e.getToolDefinitions includes view_image schema',
    ],
    [
      'n4e=new Set(["read_file","glob",\'grep\',"web_search","search_mcp_tools","list_mcp_servers","search_skills","list_skills"])',
      `n4e=new Set(["read_file","glob",'grep',"view_image","web_search","search_mcp_tools","list_mcp_servers","search_skills","list_skills"])${M_VIEW_IMG_LOCK}`,
      M_VIEW_IMG_LOCK,
      'n4e lock-free parallel tools include view_image',
    ],
    [
      'this["handlers"]["set"]("grep",a0b=>a0a["execute"](a0b)),',
      `this["handlers"]["set"]("grep",a0b=>a0a["execute"](a0b)),${M_VIEW_IMG_EXEC}this["handlers"]["set"]("view_image",(a0b,a0c)=>require("./extensions/openai-view-image.cjs").executeViewImage(a04,a0b,a0c)),`,
      M_VIEW_IMG_EXEC,
      'ToolExecutor.wireBuiltinTools registers view_image handler',
    ],
    [
      'const a05=this["toolExecutor"]["execute"](a02["name"],a03,{\'toolUseId\':a02[\'id\'],\'sessionId\':this["sessionId"],\'signal\':a04["signal"]})[\'then\'](a06=>({\'result\':a06,\'isError\':!0x1}))',
      `${M_EARLY_IMGS_START}const __earlyImgs=[];const a05=this["toolExecutor"]["execute"](a02["name"],a03,{'toolUseId':a02['id'],'sessionId':this["sessionId"],'signal':a04["signal"],'onToolImages':__imgs=>{if(Array.isArray(__imgs))__earlyImgs.push(...__imgs);}})['then'](a06=>({'result':a06,'isError':!0x1,'images':__earlyImgs}))`,
      M_EARLY_IMGS_START,
      'AgentLoop early tool execution captures onToolImages',
    ],
    [
      'const a0Q=await a0L;a0I=a0Q["result"],a0J=a0Q["isError"],a0J&&hr["error"]("[AgentLoop] Early tool "+a0E+" failed:",a0I);',
      `${M_EARLY_IMGS_CONSUME}const a0Q=await a0L;a0I=a0Q["result"],a0J=a0Q["isError"],Array.isArray(a0Q["images"])&&a0Q["images"].length&&a0l.push(...a0Q["images"]),a0J&&hr["error"]("[AgentLoop] Early tool "+a0E+" failed:",a0I);`,
      M_EARLY_IMGS_CONSUME,
      'AgentLoop forwards early tool images into injectToolResultImages',
    ],
    [
      'function Y1e(a02){const gaM=a7z,a03=(a02??\'\')["toLowerCase"]()[\'trim\']();',
      `function Y1e(a02){${M_MODEL_CTX}const __cw=require("./extensions/harness-optimization.cjs").resolveModelContextWindow(a02);if(__cw)return __cw;const gaM=a7z,a03=(a02??'')["toLowerCase"]()['trim']();`,
      M_MODEL_CTX,
      'Y1e recognizes modern 200K-1M model context windows',
    ],
    [
      '__smart=__ho.compressToolResultsSmart(__mat,{\'freezePrefix\':!!a02?.["freezePrefix"]});',
      `__smart=__ho.compressToolResultsSmart(__mat,{'freezePrefix':!!a02?.["freezePrefix"],'workingDirectory':a02?.["workingDirectory"]});${M_WORKDIR_COMPACT}`,
      M_WORKDIR_COMPACT,
      'ContextManager forwards workingDirectory to compressToolResultsSmart',
    ],
    [
      'this["contextManager"]["getCompressedMessages"]({\'freezePrefix\':this["turnPrefixFrozen"]})',
      `this["contextManager"]["getCompressedMessages"]({'freezePrefix':this["turnPrefixFrozen"],'workingDirectory':this["toolExecutor"]?.["workspacePath"]})${M_WORKDIR_CALL}`,
      M_WORKDIR_CALL,
      'AgentLoop passes workspacePath into getCompressedMessages',
    ],
    [
      'require("./extensions/harness-optimization.cjs").runToolBatchSmart(a0h,0x14,a0m,()=>this["aborted"])',
      `require("./extensions/harness-optimization.cjs").runToolBatchSmart(a0h,0x14,a0m,()=>this["aborted"],{'workingDirectory':this["toolExecutor"]?.["workspacePath"]})${M_WORKDIR_WAVE}`,
      M_WORKDIR_WAVE,
      'AgentLoop passes workspacePath into runToolBatchSmart',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchBrowserPreviewUxRenderer(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      '    const preview2 = isHtml ? /* @__PURE__ */ jsxRuntimeExports.jsx(HtmlPreviewPane, { content: tab2.content }) : /* @__PURE__ */ jsxRuntimeExports.jsx(MarkdownPreviewPane, { content: tab2.content });\n    const splitPreview = isHtml ? /* @__PURE__ */ jsxRuntimeExports.jsx(HtmlPreviewPane, { content: tab2.content }) : /* @__PURE__ */ jsxRuntimeExports.jsx(MarkdownPreviewPane, { content: tab2.content, scrollRef: previewScrollRef });',
      '    /* shine-html-preview-filepath */ const preview2 = isHtml ? /* @__PURE__ */ jsxRuntimeExports.jsx(HtmlPreviewPane, { content: tab2.content, filePath: tab2.path }) : /* @__PURE__ */ jsxRuntimeExports.jsx(MarkdownPreviewPane, { content: tab2.content });\n    const splitPreview = isHtml ? /* @__PURE__ */ jsxRuntimeExports.jsx(HtmlPreviewPane, { content: tab2.content, filePath: tab2.path }) : /* @__PURE__ */ jsxRuntimeExports.jsx(MarkdownPreviewPane, { content: tab2.content, scrollRef: previewScrollRef });',
      '/* shine-html-preview-filepath */',
      'Main editor passes filePath to HtmlPreviewPane',
    ],
    [
      `function HtmlPreviewPane({ content: content2, filePath }) {
  const { t: t2 } = useTranslation("fileManager");
  const previewUrl = useHtmlPreviewUrl(filePath);
  const srcDoc = reactExports.useMemo(() => {`,
      `function HtmlPreviewPane({ content: content2, filePath }) {
  /* shine-html-preview-smooth */
  const { t: t2 } = useTranslation("fileManager");
  const previewUrl = useHtmlPreviewUrl(filePath);
  const [reloadTick, setReloadTick] = reactExports.useState(0);
  const lastContentRef = reactExports.useRef(content2);
  reactExports.useEffect(() => {
    if (!previewUrl) {
      lastContentRef.current = content2;
      return;
    }
    if (lastContentRef.current === content2) return;
    lastContentRef.current = content2;
    const timer = window.setTimeout(() => setReloadTick((n) => n + 1), 350);
    return () => window.clearTimeout(timer);
  }, [content2, previewUrl]);
  const awaitingLocalUrl = Boolean(filePath && isLocalHtmlPath(filePath) && !previewUrl);
  const srcDoc = reactExports.useMemo(() => {`,
      '/* shine-html-preview-smooth */',
      'HtmlPreviewPane debounced reload & local URL wait',
    ],
    [
      `  return /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "h-full min-h-0 overflow-hidden bg-white", children: previewUrl ? (
    // 跨源（shineai-html://<目录令牌>）才敢给 allow-same-origin：页面有自己的存储，却碰不到主界面。
    // key 强制换新元素：sandbox 在导航时快照，复用 srcDoc 那个 iframe 会沿用旧的无 same-origin 标志
    /* @__PURE__ */ jsxRuntimeExports.jsx(
      "iframe",
      {
        title: t2("htmlPreview.title"),
        src: previewUrl,
        sandbox: "allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads",
        allow: "clipboard-write",
        className: "w-full h-full border-0"
      },
      previewUrl
    )
  ) : /* @__PURE__ */ jsxRuntimeExports.jsx(`,
      `  /* shine-html-preview-noflash */
  const resolvedSrc = previewUrl ? (reloadTick > 0 ? \`\${previewUrl}\${previewUrl.includes("?") ? "&" : "?"}_r=\${reloadTick}\` : previewUrl) : null;
  return /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "h-full min-h-0 overflow-hidden bg-white", children: resolvedSrc ? (
    // 跨源（shineai-html://<目录令牌>）才敢给 allow-same-origin：页面有自己的存储，却碰不到主界面。
    // key 强制换新元素：sandbox 在导航时快照，复用 srcDoc 那个 iframe 会沿用旧的无 same-origin 标志
    /* @__PURE__ */ jsxRuntimeExports.jsx(
      "iframe",
      {
        title: t2("htmlPreview.title"),
        src: resolvedSrc,
        sandbox: "allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads",
        allow: "clipboard-write",
        className: "w-full h-full border-0"
      },
      previewUrl
    )
  ) : awaitingLocalUrl ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "h-full w-full bg-white" }) : /* @__PURE__ */ jsxRuntimeExports.jsx(`,
      '/* shine-html-preview-noflash */',
      'HtmlPreviewPane avoids srcDoc flash before shineai-html:// resolves',
    ],
    [
      `  reactExports.useEffect(() => {
    if (aiEvents.length === 0) return;
    const timer2 = window.setInterval(() => setNowTs(Date.now()), 1e3);
    return () => window.clearInterval(timer2);
  }, [aiEvents.length]);`,
      `  /* shine-browser-highlight-oneshot */
  reactExports.useEffect(() => {
    if (aiEvents.length === 0) return;
    const now = Date.now();
    let maxRemaining = 0;
    for (const event2 of aiEvents) {
      const rem = AI_HIGHLIGHT_MS - (now - event2.at);
      if (rem > maxRemaining) maxRemaining = rem;
    }
    if (maxRemaining <= 0) return;
    const timer2 = window.setTimeout(() => setNowTs(Date.now()), maxRemaining + 50);
    return () => window.clearTimeout(timer2);
  }, [aiEvents]);`,
      '/* shine-browser-highlight-oneshot */',
      'useBrowserChrome replaces forever 1s interval with one-shot highlight timeout',
    ],
    [
      `  const activeError = typeof activeTab?.errorText === "string" && activeTab.errorText.trim() ? activeTab.errorText.trim() : null;`,
      `  const activeError = typeof activeTab?.errorText === "string" && activeTab.errorText.trim() ? activeTab.errorText.trim() : null;
  /* shine-browser-error-ref */
  const activeErrorRef = reactExports.useRef(activeError);
  activeErrorRef.current = activeError;`,
      '/* shine-browser-error-ref */',
      'BrowserPaneHost keeps activeError in ref to prevent attach/detach thrash',
    ],
    [
      `  const isHostOccluded = reactExports.useCallback(() => {
    if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") return false;
    if (!document.querySelector('[role="dialog"], [role="menu"], [data-shine-floating="true"], [data-shine-composer-popover]')) return false;
    const el2 = hostRef.current;
    if (!el2) return false;
    const rect = el2.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!top) return false;
    return !el2.contains(top) && !top.contains(el2);
  }, []);
  const report2 = reactExports.useCallback(() => {
    if (!bridge?.setEmbedRect) return;
    if (activeError) {
      sendRect(null);
      return;
    }
    if (isEmbeddedBrowserSuppressed()) {
      sendRect(null);
      return;
    }
    if (isBlankPageRef.current || isSplitDraggingRef.current) {
      sendRect(null);
      return;
    }
    const el2 = hostRef.current;
    const hiddenByCss = el2 && typeof el2.checkVisibility === "function" ? !el2.checkVisibility() : false;
    if (!el2 || hiddenByCss) {
      sendRect(null);
      return;
    }
    const rect = el2.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) {
      sendRect(null);
      return;
    }
    if (isHostOccluded()) {
      sendRect(null);
      return;
    }
    sendRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
  }, [activeError, bridge, isHostOccluded, sendRect]);
  reactExports.useEffect(() => {
    report2();
  }, [isBlankPage, report2]);`,
      `  /* shine-browser-occlude-bbox */
  const isHostOccluded = reactExports.useCallback(() => {
    if (typeof document === "undefined") return false;
    const overlays = document.querySelectorAll('[role="dialog"], [role="menu"], [role="alert"], [data-shine-floating="true"], [data-shine-composer-popover]');
    if (!overlays.length) return false;
    const el2 = hostRef.current;
    if (!el2) return false;
    const rect = el2.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    for (const overlay of overlays) {
      if (!(overlay instanceof HTMLElement) || el2.contains(overlay) || overlay.contains(el2)) continue;
      const oRect = overlay.getBoundingClientRect();
      if (oRect.width < 2 || oRect.height < 2) continue;
      if (oRect.left < rect.right && oRect.right > rect.left && oRect.top < rect.bottom && oRect.bottom > rect.top) {
        return true;
      }
    }
    return false;
  }, []);
  const report2 = reactExports.useCallback(() => {
    if (!bridge?.setEmbedRect) return;
    if (activeErrorRef.current) {
      sendRect(null);
      return;
    }
    if (isEmbeddedBrowserSuppressed()) {
      sendRect(null);
      return;
    }
    if (isBlankPageRef.current || isSplitDraggingRef.current) {
      sendRect(null);
      return;
    }
    const el2 = hostRef.current;
    const hiddenByCss = el2 && typeof el2.checkVisibility === "function" ? !el2.checkVisibility() : false;
    if (!el2 || hiddenByCss) {
      sendRect(null);
      return;
    }
    const rect = el2.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) {
      sendRect(null);
      return;
    }
    if (isHostOccluded()) {
      sendRect(null);
      return;
    }
    sendRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
  }, [bridge, isHostOccluded, sendRect]);
  reactExports.useEffect(() => {
    report2();
  }, [isBlankPage, activeError, report2]);`,
      '/* shine-browser-occlude-bbox */',
      'BrowserPaneHost bbox occlusion & stable report2 callback',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchBrowserDiagnosticsProvider(source) {
  let next = source;
  let changed = false;
  if (!next.includes('shine-browser-diagnostics.mjs')) {
    next = 'import { collectBrowserDiagnostics, setBrowserViewport } from "./shine-browser-diagnostics.mjs";\n' + next;
    changed = true;
  }
  const anchor = '    async getCapabilityReport() {';
  const marker = '/* shine-browser-diagnostics-methods */';
  const res = replaceUnique(
    next,
    anchor,
    `    ${marker}
    async getDiagnostics(options = {}, target) {
        await this.ensureReady();
        return await collectBrowserDiagnostics(this, options, target, CdpSession);
    }
    async setViewport(options = {}, target) {
        await this.ensureReady();
        return await setBrowserViewport(this, options, target, CdpSession);
    }
${anchor}`,
    marker,
    'shineai-claw provider diagnostics/viewport methods'
  );
  return { source: res.source, changed: changed || res.changed };
}

export function patchBrowserDiagnosticsTools(source) {
  const marker = '/* shine-browser-diagnostics-tools */';
  const anchor = "    registerTool('browser_get_capabilities',";
  return replaceUnique(
    source,
    anchor,
    `    ${marker}
    registerTool('browser_get_diagnostics', 'Browser Computer Use (ShineAI built-in browser): inspect page console messages, uncaught JS exceptions, failed/4xx/5xx network requests, broken images, and viewport horizontal overflow via CDP. Optionally set reload=true to capture startup errors cleanly.', {
        type: 'object',
        properties: {
            connection: connectionSchema,
            target: targetSchema,
            reload: { type: 'boolean', description: 'Reload page before collecting diagnostics so load-time errors are captured.' },
            ignoreCache: { type: 'boolean', description: 'Bypass cache when reload is true.' },
            waitMs: { type: 'number', description: 'Milliseconds to listen for console/network events (50-15000, default 600).' },
        },
        additionalProperties: false,
    }, async (args) => {
        const provider = await createProvider(args);
        const result = await provider.getDiagnostics({
            reload: args.reload === true,
            ignoreCache: args.ignoreCache === true,
            waitMs: args.waitMs,
        }, readObject(args.target));
        return json(result);
    }, { title: 'Browser page diagnostics', readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    registerTool('browser_set_viewport', 'Browser Computer Use (ShineAI built-in browser): emulate a specific viewport width/height/deviceScaleFactor/mobile mode via CDP Emulation.setDeviceMetricsOverride (or pass reset=true to clear). Useful for responsive UI verification.', {
        type: 'object',
        properties: {
            connection: connectionSchema,
            target: targetSchema,
            width: { type: 'number', description: 'Viewport width in CSS pixels (240-3840).' },
            height: { type: 'number', description: 'Viewport height in CSS pixels (240-2160).' },
            deviceScaleFactor: { type: 'number', description: 'Device scale factor (1-4, default 1).' },
            mobile: { type: 'boolean', description: 'Emulate mobile viewport.' },
            reset: { type: 'boolean', description: 'Clear viewport override when true.' },
        },
        additionalProperties: false,
    }, async (args) => {
        const provider = await createProvider(args);
        const result = await provider.setViewport({
            width: args.width,
            height: args.height,
            deviceScaleFactor: args.deviceScaleFactor,
            mobile: args.mobile === true,
            reset: args.reset === true,
        }, readObject(args.target));
        return json(result);
    }, { title: 'Browser set viewport', readOnlyHint: false, destructiveHint: false, idempotentHint: true });
${anchor}`,
    marker,
    'shineai-claw tools diagnostics/viewport registration'
  );
}

export function patchHarnessV2Files() {
  let anyChanged = false;

  const mainPath = path.join(root, 'src/main/index.js');
  const mainRes = patchHarnessV2Main(fs.readFileSync(mainPath, 'utf8'));
  if (mainRes.changed) {
    fs.writeFileSync(mainPath, mainRes.source, 'utf8');
    anyChanged = true;
  }

  const rendererPath = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  const rendRes = patchBrowserPreviewUxRenderer(fs.readFileSync(rendererPath, 'utf8'));
  if (rendRes.changed) {
    fs.writeFileSync(rendererPath, rendRes.source, 'utf8');
    anyChanged = true;
  }

  const clawDir = path.join(root, 'resources/builtin-mcps/shineai-claw/dist/computer-use/providers/browser');
  if (fs.existsSync(clawDir)) {
    const srcDiag = path.join(root, 'src/main/runtime/browser-diagnostics.mjs');
    const dstDiag = path.join(clawDir, 'shine-browser-diagnostics.mjs');
    const srcBuf = fs.readFileSync(srcDiag);
    const dstBuf = fs.existsSync(dstDiag) ? fs.readFileSync(dstDiag) : null;
    if (!dstBuf || !srcBuf.equals(dstBuf)) {
      fs.writeFileSync(dstDiag, srcBuf);
      anyChanged = true;
    }

    const provPath = path.join(clawDir, 'provider.js');
    const provRes = patchBrowserDiagnosticsProvider(fs.readFileSync(provPath, 'utf8'));
    if (provRes.changed) {
      fs.writeFileSync(provPath, provRes.source, 'utf8');
      anyChanged = true;
    }

    const toolsPath = path.join(clawDir, 'tools.js');
    const toolsRes = patchBrowserDiagnosticsTools(fs.readFileSync(toolsPath, 'utf8'));
    if (toolsRes.changed) {
      fs.writeFileSync(toolsPath, toolsRes.source, 'utf8');
      anyChanged = true;
    }
  }

  return anyChanged;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(patchHarnessV2Files() ? 'Applied Harness v2 & Browser diagnostics patches' : 'Already patched');
}
