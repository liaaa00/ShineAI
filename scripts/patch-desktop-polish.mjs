import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function once(source, before, after) {
  if (!before || source.indexOf(before) === -1 || source.indexOf(before) !== source.lastIndexOf(before)) throw Error(`Desktop polish anchor changed: ${before.slice(0, 110)}`);
  return source.replace(before, () => after);
}

function finishReminderPolish(source) {
  const workflowPrompt = '  { label: instance.t("butlerButlerAssistant:petPromptRail.buildWorkflow"), prompt: instance.t("butlerButlerAssistant:petPromptRail.buildWorkflowPrompt") }';
  const oldAvatar = '                showPet: true,';
  const operationDeck = source.indexOf('shouldShowOperationDeck &&');
  const operationDeckEnd = source.indexOf('messages2.map(', operationDeck);
  if (operationDeck < 0 || operationDeckEnd <= operationDeck) throw Error('Reminder operation deck not found');
  const deck = source.slice(operationDeck, operationDeckEnd);
  const nextDeck = deck.includes(oldAvatar) ? once(deck, oldAvatar, '                showPet: false,') : deck;
  source = source.slice(0, operationDeck) + nextDeck + source.slice(operationDeckEnd);
  if (!source.includes(workflowPrompt)) return source;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  return once(source, workflowPrompt + eol, '');
}

export function patchDesktopPolishRenderer(source) {
  if (source.includes('data-shine-reminder-trigger')) return finishReminderPolish(source);
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = (...parts) => parts.join(eol);
  source = once(source, 'brand: "ShineAI · 光谱AI",', 'brand: "ShineAI",');
  source = once(source, '/* @__PURE__ */ jsxRuntimeExports.jsx(FeedbackButton, {}),', '');
  source = once(source, 'if (toggleWorkbenchDockPanel("browser")) return;', 'if (useUIStore.getState().activeWorkspace === "workbench" && toggleWorkbenchDockPanel("browser")) return;');
  source = once(source, lines('    if (ui2.activeWorkspace === "project") {', '      ui2.openViewFromSidebar("browser");', '      return;'), lines('    if (ui2.activeWorkspace === "project") {', '      if (ui2.maximizedSurface && ui2.maximizedSurface.kind !== "browser") ui2.restoreMaximizedSurface();', '      ui2.openViewBesideMain("browser");', '      return;'));
  source = once(source, 'const showSessionModeChip = !showCollaborationSwitch && (draft ? chipSessionMode !== "normal" : !!currentSession);', 'const showSessionModeChip = draft ? Boolean(draft.onSessionModeChange) : Boolean(currentSession);');
  source = once(source, 'const chipMeta = SESSION_MODE_CHIP_META[chipSessionMode] ?? SESSION_MODE_CHIP_META.normal;', 'const chipMeta = chipSessionMode === "supervisor" ? SESSION_MODE_CHIP_META.normal : SESSION_MODE_CHIP_META[chipSessionMode] ?? SESSION_MODE_CHIP_META.normal;');
  source = once(source, 'const active = chipSessionMode === value;', 'const active = chipSessionMode === value || (chipSessionMode === "supervisor" && value === "normal");');
  source = once(source, lines('            ref: modeBtnRef,','            type: "button",'), lines('            ref: modeBtnRef,','            type: "button",','            "data-shine-session-mode-menu": true,'));
  source = once(source, lines('sessionModeHint })' + ',', '                 jsxRuntimeExports.jsx(CollaborationSettingsPanel, { providers: enabledProviders, zh: instance.language.startsWith("zh") })'), 'sessionModeHint })');
  const dispatchIntro = 'children: t2("dispatchPool.description") }),';
  source = once(source, dispatchIntro, dispatchIntro + eol + '    jsxRuntimeExports.jsx(CollaborationSettingsPanel, { providers: enabledProviders, zh: instance.language.startsWith("zh"), formPage: true }),');
  source = source.replaceAll('openInSecondary: "在副栏打开"', 'openInSecondary: "并排打开会话"');
  source = source.replaceAll('After clicking this pane, new/switched sessions land here; you can also right-click a session to open it in the secondary pane', 'Right-click a session and choose Open side by side to view two conversations.');
  source = source.replaceAll('点击此栏后新建/切换会落到副栏；也可右键会话选在副栏打开', '右键会话选「并排打开会话」，可同时查看两个会话。');
  source = source.replace(/openInSecondary: "Open in [sS]econdary [pP]ane"/g, 'openInSecondary: "Open side by side"');
  source = once(source, 'title: t2("split.closeSecondary"),', 'title: t2("split.closeSecondary"), "aria-label": t2("split.closeSecondary"),');
  source = once(source, 'title: t2("split.swapWithPrimary"),', 'title: t2("split.swapWithPrimary"), "aria-label": t2("split.swapWithPrimary"),');
  source = once(source, 'title: t2("split.swapPosition"),', 'title: t2("split.swapPosition"), "aria-label": t2("split.swapPosition"),');
  source = once(source, 'shortLabel: instance.t("shell:workbench.short"),' + eol + '    icon: House,', 'shortLabel: instance.t("shell:workbench.short"),' + eol + '    icon: LayoutDashboard,');
  source = once(source, 'shortLabel: wm("project.short"),' + eol + '    icon: FolderTree,', 'shortLabel: wm("project.short"),' + eol + '    icon: MessagesSquare,');
  const pet = source.indexOf('function ButlerFloat() {');
  const petEnd = source.indexOf('function PersonaConfigPanel(', pet);
  if (pet < 0 || petEnd <= pet) throw Error('Reminder view not found');
  let body = source.slice(pet, petEnd);
  const start = body.indexOf('  const { taunt: petTaunt, trigger: triggerPetTaunt }');
  const end = body.indexOf('  const assistantEnabled', start);
  const strip = (from, to) => {
    const a = body.indexOf(from), b = body.indexOf(to, a);
    if (a < 0 || b <= a) throw Error(`Reminder anchor changed: ${from}`);
    body = body.slice(0, a) + body.slice(b);
  };
  if (start < 0 || end <= start) throw Error('Reminder animation boundary changed');
  body = body.slice(0, start) + body.slice(end);
  body = once(body, lines('  const mood2 = useButlerStore((s2) => s2.mood);',''), '');
  body = once(body, lines('  const displayMood = goalPendingCount > 0 ? "alert" : mood2;',''), '');
  strip('  const { position: position2, dragHandlers }', '  const unresolvedCount');
  strip('  const handleAvatarMouseDown', '  const handleGotoSession');
  body = once(body, lines('       className: "fixed z-[9999]",','       style: { left: position2.x, top: position2.y },').replace(/^ /gm, ''), lines('      className: "shine-reminder-dock fixed z-[9999]",'));
  strip('        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "relative", children: /* @__PURE__ */ jsxRuntimeExports.jsxs(', '        /* @__PURE__ */ jsxRuntimeExports.jsx(AnimatePresence, { children: goalPendingCount');
  const button = lines('        jsxRuntimeExports.jsxs("button", {', '          type: "button", onClick: togglePopover, "data-shine-reminder-trigger": true,', '          "aria-expanded": showPopover, "aria-haspopup": "dialog",', '          "aria-label": instance.language.startsWith("zh") ? "小光提醒" : "Assistant notifications",', '          title: instance.language.startsWith("zh") ? "小光提醒" : "Assistant notifications",', '          className: "shine-reminder-trigger", children: [', '            jsxRuntimeExports.jsx(Bell, { size: 17, strokeWidth: 1.75, "aria-hidden": true }),', '            unresolvedCount + goalPendingCount > 0 && jsxRuntimeExports.jsx("span", { className: "shine-reminder-count", children: unresolvedCount + goalPendingCount > 99 ? "99+" : unresolvedCount + goalPendingCount })', '          ]', '        }),', '');
  const insertion = body.indexOf('        /* @__PURE__ */ jsxRuntimeExports.jsx(AnimatePresence, { children: goalPendingCount');
  body = body.slice(0, insertion) + button + body.slice(insertion);
  body = once(body, 'className: "absolute bottom-full right-0 mb-2 flex h-[600px] w-[440px] flex-col overflow-hidden', 'role: "dialog", "aria-label": instance.language.startsWith("zh") ? "小光提醒" : "Assistant notifications", className: "shine-reminder-panel absolute bottom-full right-0 mb-2 flex flex-col overflow-hidden');
  source = source.slice(0, pet) + body + source.slice(petEnd);
  source = once(source, 'className: "line-clamp-2 leading-snug", children: toast2.text', 'className: "shine-reminder-message whitespace-pre-wrap break-words leading-snug", children: toast2.text');
  source = once(source, 'className: "absolute bottom-full right-0 mb-14 w-64 px-3 py-2 rounded-lg', 'className: "shine-reminder-toast absolute bottom-full right-0 mb-2 px-3 py-2 rounded-lg');
  return finishReminderPolish(source.replace(/^[\t ]+\r?\n(?=      \/\* @__PURE__ \*\/ jsxRuntimeExports\.jsxs\(\r?\n        "span",\r?\n        \{\r?\n          title: t2\("statusBar.uptimeTitle"\))/m, ''));
}

export function patchDesktopPolishCanvas(source) {
  if (source.includes('/* shine-retired-canvas-workflow */')) return source;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  source = once(source, 'layout.groups.filter((g) => g.id !== CANVAS_GROUP_FAVORITES', 'layout.groups.filter((g) => g.id !== CANVAS_GROUP_WORKFLOWS && g.kind !== "workflows" && g.id !== CANVAS_GROUP_FAVORITES');
  source = once(source, 'collected.nodes.map((n) => ({ ...n }))', 'collected.nodes.filter(n => n.subKind !== "workflow" && n.subKind !== "workflowHistory").map((n) => ({ ...n }))');
  const from = source.indexOf('  const workflowsEmpty = !members.has(CANVAS_GROUP_WORKFLOWS);');
  const to = source.indexOf('  for (const [id, meta] of workMeta)', from);
  if (from < 0 || to <= from) throw Error('Workflow auto-group boundary changed');
  source = source.slice(0, from) + '  /* shine-retired-canvas-workflow */' + eol + source.slice(to);
  source = once(source, ' || id === CANVAS_GROUP_WORKFLOWS && workflowsEmpty', '');
  source = once(source, 'const DOCK_WHO_KINDS = ["session", "expert", "team", "workflow"];', 'const DOCK_WHO_KINDS = ["session", "expert", "team"];');
  const a = source.indexOf('  const activeExecutions = useWorkflowStore((s) => s.activeExecutions);', source.indexOf('function useCanvasModel('));
  const b = source.indexOf('  const proposals = useWorkbenchProposals(', a);
  if (a < 0 || b <= a) throw Error('Canvas workflow subscription boundary changed');
  source = source.slice(0, a) + source.slice(b);
  const c = source.indexOf('  const workflowInputs = reactExports.useMemo(() => executions.map');
  const d = source.indexOf('  const prefetched =', c);
  if (c < 0 || d <= c) throw Error('Canvas workflow input boundary changed');
  source = source.slice(0, c) + source.slice(d);
  source = once(source, '    workflows: workflowInputs,' + eol, '');
  return once(source, 'teamInputs, workflowInputs, proposals.items', 'teamInputs, proposals.items');
}

export function patchDesktopPolishFiles() {
  const renderer = new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url);
  const canvas = new URL('../src/renderer/assets/index-DKmSc9lP.js', import.meta.url);
  const nextRenderer = patchDesktopPolishRenderer(fs.readFileSync(renderer, 'utf8'));
  const nextCanvas = patchDesktopPolishCanvas(fs.readFileSync(canvas, 'utf8'));
  fs.writeFileSync(renderer, nextRenderer);
  fs.writeFileSync(canvas, nextCanvas);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) patchDesktopPolishFiles();
