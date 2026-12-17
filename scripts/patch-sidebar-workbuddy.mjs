import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// WorkBuddy 风格侧栏：只改外观相关的三处，功能逻辑不动。样式在 dev-sidebar-space-list.css。
function replaceOnce(source, before, after, label) {
  if (source.includes(after)) return source;
  const count = source.split(before).length - 1;
  if (count !== 1) throw Error(`Sidebar anchor "${label}" matched ${count} times`);
  return source.replace(before, after);
}

export function patchSidebarWorkbuddyRenderer(source) {
  // 1. 会话行带上状态，样式据此只给运行中/待处理会话显示圆点
  source = replaceOnce(source,
    '"data-session-id": session2.id,\n      className: "shine-space-session-row",',
    '"data-session-id": session2.id,\n      "data-status": session2.status,\n      className: "shine-space-session-row",',
    'session row status');
  // 2. 选中态：浅蓝底，去掉浮起阴影和描边
  source = replaceOnce(source,
    '    backgroundColor: "color-mix(in srgb, var(--color-accent-blue) 8%, var(--color-bg-primary) 92%)",\n    borderColor: "color-mix(in srgb, var(--color-accent-blue) 38%, var(--color-border) 62%)",\n    boxShadow: "0 8px 22px rgba(0, 0, 0, 0.12), inset 0 0 0 1px color-mix(in srgb, var(--color-accent-blue) 14%, transparent)"',
    '    backgroundColor: "var(--wbs-selected, color-mix(in srgb, var(--color-accent-blue) 10%, var(--color-bg-primary) 90%))",\n    borderColor: "transparent",\n    boxShadow: "none"',
    'selected style');
  // 3. 「当前会话修改记录」默认折叠：换新键名，老用户也会先看到折叠状态
  source = replaceOnce(source,
    'const SELECTED_SESSION_CHANGES_COLLAPSED_STORAGE_KEY = "claudeops-sidebar-selected-session-changes-collapsed";',
    'const SELECTED_SESSION_CHANGES_COLLAPSED_STORAGE_KEY = "claudeops-sidebar-selected-session-changes-collapsed-v2";',
    'changes key');
  source = replaceOnce(source,
    'return localStorage.getItem(SELECTED_SESSION_CHANGES_COLLAPSED_STORAGE_KEY) === "true";',
    'return localStorage.getItem(SELECTED_SESSION_CHANGES_COLLAPSED_STORAGE_KEY) !== "false";',
    'changes default');
  // 4. 空间标题只显示最后一级文件夹名（完整路径仍在悬停提示里）
  if (!source.includes('children: group2.displayTitle ??')) source = replaceOnce(source,
    'title: group2.subtitle,\n                          children: group2.title\n',
    'title: group2.subtitle,\n                          children: group2.type === "directory" ? (String(group2.title).split(/[\\\\/]/).filter(Boolean).pop() || group2.title) : group2.title\n',
    'space title');
  source = replaceOnce(source, 'children: group2.type === "directory" ? (String(group2.title)', 'children: group2.displayTitle ?? (group2.type === "directory" ? (String(group2.title)', 'space display label');
  source = replaceOnce(source, 'pop() || group2.title) : group2.title\n', 'pop() || group2.title) : group2.title)\n', 'space display fallback');
  source = replaceOnce(source, 'const DirGroupCard =', 'import { labelDirectoryGroups } from "./dev-space-labels.mjs";\nconst DirGroupCard =', 'space label helper');
  source = replaceOnce(source, '() => groupSessionsByProject(statusFilteredSessions, workspaces),', '() => labelDirectoryGroups(groupSessionsByProject(statusFilteredSessions, workspaces)),', 'space group labels');
  // 5. 会话时间：今天显示 时:分，其他显示 M月D日
  source = replaceOnce(source,
    'function formatSessionTime(ts2) {',
    'function formatSidebarTime(ts2) {\n  try {\n    const d2 = new Date(ts2);\n    if (Number.isNaN(d2.getTime())) return "";\n    const now2 = /* @__PURE__ */ new Date();\n    if (d2.toDateString() === now2.toDateString()) return d2.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit", hour12: false });\n    return getLocale().startsWith("zh") ? `${d2.getMonth() + 1}月${d2.getDate()}日` : d2.toLocaleDateString(getLocale(), { month: "short", day: "numeric" });\n  } catch {\n    return "";\n  }\n}\nfunction formatSessionTime(ts2) {',
    'sidebar time');
  source = replaceOnce(source,
    'const timeEl = session2.startedAt ? /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ml-auto flex-shrink-0 text-tiny text-text-disabled", children: formatSessionTime(session2.startedAt) }) : null;',
    'const timeEl = session2.startedAt ? /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ml-auto flex-shrink-0 text-tiny text-text-disabled", "data-session-time": true, title: formatSessionTime(session2.startedAt), children: formatSidebarTime(session2.startedAt) }) : null;',
    'time element');
  // 6. 运行中会话在侧边栏显示旋转圆弧加载指示器，替代静止小圆点（卡死/阻塞仍保留告警圆点）
  source = replaceOnce(source,
`            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "span",
              {
                className: \`h-1.5 w-1.5 flex-shrink-0 rounded-full \${isBlocked ? "bg-accent-yellow animate-pulse" : ""}\`,
                style: isBlocked ? void 0 : { backgroundColor: isStuck ? "#f97316" : statusColor2 }
              }
            ),`,
`            isRunningSession && !isBlocked && !isStuck ? /* @__PURE__ */ jsxRuntimeExports.jsx(
              LoaderCircle,
              {
                "data-shine-session-spinner": "true",
                className: "shine-session-spinner h-3.5 w-3.5 flex-shrink-0 animate-spin",
                "aria-hidden": true
              }
            ) : /* @__PURE__ */ jsxRuntimeExports.jsx(
              "span",
              {
                className: \`h-1.5 w-1.5 flex-shrink-0 rounded-full \${isBlocked ? "bg-accent-yellow animate-pulse" : ""}\`,
                style: isBlocked ? void 0 : { backgroundColor: isStuck ? "#f97316" : statusColor2 }
              }
            ),`,
    'compact session running spinner');
  source = replaceOnce(source,
`                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "span",
                      {
                        className: \`h-1.5 w-1.5 rounded-full \${isBlocked ? "bg-accent-yellow animate-pulse" : ""}\`,
                        style: isBlocked ? void 0 : { backgroundColor: isStuck ? "#f97316" : statusColor2 }
                      }
                    ),`,
`                    isRunningSession && !isBlocked && !isStuck ? /* @__PURE__ */ jsxRuntimeExports.jsx(
                      LoaderCircle,
                      {
                        "data-shine-session-spinner": "true",
                        className: "shine-session-spinner h-3 w-3 flex-shrink-0 animate-spin",
                        "aria-hidden": true
                      }
                    ) : /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "span",
                      {
                        className: \`h-1.5 w-1.5 rounded-full \${isBlocked ? "bg-accent-yellow animate-pulse" : ""}\`,
                        style: isBlocked ? void 0 : { backgroundColor: isStuck ? "#f97316" : statusColor2 }
                      }
                    ),`,
    'comfortable session running spinner');
  return patchChatWorkbuddyHooks(source);
}

// 对话区：只给现有组件加稳定类名，样式在 dev-chat-workbuddy.css（取值来自 WorkBuddy 本地前端资源）
function patchChatWorkbuddyHooks(source) {
  source = replaceOnce(source,
    'className: `w-full text-left flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-mono transition-colors ${getHeaderClass(',
    'className: `wb-tool-row w-full text-left flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-mono transition-colors ${getHeaderClass(',
    'tool row');
  if (!source.includes('"data-shine-tool-flow": true')) source = replaceOnce(source,
    'className: `my-1 ${expanded ? "rounded-md border border-border-faint/60 bg-bg-tertiary/15 overflow-hidden" : ""}`',
    'className: `wb-tool-group my-1 ${expanded ? "rounded-md border border-border-faint/60 bg-bg-tertiary/15 overflow-hidden" : ""}`, "data-expanded": expanded ? "true" : "false"',
    'tool group');
  source = replaceOnce(source,
    'jsxs("div", { className: "my-2 mx-2", "data-product-path-key"',
    'jsxs("div", { className: "wb-file-card my-2 mx-2", "data-product-path-key"',
    'file card');
  source = replaceOnce(source,
    'className: "my-1.5 mx-2 rounded-lg border border-border/50 bg-bg-secondary/60 px-3 py-1.5 text-xs"',
    'className: "wb-turn-summary my-1.5 mx-2 rounded-lg border border-border/50 bg-bg-secondary/60 px-3 py-1.5 text-xs"',
    'turn summary');
  source = replaceOnce(source,
    'isUser ? "max-w-[80%] px-1 py-1 text-sm"',
    'isUser ? "wb-user-bubble max-w-[80%] px-1 py-1 text-sm"',
    'user bubble');
  return source;
}

export function patchSidebarWorkbuddyHtml(source) {
  const link = '<link rel="stylesheet" href="./assets/dev-chat-workbuddy.css">';
  const reading = '<link rel="stylesheet" href="./assets/dev-chat-reading.css">';
  if (!source.includes(link)) {
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    if (!source.includes('</head>')) throw Error('index.html head missing');
    source = source.replace('</head>', '  ' + link + eol + '  </head>');
  }
  // 阅读排版在仿 WorkBuddy 外观之后加载，用于覆盖列宽与正文字号
  if (!source.includes(reading)) {
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    source = source.replace('</head>', '  ' + reading + eol + '  </head>');
  }
  return source;
}

export function patchSidebarWorkbuddyFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const target = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  fs.writeFileSync(target, patchSidebarWorkbuddyRenderer(fs.readFileSync(target, 'utf8')));
  const html = path.join(root, 'src/renderer/index.html');
  fs.writeFileSync(html, patchSidebarWorkbuddyHtml(fs.readFileSync(html, 'utf8')));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchSidebarWorkbuddyFiles();
