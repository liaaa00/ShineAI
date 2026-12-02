import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function once(s, before, after) {
  if (s.includes(after)) return s;
  if (s.split(before).length !== 2) throw Error('Butler overview anchor changed: ' + before.slice(0, 100));
  return s.replace(before, after);
}
// Rendered pet entry: the artwork is the control, with no frame or plate behind
// it. A pending count becomes a small badge rather than a task strip.
const FLOAT_AVATAR = `function FloatAvatar({ persona, mood }) {
  const visual = getPetMoodVisual(mood);
  const reduced = usePrefersReducedMotion();
  const speciesKey = resolveSpeciesFromAvatarType(persona.avatarType, persona.petSpecies);
  const moodMotion = adaptWholeMotionToRenderBox(
    resolvePetShellMotion(mood, reduced, speciesKey, PET_STAGES[0]),
    FLOAT_ENTRY_SIZE.width
  );
  return /* @__PURE__ */ jsxRuntimeExports.jsxs(
    motion.div,
    {
      className: "butler-pet-avatar",
      animate: moodMotion.animate,
      transition: moodMotion.transition,
      children: [
        /* @__PURE__ */ jsxRuntimeExports.jsx(
          LayeredPetRenderer,
          {
            mood,
            avatarType: persona.avatarType,
            species: persona.petSpecies,
            stage: PET_STAGES[0],
            size: FLOAT_ENTRY_SIZE.width,
            alt: persona.name,
            applyMoodMotion: false
          }
        ),
        /* @__PURE__ */ jsxRuntimeExports.jsx(PetEffects, { effects: visual.effects, size: FLOAT_ENTRY_SIZE.width })
      ]
    }
  );
}
`;
export function patchButlerRenderer(s) {
  // The import is extended elsewhere (the placeholder-name helper is needed by the
  // same module), so presence of the *module* is what matters, not the exact list.
  const imported = 'import { describeButlerSession, describeButlerTeam } from "./dev-butler-overview.mjs";\n';
  if (!s.includes('from "./dev-butler-overview.mjs"')) s = imported + s;
  // isPlaceholderSessionName lives in the same module and must be reachable from
  // normalizeSessionItem; extend the existing import instead of adding a second one.
  if (!s.includes('isPlaceholderSessionName')) s = s.replace(
    'import { describeButlerSession, describeButlerTeam } from "./dev-butler-overview.mjs";',
    'import { describeButlerSession, describeButlerTeam, isPlaceholderSessionName } from "./dev-butler-overview.mjs";'
  );
  // Auto-namer has not renamed the session yet, so the stored name is a timestamp
  // like "新会话 13:48:10". Showing it verbatim turns the task list into a log.
  // Fall back to the status/effort detail and finally to a neutral label.
  // The conditional must stay parenthesised: without it the `||` chain is
  // swallowed by `?:` and every row renders the fallback.
  const storedTitle = '  const title2 = session2.sessionName || session2.name || id2;\n';
  const filteredTitle = `  const storedTitle = session2.sessionName || session2.name || "";
  const title2 = isPlaceholderSessionName(storedTitle) ? "" : storedTitle;
`;
  if (!s.includes('isPlaceholderSessionName(storedTitle)')) {
    if (s.split(storedTitle).length !== 2) throw Error('Butler session title anchor changed');
    s = s.replace(storedTitle, filteredTitle);
    // `    title: title2,` 在整包里出现 21 次，只能限定在 normalizeSessionItem 段内替换。
    const from = s.indexOf('function normalizeSessionItem('), to = s.indexOf('function normalizeTeamItem(', from);
    if (from < 0 || to <= from) throw Error('Butler normalization section changed');
    const section = s.slice(from, to).replace(
      '    title: title2,\n',
      '    title: title2 || detail2 || (instance.language.startsWith("zh") ? "未命名会话" : "Untitled session"),\n'
    );
    s = s.slice(0, from) + section + s.slice(to);
  }
  s = once(s, '      waiting: 0,\n      completed: 0,', '      waiting: 0,\n      idle: 0,\n      completed: 0,');
  s = once(s, 'className: "grid grid-cols-4 gap-1.5"', 'className: "grid grid-cols-5 gap-1.5"');
  s = once(s, 'label: instance.t("butlerButlerAssistant:sessionOverview.stat.waiting"), icon: Clock', 'label: instance.language.startsWith("zh") ? "待处理" : "Needs attention", icon: Clock');
  s = once(s, '  { key: "completed", label: instance.t("butlerButlerAssistant:sessionOverview.stat.completed"),', '  { key: "idle", label: instance.language.startsWith("zh") ? "空闲/暂停" : "Idle / paused", icon: MessageSquare, colorClass: "text-text-muted" },\n  { key: "completed", label: instance.t("butlerButlerAssistant:sessionOverview.stat.completed"),');
  // Keep the layout and original evidence/detail preview. Replace only derived state.
  const a = s.indexOf('function normalizeSessionItem('), b = s.indexOf('function getWaitingLabel(', a);
  if (a < 0 || b < a) throw Error('Missing Butler normalization boundary');
  let section = s.slice(a, b);
  if (!section.includes('const overview = describeButlerSession(')) {
    const waitStart = section.indexOf('  const isWaiting = Boolean('), waitEnd = section.indexOf('  const startedAt', waitStart);
    if (waitStart < 0 || waitEnd < 0) throw Error('Missing Butler attention boundary');
    section = section.slice(0, waitStart) + '  const overview = describeButlerSession(session2, interventionCount, instance.language);\n  const isWaiting = overview.isWaiting;\n' + section.slice(waitEnd);
    section = section.replace('  const statusKind = classifySessionStatus(status2, isWaiting);\n  const progress2 = inferProgress(status2, statusKind, runningTime);', '  const statusKind = overview.statusKind;');
    section = section.replace('    statusLabel: getSessionStatusLabel(status2, isWaiting),', '    statusLabel: overview.statusLabel,');
    section = section.replace('    progress: progress2,\n    progressLabel: `${progress2}%`,', '    progress: overview.progress,\n    progressLabel: overview.progressLabel,');
    section = section.replace('  const statusKind = classifyTeamStatus(team2.status);\n  const progress2 = inferTeamProgress(team2.status);', '  const overview = describeButlerTeam(team2, instance.language);\n  const statusKind = overview.statusKind;');
    section = section.replace('    statusLabel: getTeamStatusLabel(team2.status),', '    statusLabel: overview.statusLabel,');
    section = section.replace('    progress: progress2,\n    progressLabel: `${progress2}%`,', '    progress: overview.progress,\n    progressLabel: overview.progressLabel,');
    // Remove obsolete helpers so no future code can reuse guessed percentages.
    const obsolete = section.indexOf('function classifySessionStatus(');
    if (obsolete < 0) throw Error('Missing obsolete Butler helpers');
    section = section.slice(0, obsolete);
  }
  s = s.slice(0, a) + section + s.slice(b);
  s = once(s, 'const rank = { waiting: 0, running: 1, error: 2, completed: 3, all: 4 };', 'const rank = { waiting: 0, running: 1, error: 2, idle: 3, completed: 4, all: 5 };');
  // Both status dots and progress bars use these maps.
  s = s.replaceAll('    waiting: "bg-accent-yellow",\n    completed: "bg-accent-green",', '    waiting: "bg-accent-yellow",\n    idle: "bg-text-muted",\n    completed: "bg-accent-green",');
  const rowA = s.indexOf('function TaskOverviewRow('), rowB = s.indexOf('function normalizeSessionItem(', rowA);
  let row = s.slice(rowA, rowB);
  row = once(row, '      role: "button",', '      "data-testid": "butler-task-row",\n      "data-status-kind": item.statusKind,\n      "data-task-id": item.id,\n      role: "button",');
  row = once(row, '/* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "mt-2 flex items-center gap-2", children:', 'Number.isFinite(item.progress) && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-testid": "butler-real-progress", className: "mt-2 flex items-center gap-2", children:');
  row = row.replace('Math.max(5, Math.min(100, item.progress))', 'Math.max(0, Math.min(100, item.progress))');
  s = s.slice(0, rowA) + row + s.slice(rowB);
  const copyImport = 'import { getButlerOverviewCopy } from "./dev-butler-overview.mjs";\n';
  if (!s.includes(copyImport)) s = copyImport + s;
  s = once(s, '  compact = false\n}) {\n  const { t: t2 } = useTranslation("butlerButlerAssistant");', '  compact = false,\n  onOpenInterventions\n}) {\n  const { t: t2 } = useTranslation("butlerButlerAssistant");');
  s = once(s, '  if (items.length === 0) {\n    return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "rounded-xl border', '  const overviewCopy = getButlerOverviewCopy(counts2, unresolvedInterventions.length, instance.language);\n  if (items.length === 0 && unresolvedInterventions.length === 0) {\n    return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "rounded-xl border');
  s = once(s, 'jsxRuntimeExports.jsx(LoaderCircle, { size: 20, className: "mx-auto mb-2 animate-spin text-text-muted" })', 'jsxRuntimeExports.jsx(ClipboardList, { size: 20, className: "mx-auto mb-2 text-text-muted" })');
  s = once(s, 'return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: compact ? "flex h-full min-h-0 flex-col gap-2" : "space-y-2", children: [', 'return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: compact ? "flex h-full min-h-0 flex-col gap-2" : "space-y-2", children: [\n    /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-testid": "butler-overview-summary", children: [\n      jsxRuntimeExports.jsx("h3", { children: overviewCopy.title }),\n      jsxRuntimeExports.jsx("p", { children: overviewCopy.hint })\n    ] }),\n    unresolvedInterventions.length > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs(onOpenInterventions ? "button" : "div", { "data-testid": "butler-pending-action", ...(onOpenInterventions ? { type: "button", onClick: onOpenInterventions } : {}), children: [\n      jsxRuntimeExports.jsx("span", { children: overviewCopy.pending }),\n      onOpenInterventions && jsxRuntimeExports.jsx("span", { className: "text-accent-blue", children: overviewCopy.action })\n    ] }),');
  s = once(s, 'children: STAT_CARDS.map(({ key: key2, label: label2, icon: Icon2, colorClass }) => {', 'children: [...STAT_CARDS].sort((left, right) => (left.key === "waiting" ? 0 : 1) - (right.key === "waiting" ? 0 : 1)).map(({ key: key2, label: label2, icon: Icon2, colorClass }) => {');
  s = once(s, 'children: t2("sessionOverview.pendingIntervention", { count: unresolvedInterventions.length })', 'children: instance.language.startsWith("zh") ? `待处理 ${unresolvedInterventions.length}` : `${unresolvedInterventions.length} pending`');
  s = once(s, 'children: t2("sessionOverview.pendingCount", { count: item.interventionCount })', 'children: instance.language.startsWith("zh") ? `待处理 ${item.interventionCount}` : `${item.interventionCount} pending`');
  s = once(s, '          onClick: () => setActiveFilter(isActive2 ? "all" : key2),', '          "data-testid": "butler-stat-filter",\n          "aria-pressed": isActive2,\n          onClick: () => setActiveFilter(isActive2 ? "all" : key2),');
  s = once(s, 'jsxRuntimeExports.jsx("span", { className: "truncate text-xs font-medium text-text-primary", children: item.title })', 'jsxRuntimeExports.jsx("span", { "data-task-title": true, className: "truncate text-xs font-medium text-text-primary", children: item.title })');
  s = once(s, 'jsxRuntimeExports.jsx("span", { children: item.statusLabel })', 'jsxRuntimeExports.jsx("span", { "data-task-status": true, children: item.statusLabel })');
  s = once(s, 'function sortDashboardItems(left, right) {\n  if (left.interventionCount', 'function sortDashboardItems(left, right) {\n  if ((left.statusKind === "waiting") !== (right.statusKind === "waiting")) return left.statusKind === "waiting" ? -1 : 1;\n  if (left.interventionCount');
  // Compact pet popover opens directly into Xiaoguang chat without old daily-brief noise or deck clutter.
  const butlerStart = s.indexOf('function ButlerAssistantChatWindow(');
  const butlerEnd = butlerStart >= 0 ? s.indexOf('function ButlerAssistantPanel(', butlerStart) : -1;
  if (butlerStart < 0 || butlerEnd <= butlerStart) throw Error('Missing ButlerAssistantChatWindow boundary');
  {
    let chat = s.slice(butlerStart, butlerEnd);
    if (!chat.includes('const chatMessages = compact && !searchOpen')) {
      chat = once(
        chat,
        '  const compact = variant === "compact";\n  const shouldShowOperationDeck = messages2.length <= 1 && visibleActions.length === 0;',
        '  const compact = variant === "compact";\n  const chatMessages = compact && !searchOpen\n    ? messages2.filter(message => message.role !== "assistant" || message.metadata?.source !== "daily-brief")\n    : messages2;\n  const shouldShowOperationDeck = !compact && messages2.length <= 1 && visibleActions.length === 0;'
      );
      chat = once(chat, '          messages2.map((message2) => {', '          chatMessages.map((message2) => {');
      chat = once(chat, '    !searchOpen && !shouldShowOperationDeck && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "border-t border-[color:var(--v2-border-default)] bg-[var(--v2-bg-elevated)] px-2 pt-2"', '    !compact && !searchOpen && !shouldShowOperationDeck && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "border-t border-[color:var(--v2-border-default)] bg-[var(--v2-bg-elevated)] px-2 pt-2"');
      chat = once(chat, '              placeholder: compact ? t2("assistant.composerPlaceholderCompact") : t2("assistant.composerPlaceholder"),', '              autoFocus: compact,\n              placeholder: compact ? t2("assistant.composerPlaceholderCompact") : t2("assistant.composerPlaceholder"),');
      s = s.slice(0, butlerStart) + chat + s.slice(butlerEnd);
    }
  }
  return s;
}
export function patchButlerHtml(s) {
  const css = '<link rel="stylesheet" href="./assets/dev-butler-float.css">';
  if (!s.includes(css)) s = once(s, '</head>', css + '\n  </head>');
  const style = '<style id="dev-auxiliary-banner-policy">html.butler-float-transparent-window:not([data-butler-view="expanded"]) #dev-background{display:none!important}html.butler-float-transparent-window:not([data-butler-view="expanded"]) body,html.butler-float-transparent-window:not([data-butler-view="expanded"]) #root{background:transparent!important}</style>';
  s = s.replace(/<style id="dev-auxiliary-banner-policy">[^<]*<\/style>/, style);
  if (s.includes(style)) return s;
  if (!s.includes('</head>')) throw Error('Missing renderer head');
  return s.replace('</head>', style + '\n  </head>');
}
export function patchButlerFloat(s) {
  const imported = 'import { FLOAT_ENTRY_SIZE, bindFloatDismiss, bindFloatHitTest } from "./dev-butler-float.mjs";\n';
  if (!s.includes(imported)) s = imported + s;
  s = once(s, 'children: t("floatWindow.cockpitTitle", { name: persona.name })', 'children: `${persona.name && persona.name !== "Butler" ? persona.name : instance.language.startsWith("zh") ? "小光" : "Assistant"} · ${instance.language.startsWith("zh") ? "任务总览" : "Overview"}`');
  s = once(s, '    if (showPopover) {\n      window.shineAI?.butler?.resizeFloatWindow?', '    document.documentElement.dataset.butlerView = showPopover ? "expanded" : toastIntervention ? "toast" : "avatar";\n    if (showPopover) {\n      window.shineAI?.butler?.resizeFloatWindow?');
  // The entry is the pet artwork itself: no circular frame, no filled plate.
  const a = s.indexOf('function FloatAvatar('), b = s.indexOf('function FloatToast(', a);
  if (a >= 0 && b > a) {
    s = s.slice(0, a) + FLOAT_AVATAR + s.slice(b);
  } else if (!s.includes('className: "butler-pet-avatar"')) throw Error('Missing FloatAvatar boundary');
  s = once(s, 'resizeFloatWindow?.(FLOAT_WINDOW_COLLAPSED_SIZE, FLOAT_WINDOW_COLLAPSED_SIZE)', 'resizeFloatWindow?.(FLOAT_ENTRY_SIZE.width, FLOAT_ENTRY_SIZE.windowHeight)');
  if (!s.includes('"data-testid": "butler-task-entry"')) s = once(s, '        className: "h-20 w-20 cursor-grab rounded-full active:cursor-grabbing",', '        className: "butler-task-entry cursor-grab active:cursor-grabbing",\n        "data-testid": "butler-task-entry",\n        role: "button",\n        tabIndex: 0,\n        "aria-label": instance.language.startsWith("zh") ? "打开任务总览" : "Open task overview",\n        "aria-expanded": showPopover,\n        "aria-haspopup": "dialog",\n        onKeyDown: (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); togglePopover(); } },');
  s = once(s, 'onKeyDown: (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); togglePopover(); } },', 'onKeyDown: (event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); togglePopover(); } },');
  s = once(s, '        whileHover: { scale: 1.06 },\n        whileTap: { ...PET_INTERACTION.tap.animate, transition: PET_INTERACTION.tap.transition },', '        whileHover: { opacity: 0.95 },\n        whileTap: { opacity: 0.9 },');
  // Idempotency is keyed on the badge markup, which only this patch adds.
  if (!s.includes('"butler-pet-badge"')) s = once(s, 'children: /* @__PURE__ */ jsxRuntimeExports.jsx(FloatAvatar, { persona, mood, badge: unresolvedCount, taunt: petTaunt })', 'children: [/* @__PURE__ */ jsxRuntimeExports.jsx(FloatAvatar, { persona, mood }), unresolvedCount > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "butler-pet-badge", "aria-label": instance.language.startsWith("zh") ? `${unresolvedCount} 待处理` : `${unresolvedCount} pending`, children: unresolvedCount > 99 ? "99+" : unresolvedCount })]');
  s = once(s, '    triggerPetTaunt();\n    togglePopover();', '    togglePopover();');
  s = s.replace('        onPointerEnter: () => requestIgnoreMouse(false),\n        onPointerLeave: () => {\n          if (!hasInteractiveContent) requestIgnoreMouse(true);\n        },\n', '');
  s = once(s, '      {\n        onPointerEnter: () => requestIgnoreMouse(false),\n        onPointerLeave: () => requestIgnoreMouse(true),\n        children: /* @__PURE__ */ jsxRuntimeExports.jsx(\n          FloatToast,', '      {\n        "data-butler-toast": true,\n        children: /* @__PURE__ */ jsxRuntimeExports.jsx(\n          FloatToast,');
  const mousePolicy = '  const hasInteractiveContent = showPopover || showAvatarMenu || toastIntervention && !isAvatarDragging;\n  reactExports.useEffect(() => {\n    if (hasInteractiveContent) {\n      requestIgnoreMouse(false);\n    } else {\n      requestIgnoreMouse(true);\n    }\n  }, [hasInteractiveContent, requestIgnoreMouse]);';
  const hitTestPolicy = '  reactExports.useEffect(() => {\n    const hitTest = bindFloatHitTest({\n      window,\n      document,\n      requestIgnoreMouse,\n      isDragging: () => Boolean(dragStateRef.current)\n    });\n    window.__butlerFloatHitTest = hitTest;\n    return () => {\n      delete window.__butlerFloatHitTest;\n      hitTest.dispose();\n    };\n  }, [requestIgnoreMouse]);\n  reactExports.useEffect(() => {\n    window.__butlerFloatHitTest?.refresh();\n  }, [showPopover, showAvatarMenu, toastIntervention, isAvatarDragging]);';
  if (s.includes(mousePolicy)) s = once(s, mousePolicy, hitTestPolicy);
  else if (!s.includes('bindFloatHitTest({')) throw Error('Missing Butler mouse policy boundary');
  s = once(s, '        ref: popoverRef,\n        className:', '        ref: popoverRef,\n        "data-butler-panel": true,\n        role: "dialog",\n        "aria-label": instance.language.startsWith("zh") ? "任务总览" : "Task overview",\n        className:');
  s = once(s, '        className: "absolute bottom-[76px] left-3 right-3 top-3', '        className: "absolute bottom-[52px] left-3 right-3 top-3');
  s = once(s, '        className: "absolute bottom-[76px] right-3 z-50', '        "data-butler-menu": true,\n        className: "absolute bottom-[52px] right-3 z-50');
  s = once(s, '      className: "pointer-events-auto absolute bottom-[88px]', '      className: "pointer-events-auto absolute bottom-[54px]');
  s = once(s, '  const handleClose = reactExports.useCallback(() => {', '  reactExports.useEffect(() => {\n    if (!showPopover && !showAvatarMenu) return;\n    return bindFloatDismiss({ window, document, collapse: () => {\n      setShowAvatarMenu(false);\n      setShowPopover(false);\n    } });\n  }, [showPopover, showAvatarMenu]);\n  const handleClose = reactExports.useCallback(() => {');
  s = once(s, '              compact: true\n', '              compact: true,\n              onOpenInterventions: () => handleSelectTab("light")\n');
  s = once(s, '    if (current?.id) dismissIntervention(current.id);', '    // 仅隐藏通知气泡，不将未回复事件标为已处理。');
  s = once(s, '    dragStateRef.current = null;\n    dragCleanupRef.current?.();', '    dragStateRef.current = null;\n    window.dispatchEvent(new Event("butler-float-drag-change"));\n    dragCleanupRef.current?.();');
  s = once(s, '    dragStateRef.current = state;\n    try {', '    dragStateRef.current = state;\n    window.dispatchEvent(new Event("butler-float-drag-change"));\n    try {');
  const badge = '                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "rounded bg-accent-green/25 px-1.5 py-0.5 text-tiny text-accent-green", children: t("floatWindow.badge") })';
  if (s.includes(badge)) s = once(s, badge, '                  null');
  s = once(
    s,
    '      if (next) setActiveTab("overview");\n      return next;\n    });\n  }, []);',
    '      if (next) setActiveTab(assistantEnabled ? "chat" : "overview");\n      return next;\n    });\n  }, [assistantEnabled]);'
  );
  return s;
}
export function patchButlerFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  for (const [file, patch] of [['src/renderer/assets/index-0LVJEr5c.js', patchButlerRenderer], ['src/renderer/index.html', patchButlerHtml], ['src/renderer/assets/ButlerFloatWindow-zp2h9K2r.js', patchButlerFloat]]) {
    const target = path.join(root, file); fs.writeFileSync(target, patch(fs.readFileSync(target, 'utf8')));
  }
}
