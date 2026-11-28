import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function once(source, before, after) {
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw new Error('File link patch layout changed: ' + before.slice(0, 80));
  return source.replace(before, after);
}

export function patchFileLinksMain(source) {
  source = once(
    source,
    'const a0a=fe["normalize"](a07);return r["shell"]["showItemInFolder"](a0a),{\'success\':!0x0};',
    'return require("./extensions/reveal-local-path.cjs").revealLocalPath(a07,r["shell"]);'
  );
  source = once(
    source,
    'function m8(a02,a03){const bNF=a7z,a04=new V6(a02);',
    'function m8(a02,a03){const bNF=a7z,a04=new V6(a02);require("./extensions/chat-file-preview.cjs").registerChatFilePreview(a04,r);'
  );
  source = once(
    source,
    'r["ipcMain"]["handle"]("file-manager:html-preview-url",async(a05,a06)=>{const bNH=bNF,{filePath:a07,context:a08}=c8(a06);',
    'r["ipcMain"]["handle"]("file-manager:html-preview-url",async(a05,a06)=>{const bNH=bNF,a07_in=c8(a06),a08=a07_in.context,a07=require("./extensions/chat-file-resolver.cjs").resolveReadInputPath(a07_in.filePath,a08,a04);'
  );
  source = once(
    source,
    'r["ipcMain"]["handle"]("file-manager:show-in-folder",(a05,a06)=>{const bO2=bNF,{filePath:a07,context:a08}=c8(a06),a09=a04["validate"](a07,"read",a08);',
    'r["ipcMain"]["handle"]("file-manager:show-in-folder",(a05,a06)=>{const bO2=bNF,a07_in=c8(a06),a08=a07_in.context,a07=require("./extensions/chat-file-resolver.cjs").resolveReadInputPath(a07_in.filePath,a08,a04),a09=a04["validate"](a07,"read",a08);'
  );
  const start = Math.max(
    source.indexOf('"file-manager:read-file",async'),
    source.indexOf('"file-manager:read-file",require("./extensions/chat-image-cache.cjs").wrapReadFile(')
  );
  const end = source.indexOf('"file-manager:watch-dir",', start);
  if (start < 0 || end < start) throw new Error('File read handler layout changed');
  let read = source.slice(start, end);
  read = once(
    read,
    'a09=a04["validate"](a07,"read",a08)',
    'a09=require("./extensions/chat-file-preview.cjs").validateRead(a04,a05,a07,a08)'
  );
  read = once(
    read,
    'const a0a=fe["normalize"](a07),a0b=',
    'const a0a=fe["normalize"](a09.path||a07),a0b='
  );
  read = once(
    read,
    'a0h=a04["validate"](a0g,"read",a08)',
    'a0h=require("./extensions/chat-file-preview.cjs").validateRead(a04,a05,a0g,a08)'
  );
  read = once(
    read,
    "'content':a0d}",
    "'content':a0d,'readOnly':!!a09.readOnly}"
  );
  return source.slice(0, start) + read + source.slice(end);
}

export function patchFileLinksPreload(source) {
  if (source.includes('electron.ipcRenderer.invoke("dev:chat-file:prepare"')) return source;
  return once(
    source,
    '  getRuntimeInfo: () =>',
    '  chatFiles: { prepare: (path, context) => electron.ipcRenderer.invoke("dev:chat-file:prepare", { path, context }) },\n  getRuntimeInfo: () =>'
  );
}

export function patchFileLinksRenderer(source) {
  source = source.replace(/\r\n/g, '\n');

  // 1. Tag each conversation scope with its sessionId so main/split panes resolve against their own working directory.
  source = once(
    source,
    '      style: { fontSize: `${fontSize}px` },\n      "data-conversation-scope": true,',
    '      style: { fontSize: `${fontSize}px` },\n      "data-conversation-scope": true,\n      "data-session-id": sessionId || "",'
  );

  // 2. Session-aware base directory, session history hints, and relative-aware path resolver.
  const baseBlockStarts = ['let activeClickSessionId = ', 'function getSessionBase(']
    .map((token) => source.indexOf(token))
    .filter((i) => i >= 0);
  const baseStart = baseBlockStarts.length ? Math.min(...baseBlockStarts) : -1;
  const baseEnd = source.indexOf('\nasync function focusExplorerAt(targetPath) {', baseStart);
  if (baseStart < 0 || baseEnd < baseStart) throw new Error('Chat session base / resolver layout changed');
  source = source.slice(0, baseStart) + String.raw`let activeClickSessionId = null;
let activeRawLinkHref = null;
let activeClickAnchorRect = null;
function setClickContextFromEvent(event2, rawHref = null) {
  const el = event2?.currentTarget ?? event2?.target;
  const sid = el?.closest?.("[data-session-id]")?.getAttribute?.("data-session-id") || null;
  activeClickSessionId = sid || null;
  activeRawLinkHref = rawHref;
  activeClickAnchorRect = el?.getBoundingClientRect ? el.getBoundingClientRect() : null;
}
function getActiveSessionForFileLink(explicitSessionId) {
  const st2 = useSessionStore.getState();
  const sid = explicitSessionId || activeClickSessionId || st2.selectedSessionId;
  return sid ? st2.sessions.find((s2) => s2.id === sid) : void 0;
}
function collectSessionPathHints(sessionId) {
  if (!sessionId) return [];
  const msgs = useSessionStore.getState().conversations?.[sessionId];
  if (!Array.isArray(msgs) || msgs.length === 0) return [];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const addHint = (p) => {
    if (typeof p !== "string") return;
    const v = p.trim();
    if (!v || seen.has(v)) return;
    seen.add(v);
    out.push(v);
  };
  for (let i2 = msgs.length - 1; i2 >= 0 && out.length < 64; i2--) {
    const m2 = msgs[i2];
    if (!m2) continue;
    if (m2.fileChange?.filePath) addHint(m2.fileChange.filePath);
    const ti = m2.toolInput;
    if (ti && typeof ti === "object") {
      for (const k2 of ["file_path", "path", "target_file", "filePath", "notebook_path"]) {
        if (typeof ti[k2] === "string") addHint(ti[k2]);
      }
    }
  }
  return out;
}
function isExplicitAbsoluteLinkInput(raw) {
  const s2 = String(raw || "").trim().replace(/^<|>$/g, "");
  if (!s2) return false;
  if (/^(?:file:\/\/|~[/\\]|\\\\|\/?[A-Za-z]:[/\\])/i.test(s2)) return true;
  if (/^\/[A-Za-z]\//.test(s2)) return true;
  return false;
}
function getSessionBase(explicitSessionId) {
  const session2 = getActiveSessionForFileLink(explicitSessionId);
  const cfg = session2?.config;
  const base = cfg?.worktreePath ?? session2?.worktreePath ?? cfg?.workingDirectory ?? session2?.workingDirectory ?? cfg?.worktreeSourceRepo;
  return base?.trim() ? base : null;
}
function resolvePathWithSession(filePath, explicitSessionId) {
  if (/^[A-Za-z]:[/\\]|^\//.test(filePath) || filePath.startsWith("\\\\")) return filePath;
  const base = getSessionBase(explicitSessionId);
  if (!base) return filePath;
  const sep = base.includes("\\") ? "\\" : "/";
  const norm = filePath.replace(/[\\/]/g, sep);
  if (norm.startsWith(".." + sep)) {
    const bp = base.replace(/[/\\]$/, "").split(sep);
    const rp = norm.split(sep);
    let i2 = 0;
    while (rp[i2] === "..") {
      bp.pop();
      i2++;
    }
    return [...bp, ...rp.slice(i2)].join(sep);
  }
  const clean = norm.startsWith("." + sep) ? norm.slice(2) : norm;
  return base.replace(/[/\\]$/, "") + sep + clean;
}
async function resolveChatFilePath(filePath, rawInput, explicitSessionId) {
  const effectiveRaw = typeof rawInput === "string" && rawInput.trim() ? rawInput : filePath;
  const base = getSessionBase(explicitSessionId);
  // Explicit absolute paths identify an exact item; never substitute a same-named file.
  if (isExplicitAbsoluteLinkInput(effectiveRaw) && (/^[A-Za-z]:[/\\]/.test(filePath) || filePath.startsWith("/") || filePath.startsWith("\\\\"))) {
    const key = normalizePathKey(filePath), baseKey = normalizePathKey(base);
    if (baseKey && (key === baseKey || key.startsWith(baseKey + "/"))) {
      const index = await loadIndex(base), relative = toRelativeOfBase(filePath, base);
      if (!relative || index && [...index.byRelativePath.keys()].some(p => p.startsWith(relative + "/"))) return { path: filePath, kind: "directory" };
    }
    return { path: filePath, kind: "file" };
  }
  let candidateInput = effectiveRaw;
  if (/^(?:\.\.\.|…)[/\\]/.test(candidateInput)) {
    candidateInput = candidateInput.replace(/^(?:\.\.\.|…)[/\\]+/, "");
  } else if (candidateInput.startsWith("/") && !isExplicitAbsoluteLinkInput(candidateInput)) {
    candidateInput = candidateInput.replace(/^\/+/, "");
  }
  const hint2 = resolvePathWithSession(candidateInput, explicitSessionId);
  return resolveLocalPathHint(hint2, base);
}` + source.slice(baseEnd);

  // 3. Ensure file-manager context falls back to top-level session.workingDirectory and honours active pane session.
  source = once(
    source,
    'function buildFileManagerContextFromSession(session2) {\n  if (!session2) return void 0;\n  return {\n    sessionId: session2.id,\n    accessMode: getSessionDirectoryAccessMode(session2),\n    workingDirectory: session2.config?.workingDirectory,\n    workspaceId: session2.config?.workspaceId,\n    additionalDirectories: session2.config?.additionalDirectories\n  };\n}\nfunction getCurrentFileManagerContext() {\n  const state2 = useSessionStore.getState();\n  const session2 = state2.selectedSessionId ? state2.sessions.find((s2) => s2.id === state2.selectedSessionId) : void 0;\n  return buildFileManagerContextFromSession(session2);\n}',
    'function buildFileManagerContextFromSession(session2) {\n  if (!session2) return void 0;\n  return {\n    sessionId: session2.id,\n    accessMode: getSessionDirectoryAccessMode(session2),\n    workingDirectory: session2.config?.workingDirectory ?? session2.workingDirectory,\n    workspaceId: session2.config?.workspaceId,\n    additionalDirectories: session2.config?.additionalDirectories\n  };\n}\nfunction getCurrentFileManagerContext(explicitSessionId) {\n  const session2 = getActiveSessionForFileLink(explicitSessionId);\n  return buildFileManagerContextFromSession(session2);\n}'
  );

  // 4. Short TTL for project file index cache so newly generated session files are discoverable immediately.
  source = once(
    source,
    'async function loadIndex(base) {\n  const api2 = window?.shineAI?.fileManager;\n  if (!api2?.listProjectFiles || !base) return null;\n  const key2 = normalizePathKey(base);\n  const cached = INDEX_CACHE.get(key2);\n  if (cached) return cached;\n  const pending2 = api2.listProjectFiles(base, MAX_INDEX_FILES).then((result2) => {',
    'async function loadIndex(base) {\n  const api2 = window?.shineAI?.fileManager;\n  if (!api2?.listProjectFiles || !base) return null;\n  const key2 = normalizePathKey(base);\n  const now2 = Date.now();\n  const cached = INDEX_CACHE.get(key2);\n  if (cached && now2 - cached.at < 3e3) return cached.pending;\n  const pending2 = api2.listProjectFiles(base, MAX_INDEX_FILES, getCurrentFileManagerContext()).then((result2) => {'
  );
  source = once(
    source,
    '  INDEX_CACHE.set(key2, pending2);\n  const index2 = await pending2;\n  if (!index2) INDEX_CACHE.delete(key2);',
    '  INDEX_CACHE.set(key2, { at: now2, pending: pending2 });\n  const index2 = await pending2;\n  if (!index2) INDEX_CACHE.delete(key2);'
  );

  // 4.5 Allow Markdown [label](local path with spaces) to parse as links instead of plain text.
  source = once(
    source,
    'function sanitizeChatMarkdown(content2) {\n  if (!content2) return content2;\n  return neutralizeFences(content2).split(FENCED_BLOCK_RE).map((part) => {\n    if (part.startsWith("```")) return part;\n    return closeUnbalancedInlineTicks(escapeUnsafeHtmlTags(escapeWindowsPathEscapes(part)));\n  }).join("");\n}',
    'function encodeSpacedMarkdownFileLinks(text2) {\n  return text2.replace(/(`+)((?:(?!\\1).)*?)\\1|(\\[[^\\]\\r\\n]+\\]\\()([^)<>\\r\\n]*[ ][^)<>\\r\\n]*)(\\))/g, (full, ticks2, _code, open2, target2, close2) => {\n    if (ticks2) return full;\n    const trimmed = (target2 || "").trim();\n    if (!trimmed || /\\s+["\'][^"\']*["\']$/.test(trimmed) || /^https?:\\/\\//i.test(trimmed)) return full;\n    if (!(/[\\/\\\\]|&#92;|^[A-Za-z]:|\\.[A-Za-z0-9]{1,12}(?::\\d+(?::\\d+)?|#L\\d+(?:-L\\d+)?)?$/i.test(trimmed))) return full;\n    return open2 + trimmed.replace(/ /g, "%20") + close2;\n  });\n}\nfunction sanitizeChatMarkdown(content2) {\n  if (!content2) return content2;\n  return neutralizeFences(content2).split(FENCED_BLOCK_RE).map((part) => {\n    if (part.startsWith("```")) return part;\n    return closeUnbalancedInlineTicks(escapeUnsafeHtmlTags(encodeSpacedMarkdownFileLinks(escapeWindowsPathEscapes(part))));\n  }).join("");\n}'
  );

  // 5. Broaden plain-text & inline path recognition for Chinese filenames, "./", "../", and common project directories.
  source = once(
    source,
    'const BARE_FILE_CHARS_RE = /^[\\w.\\-@\\u4e00-\\u9fff ()[\\]]+$/;',
    'const BARE_FILE_CHARS_RE = /^[\\w.~@\\-\\u4e00-\\u9fff ()[\\]]+$/;'
  );
  source = once(
    source,
    'const REL_TEXT_FILE_RE = /(?<![/\\\\\\w])((?:src|packages|lib|docs|tests?|components|utils|api|pages|styles|hooks|stores|types|scripts|renderer|main|shared)\\/[\\w.\\-/@\\\\]+)(?::(\\d+)(?::(\\d+))?|#L(\\d+)(?:-L(\\d+))?)?(?![\\w/\\\\])/g;',
    'const REL_TEXT_FILE_RE = /(?<![/\\\\\\w])((?:(?:\\.\\.?|(?:src|packages|lib|docs|tests?|components|utils|api|pages|styles|hooks|stores|types|scripts|renderer|main|shared|resources|public|assets|app|config|output|server|client|views|artifacts|reports|\\.github))[\\\\/])[\\w.~@\\-\\u4e00-\\u9fff/\\\\]*[\\w~\\-\\u4e00-\\u9fff])(?::(\\d+)(?::(\\d+))?|#L(\\d+)(?:-L(\\d+))?)?(?![\\w/\\\\])/g;'
  );

  // 6. Resolve non-absolute paths passed to openFileInTab / openFileAtLine / openProduct (e.g. from FileChangeCard or tool rows).
  source = once(
    source,
    '  openFileInTab: async (filePath, options2) => {\n    if (options2?.revealInExplorer) {',
    '  openFileInTab: async (filePath, options2) => {\n    if (filePath && !/^(?:[A-Za-z]:[/\\\\]|\\\\\\\\)/.test(filePath)) { const ctx = getCurrentFileManagerContext(); const prep = await window.development?.chatFiles?.prepare?.(resolvePathWithSession(filePath, ctx?.sessionId), { ...ctx, rawPath: filePath, sessionHints: collectSessionPathHints(ctx?.sessionId) }).catch(() => null); if (prep?.success && prep.path) filePath = /^[A-Za-z]:[/\\\\]/.test(prep.path) ? prep.path.replaceAll("/", "\\\\") : prep.path; }\n    if (options2?.revealInExplorer) {'
  );
  source = once(
    source,
    '  openFileAtLine: async (path2, line2, col = 1, options2) => {\n    if (options2?.revealInExplorer) {',
    '  openFileAtLine: async (path2, line2, col = 1, options2) => {\n    if (path2 && !/^(?:[A-Za-z]:[/\\\\]|\\\\\\\\)/.test(path2)) { const ctx = getCurrentFileManagerContext(); const prep = await window.development?.chatFiles?.prepare?.(resolvePathWithSession(path2, ctx?.sessionId), { ...ctx, rawPath: path2, sessionHints: collectSessionPathHints(ctx?.sessionId) }).catch(() => null); if (prep?.success && prep.path) path2 = /^[A-Za-z]:[/\\\\]/.test(prep.path) ? prep.path.replaceAll("/", "\\\\") : prep.path; }\n    if (options2?.revealInExplorer) {'
  );
  source = once(
    source,
    'async function openProduct(input2) {\n  const path2 = input2.path?.trim();\n  if (!path2) return { ok: false, error: "path is empty" };',
    'async function openProduct(input2) {\n  let path2 = input2.path?.trim();\n  if (!path2) return { ok: false, error: "path is empty" };\n  if (!/^(?:[A-Za-z]:[/\\\\]|\\\\\\\\)/.test(path2)) { const ctx = getCurrentFileManagerContext(); const prep = await window.development?.chatFiles?.prepare?.(resolvePathWithSession(path2, ctx?.sessionId), { ...ctx, rawPath: path2, sessionHints: collectSessionPathHints(ctx?.sessionId) }).catch(() => null); if (prep?.success && prep.path) path2 = prep.path; }'
  );

  // 7. Replace bounded FilePathLink + openChatLocation so repeated runs converge identically.
  const start = source.indexOf('const FilePathLink = ');
  const end = source.indexOf('FilePathLink.displayName', start);
  if (start < 0 || end < start) throw new Error('FilePathLink layout changed');
  const oldHelper = source.indexOf('async function revealChatLocation(');
  const injected = ['const fileLinkModifier = ', 'async function openChatLocation(']
    .map((token) => source.indexOf(token, start - 4000))
    .filter((i) => i >= 0);
  const helperStart = oldHelper >= 0 ? oldHelper : injected.length ? Math.min(...injected) : start;
  source = source.slice(0, helperStart) + `async function openChatLocation(filePath, line, col, directory = false, reveal = false) {
  const clickSid = activeClickSessionId;
  const rawHref = activeRawLinkHref;
  const anchorRect = activeClickAnchorRect;
  activeClickSessionId = null;
  activeRawLinkHref = null;
  activeClickAnchorRect = null;
  const context = getCurrentFileManagerContext(clickSid);
  const rawPath = rawHref || filePath;
  const sessionHints = collectSessionPathHints(context?.sessionId || clickSid);
  return openChatFile({
    path: filePath, line, col, reveal,
    resolve: async path => { const target = await resolveChatFilePath(path, rawPath, clickSid); return directory ? { ...target, kind: "directory" } : target; },
    prepare: (path, extra) => window.development.chatFiles.prepare(path, { ...context, rawPath: extra?.pickedCandidate ? path : rawPath, sessionHints, ...(extra?.pickedCandidate ? { pickedCandidate: true } : {}) }),
    pickCandidate: (candidates, rawLabel) => showChatFileCandidatePicker(candidates, { rawLabel: rawPath || rawLabel, anchorRect }),
    files: useFileManagerStore.getState(),
    revealDirectory: path => window.shineAI.fileManager.showInFolder(path, context),
    notify: (message, kind) => useUIStore.getState().showToast(message, kind)
  });
}
const fileLinkModifier = event => !!event && (event.ctrlKey || event.metaKey);
const fileLinkModifierLabel = () => /Mac/i.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";
const FilePathLink = ({ display, filePath, line: line2, col }) => {
  const handleClick = reactExports.useCallback(event => { setClickContextFromEvent(event, filePath); return openChatLocation(filePath, line2, col, false, fileLinkModifier(event)); }, [filePath, line2, col]);
  const resolved = resolvePathWithSession(filePath);
  return jsxRuntimeExports.jsx("button", {
    type: "button",
    onClick: handleClick,
    title: \`点击在侧边栏打开；按住 \${fileLinkModifierLabel()} 点击在文件管理器中定位：\${resolved}\`,
    className: "markdown-filepath-link markdown-inline-code cursor-pointer text-accent-blue hover:text-accent-blue/80 hover:underline",
    children: display
  });
};
` + source.slice(end);
  source = source.replace('import { revealChatFileLocation } from "./dev-file-links.js";\n', '');
  source = source.replace('import { openChatFile } from "./dev-file-links.js";\n', 'import { openChatFile, showChatFileCandidatePicker } from "./dev-file-links.js";\n');
  if (!source.includes('import { openChatFile, showChatFileCandidatePicker }')) source = 'import { openChatFile, showChatFileCandidatePicker } from "./dev-file-links.js";\n' + source;

  // 8. Retain URI parsing, safe external-link handling and blocked schemes while forwarding raw href & pane session.
  const anchorStart = source.indexOf('  a({ href, children: children2, className, onClick, rel, ...rest }) {', source.indexOf('const createMarkdownComponents ='));
  const anchorEnd = source.indexOf('  table({ node:', anchorStart);
  if (anchorStart < 0 || anchorEnd < anchorStart) throw new Error('Markdown anchor layout changed');
  let anchor = source.slice(anchorStart, anchorEnd);
  const blockStart = ['      const st2 = ', '      const reveal = ', '      const paneSid = ', '      const openLocal = ']
    .map((token) => anchor.indexOf(token))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)[0];
  const blockEnd = anchor.indexOf('      if (decision === "prevent")', blockStart);
  if (blockStart == null || blockEnd < blockStart) throw new Error('Markdown anchor click layout changed');
  anchor = anchor.slice(0, blockStart) + `      const reveal = fileLinkModifier(event2);
      const paneSid = event2?.currentTarget?.closest?.("[data-session-id]")?.getAttribute?.("data-session-id") || void 0;
      const openLocal = (path, line, col) => { setClickContextFromEvent(event2, href); void openChatLocation(path, line, col, /[/\\\\]$/.test(href || ""), reveal); };
      const decision = handleMarkdownLinkClick({
        href,
        cwd: getSessionBase(paneSid),
        modifier: reveal,
        openers: { openFileInTab: openLocal, openHtmlPreview: openLocal, openPath: openLocal, openExternal: openExternalLink }
      });
` + anchor.slice(blockEnd);

  const hint = '`点击在侧边栏打开；按住 ${fileLinkModifierLabel()} 点击在文件管理器中定位`';
  if (!anchor.includes(hint)) {
    const legacy = [
      'title: resolveMarkdownHref(href, getSessionBase()).kind === "local" ? "在文件夹中显示" : void 0,',
      'title: resolveMarkdownHref(href, getSessionBase()).kind === "local" ? "在侧边栏打开文件；文件夹在资源管理器中打开" : void 0,'
    ].find((token) => anchor.includes(token));
    if (legacy) anchor = anchor.replace(legacy, `title: resolveMarkdownHref(href, getSessionBase()).kind === "local" ? ${hint} : void 0,`);
    else anchor = anchor.replace('        href,\n        ...rest,', `        href,\n        title: resolveMarkdownHref(href, getSessionBase()).kind === "local" ? ${hint} : void 0,\n        ...rest,`);
  }
  source = source.slice(0, anchorStart) + anchor + source.slice(anchorEnd);

  // 9. Tool rows expose the same file name as a clickable link.
  source = once(
    source,
    '                  openFileInTab(filePath, { revealInExplorer: true });\n                },\n                children: fileName',
    '                  if (fileLinkModifier(event2)) { void window.shineAI.fileManager.showInFolder(filePath, getCurrentFileManagerContext()); return; }\n                  openFileInTab(filePath, { revealInExplorer: true });\n                },\n                children: fileName'
  );
  return once(
    source,
    '    return buildReadState(result2 ?? { error: EMPTY_READ_ERROR }, path2);',
    '    const state = buildReadState(result2 ?? { error: EMPTY_READ_ERROR }, path2);\n    return result2?.readOnly ? { ...state, isEditable: false } : state;'
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainFile = path.join(root, 'src/main/index.js');
  const preloadFile = path.join(root, 'src/preload/index.js');
  const rendererFile = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  fs.writeFileSync(mainFile, patchFileLinksMain(fs.readFileSync(mainFile, 'utf8')));
  fs.writeFileSync(preloadFile, patchFileLinksPreload(fs.readFileSync(preloadFile, 'utf8')));
  fs.writeFileSync(rendererFile, patchFileLinksRenderer(fs.readFileSync(rendererFile, 'utf8')));
  console.log('Patched file links in main, preload, and renderer.');
}
