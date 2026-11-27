import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const link = '<link rel="stylesheet" href="./assets/dev-desktop-shell.css">';

function mark(source, start, end, anchor, prop) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw Error(`Desktop shell section changed: ${start}`);
  const section = source.slice(from, to);
  if (section.includes(prop)) return source;
  if (section.split(anchor).length !== 2) throw Error(`Desktop shell anchor changed: ${prop}`);
  return source.slice(0, from) + section.replace(anchor, prop + anchor) + source.slice(to);
}

function patchActivityBarVisibility(source) {
  const start = source.indexOf('function resolveActivityBarSections({');
  const end = source.indexOf('function isOverflowHighlighted(', start);
  if (start < 0 || end < 0) throw Error('Activity bar section changed');
  const section = source.slice(start, end);
  const before = 'new Set(["settings", ...detached])';
  const after = 'new Set(["settings", "workflow", "design", ...detached])';
  if (section.includes(after)) return source;
  if (section.split(before).length !== 2) throw Error('Activity bar visibility anchor changed');
  return source.slice(0, start) + section.replace(before, after) + source.slice(end);
}

function patchHeroWelcomeV2(source) {
  const start = source.indexOf('function NoviceHeroScreen(');
  const end = source.indexOf('\nconst MODE_BADGES', start);
  if (start < 0 || end <= start) throw Error('NoviceHeroScreen section changed');
  let section = source.slice(start, end);
  if (section.includes('data-shine-starter-grid')) return source;

  // 1. Tag the hero stage so CSS can replace the legacy blue radial glow cleanly.
  const stageAnchor = 'className: embedded ? "w-full" : "flex h-full min-h-0 overflow-y-auto bg-[radial-gradient(circle_at_top,rgba(88,166,255,0.10),transparent_42%)]",';
  if (section.split(stageAnchor).length !== 2) throw Error('NoviceHeroScreen stage anchor changed');
  section = section.replace(stageAnchor, '"data-shine-hero-stage": embedded ? void 0 : "true", ' + stageAnchor);

  // 2. Replace the legacy purple-blue Sparkles + SHINEAI text & no-op badge header with the v2 sunrise emblem while keeping h1/subtitle intact.
  const headFrom = '          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-center gap-2 text-text-muted", children: [';
  const headTo = '          /* @__PURE__ */ jsxRuntimeExports.jsx("h1",';
  const hi = section.indexOf(headFrom);
  const hj = section.indexOf(headTo, hi);
  if (hi < 0 || hj <= hi) throw Error('NoviceHeroScreen brand header boundary changed');
  const v2Emblem = [
    '          /* @__PURE__ */ jsxRuntimeExports.jsx("img", { src: "./assets/shineai-mark.svg", width: 44, height: 44, alt: "ShineAI", className: "shine-hero-emblem mx-auto" }),',
    ''
  ].join('\n');
  section = section.slice(0, hi) + v2Emblem + section.slice(hj);

  // 3. Center the hero composer at 720px golden width and mount 3 real clickable starter cards below.
  const composerWrapAnchor = '        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: embedded ? "w-full" : "mt-5 w-full", ref: composerRef, children: /* @__PURE__ */ jsxRuntimeExports.jsx(';
  if (section.split(composerWrapAnchor).length !== 2) throw Error('NoviceHeroScreen composer wrapper anchor changed');
  section = section.replace(
    composerWrapAnchor,
    '        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: embedded ? "w-full" : "shine-hero-composer-wrap mt-6 w-full", ref: composerRef, children: /* @__PURE__ */ jsxRuntimeExports.jsx('
  );

  const starterCardsCode = [
    '        !embedded ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", {',
    '          "data-shine-starter-grid": "true",',
    '          className: "shine-starter-grid",',
    '          "aria-label": instance.language.startsWith("zh") ? "快捷起步示例" : "Quick start prompts",',
    '          children: (instance.language.startsWith("zh") ? [',
    '            { title: "代码与界面审查", desc: "定位当前改动里的逻辑漏洞与体验细节", fill: "帮我审查当前分支最近改动的 UI 和逻辑，按优先级列出最值得先修的问题。" },',
    '            { title: "排查性能与卡顿", desc: "分段计时、定位瓶颈并输出可验证改动", fill: "分析一下当前最耗时的操作环节，定位瓶颈并给出可验证的优化方案。" },',
    '            { title: "整理改动与提交", desc: "区分正式源码与临时文件，核对依赖完整性", fill: "把当前工作区的未提交改动按功能分组梳理清楚，准备分批提交。" }',
    '          ] : [',
    '            { title: "Review recent changes", desc: "Find logic bugs and UX polish issues by priority", fill: "Review the recent UI and logic changes in this branch and rank the top fixes." },',
    '            { title: "Profile performance", desc: "Measure bottlenecks and propose verified fixes", fill: "Profile the slowest interaction path and suggest concrete optimizations." },',
    '            { title: "Organize changes", desc: "Group uncommitted edits and verify build hygiene", fill: "Group current uncommitted changes by feature and check for missing files." }',
    '          ]).map((card, idx) => /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {',
    '            type: "button",',
    '            className: "shine-starter-card",',
    '            onClick: () => { setHeroDraftReplacement({ id: `starter-${Date.now()}-${idx}`, text: card.fill }); focusTaskInput(); },',
    '            children: [',
    '              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-starter-card-title", children: card.title }),',
    '              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-starter-card-desc", children: card.desc })',
    '            ]',
    '          }, card.title))',
    '        }) : null,',
    '        footer2,'
  ].join('\n');

  const footerAnchor = '        footer2,';
  if (section.split(footerAnchor).length !== 2) throw Error('NoviceHeroScreen footer anchor changed');
  section = section.replace(footerAnchor, starterCardsCode);

  return source.slice(0, start) + section + source.slice(end);
}

function patchProviderSwitchIcon(source) {
  const before = 'isProviderSwitching ? /* @__PURE__ */ jsxRuntimeExports.jsx(LoaderCircle, { size: 12, className: "animate-spin" }) : draft?.compactChips ? null : /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-xs", children: "🔄" }),';
  const after = 'isProviderSwitching ? /* @__PURE__ */ jsxRuntimeExports.jsx(LoaderCircle, { size: 12, className: "animate-spin" }) : draft?.compactChips ? null : /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-provider-chip-mark", "aria-hidden": "true", children: /* @__PURE__ */ jsxRuntimeExports.jsx(ArrowLeftRight, { size: 10.5, strokeWidth: 2.2 }) }),';
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw Error('Provider switch icon anchor changed');
  return source.replace(before, after);
}

function patchStatusBarWaitingCount(source) {
  const start = source.indexOf('function StatusBar() {');
  const end = source.indexOf('function stripAnsi$1(', start);
  if (start < 0 || end <= start) throw Error('StatusBar section changed');
  const section = source.slice(start, end);
  const before = 'const waitingSessions = sessions2.filter((s2) => s2.status === "idle" || s2.status === "waiting_input").length;';
  const after = 'const waitingSessions = sessions2.filter((s2) => s2.status === "waiting_input").length;';
  if (section.includes(after)) return source;
  if (section.split(before).length !== 2) throw Error('StatusBar waitingSessions anchor changed');
  return source.slice(0, start) + section.replace(before, after) + source.slice(end);
}

function patchLocalIdentityBadge(source) {
  const before = 'function UserMenu() {return jsxRuntimeExports.jsx("div", { title: "本地开发身份，无需官方账号", "data-local-identity": true, className: "px-2 py-2 text-xs text-accent-blue", children: "本地" });}';
  const after = 'function UserMenu() {return jsxRuntimeExports.jsxs("div", { title: "本地开发身份，无需官方账号", "data-local-identity": true, className: "shine-local-badge", children: [jsxRuntimeExports.jsx("span", { className: "shine-local-dot", "aria-hidden": true }), jsxRuntimeExports.jsx("span", { children: "本地" })] });}';
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw Error('Local identity UserMenu anchor changed');
  return source.replace(before, after);
}

function patchSkillMenuVectorIcon(source) {
  const before = '/* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-xs flex-shrink-0 w-[13px] h-[13px] flex items-center justify-center", children: "⚡" }),';
  const after = '/* @__PURE__ */ jsxRuntimeExports.jsx(Zap, { size: 13, className: "flex-shrink-0 text-text-secondary", strokeWidth: 1.8 }),';
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw Error('Skill menu icon anchor changed');
  return source.replace(before, after);
}

function patchPendingWaitingCopy(source) {
  const before = 'hint: "等你处理 {{count}} 个：{{detail}}。画布「待处理」框不数已隐藏的卡；底栏「等待」只数会话（含空闲的）",';
  const after = 'hint: "等你处理 {{count}} 个：{{detail}}。画布「待处理」框不数已隐藏的卡；底栏「等待」只数等待你回复的会话",';
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw Error('Pending waiting hint copy anchor changed');
  return source.replace(before, after);
}

export function patchDesktopShellRenderer(source) {
  source = patchActivityBarVisibility(source);
  source = patchHeroWelcomeV2(source);
  source = patchProviderSwitchIcon(source);
  source = patchStatusBarWaitingCount(source);
  source = patchLocalIdentityBadge(source);
  source = patchSkillMenuVectorIcon(source);
  source = patchPendingWaitingCopy(source);
  const hooks = [
    ['function AppLayout() {', 'jsxRuntimeExports.jsx(FileWatchHost, {}),', '"data-appearance-surface": "shell", className: "flex flex-col h-screen', '"data-shine-desktop": true, '],
    ['function TitleBar() {', 'const providerSettingsScreenshot', '"data-appearance-surface": "chrome",', '"data-shine-titlebar": true, '],
    ['function TitleBar() {', 'const providerSettingsScreenshot', 'title: "命令面板",', '"data-shine-command-entry": true, '],
    ['function WorkspaceButton({', 'function SortableWorkspaceItem(', 'title: locked2 ?', '"data-shine-workspace-active": active ? "true" : void 0, '],
    ['function StatusBar() {', 'function stripAnsi$1(', '"data-appearance-surface": "chrome", className: "flex h-8', '"data-shine-statusbar": true, '],

    ['function SessionFilters({', 'placeholder: t2("sessionFilters.searchPlaceholder"),', 'value: searchQuery,', '"data-shine-session-search": true, '],
    ['const TerminalHeader = ({ sessionId,', 'const TerminalPanel', 'className: "h-10 bg-bg-primary border-b border-transparent px-3 flex items-center justify-between",', '"data-shine-session-header": true, '],
    ['const TerminalHeader = ({ sessionId,', 'const TerminalPanel', 'className: "text-sm text-text-primary font-semibold truncate max-w-[160px] flex-shrink-0", children: sessionName', '"data-shine-session-title": true, title: sessionName, ']
  ];
  for (const [start, end, anchor, prop] of hooks) source = mark(source, start, end, anchor, prop);
  const sessionStart = source.indexOf('const SessionItem = React$1.memo(function SessionItem2(');
  const sessionEnd = source.indexOf('const ConversationAgentStatusBar =', sessionStart);
  if (sessionStart < 0 || sessionEnd < 0) throw Error('Session row section changed');
  const section = source.slice(sessionStart, sessionEnd);
  const selected = 'style: selectedStyle,';
  const marked = '"data-shine-session-current": showSelectedVisual ? "true" : void 0, ' + selected;
  if (section.split(marked).length === 3) return source;
  if (section.includes(marked) || section.split(selected).length !== 3) throw Error('Session row anchors changed');
  return source.slice(0, sessionStart) + section.replaceAll(selected, marked) + source.slice(sessionEnd);
}

export function patchDesktopShellHtml(source) {
  if (source.includes(link)) return source;
  if (source.split('</head>').length !== 2) throw Error('Desktop shell HTML head changed');
  return source.replace('</head>', `${link}${source.includes('\r\n') ? '\r\n' : '\n'}  </head>`);
}

export function patchDesktopShellFiles() {
  const root = new URL('../src/renderer/', import.meta.url);
  const files = [[new URL('assets/index-0LVJEr5c.js', root), patchDesktopShellRenderer], [new URL('index.html', root), patchDesktopShellHtml]];
  const updates = files.map(([file, patch]) => {
    const before = fs.readFileSync(file, 'utf8');
    return { file, before, after: patch(before) };
  });
  for (const { file, before, after } of updates) if (before !== after) fs.writeFileSync(file, after);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchDesktopShellFiles();
