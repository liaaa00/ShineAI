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

  // Strip the hero emblem inside the conversation welcome pane when already patched with shine-hero-emblem.
  const emblemLine = '          /* @__PURE__ */ jsxRuntimeExports.jsx("img", { src: "./assets/shineai-mark.svg", width: 44, height: 44, alt: "ShineAI", className: "shine-hero-emblem mx-auto" }),\n';
  if (section.includes(emblemLine)) {
    section = section.replace(emblemLine, '');
  }
  if (section.includes('data-shine-starter-grid')) {
    return source.slice(0, start) + section + source.slice(end);
  }

  // 1. Tag the hero stage so CSS can replace the legacy blue radial glow cleanly.
  const stageAnchor = 'className: embedded ? "w-full" : "flex h-full min-h-0 overflow-y-auto bg-[radial-gradient(circle_at_top,rgba(88,166,255,0.10),transparent_42%)]",';
  if (section.split(stageAnchor).length !== 2) throw Error('NoviceHeroScreen stage anchor changed');
  section = section.replace(stageAnchor, '"data-shine-hero-stage": embedded ? void 0 : "true", ' + stageAnchor);

  // 2. Remove the legacy purple-blue Sparkles + SHINEAI text & badge header inside the conversation welcome area.
  const headFrom = '          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-center gap-2 text-text-muted", children: [';
  const headTo = '          /* @__PURE__ */ jsxRuntimeExports.jsx("h1",';
  const hi = section.indexOf(headFrom);
  const hj = section.indexOf(headTo, hi);
  if (hi < 0 || hj <= hi) throw Error('NoviceHeroScreen brand header boundary changed');
  section = section.slice(0, hi) + section.slice(hj);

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

function replaceGuarded(source, before, after, label) {
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw Error(`Desktop shell anchor changed: ${label}`);
  return source.replace(before, () => after);
}

function patchSecondaryWorkspaceCanvases(source) {
  // Tag secondary workspaces so CSS can give them the same floating rounded white canvas as Session & Workbench
  // when wallpaper material is off, without changing data-appearance-surface contracts used by wallpaper mode.
  source = mark(
    source,
    'function SettingsSurface({ onClose, initialTab, variant = "modal" }) {',
    'function SettingsWorkspaceBody(',
    '"data-appearance-surface": "reading", className: isPage ? "flex h-full min-h-0 bg-bg-primary"',
    '"data-shine-settings-page": isPage ? "true" : void 0, '
  );
  source = mark(
    source,
    'function SettingsSurface({ onClose, initialTab, variant = "modal" }) {',
    'function SettingsWorkspaceBody(',
    'className: `flex-1 min-h-0 min-w-0 overflow-auto ${isFlexPage ? "flex flex-col" : ""}`',
    '"data-shine-floating-canvas": isPage ? "true" : void 0, '
  );
  const surfaceHooks = [
    ['function AnalyticsWorkspace() {', 'const __vite_glob_0_0$1', '"data-appearance-surface": "shell", className: "h-full min-h-0 min-w-0 overflow-hidden bg-bg-primary"', '"data-shine-floating-canvas": "true", '],
    ['function TeamsSurface({', 'const TRANSFER_CHUNK_TEAMS_NOOP', '"data-appearance-surface": "shell", className: "flex h-full min-h-0 flex-col bg-bg-primary"', '"data-shine-floating-canvas": "true", "data-shine-teams-surface": "true", '],
    ['function KnowledgeWorkspace() {', 'const TRANSFER_CHUNK =', '"data-appearance-surface": "shell", className: "relative flex h-full min-h-0 flex-col bg-bg-primary"', '"data-shine-floating-canvas": "true", '],
    ['function SchedulerWorkspace() {', 'const __vite_glob_0_4$1', '"data-appearance-surface": "shell", className: "flex h-full min-h-0 flex-col bg-bg-primary"', '"data-shine-floating-canvas": "true", '],
    ['function ExpertsLayout() {', 'const VIEW_TABS', '"data-appearance-surface": "shell", className: "flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-bg-primary"', '"data-shine-floating-canvas": "true", '],
    ['function GoalsPage({', 'function GoalRow(', '"data-appearance-surface": "shell", className: "flex h-full min-h-0 flex-col overflow-hidden bg-bg-primary"', '"data-shine-floating-canvas": "true", '],
    ['function ButlerPanel() {', 'function DrivenGoalsEntry()', 'className: "flex h-full min-h-0 flex-col overflow-hidden", children: [', '"data-shine-floating-canvas": "true", "data-shine-butler-panel": "true", '],
    ['function WorkspaceFrame({', 'function EmptyShell(', '"data-appearance-surface": "shell", className: "flex h-full min-h-0 flex-col bg-bg-primary"', '"data-shine-floating-canvas": "true", '],
    ['function RetiredFeatureNotice() {', 'function WorkflowSurface()', '"data-shine-retired-surface": true,', '"data-shine-floating-canvas": "true", ']
  ];
  for (const [start, endHint, anchor, prop] of surfaceHooks) {
    const from = source.indexOf(start);
    if (from < 0) throw Error(`Secondary workspace section missing: ${start}`);
    const hinted = source.indexOf(endHint, from + start.length);
    const to = hinted > from ? hinted : Math.min(source.length, from + 6000);
    const section = source.slice(from, to);
    if (section.includes(prop)) continue;
    if (section.split(anchor).length !== 2) throw Error(`Secondary workspace anchor changed: ${start}`);
    source = source.slice(0, from) + section.replace(anchor, prop + anchor) + source.slice(to);
  }
  return source;
}

function patchCommandPaletteAndNaming(source) {
  source = mark(
    source,
    'function GlobalCommandPalette() {',
    'function GlobalToast() {',
    'className: "bg-bg-secondary rounded-lg shadow-2xl w-full max-w-2xl border border-border max-h-[60vh] flex flex-col animate-slide-in",',
    '"data-shine-command-palette": "true", '
  );
  source = mark(
    source,
    'function QuickOpenDialog() {',
    'function getSessionById(',
    'className: "bg-bg-secondary rounded-lg shadow-2xl w-full max-w-xl border border-border max-h-[50vh] flex flex-col animate-slide-in",',
    '"data-shine-quick-open": "true", '
  );
  // Align Ctrl+K workspace command titles with ActivityBar / More menu labels so terminology never splits.
  source = replaceGuarded(
    source,
    '    analytics: {\n      title: "分析",\n      subtitle: "统计 / 时间线 / 仪表盘"\n    },\n    project: {\n      title: "项目",\n      subtitle: "会话 + 文件 + Git"\n    },',
    '    analytics: {\n      title: "数据看板",\n      subtitle: "统计 / 时间线 / 仪表盘"\n    },\n    project: {\n      title: "会话",\n      subtitle: "会话 + 文件 + Git"\n    },',
    'command palette analytics/project labels'
  );
  source = replaceGuarded(
    source,
    '    teams: {\n      title: "Teams",\n      subtitle: "团队协作"\n    },',
    '    teams: {\n      title: "AI 团队",\n      subtitle: "多智能体协作"\n    },',
    'command palette teams label'
  );
  source = replaceGuarded(
    source,
    '    scheduler: {\n      title: "调度",\n      subtitle: "定时目标"\n    },',
    '    scheduler: {\n      title: "定时任务",\n      subtitle: "定时执行与计划"\n    },',
    'command palette scheduler label'
  );
  return source;
}

function patchSplitTipWorkspaceGuard(source) {
  // Prevent SplitTip ("想和会话并排看？") from floating in the corner or over Settings when leaving the session workspace.
  const start = source.indexOf('function SplitTip() {');
  const end = source.indexOf('function isMacPlatform()', start);
  if (start < 0 || end <= start) throw Error('SplitTip section changed');
  let section = source.slice(start, end);
  const marker = 'const activeWorkspace = useUIStore((s2) => s2.activeWorkspace);';
  if (section.includes(marker)) return source;
  const hookAnchor = '  const kind2 = useUIStore((s2) => s2.splitTipKind);';
  if (section.split(hookAnchor).length !== 2) throw Error('SplitTip kind2 anchor changed');
  section = section.replace(hookAnchor, `${hookAnchor}\n  ${marker}`);
  const depBefore = '  }, [kind2]);\n  if (!kind2) return null;';
  const depAfter = '  }, [kind2, activeWorkspace]);\n  if (!kind2 || activeWorkspace !== "project" || !anchor) return null;';
  if (section.split(depBefore).length !== 2) throw Error('SplitTip visibility guard anchor changed');
  section = section.replace(depBefore, depAfter);
  return source.slice(0, start) + section + source.slice(end);
}

function patchButlerHeaderAndCopy(source) {
  // 1. Merge ButlerPanel's redundant 2-row top chrome (DrivenGoalsEntry + standalone start button bar) into one compact bar when assistant chat is active.
  const bpStart = source.indexOf('function ButlerPanel() {');
  const bpEnd = source.indexOf('function DrivenGoalsEntry()', bpStart);
  if (bpStart < 0 || bpEnd <= bpStart) throw Error('ButlerPanel section changed');
  let bp = source.slice(bpStart, bpEnd);
  if (!bp.includes('data-shine-butler-statusbar')) {
    const topNavBefore = '    goalsOn ? /* @__PURE__ */ jsxRuntimeExports.jsx(DrivenGoalsEntry, {}) : /* @__PURE__ */ jsxRuntimeExports.jsx(ButlerPanelTabs, {}),';
    const topNavAfter = '    goalsOn ? (!assistantEnabled ? /* @__PURE__ */ jsxRuntimeExports.jsx(DrivenGoalsEntry, {}) : null) : /* @__PURE__ */ jsxRuntimeExports.jsx(ButlerPanelTabs, {}),';
    if (bp.split(topNavBefore).length !== 2) throw Error('ButlerPanel DrivenGoalsEntry anchor changed');
    bp = bp.replace(topNavBefore, topNavAfter);

    const barFrom = '      assistantEnabled && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-1.5", children: /* @__PURE__ */ jsxRuntimeExports.jsxs(';
    const barTo = '      assistantEnabled && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "min-h-0 flex-1 overflow-hidden",';
    const bi = bp.indexOf(barFrom);
    const bj = bp.indexOf(barTo, bi);
    if (bi < 0 || bj <= bi) throw Error('ButlerPanel assistant status bar boundary changed');
    const mergedBar = [
      '      assistantEnabled && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-shine-butler-statusbar": "true", className: "flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 py-1.5", children: [',
      '        /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {',
      '          type: "button",',
      '          onClick: isRunning ? stop2 : start2,',
      '          className: `inline-flex shrink-0 items-center gap-1.5 text-xs px-2.5 h-6 rounded-md font-medium transition-colors ${isRunning ? "bg-accent-red/10 text-accent-red hover:bg-accent-red/15" : "bg-accent-green/10 text-accent-green hover:bg-accent-green/15"}`,',
      '          children: [',
      '            isRunning ? /* @__PURE__ */ jsxRuntimeExports.jsx(PowerOff, { size: 11.5 }) : /* @__PURE__ */ jsxRuntimeExports.jsx(Power, { size: 11.5 }),',
      '            isRunning ? t2("common:actions.stop") : t2("panel.start")',
      '          ]',
      '        }),',
      '        goalsOn && /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {',
      '          type: "button",',
      '          onClick: openDrivenGoals,',
      '          className: "inline-flex min-w-0 items-center gap-1 rounded-md px-2 h-6 text-xs text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary",',
      '          children: [',
      '            /* @__PURE__ */ jsxRuntimeExports.jsx(Target, { size: 12, className: "shrink-0", "aria-hidden": true }),',
      '            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "truncate", children: instance.t("goals:page.filterDriven") })',
      '          ]',
      '        })',
      '      ] }),',
      ''
    ].join('\n');
    bp = bp.slice(0, bi) + mergedBar + bp.slice(bj);
    source = source.slice(0, bpStart) + bp + source.slice(bpEnd);
  }

  // 2. Keep ButlerAssistantModelPicker compact enough that header titles and badges never truncate in 1440x900 split panes.
  source = replaceGuarded(
    source,
    'const selectClass = compact ? "max-w-[128px]" : "max-w-[180px]";',
    'const selectClass = compact ? "max-w-[112px]" : "max-w-[132px]";',
    'ButlerAssistantModelPicker width'
  );
  source = mark(
    source,
    'function ButlerAssistantChatWindow({ variant = "compact" }) {',
    'searchOpen && /* @__PURE__ */ jsxRuntimeExports.jsxs(',
    'className: "flex items-center justify-between gap-2 border-b border-[color:var(--v2-border-default)] bg-[var(--v2-bg-elevated)] px-3 py-2",',
    '"data-shine-butler-chat-header": "true", '
  );

  // 3. Professional product tone for Xiaoguang assistant (remove "主人" / mixed "普通 Session" phrasing).
  source = replaceGuarded(
    source,
    'welcome: "主人，我是小光全局助手。这里是独立聊天线程，不会写入普通 Session。你直接说目标即可；低风险动作我会自动执行，高风险操作才会请你确认。",',
    'welcome: "你好，我是小光全局助手。这里是独立对话线程，不会改动你的常规会话。直接描述要执行的操作即可；常规查询会自动完成，涉及修改配置或删除时会先请你确认。",',
    'Butler welcome copy'
  );
  source = replaceGuarded(
    source,
    '  standaloneChat: "小光独立聊天",\n  fullCapabilitiesTitle: "全能力：会话操作 + 软件操作面 + MCP/技能{{model}}",',
    '  standaloneChat: "小光助手",\n  fullCapabilitiesTitle: "就绪：会话操作 + 软件操作面 + MCP/技能{{model}}",',
    'Butler standalone header title'
  );
  source = replaceGuarded(
    source,
    '  orderMeDirectly: "你可以直接吩咐我",\n  orderMeDesc: "点下面的能力，或直接打字。小光会在软件里替你操作，改配置、删除这类会先问你。",',
    '  orderMeDirectly: "直接描述你要执行的操作",\n  orderMeDesc: "点选下方常用入口，或直接输入需求。常规查询会自动完成，修改配置或删除前会先向你确认。",',
    'Butler operation deck copy'
  );
  return source;
}

function patchSettingsAndSidebarCopy(source) {
  // Clarify auto-launch behavior in local/dev builds and remove retired cloud/mobile sync copy.
  source = replaceGuarded(
    source,
    'description: "系统登录后自动启动 ShineAI，远程控制随时可用",',
    'description: "系统登录后自动启动 ShineAI（仅正式安装版生效，开发工作区不会写入系统启动项）",',
    'Settings autoLaunch zh copy'
  );
  source = replaceGuarded(
    source,
    'description: "ShineAI starts automatically after system login; remote control is always available.",',
    'description: "Start ShineAI automatically after system login (active in installed builds; disabled in development workspace).",',
    'Settings autoLaunch en copy'
  );
  source = replaceGuarded(
    source,
    'description: "每轮回复结束后，AI 在输入框上方推荐几条接下来可以问它的话，点一下直接发送；自己发消息即自动收起（桌面端与手机端同步生效）。每轮会多一次后台模型调用，默认关闭",',
    'description: "每轮回复结束后，AI 在输入框上方推荐几条接下来可以问它的话，点一下直接发送；自己发消息即自动收起。每轮会多一次后台模型调用，默认关闭",',
    'Settings quickReply zh copy'
  );
  source = replaceGuarded(
    source,
    'description: "After each reply, AI suggests a few things you could ask next above the input box; click to send, and they hide once you send your own message (desktop and mobile). Costs one extra background model call per turn. Off by default",',
    'description: "After each reply, AI suggests a few things you could ask next above the input box; click to send, and they hide once you send your own message. Costs one extra background model call per turn. Off by default",',
    'Settings quickReply en copy'
  );
  // Fix reversed directional hint in empty session sidebar ("+ 新建会话" sits at the top of the sidebar, not below).
  source = replaceGuarded(
    source,
    '  empty: "暂无会话",\n  emptyHint: \'点击下方"新建会话"开始\',',
    '  empty: "暂无会话",\n  emptyHint: "点击上方「+ 新建会话」开始",',
    'Sidebar emptyHint zh copy'
  );
  source = replaceGuarded(
    source,
    '  empty: "No sessions yet",\n  emptyHint: \'Click "New Session" below to start\',',
    '  empty: "No sessions yet",\n  emptyHint: \'Click "+ New Session" above to start\',',
    'Sidebar emptyHint en copy'
  );
  return source;
}

function patchBrandIconsAndSplitPane(source) {
  const brandImport = 'import { createBrandIcons } from "./dev-brand-icons.mjs";\n';
  const splitImport = 'import { createSplitPaneUI, pickSecondaryCandidates, extractLatestAssistantSummary, formatSideChatHandoffText, toggleSplitPaneState, invokeContextSideChat } from "./dev-split-pane.mjs";\n';
  if (!source.startsWith(brandImport) && !source.includes(brandImport)) {
    source = brandImport + source;
  }
  const prevSplitImport = 'import { createSplitPaneUI, pickSecondaryCandidates, extractLatestAssistantSummary, formatSideChatHandoffText, toggleSplitPaneState } from "./dev-split-pane.mjs";\n';
  if (source.includes(prevSplitImport)) {
    source = source.replace(prevSplitImport, splitImport);
  } else if (!source.includes(splitImport)) {
    source = splitImport + source;
  }

  // Lazy singletons created after jsxRuntimeExports / reactExports exist in module scope.
  const factoryAnchor = 'var jsxRuntimeExports = jsxRuntime.exports;';
  const factoryInsert = [
    'var jsxRuntimeExports = jsxRuntime.exports;',
    'let __shineBrandIconsCache = null;',
    'function getShineBrandIcons() { return __shineBrandIconsCache || (__shineBrandIconsCache = createBrandIcons(jsxRuntimeExports)); }',
    'let __shineSplitPaneUICache = null;',
    'function getShineSplitPaneUI() { return __shineSplitPaneUICache || (__shineSplitPaneUICache = createSplitPaneUI({ React: reactExports, jsxRuntime: jsxRuntimeExports, icons: { ...getShineBrandIcons(), FlipHorizontal, ArrowLeftRight, CloseIcon: X$1 } })); }',
    'function ShineWorkbenchIcon(p) { return getShineBrandIcons().WorkbenchNavIcon(p); }',
    'function ShineSessionsIcon(p) { return getShineBrandIcons().SessionsNavIcon(p); }',
    'function ShineTerminalIcon(p) { return getShineBrandIcons().TerminalNavIcon(p); }',
    'function ShineMoreIcon(p) { return getShineBrandIcons().MoreNavIcon(p); }',
    'function ShineSettingsIcon(p) { return getShineBrandIcons().SettingsNavIcon(p); }',
    'function ShineXiaoguangIcon(p) { return getShineBrandIcons().XiaoguangEntryIcon(p); }',
    'function ShineDecisionHubIcon(p) { return getShineBrandIcons().DecisionHubEntryIcon(p); }',
    'function ShineSplitSideChatIcon(p) { return getShineBrandIcons().SplitSideChatIcon(p); }',
  ].join('\n');
  if (!source.includes('function getShineBrandIcons()')) {
    source = replaceGuarded(source, factoryAnchor, factoryInsert, 'brand & split UI singletons');
  }

  // 1. Replace primary Activity Bar & Settings icons with custom refined duotone brand icons.
  source = replaceGuarded(
    source,
    '    shortLabel: instance.t("shell:workbench.short"),\n    icon: LayoutDashboard,',
    '    shortLabel: instance.t("shell:workbench.short"),\n    icon: ShineWorkbenchIcon,',
    'ActivityBar workbench custom icon'
  );
  source = replaceGuarded(
    source,
    '    shortLabel: wm("project.short"),\n    icon: MessagesSquare,',
    '    shortLabel: wm("project.short"),\n    icon: ShineSessionsIcon,',
    'ActivityBar sessions custom icon'
  );
  source = replaceGuarded(
    source,
    '  shortLabel: wm("terminal.short"),\n  icon: SquareTerminal',
    '  shortLabel: wm("terminal.short"),\n  icon: ShineTerminalIcon',
    'ActivityBar terminal custom icon'
  );
  source = replaceGuarded(
    source,
    '    shortLabel: wm("settings.short"),\n    icon: Settings,',
    '    shortLabel: wm("settings.short"),\n    icon: ShineSettingsIcon,',
    'ActivityBar settings custom icon'
  );
  source = replaceGuarded(
    source,
    '          /* @__PURE__ */ jsxRuntimeExports.jsx(Icon2, { className: "h-[18px] w-[18px] shrink-0" }),',
    '          /* @__PURE__ */ jsxRuntimeExports.jsx(Icon2, { className: "h-[18px] w-[18px] shrink-0", active }),',
    'WorkspaceButton active icon prop'
  );
  source = replaceGuarded(
    source,
    '                /* @__PURE__ */ jsxRuntimeExports.jsx(Ellipsis, { className: "h-[18px] w-[18px]" }),',
    '                /* @__PURE__ */ jsxRuntimeExports.jsx(ShineMoreIcon, { className: "h-[18px] w-[18px]", active: moreOpen || overflowActive }),',
    'ActivityBar more custom icon'
  );

  // 2. Replace Title Bar global entries ("小光" & "待你拍板") with custom refined icons and visual hooks.
  source = replaceGuarded(
    source,
    '        className: `${btn2} ${butlerActive ? "bg-bg-hover text-text-primary" : "text-text-muted hover:bg-bg-hover hover:text-text-primary"}`,\n        children: [\n          /* @__PURE__ */ jsxRuntimeExports.jsx(Bot, { size: 13 }),',
    '        "data-shine-title-entry": "xiaoguang",\n        className: `${btn2} shine-title-entry ${butlerActive ? "is-active bg-bg-hover text-text-primary" : "text-text-muted hover:bg-bg-hover hover:text-text-primary"}`,\n        children: [\n          /* @__PURE__ */ jsxRuntimeExports.jsx(ShineXiaoguangIcon, { size: 14, active: butlerActive }),',
    'TitleBar Xiaoguang custom icon'
  );
  source = replaceGuarded(
    source,
    '        className: `${btn2} ${panelOpen ? "bg-bg-hover text-text-primary" : "text-text-muted hover:bg-bg-hover hover:text-text-primary"}`,\n        children: [\n          /* @__PURE__ */ jsxRuntimeExports.jsx(Stamp, { size: 13 }),',
    '        "data-shine-title-entry": "hub",\n        className: `${btn2} shine-title-entry ${panelOpen ? "is-active bg-bg-hover text-text-primary" : "text-text-muted hover:bg-bg-hover hover:text-text-primary"}`,\n        children: [\n          /* @__PURE__ */ jsxRuntimeExports.jsx(ShineDecisionHubIcon, { size: 14, active: panelOpen || total2 > 0 }),',
    'TitleBar DecisionHub custom icon'
  );

  // 3. Upgrade the tab-strip side-chat button: explicit split-pane toggle pill + active state, works even when no ConversationView is mounted.
  source = replaceGuarded(
    source,
    '              onClick: () => { const open = window.__shineNewSideChat; if (open) open(); },\n              className: "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary",\n              children: /* @__PURE__ */ jsxRuntimeExports.jsx(MessageSquare, { size: 13 })',
    '              "data-shine-split-active": useUIStore.getState().sessionDisplayMode === "split-2" ? "true" : void 0,\n              onClick: () => { const ui2 = useUIStore.getState(); const ss2 = useSessionStore.getState(); const open = window.__shineNewSideChat; toggleSplitPaneState({ uiState: ui2, sessionState: ss2, openSideChat: open }); },\n              className: `shine-split-toggle-btn ${useUIStore.getState().sessionDisplayMode === "split-2" ? "is-active" : ""}`,\n              children: /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [/* @__PURE__ */ jsxRuntimeExports.jsx(ShineSplitSideChatIcon, { size: 13.5, active: useUIStore.getState().sessionDisplayMode === "split-2" }), /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-split-toggle-label", children: instance.language?.startsWith("zh") ? "副栏" : "Split" })] })',
    'Tab strip split-pane toggle button'
  );

  // Also ensure PaneView subscribes to sessionDisplayMode so the split toggle pill reflects active state immediately.
  const paneHookBefore = '  const hasSessionsTab = items.some((item) => item.kind === "sessions");';
  const paneHookAfter = '  const __shineSplitActive = useUIStore((s2) => s2.sessionDisplayMode === "split-2");\n  const hasSessionsTab = items.some((item) => item.kind === "sessions");';
  if (!source.includes('const __shineSplitActive =')) {
    source = replaceGuarded(source, paneHookBefore, paneHookAfter, 'PaneView split subscription');
  }

  // 4. Upgrade SessionSplitView: clean divider (no harsh focus rings), interactive empty workspace with quick picker & context-aware side chat, plus "Send to primary" handoff toolbar.
  const splitStart = source.indexOf('const SessionSplitView = () => {');
  const splitEnd = source.indexOf('\nSessionSplitView.displayName = "SessionSplitView";', splitStart);
  if (splitStart < 0 || splitEnd <= splitStart) throw Error('SessionSplitView section changed');
  const splitSection = source.slice(splitStart, splitEnd);
  if (splitSection.includes('if (typeof window.__shineNewSideChat === "function")')) {
    const fixedSection = splitSection.replace(
      '    if (typeof window.__shineNewSideChat === "function") {\n      window.__shineNewSideChat();\n      return;\n    }',
      '    if (invokeContextSideChat()) return;'
    );
    source = source.slice(0, splitStart) + fixedSection + source.slice(splitEnd);
  } else if (!splitSection.includes('data-shine-split-view')) {
    const upgradedSplit = [
      'const SessionSplitView = () => {',
      '  const { t: t2 } = useTranslation("terminal");',
      '  const zh = instance.language?.startsWith("zh") !== false;',
      '  const sessionsAll = useSessionStore((s2) => s2.sessions);',
      '  const selectedSessionId = useSessionStore((s2) => s2.selectedSessionId);',
      '  const selectSession = useSessionStore((s2) => s2.selectSession);',
      '  const createSession = useSessionStore((s2) => s2.createSession);',
      '  const secondarySessionId = useUIStore((s2) => s2.secondarySessionId);',
      '  const setSecondarySessionId = useUIStore((s2) => s2.setSecondarySessionId);',
      '  const setSessionDisplayMode = useUIStore((s2) => s2.setSessionDisplayMode);',
      '  const splitSecondaryOnLeft = useUIStore((s2) => s2.splitSecondaryOnLeft);',
      '  const setSplitSecondaryOnLeft = useUIStore((s2) => s2.setSplitSecondaryOnLeft);',
      '  const focusedSplitPane = useUIStore((s2) => s2.focusedSplitPane);',
      '  const setFocusedSplitPane = useUIStore((s2) => s2.setFocusedSplitPane);',
      '  const requestComposerInsert = useUIStore((s2) => s2.requestComposerInsert);',
      '  const showToast = useUIStore((s2) => s2.showToast);',
      '  const primarySession = reactExports.useMemo(() => sessionsAll.find((x2) => x2.id === selectedSessionId) ?? null, [sessionsAll, selectedSessionId]);',
      '  const secondarySession = reactExports.useMemo(() => {',
      '    if (!secondarySessionId) return null;',
      '    const found = sessionsAll.find((x2) => x2.id === secondarySessionId);',
      '    if (!found) return null;',
      '    return { ...found, isPrototype: isPrototypeSession$1(found) };',
      '  }, [sessionsAll, secondarySessionId]);',
      '  const secondaryMessages = useSessionStore((s2) => secondarySessionId ? s2.conversations[secondarySessionId] : void 0);',
      '  const secondaryExists = secondarySession != null;',
      '  const secondaryStatus = secondarySession?.status;',
      '  const secondaryIsPrototype = secondarySession?.isPrototype === true;',
      '  reactExports.useEffect(() => {',
      '    if (!secondarySessionId) return;',
      '    if (!secondaryExists || secondaryStatus === "terminated" || secondaryIsPrototype) {',
      '      setSecondarySessionId(null);',
      '    }',
      '  }, [secondarySessionId, secondaryExists, secondaryStatus, secondaryIsPrototype, setSecondarySessionId]);',
      '  reactExports.useEffect(() => {',
      '    if (selectedSessionId && selectedSessionId !== secondarySessionId) return;',
      '    const list2 = getActiveDisplayableSessions(useSessionStore.getState().sessions);',
      '    if (!list2.length) return;',
      '    const pick = list2.find((s2) => s2.id !== secondarySessionId) ?? (!selectedSessionId ? list2[0] : null);',
      '    if (pick && pick.id !== selectedSessionId) {',
      '      selectSession(pick.id);',
      '    }',
      '  }, [selectedSessionId, secondarySessionId, selectSession]);',
      '  const candidates = reactExports.useMemo(() => pickSecondaryCandidates(sessionsAll, selectedSessionId, { secondarySessionId, isPrototype: isPrototypeSession$1, limit: 8 }), [sessionsAll, selectedSessionId, secondarySessionId]);',
      '  const latestSecondarySummary = reactExports.useMemo(() => extractLatestAssistantSummary(secondaryMessages), [secondaryMessages]);',
      '  const closeSecondary = () => {',
      '    setSecondarySessionId(null);',
      '    setSessionDisplayMode("single");',
      '  };',
      '  const swapWithPrimary = () => {',
      '    if (!secondarySessionId) return;',
      '    const prevPrimary = selectedSessionId;',
      '    selectSession(secondarySessionId);',
      '    setSecondarySessionId(prevPrimary && prevPrimary !== secondarySessionId ? prevPrimary : null);',
      '  };',
      '  const handleSelectSecondary = (id2) => {',
      '    if (!id2) return;',
      '    if (selectedSessionId === id2) {',
      '      setFocusedSplitPane("primary");',
      '      return;',
      '    }',
      '    setSecondarySessionId(id2);',
      '    setFocusedSplitPane("secondary");',
      '  };',
      '  const handleCreateContextSideChat = async () => {',
      '    if (invokeContextSideChat()) return;',
      '    await handleCreateBlankSideChat();',
      '  };',
      '  const handleCreateBlankSideChat = async () => {',
      '    const primaryId = useSessionStore.getState().selectedSessionId;',
      '    const src = primarySession;',
      '    const cfg = src?.config || {};',
      '    const now2 = new Date();',
      '    const stamp = String(now2.getHours()).padStart(2, "0") + ":" + String(now2.getMinutes()).padStart(2, "0");',
      '    try {',
      '      const created = await createSession({',
      '        name: (zh ? "对照对话 " : "Parallel chat ") + stamp,',
      '        workingDirectory: cfg.workingDirectory || "",',
      '        workspaceId: cfg.workspaceId,',
      '        providerId: src?.providerId || cfg.providerId,',
      '        builtinModelId: cfg.builtinModelId || void 0,',
      '        model: cfg.model || src?.model || void 0,',
      '        autoAccept: cfg.autoAccept,',
      '        permissionMode: cfg.permissionMode,',
      '        worktreeEnabled: false,',
      '        directoryAccessMode: cfg.directoryAccessMode,',
      '        additionalDirectories: cfg.additionalDirectories',
      '      });',
      '      if (!created) return;',
      '      const ssNow = useSessionStore.getState();',
      '      if (primaryId && ssNow.selectedSessionId !== primaryId) ssNow.selectSession(primaryId);',
      '      setSecondarySessionId(created);',
      '      setSessionDisplayMode("split-2");',
      '      setFocusedSplitPane("secondary");',
      '    } catch (err) {',
      '      console.error("[副栏] 新建空白对照会话失败:", err);',
      '      showToast?.(zh ? "新建副栏对话失败" : "Failed to create side chat", "error");',
      '    }',
      '  };',
      '  const handleSendToPrimary = () => {',
      '    if (!selectedSessionId || !latestSecondarySummary) return false;',
      '    const text2 = formatSideChatHandoffText({ sourceName: secondarySession?.name || secondarySession?.config?.name || "", summary: latestSecondarySummary, zh });',
      '    if (!text2) return false;',
      '    requestComposerInsert(selectedSessionId, text2);',
      '    setFocusedSplitPane("primary");',
      '    showToast?.(zh ? "已将副栏最新结论插入主栏输入框" : "Inserted side-chat conclusion into primary composer", "info");',
      '    return true;',
      '  };',
      '  const { SplitEmptyWorkspace, SecondaryHeaderToolbar } = getShineSplitPaneUI();',
      '  const secondaryBorderClass = splitSecondaryOnLeft ? "shine-split-secondary is-left" : "shine-split-secondary is-right";',
      '  const paneFocusClass = (pane2) => focusedSplitPane === pane2 ? "is-focused" : "is-unfocused";',
      '  const primaryPane = /* @__PURE__ */ jsxRuntimeExports.jsx(Ve$1.Pane, { minSize: 300, children: /* @__PURE__ */ jsxRuntimeExports.jsx(',
      '    "div",',
      '    {',
      '      "data-shine-split-pane": "primary",',
      '      className: `shine-split-pane h-full min-h-0 ${paneFocusClass("primary")}`,',
      '      onMouseDown: () => setFocusedSplitPane("primary"),',
      '      children: /* @__PURE__ */ jsxRuntimeExports.jsx(TerminalTabs, {})',
      '    }',
      '  ) }, "primary");',
      '  const secondaryHeaderExtra = /* @__PURE__ */ jsxRuntimeExports.jsx(SecondaryHeaderToolbar, {',
      '    zh,',
      '    secondarySession: secondarySession && !secondaryIsPrototype ? secondarySession : null,',
      '    primarySessionId: selectedSessionId,',
      '    candidates,',
      '    canSendToPrimary: Boolean(latestSecondarySummary),',
      '    onSendToPrimary: handleSendToPrimary,',
      '    onSelectSession: handleSelectSecondary,',
      '    onCreateContextSideChat: handleCreateContextSideChat,',
      '    canCreateContextSideChat: Boolean(primarySession),',
      '    onSwapPosition: () => setSplitSecondaryOnLeft(!splitSecondaryOnLeft),',
      '    onSwapWithPrimary: swapWithPrimary,',
      '    onCloseSecondary: closeSecondary,',
      '    labels: { swapPosition: t2("split.swapPosition"), swapWithPrimary: t2("split.swapWithPrimary"), closeSecondary: t2("split.closeSecondary") }',
      '  });',
      '  const secondaryPane2 = /* @__PURE__ */ jsxRuntimeExports.jsx(Ve$1.Pane, { minSize: 280, preferredSize: "44%", children: /* @__PURE__ */ jsxRuntimeExports.jsx(',
      '    "div",',
      '    {',
      '      "data-shine-split-pane": "secondary",',
      '      className: `shine-split-pane flex h-full min-h-0 flex-col ${secondaryBorderClass} ${paneFocusClass("secondary")}`,',
      '      onMouseDown: () => setFocusedSplitPane("secondary"),',
      '      children: secondarySessionId && secondarySession && !secondaryIsPrototype ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "min-h-0 flex-1", children: /* @__PURE__ */ jsxRuntimeExports.jsx(',
      '        TerminalPanel,',
      '        {',
      '          sessionId: secondarySessionId,',
      '          syncSelectionOnClick: false,',
      '          headerExtra: secondaryHeaderExtra',
      '        }',
      '      ) }) : /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [',
      '        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", className: "shine-split-empty-header flex h-11 flex-shrink-0 items-center justify-between px-4", children: [',
      '          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-split-header-label", children: t2("split.secondary") }),',
      '          secondaryHeaderExtra',
      '        ] }),',
      '        /* @__PURE__ */ jsxRuntimeExports.jsx(SplitEmptyWorkspace, {',
      '          zh,',
      '          primarySession,',
      '          candidates,',
      '          onSelectSession: handleSelectSecondary,',
      '          onCreateContextSideChat: handleCreateContextSideChat,',
      '          onCreateBlankSideChat: handleCreateBlankSideChat,',
      '          canCreateContextSideChat: Boolean(primarySession)',
      '        })',
      '      ] })',
      '    }',
      '  ) }, "secondary");',
      '  return /* @__PURE__ */ jsxRuntimeExports.jsx("div", { "data-shine-split-view": "true", className: "shine-split-view h-full min-h-0 w-full", children: /* @__PURE__ */ jsxRuntimeExports.jsxs(ResponsiveAllotment, { className: "h-full w-full", children: [',
      '    splitSecondaryOnLeft ? secondaryPane2 : primaryPane,',
      '    splitSecondaryOnLeft ? primaryPane : secondaryPane2',
      '  ] }) });',
      '};'
    ].join('\n');
    source = source.slice(0, splitStart) + upgradedSplit + source.slice(splitEnd);
  }
  return source;
}

export function patchDesktopShellRenderer(source) {
  source = patchActivityBarVisibility(source);
  source = patchHeroWelcomeV2(source);
  source = patchProviderSwitchIcon(source);
  source = patchStatusBarWaitingCount(source);
  source = patchLocalIdentityBadge(source);
  source = patchSkillMenuVectorIcon(source);
  source = patchPendingWaitingCopy(source);
  source = patchSecondaryWorkspaceCanvases(source);
  source = patchCommandPaletteAndNaming(source);
  source = patchSplitTipWorkspaceGuard(source);
  source = patchButlerHeaderAndCopy(source);
  source = patchSettingsAndSidebarCopy(source);
  source = patchBrandIconsAndSplitPane(source);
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
