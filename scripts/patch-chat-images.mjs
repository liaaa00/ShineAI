import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function patchChatImagesMain(source) {
  const deletion = '["deleteSession"](a02){', next = '["snapshotSessionRow"](a02){';
  const deletionStart = source.indexOf(deletion), deletionEnd = source.indexOf(next, deletionStart);
  if (deletionStart < 0 || deletionEnd < deletionStart) throw Error('Session deletion layout changed');
  const method = source.slice(deletionStart, deletionEnd);
  if (!method.includes('removeSessionCopies')) source = source.slice(0, deletionEnd - 1) + 'void require("./extensions/chat-image-cache.cjs").removeSessionCopies(r["app"].getPath("userData"),a02).catch(error=>console.warn("[ChatImage] Could not remove session copies:",error.message));}' + source.slice(deletionEnd);
  const channel = '"file-manager:read-file",';
  const start = source.indexOf(channel + 'async');
  if (source.includes(channel + 'require("./extensions/chat-image-cache.cjs").wrapReadFile(')) return source;
  const end = source.indexOf('),r["ipcMain"]["handle"](', start);
  if (start < 0 || end < start) throw Error('Image file reader layout changed');
  return source.slice(0, start) + channel + 'require("./extensions/chat-image-cache.cjs").wrapReadFile(a04,r["app"],' + source.slice(start + channel.length, end) + ')' + source.slice(end);
}

export function patchChatImagesPreload(source) {
  const anchor = 'chatFiles: { prepare:';
  if (source.includes('chatFiles: { readImage:')) return source;
  if (!source.includes(anchor)) throw Error('Chat file preload layout changed');
  return source.replace(anchor, 'chatFiles: { readImage: (path, context) => electron.ipcRenderer.invoke("file-manager:read-file", { path, context, includeImageData: true, cacheChatImage: true }), prepare:');
}

export function patchChatImagesRenderer(source) {
  source = source.replace(/\r\n/g, '\n');
  // import 只留一条：可能是旧版（无 extractImagePathsFromText），也可能已升级。
  const importLine = 'import { extractChatImagePaths, chatImageError, extractImagePathsFromText } from "./dev-chat-images.mjs";';
  const oldImport = 'import { extractChatImagePaths, chatImageError } from "./dev-chat-images.mjs";';
  if (source.split(importLine).length > 2) {
    // 历史上重复注入过：保留一行，删掉其余。
    const first = source.indexOf(importLine);
    source = source.slice(0, first + importLine.length) + source.slice(first + importLine.length).replaceAll(importLine + '\n', '');
  }
  if (!source.includes(importLine)) source = source.includes(oldImport) ? source.replace(oldImport, importLine) : importLine + '\n' + source;
  const start = source.indexOf('function unwrapStandaloneCandidate('), end = source.indexOf('function extractImageTags(', start);
  if (start >= 0 && end > start) source = source.slice(0, start) + 'function extractStandaloneImagePaths(raw, seen2) {\n  return extractChatImagePaths(raw, fromMarkdown, seen2).map(path => ({ path, name: getFileName$7(path) }));\n}\n' + source.slice(end);
  const before = 'await window.shineAI.fileManager.readFile(path2, sessionId ? { sessionId } : void 0, true)';
  source = source.replace(before, 'await window.development.chatFiles.readImage(path2, sessionId ? { sessionId } : void 0)');
  source = source.replace('    t2("chatImage.loadFailed"),\n    alt || t2("chatImage.imageFallback")', '    chatImageError(result2.error, !instance.language?.startsWith("en")) + "：",\n    alt || t2("chatImage.imageFallback")');
  if (!source.includes('import { createChatImagePresentation }')) source = 'import { createChatImagePresentation } from "./dev-chat-image-layout.mjs";\n' + source;
  const presentation = 'const { ImageCard: ChatImageCard, MarkdownImage: ChatMarkdownImage, ToolResultImages: ChatToolResultImages } = createChatImagePresentation(reactExports, ChatImage, ChatImagePreview, { useSessionId: () => useSessionStore(s => s.selectedSessionId), localPath: localChatImagePath, isEnglish: () => instance.language?.startsWith("en"), extract: extractImagePathsFromText });\n';
  source = source.replace(/^const \{ ImageCard: ChatImageCard, MarkdownImage: ChatMarkdownImage \} = createChatImagePresentation\([^\n]+\);\n/m, presentation);
  if (!source.includes('ToolResultImages: ChatToolResultImages }')) source = source.replace(presentation.replace('ToolResultImages: ChatToolResultImages }', '}'), presentation);
  if (!source.includes('ToolResultImages: ChatToolResultImages }')) source = source.replace('let depth = 0;', presentation + 'let depth = 0;');
  source = source.replace('jsxRuntimeExports.jsx(ChatImage, { ...props })', 'jsxRuntimeExports.jsx(ChatMarkdownImage, { ...props })');
  const gridStart = source.indexOf('function getImageGridClass(count) {');
  const gridEnd = source.indexOf('\nconst ImageThumbnail =', gridStart);
  if (gridStart < 0 || gridEnd < gridStart) throw Error('Chat image grid layout changed');
  source = source.slice(0, gridStart) + 'function getImageGridClass(count) {\n  return "shine-chat-image-grid" + (count > 1 ? " is-multiple" : "");\n}' + source.slice(gridEnd);
  source = source.replace('  const thumbnailHeightClass = isSingle ? "h-48 [@container(min-width:640px)]:h-56" : "h-32";\n', '');
  const thumbStart = source.indexOf('const ImageThumbnail =');
  const thumbEnd = source.indexOf('\nconst MessageBubble$1 =', thumbStart);
  let thumbnail = source.slice(thumbStart, thumbEnd);
  const cardStart = thumbnail.indexOf('    /* @__PURE__ */ jsxRuntimeExports.jsxs(\n      "button",');
  const cardEnd = thumbnail.indexOf('    /* @__PURE__ */ jsxRuntimeExports.jsx(\n      ContextMenu$2,', cardStart);
  if (!thumbnail.includes('jsxRuntimeExports.jsx(ChatImageCard,')) {
    if (cardStart < 0 || cardEnd < cardStart) throw Error('Chat image thumbnail layout changed');
    thumbnail = thumbnail.slice(0, cardStart) + '    jsxRuntimeExports.jsx(ChatImageCard, { src, name: name2, isSingle, onPreview: () => onPreview(src, path2), onContextMenu: handleContextMenu, feedback: copyFeedback, english: instance.language?.startsWith("en") }),\n' + thumbnail.slice(cardEnd);
    source = source.slice(0, thumbStart) + thumbnail + source.slice(thumbEnd);
  }
  const body = '              ref: bubbleBodyRef,\n';
  const sizing = '              style: imagePaths.length > 0 || /!\\[/.test(plainTextContent) ? { width: "100%", minWidth: 0 } : void 0,\n';
  if (!source.includes(sizing)) source = source.replace(body, body + sizing);

  // 工具展开区里的图片：读图/截图类工具的返回本身就是一张图，
  // 只在结果里显示一段路径文本没有意义。
  // 关键点：放在「工具组」展开层，而不是单个工具卡片内部——
  // 卡片内部要再点一次才会展开，图片等于藏了两层，用户看不到，观感也生硬。
  // 组这一层展开后，图片就直接出现在行下面，和正文里的图片长得一样。
  if (!source.includes('const groupImages = reactExports.useMemo(')) {
    const memoAnchor = '  const summaryLabel2 = reactExports.useMemo(() => {\n';
    if (!source.includes(memoAnchor)) throw Error('Tool group summary anchor changed');
    // 结果文本有两个来源：tool_result 消息放在 content，规范化后的 operation 用 toolResult。
    // 只读其一都会漏（预览桩走 content，真实会话两条都可能出现），所以两个都取。
    source = source.replace(memoAnchor, '  const groupImages = reactExports.useMemo(() => {\n'
      + '    const seen3 = new Set();\n'
      + '    const out2 = [];\n'
      + '    for (const op2 of operations) {\n'
      + '      const values2 = [\n'
      + '        op2.result?.toolResult, op2.result?.content,\n'
      + '        op2.liveResult?.toolResult, op2.liveResult?.content,\n'
      + '        op2.toolUse?.toolResult, op2.toolUse?.content\n'
      + '      ];\n'
      + '      for (const value2 of values2) {\n'
      + '        if (typeof value2 !== "string" || !value2) continue;\n'
      + '        for (const item2 of extractImagePathsFromText(value2, 4, seen3)) out2.push(item2);\n'
      + '      }\n'
      + '      if (out2.length >= 6) break;\n'
      + '    }\n'
      + '    return out2.slice(0, 6);\n'
      + '  }, [operations]);\n' + memoAnchor);
  }
  // 注意：自动运行时 jsx(type, props, key) 的第三个参数是 key，不是 children。
  // 写成 jsx("div", {...}, child) 会静默丢掉子节点、渲染出一个空 div，
  // 所以子组件必须放进 props.children。
  const imagesAnchor = '    expanded && operations.length > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "border-t border-border-faint/50", children: operations.map((operation) => /* @__PURE__ */ jsxRuntimeExports.jsx(ToolUseCard$1, { operation, compact: true, backgroundReveal }, operation.id)) })';
  if (!source.includes('jsxRuntimeExports.jsx(ChatToolResultImages, { paths: groupImages })')) {
    if (!source.includes(imagesAnchor)) throw Error('Tool group expanded rows anchor changed');
    source = source.replace(imagesAnchor, imagesAnchor + ',\n    expanded && groupImages.length > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "wb-tool-group-images", children: /* @__PURE__ */ jsxRuntimeExports.jsx(ChatToolResultImages, { paths: groupImages }) })');
  }
  return source;
}

export function patchChatImagesHtml(source) {
  if (!source.includes('./assets/dev-chat-images.css')) source = source.replace('</head>', '  <link rel="stylesheet" href="./assets/dev-chat-images.css">\n  </head>');
  return source;
}

export function patchChatImagesFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  for (const [file, patch] of [['main/index.js', patchChatImagesMain], ['preload/index.js', patchChatImagesPreload], ['renderer/assets/index-0LVJEr5c.js', patchChatImagesRenderer], ['renderer/index.html', patchChatImagesHtml]]) {
    const target = path.join(root, 'src', file); fs.writeFileSync(target, patch(fs.readFileSync(target, 'utf8')));
  }
}
