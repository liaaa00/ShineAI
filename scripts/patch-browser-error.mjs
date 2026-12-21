import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 内嵌浏览器面板（BrowserPaneHost）把网页渲染在原生 WebContentsView 里，
// 那层盖在 React 之上。加载失败时 Electron 的原生层是一块纯白，
// 而面板自身从不读取 activeTab.errorText，于是用户只看到白板。
// 这里让失败时把原生层收起来（矩形置 0），并在原来的位置画出错误说明。

const ERROR_VIEW = `  const activeError = typeof activeTab?.errorText === "string" && activeTab.errorText.trim() ? activeTab.errorText.trim() : null;`;

const REPORT_ANCHOR = 'const report2 = reactExports.useCallback(() => {\n    if (!bridge?.setEmbedRect) return;\n    if (isEmbeddedBrowserSuppressed()) {';
const REPORT_PATCH = 'const report2 = reactExports.useCallback(() => {\n    if (!bridge?.setEmbedRect) return;\n    if (activeError) {\n      sendRect(null);\n      return;\n    }\n    if (isEmbeddedBrowserSuppressed()) {';

const DEPS_ANCHOR = '}, [bridge, isHostOccluded, sendRect]);';
const DEPS_PATCH = '}, [activeError, bridge, isHostOccluded, sendRect]);';

const HOST_ANCHOR = 'jsxRuntimeExports.jsx("div", { ref: hostRef, className: "relative min-h-0 flex-1 bg-white", children: !embedReady && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "absolute inset-0 flex items-center justify-center px-8 text-center text-xs leading-6 text-text-muted", children: t2("browser.embedRestartHint") }) })';

const ERROR_PANEL = `jsxRuntimeExports.jsxs("div", { "data-testid": "browser-page-error", className: "absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-bg-primary px-8 text-center", children: [
        /* @__PURE__ */ jsxRuntimeExports.jsx(TriangleAlert, { className: "h-9 w-9 text-accent-yellow" }),
        /* @__PURE__ */ jsxRuntimeExports.jsx("h2", { className: "text-sm font-semibold text-text-primary", children: t2("browser.errorTitle") }),
        /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "max-w-md text-xs leading-relaxed text-text-secondary", children: activeError }),
        /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "text-caption text-text-muted", children: t2("browser.errorHint") }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "mt-1 flex items-center gap-2", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
            type: "button",
            onClick: () => reload(),
            className: "flex items-center gap-1.5 rounded-md bg-accent-blue px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90",
            children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx(RefreshCw, { className: "h-3.5 w-3.5" }),
              t2("common:actions.retry")
            ]
          }),
          activeTab?.canGoBack && /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
            type: "button",
            onClick: () => activeTabId && void bridge?.back(activeTabId),
            className: "flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-bg-hover",
            children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx(ArrowLeft, { className: "h-3.5 w-3.5" }),
              copy2.back
            ]
          }),
          activeTab?.url && /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
            type: "button",
            onClick: () => void bridge?.openInSystem?.(activeTab.url),
            className: "flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-bg-hover",
            children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx(ExternalLink, { className: "h-3.5 w-3.5" }),
              copy2.openInSystem
            ]
          })
        ] })
      ] })`;

const HOST_PATCH = `jsxRuntimeExports.jsxs("div", { ref: hostRef, className: "relative min-h-0 flex-1 bg-white", children: [
        !embedReady && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "absolute inset-0 flex items-center justify-center px-8 text-center text-xs leading-6 text-text-muted", children: t2("browser.embedRestartHint") }),
        activeError && /* @__PURE__ */ ${ERROR_PANEL.split('\n').join('\n        ')}
      ] })`;

function once(source, needle, replacement, label) {
  const count = source.split(needle).length - 1;
  if (count === 0) {
    if (source.includes(replacement) || (label === 'error view' && source.includes('const activeError ='))) return source;
    throw new Error('Missing anchor: ' + label);
  }
  if (count > 1) throw new Error(`Ambiguous anchor (${count} matches): ${label}`);
  return source.replace(needle, replacement);
}

export function patchBrowserErrorRenderer(source) {
  let s = source;
  const start = s.indexOf('function BrowserPaneHost(');
  if (start < 0) throw new Error('Missing BrowserPaneHost');
  const end = s.indexOf('\nfunction ', start + 10);
  if (end < 0) throw new Error('Missing BrowserPaneHost boundary');
  const head = s.slice(0, start);
  let body = s.slice(start, end);
  const tail = s.slice(end);

  if (!body.includes('const activeError =')) {
    // 插在 address 计算之后，此处 activeTab 一定已解构完毕。
    body = once(
      body,
      '  const address = addressDraft ?? currentUrl;',
      '  const address = addressDraft ?? currentUrl;\n' + ERROR_VIEW,
      'error view'
    );
  }
  // Upgrade previously patched bundles that referenced undefined `openInSystem(activeTab.url)`.
  body = body.replaceAll('onClick: () => void openInSystem(activeTab.url)', 'onClick: () => void bridge?.openInSystem?.(activeTab.url)');
  const hasRefErrorGuard = body.includes('if (activeErrorRef.current) {\n      sendRect(null);\n      return;\n    }');
  if (!hasRefErrorGuard) {
    body = once(body, REPORT_ANCHOR, REPORT_PATCH, 'embed rect suppression');
    body = once(body, DEPS_ANCHOR, DEPS_PATCH, 'report deps');
  }
  if (!body.includes('"data-testid": "browser-page-error"')) {
    body = once(body, HOST_ANCHOR, HOST_PATCH, 'error panel');
  }

  return head + body + tail;
}

export function patchBrowserError() {
  const file = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  const source = fs.readFileSync(file, 'utf8');
  const next = patchBrowserErrorRenderer(source);
  if (next !== source) fs.writeFileSync(file, next);
  return next !== source;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const changed = patchBrowserError();
  console.log(changed ? 'Embedded browser now explains failed navigations' : 'Embedded browser error panel already present');
}