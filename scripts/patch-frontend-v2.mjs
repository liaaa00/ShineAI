import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const f = from.replaceAll('\n', nl);
  const t = to.replaceAll('\n', nl);
  const first = source.indexOf(f);
  if (first === -1 || first !== source.lastIndexOf(f)) {
    throw new Error(`Frontend v2 anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(f, () => t), changed: true };
}

export function patchFrontendV2Renderer(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Import LiveCacheIndicator UI & upgrade ShadowCheckpointsControl to pass createPortal
    [
      'let __shineCheckpointsComp = null;\nfunction getShineCheckpointsControl() {\n  if (!__shineCheckpointsComp) __shineCheckpointsComp = createShadowCheckpointsUI({ reactExports, jsxRuntimeExports, useSessionStore }).ShadowCheckpointsControl;\n  return __shineCheckpointsComp;\n}',
      '/* shine-fe-v2-cache-import */import { createLiveCacheIndicatorUI } from "./dev-cache-indicator.mjs";\nlet __shineCheckpointsComp = null;\nfunction getShineCheckpointsControl() {\n  if (!__shineCheckpointsComp) __shineCheckpointsComp = createShadowCheckpointsUI({ reactExports, jsxRuntimeExports, useSessionStore, createPortal: reactDomExports.createPortal }).ShadowCheckpointsControl;\n  return __shineCheckpointsComp;\n}\nlet __shineLiveCacheComp = null;\nfunction getShineLiveCacheIndicator() {\n  if (!__shineLiveCacheComp) __shineLiveCacheComp = createLiveCacheIndicatorUI({ reactExports, jsxRuntimeExports, useSessionStore, createPortal: reactDomExports.createPortal }).LiveCacheIndicator;\n  return __shineLiveCacheComp;\n}',
      '/* shine-fe-v2-cache-import */',
      'Import LiveCacheIndicatorUI and pass createPortal to ShadowCheckpointsControl',
    ],
    // 2. Pass createPortal into ComposerSendModeButton
    [
      'const ComposerSendModeButton = /* shine-composer-send-mode-control */createSendModeControl(reactExports);',
      'const ComposerSendModeButton = /* shine-composer-send-mode-control *//* shine-fe-v2-send-portal */createSendModeControl(reactExports, reactDomExports.createPortal);',
      '/* shine-fe-v2-send-portal */',
      'Pass createPortal to ComposerSendModeButton',
    ],
    // 3a. Fix dark mode `.dark` class in applyTheme()
    [
      '  const scheme = THEMES[themeId]?.type === "light" ? "light" : "dark";\n  if (html2.style) html2.style.colorScheme = scheme;',
      '  const scheme = THEMES[themeId]?.type === "light" ? "light" : "dark";\n  /* shine-fe-v2-dark-class */html2.classList.toggle("dark", scheme === "dark");\n  if (html2.style) html2.style.colorScheme = scheme;',
      '/* shine-fe-v2-dark-class */',
      'Toggle html.dark in applyTheme',
    ],
    // 3b. Fix dark mode `.dark` class & preserve transparent window classes in applyThemeFromStorage()
    [
      'function applyThemeFromStorage() {\n  try {\n    const theme2 = localStorage.getItem("claudeops-theme") || "dark";\n    document.documentElement.className = `theme-${theme2}`;\n    document.documentElement.style.colorScheme = THEMES[theme2]?.type === "light" ? "light" : "dark";\n  } catch {\n    document.documentElement.className = "theme-dark";\n    document.documentElement.style.colorScheme = "dark";\n  }\n}',
      'function applyThemeFromStorage() {\n  /* shine-fe-v2-dark-storage */const html2 = document.documentElement;\n  try {\n    const theme2 = localStorage.getItem("claudeops-theme") || "dark";\n    const scheme = THEMES[theme2]?.type === "light" ? "light" : "dark";\n    html2.classList.forEach((cls) => { if (cls.startsWith("theme-")) html2.classList.remove(cls); });\n    html2.classList.add(`theme-${theme2}`);\n    html2.classList.toggle("dark", scheme === "dark");\n    html2.style.colorScheme = scheme;\n  } catch {\n    html2.classList.forEach((cls) => { if (cls.startsWith("theme-")) html2.classList.remove(cls); });\n    html2.classList.add("theme-dark");\n    html2.classList.add("dark");\n    html2.style.colorScheme = "dark";\n  }\n}',
      '/* shine-fe-v2-dark-storage */',
      'Toggle html.dark and preserve window classes in applyThemeFromStorage',
    ],
    // 4a. Unify TitleBar statusPill with real blocked-waiting state
    [
      '  const selectedSessionId = useSessionStore((s2) => s2.selectedSessionId);\n  const selectedSession = useSessionStore((s2) => s2.sessions.find((item) => item.id === selectedSessionId) || null);',
      '  /* shine-fe-v2-titlebar-status */const selectedSessionId = useSessionStore((s2) => s2.selectedSessionId);\n  const selectedSession = useSessionStore((s2) => s2.sessions.find((item) => item.id === selectedSessionId) || null);\n  const selectedLastActivity = useSessionStore((s2) => selectedSessionId ? s2.lastActivities[selectedSessionId] || null : null);',
      '/* shine-fe-v2-titlebar-status */',
      'Subscribe TitleBar to selectedLastActivity',
    ],
    [
      '  const statusPill = selectedSession\n    ? selectedSession.status === "waiting_input"\n      ? { label: "待确认", cls: "is-waiting" }\n      : selectedSession.status === "error"\n        ? { label: "需处理", cls: "is-error" }\n        : selectedSession.status === "running" || selectedSession.status === "starting" || selectedSession.status === "thinking"\n          ? { label: "运行中", cls: "is-running" }\n          : null\n    : null;',
      '  /* shine-fe-v2-titlebar-pill */const selectedBlocked = Boolean(selectedSession && isBlockingStatus(selectedSession.status) && getBlockedWaiting(selectedLastActivity));\n  const statusPill = selectedSession\n    ? selectedBlocked\n      ? { label: "待确认", cls: "is-waiting" }\n      : selectedSession.status === "error"\n        ? { label: "需处理", cls: "is-error" }\n        : selectedSession.status === "running" || selectedSession.status === "starting" || selectedSession.status === "thinking"\n          ? { label: "运行中", cls: "is-running" }\n          : null\n    : null;',
      '/* shine-fe-v2-titlebar-pill */',
      'Align TitleBar statusPill with blocked-waiting semantics',
    ],
    // 4b. Unify groupSessionsByTime to use EXECUTING_STATUSES instead of ACTIVE_STATUSES$1
    [
      '  for (const s2 of sessions2) {\n    if (ACTIVE_STATUSES$1.has(s2.status)) {\n      running2.push(s2);',
      '  /* shine-fe-v2-group-exec */for (const s2 of sessions2) {\n    if (EXECUTING_STATUSES.has(s2.status)) {\n      running2.push(s2);',
      '/* shine-fe-v2-group-exec */',
      'Use EXECUTING_STATUSES in groupSessionsByTime',
    ],
    // 4c. Unify SessionList attention/running counts & filters
    [
      '  const toggleStatusFilter = reactExports.useCallback((status2) => {\n    setActiveStatusFilters((prev) => {\n      const next2 = new Set(prev);\n      if (next2.has(status2)) {\n        next2.delete(status2);\n      } else {\n        next2.add(status2);\n      }\n      return next2;\n    });\n  }, []);\n  const clearAllStatusFilters = reactExports.useCallback(() => {\n    setActiveStatusFilters(/* @__PURE__ */ new Set());\n  }, []);\n  const statusFilteredSessions = reactExports.useMemo(() => {\n    if (activeStatusFilters.size === 0) {\n      return topLevelSessions;\n    }\n    return topLevelSessions.filter((session2) => activeStatusFilters.has(session2.status));\n  }, [topLevelSessions, activeStatusFilters]);',
      '  /* shine-fe-v2-session-filters */const toggleStatusFilter = reactExports.useCallback((status2) => {\n    setActiveStatusFilters((prev) => {\n      const next2 = new Set(prev);\n      const isVirtual = status2 === "__attention__" || status2 === "__running__";\n      if (isVirtual) {\n        const had = next2.has(status2);\n        next2.clear();\n        if (!had) next2.add(status2);\n        return next2;\n      }\n      next2.delete("__attention__");\n      next2.delete("__running__");\n      if (next2.has(status2)) {\n        next2.delete(status2);\n      } else {\n        next2.add(status2);\n      }\n      return next2;\n    });\n  }, []);\n  const clearAllStatusFilters = reactExports.useCallback(() => {\n    setActiveStatusFilters(/* @__PURE__ */ new Set());\n  }, []);\n  const statusFilteredSessions = reactExports.useMemo(() => {\n    if (activeStatusFilters.size === 0) {\n      return topLevelSessions;\n    }\n    return topLevelSessions.filter((session2) => {\n      if (activeStatusFilters.has("__attention__") && (blockedSessionIds.has(session2.id) || session2.status === "error")) return true;\n      if (activeStatusFilters.has("__running__") && EXECUTING_STATUSES.has(session2.status)) return true;\n      return activeStatusFilters.has(session2.status);\n    });\n  }, [topLevelSessions, activeStatusFilters, blockedSessionIds]);',
      '/* shine-fe-v2-session-filters */',
      'Support virtual attention/running filters in SessionList',
    ],
    [
      '  const attentionSessionsCount = reactExports.useMemo(\n    () => topLevelSessions.filter((s2) => s2.status === "waiting_input" || s2.status === "error").length,\n    [topLevelSessions]\n  );',
      '  /* shine-fe-v2-attention-count */const attentionSessionsCount = reactExports.useMemo(\n    () => topLevelSessions.filter((s2) => blockedSessionIds.has(s2.id) || s2.status === "error").length,\n    [topLevelSessions, blockedSessionIds]\n  );',
      '/* shine-fe-v2-attention-count */',
      'Count only blocked or error sessions in attentionSessionsCount',
    ],
    [
      '              attentionSessionsCount > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {\n                type: "button",\n                onClick: () => {\n                  if (activeStatusFilters.has("waiting_input") && activeStatusFilters.size === 1) {\n                    clearAllStatusFilters();\n                  } else {\n                    clearAllStatusFilters();\n                    toggleStatusFilter("waiting_input");\n                  }\n                },\n                className: `shine-ag2-count-pill is-attention ${activeStatusFilters.has("waiting_input") ? "is-active" : ""}`,\n                children: ["待我处理 ", attentionSessionsCount]\n              }),\n              runningSessionsCount > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {\n                type: "button",\n                onClick: () => {\n                  if (activeStatusFilters.has("running") && activeStatusFilters.size === 1) {\n                    clearAllStatusFilters();\n                  } else {\n                    clearAllStatusFilters();\n                    toggleStatusFilter("running");\n                  }\n                },\n                className: `shine-ag2-count-pill is-running ${activeStatusFilters.has("running") ? "is-active" : ""}`,\n                children: ["运行中 ", runningSessionsCount]\n              })',
      '              /* shine-fe-v2-filter-pills */attentionSessionsCount > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {\n                type: "button",\n                onClick: () => toggleStatusFilter("__attention__"),\n                className: `shine-ag2-count-pill is-attention ${activeStatusFilters.has("__attention__") ? "is-active" : ""}`,\n                children: ["待我处理 ", attentionSessionsCount]\n              }),\n              runningSessionsCount > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {\n                type: "button",\n                onClick: () => toggleStatusFilter("__running__"),\n                className: `shine-ag2-count-pill is-running ${activeStatusFilters.has("__running__") ? "is-active" : ""}`,\n                children: ["运行中 ", runningSessionsCount]\n              })',
      '/* shine-fe-v2-filter-pills */',
      'Wire sidebar attention/running pills to virtual status filters',
    ],
    // 5. Fix MessageNavRail threshold (< 3), scroll active tracking, keyboard focus/Escape, narrow-pane hook
    [
      '  if (ticks2.length === 0) return null;\n  const currentActiveId = activeId || ticks2[ticks2.length - 1]?.id;\n  return /* @__PURE__ */ jsxRuntimeExports.jsxs(\n    "nav",\n    {\n      className: "pointer-events-auto absolute left-2 top-1/2 z-30 -translate-y-1/2 flex items-center",\n      "aria-label": t2("navRail.quickJump"),\n      onMouseEnter: openRail,\n      onMouseLeave: scheduleCloseRail,',
      '  /* shine-fe-v2-navrail */reactExports.useEffect(() => {\n    const container = scrollContainerRef?.current;\n    if (!container || ticks2.length < 3) return;\n    let rafId = null;\n    const syncActive = () => {\n      rafId = null;\n      const cRect = container.getBoundingClientRect();\n      const anchorY = cRect.top + cRect.height * 0.35;\n      let bestId = null;\n      let bestDist = Infinity;\n      for (const item of ticks2) {\n        const el2 = container.querySelector(`[data-message-id="${escapeSelectorValue(item.id)}"]`);\n        if (!el2) continue;\n        const dist = Math.abs(el2.getBoundingClientRect().top - anchorY);\n        if (dist < bestDist) { bestDist = dist; bestId = item.id; }\n      }\n      if (bestId) setActiveId((prev) => (prev === bestId ? prev : bestId));\n    };\n    const onScroll = () => { if (rafId == null) rafId = requestAnimationFrame(syncActive); };\n    container.addEventListener("scroll", onScroll, { passive: true });\n    return () => { container.removeEventListener("scroll", onScroll); if (rafId != null) cancelAnimationFrame(rafId); };\n  }, [scrollContainerRef, ticks2]);\n  if (ticks2.length < 3) return null;\n  const currentActiveId = activeId || ticks2[ticks2.length - 1]?.id;\n  return /* @__PURE__ */ jsxRuntimeExports.jsxs(\n    "nav",\n    {\n      "data-shine-nav-rail": "true",\n      className: "pointer-events-auto absolute left-2 top-1/2 z-30 -translate-y-1/2 flex items-center",\n      "aria-label": t2("navRail.quickJump"),\n      onMouseEnter: openRail,\n      onMouseLeave: scheduleCloseRail,\n      onFocus: openRail,\n      onBlur: (e3) => { if (!e3.currentTarget.contains(e3.relatedTarget)) scheduleCloseRail(); },\n      onKeyDown: (e3) => { if (e3.key === "Escape") setRailHovered(false); },',
      '/* shine-fe-v2-navrail */',
      'Hide MessageNavRail under 3 turns, track scroll activeId, support keyboard focus/Escape',
    ],
    // 6a. ContextHaloButton: remove redundant inner ring number so it does not render "(0) 0%"
    [
      '              /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "relative inline-flex items-center justify-center w-[22px] h-[22px]", children: [\n                /* @__PURE__ */ jsxRuntimeExports.jsx(Halo, { pct: ringPct, tone, isCompacting: isCompactingAll, flashTone }),\n                /* @__PURE__ */ jsxRuntimeExports.jsx(\n                  "span",\n                  {\n                    className: `absolute inset-0 flex items-center justify-center text-[8px] font-semibold tabular-nums leading-none ${tone.textClass}`,\n                    children: ringPct != null ? `${ringPct}` : "--"\n                  }\n                )\n              ] }),',
      '              /* shine-fe-v2-halo-clean *//* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "relative inline-flex items-center justify-center w-[20px] h-[20px]", children: /* @__PURE__ */ jsxRuntimeExports.jsx(Halo, { pct: ringPct, tone, isCompacting: isCompactingAll, flashTone }) }),',
      '/* shine-fe-v2-halo-clean */',
      'Remove duplicate inner percentage inside ContextHaloButton ring',
    ],
    // 6b. Remove legacy composer-bar LiveCacheIndicator mount (now mounted in the unified top canvas bar)
    [
      '              /* shine-fe-v2-cache-mount */sessionId && /* @__PURE__ */ jsxRuntimeExports.jsx(\n                getShineLiveCacheIndicator(),\n                {\n                  sessionId,\n                  language: instance.language\n                }\n              ),\n              sessionId && /* @__PURE__ */ jsxRuntimeExports.jsx(\n                ContextHaloButton,',
      '              /* shine-fe-v2-cache-topbar-only */sessionId && /* @__PURE__ */ jsxRuntimeExports.jsx(\n                ContextHaloButton,',
      '/* shine-fe-v2-cache-topbar-only */',
      'Remove legacy composer-bar LiveCacheIndicator mount',
    ],
    // 7a. Isolate 1Hz thinkingSeconds timer out of ConversationView into LiveTurnStatusBlock / DockedRunningPill
    [
      '  reactExports.useEffect(() => {\n    if (timerActive) {\n      if (!streamingStartTimes.has(sessionId)) {\n        streamingStartTimes.set(sessionId, Date.now());\n      }\n      const startTime = streamingStartTimes.get(sessionId);\n      const update2 = () => setThinkingSeconds(Math.floor((Date.now() - startTime) / 1e3));\n      update2();\n      const timer2 = setInterval(update2, 1e3);\n      return () => clearInterval(timer2);\n    } else {\n      streamingStartTimes.delete(sessionId);\n      setThinkingSeconds(0);\n    }\n  }, [timerActive, sessionId]);',
      '  /* shine-fe-v2-leaf-timer */reactExports.useEffect(() => {\n    if (timerActive) {\n      if (!streamingStartTimes.has(sessionId)) {\n        streamingStartTimes.set(sessionId, Date.now());\n      }\n    } else {\n      streamingStartTimes.delete(sessionId);\n      setThinkingSeconds((prev) => (prev === 0 ? prev : 0));\n    }\n  }, [timerActive, sessionId]);',
      '/* shine-fe-v2-leaf-timer */',
      'Remove 1Hz setInterval from ConversationView',
    ],
    // 7b. Pass reactExports to createLiveStatusUI and pass timerStartMs + hints arrays to LiveTurnStatusBlock & DockedRunningPill
    [
      '  const LiveStatusUI = reactExports.useMemo(() => createLiveStatusUI({ jsxRuntimeExports, deriveTaskProgress }), []);',
      '  /* shine-fe-v2-live-ui-react */const LiveStatusUI = reactExports.useMemo(() => createLiveStatusUI({ reactExports, jsxRuntimeExports, deriveTaskProgress }), []);',
      '/* shine-fe-v2-live-ui-react */',
      'Pass reactExports into createLiveStatusUI for leaf 1Hz ticking',
    ],
    [
      '    const effectiveSeconds = Math.max(thinkingSeconds, turnElapsedSecs);\n    const elapsedShort = formatLiveElapsed(effectiveSeconds);\n    const liveStatus = deriveLiveFooterStatus({\n      groups: displayMessageGroups,\n      toolStatus: toolStatus2,\n      lastActivity,\n      workingDirectory,\n      zh: zh2\n    });\n    return { recoveringActive, liveFooterActive, zh2, effectiveSeconds, elapsedShort, liveStatus };',
      '    /* shine-fe-v2-footer-timer */const streamStartTs = streamingStartTimes.get(sessionId) || 0;\n    const timerStartMs = turnUserTs > 0 && streamStartTs > 0 ? Math.min(turnUserTs, streamStartTs) : (turnUserTs || streamStartTs || (liveFooterActive ? nowMs : 0));\n    const effectiveSeconds = Math.max(thinkingSeconds, turnElapsedSecs);\n    const elapsedShort = formatLiveElapsed(effectiveSeconds);\n    const liveStatus = deriveLiveFooterStatus({\n      groups: displayMessageGroups,\n      toolStatus: toolStatus2,\n      lastActivity,\n      workingDirectory,\n      zh: zh2\n    });\n    return { recoveringActive, liveFooterActive, zh2, effectiveSeconds, elapsedShort, timerStartMs, liveStatus };',
      '/* shine-fe-v2-footer-timer */',
      'Compute timerStartMs in liveFooterState',
    ],
    [
      '      liveStatus,\n      elapsedShort,\n      recoveringActive,\n      recoveryAttempt: streamRecovery?.attempt || 0,\n      recoveryLabel: recoveringActive ? formatTransientRecoveryLabel(streamRecovery, zh2) : "",\n      recoveryHint: recoveringActive ? formatTransientRecoveryHint(streamRecovery, zh2) : "",\n      waitingFirstReply: liveStatus.waitingFirstReply,\n      waitingHint,\n      liveHint: tips[tipIndex % tips.length],\n      zh: zh2,',
      '      /* shine-fe-v2-live-block-props */liveStatus,\n      elapsedShort,\n      timerStartMs: liveFooterState.timerStartMs,\n      recoveringActive,\n      recoveryAttempt: streamRecovery?.attempt || 0,\n      recoveryLabel: recoveringActive ? formatTransientRecoveryLabel(streamRecovery, zh2) : "",\n      recoveryHint: recoveringActive ? formatTransientRecoveryHint(streamRecovery, zh2) : "",\n      waitingFirstReply: liveStatus.waitingFirstReply,\n      waitingHint,\n      waitingHints: hints,\n      liveHint: tips[tipIndex % tips.length],\n      liveTips: tips,\n      zh: zh2,',
      '/* shine-fe-v2-live-block-props */',
      'Pass timerStartMs and hints into LiveTurnStatusBlock',
    ],
    [
      'jsxRuntimeExports.jsx(LiveStatusUI.DockedRunningPill, { zh: liveFooterState.zh2, elapsedShort: liveFooterState.elapsedShort, label: liveFooterState.liveStatus?.label, onJumpToBottom: handleJumpToBottom })',
      '/* shine-fe-v2-docked-timer */jsxRuntimeExports.jsx(LiveStatusUI.DockedRunningPill, { zh: liveFooterState.zh2, elapsedShort: liveFooterState.elapsedShort, timerStartMs: liveFooterState.timerStartMs, label: liveFooterState.liveStatus?.label, onJumpToBottom: handleJumpToBottom })',
      '/* shine-fe-v2-docked-timer */',
      'Pass timerStartMs into DockedRunningPill',
    ],
    // 8a. Use seamless whole-body WorkBuddy-style pet artwork instead of disjointed legacy layered limb PNGs
    [
      '  const useLayers = orderedParts.length > 0 && !layerFailed;',
      '  const useLayers = /* shine-fe-v2-buddy-flat */false;',
      '/* shine-fe-v2-buddy-flat */',
      'Render whole-body WorkBuddy-style pet PNGs instead of choppy limb layers',
    ],
    // 8b. Connect floating dock pet to live butler mood & breathing animation
    [
      '  const status2 = useButlerStore((s2) => s2.status);\n  const persona2 = useButlerStore((s2) => s2.persona);',
      '  /* shine-fe-v2-dock-mood-sub */const status2 = useButlerStore((s2) => s2.status);\n  const persona2 = useButlerStore((s2) => s2.persona);\n  const petMood = useButlerStore((s2) => s2.mood);',
      '/* shine-fe-v2-dock-mood-sub */',
      'Subscribe ButlerFloat to live petMood',
    ],
    [
      'jsxRuntimeExports.jsx(LayeredPetRenderer, { mood: "idle", avatarType: persona2.avatarType, species: persona2.petSpecies, stage: PET_STAGES[0], size: 46, alt: "", applyMoodMotion: false })',
      '/* shine-fe-v2-dock-mood-prop */jsxRuntimeExports.jsx(LayeredPetRenderer, { mood: petMood || "idle", avatarType: persona2.avatarType, species: persona2.petSpecies, stage: PET_STAGES[0], size: 60, alt: "", applyMoodMotion: true })',
      '/* shine-fe-v2-dock-mood-prop */',
      'Pass live petMood and subtle breathing motion to ButlerFloat pet trigger',
    ],
    // 8c. Ultra-minimal preparing state: remove mascot image in favor of a restrained 18px monochrome hairline spinner
    [
      '    /* @__PURE__ */ jsxRuntimeExports.jsx(\n      "img",\n      {\n        src: preparingArtwork,\n        alt: "",\n        "aria-hidden": true,\n        draggable: false,\n        className: `h-[92px] w-[92px] select-none ${prefersReducedMotion2 ? "" : "shineai-float"}`,\n        style: { filter: "drop-shadow(0 8px 22px rgba(88,166,255,0.26))" }\n      }\n    ),',
      '    /* shine-fe-v2-preparing-minimal */jsxRuntimeExports.jsxs(\n      "svg",\n      {\n        viewBox: "0 0 24 24",\n        fill: "none",\n        "aria-hidden": true,\n        className: `h-[18px] w-[18px] text-text-muted ${prefersReducedMotion2 ? "" : "animate-spin"}`,\n        style: { animationDuration: "1.1s" },\n        children: [\n          jsxRuntimeExports.jsx("circle", { cx: "12", cy: "12", r: "9", stroke: "currentColor", strokeOpacity: "0.2", strokeWidth: "1.75" }),\n          jsxRuntimeExports.jsx("path", { d: "M12 3a9 9 0 0 1 9 9", stroke: "currentColor", strokeWidth: "1.75", strokeLinecap: "round" })\n        ]\n      }\n    ),',
      '/* shine-fe-v2-preparing-minimal */',
      'Replace preparing mascot image with ultra-minimal monochrome hairline spinner',
    ],
    // 8d. Remove bottom-right floating pet widget from the main desktop shell (Butler remains accessible via left rail)
    [
      '    butlerStatus === "running" && /* @__PURE__ */ jsxRuntimeExports.jsx(ButlerFloat, {}),',
      '    /* shine-fe-v2-hide-float-pet */false && butlerStatus === "running" && /* @__PURE__ */ jsxRuntimeExports.jsx(ButlerFloat, {}),',
      '/* shine-fe-v2-hide-float-pet */',
      'Remove floating corner pet widget mount from main desktop shell',
    ],
    // 8e. Unify canvas top bar: keep [对话 / 时间线 / 文件 / 改动] on the left and consolidate [副栏 / 文件备份 / 预览 / 浏览器] on the right in one clean row
    [
      `  const activeCanvasTab = useUIStore((s2) => s2.projectSidebarTab);
  const setCanvasTab = (tabId) => {
    const ui2 = useUIStore.getState();
    ui2.setProjectSidebarTab(tabId);
    if (tabId !== "sessions" && ui2.projectLeftPaneCollapsed) {
      ui2.setProjectLeftPaneCollapsed(false);
    }
  };
  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "canvas", "data-shine-ag2-canvas": "true", className: "shine-ag2-canvas flex h-full flex-col", children: [
    /* shine-p0-checkpoints-ui *//* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "shine-ag2-canvas-tabs", role: "tablist", "aria-label": "视图切换", children: [
      [
        { id: "sessions", label: "对话" },
        { id: "timeline", label: "时间线" },
        { id: "explorer", label: "文件" },
        { id: "git", label: "改动" }
      ].map((tab2) => /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
        type: "button",
        role: "tab",
        "aria-selected": activeCanvasTab === tab2.id,
        onClick: () => setCanvasTab(tab2.id),
        className: \`shine-ag2-canvas-tab \${activeCanvasTab === tab2.id ? "is-active" : ""}\`,
        children: tab2.label
      }, tab2.id)),
      /* @__PURE__ */ jsxRuntimeExports.jsx(getShineCheckpointsControl(), {})
    ] }),`,
      `  /* shine-fe-v2-canvas-unified-bar */const activeCanvasTab = useUIStore((s2) => s2.projectSidebarTab);
  const canvasLayoutSpec = useUIStore((s2) => s2.layoutSpec);
  const canvasSplitActive = useUIStore((s2) => s2.sessionDisplayMode === "split-2");
  const canvasSecPane = secondaryPane(canvasLayoutSpec);
  const canvasSecOpen = Boolean(canvasSecPane && !isPaneCollapsed(canvasSecPane));
  const canvasPreviewActive = canvasSecOpen && canvasSecPane.active === "files";
  const canvasBrowserActive = canvasSecOpen && canvasSecPane.active === "browser";
  const canvasIsZh = instance.language?.startsWith("zh");
  const setCanvasTab = (tabId) => {
    const ui2 = useUIStore.getState();
    ui2.setProjectSidebarTab(tabId);
    if (tabId === "sessions") {
      const mainPane = listPanes(ui2.layoutSpec.root).find((p2) => p2.id === MAIN_PANE_ID);
      if (mainPane && mainPane.active !== "sessions" && mainPane.tabs.some((tb) => tb.kind === "sessions")) {
        ui2.setActiveSurfaceInPane(MAIN_PANE_ID, "sessions");
      }
    } else if (ui2.projectLeftPaneCollapsed) {
      ui2.setProjectLeftPaneCollapsed(false);
    }
  };
  const toggleCanvasRightSurface = (kind2) => {
    const ui2 = useUIStore.getState();
    const mainPane = listPanes(ui2.layoutSpec.root).find((p2) => p2.id === MAIN_PANE_ID);
    if (mainPane && mainPane.tabs.length > 1 && mainPane.tabs.some((tb) => tb.kind === kind2)) {
      ui2.closeSurfaceInPane(MAIN_PANE_ID, kind2);
    }
    const curSec = secondaryPane(useUIStore.getState().layoutSpec);
    if (curSec && !isPaneCollapsed(curSec) && curSec.active === kind2) {
      useUIStore.getState().setPaneCollapsed(curSec.id, true);
    } else {
      useUIStore.getState().openViewBesideMain(kind2);
    }
  };
  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "canvas", "data-shine-ag2-canvas": "true", className: "shine-ag2-canvas flex h-full flex-col", children: [
    /* shine-p0-checkpoints-ui *//* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "shine-ag2-canvas-tabs", "data-shine-canvas-header": "true", children: [
      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "shine-ag2-canvas-tablist", role: "tablist", "aria-label": "视图切换", children: [
        { id: "sessions", label: "对话" },
        { id: "timeline", label: "时间线" },
        { id: "explorer", label: "文件" },
        { id: "git", label: "改动" }
      ].map((tab2) => /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
        type: "button",
        role: "tab",
        "aria-selected": activeCanvasTab === tab2.id,
        onClick: () => setCanvasTab(tab2.id),
        className: \`shine-ag2-canvas-tab \${activeCanvasTab === tab2.id ? "is-active" : ""}\`,
        children: tab2.label
      }, tab2.id)) }),
      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "shine-ag2-canvas-actions", "data-testid": "canvas-header-actions", children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
          type: "button",
          "data-shine-canvas-split": "true",
          "aria-pressed": canvasSplitActive,
          title: canvasIsZh ? "副栏：并排对比或开启独立侧边聊天（Ctrl+Shift+S）" : "Toggle split side chat (Ctrl+Shift+S)",
          onClick: () => {
            const ui2 = useUIStore.getState();
            const ss2 = useSessionStore.getState();
            const triggerSide = () => {
              window.dispatchEvent(new KeyboardEvent("keydown", { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true, bubbles: true }));
            };
            toggleSplitPaneState({ uiState: ui2, sessionState: ss2, openSideChat: triggerSide });
          },
          className: \`shine-ag2-canvas-action \${canvasSplitActive ? "is-active" : ""}\`,
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(ShineSplitSideChatIcon, { size: 13.5, active: canvasSplitActive }),
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: canvasIsZh ? "副栏" : "Split" })
          ]
        }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(getShineCheckpointsControl(), {}),
        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-ag2-canvas-sep", "aria-hidden": true }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
          type: "button",
          "data-testid": "canvas-toggle-preview-pane",
          "aria-pressed": canvasPreviewActive,
          title: canvasIsZh ? "打开或收起右侧本地文件预览栏（代码 / 文档 / 图片 / HTML）" : "Toggle local file Preview pane",
          onClick: () => toggleCanvasRightSurface("files"),
          className: \`shine-ag2-canvas-action \${canvasPreviewActive ? "is-active" : ""}\`,
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(PanelRightOpen, { size: 13 }),
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: canvasIsZh ? "预览" : "Preview" })
          ]
        }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
          type: "button",
          "data-testid": "canvas-toggle-browser-pane",
          "aria-pressed": canvasBrowserActive,
          title: canvasIsZh ? "打开或收起右侧内置浏览器（真实网页 / localhost / 网页大模型 / AI 通道）" : "Toggle built-in Browser pane",
          onClick: () => toggleCanvasRightSurface("browser"),
          className: \`shine-ag2-canvas-action \${canvasBrowserActive ? "is-active" : ""}\`,
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(Globe, { size: 13 }),
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: canvasIsZh ? "浏览器" : "Browser" })
          ]
        })
      ] })
    ] }),`,
      '/* shine-fe-v2-canvas-unified-bar */',
      'Consolidate canvas tabs and right-side split/backup/preview/browser tools into a single clean header row',
    ],
    // 8f. Hide redundant inner PaneContainer tab strip on the primary sessions pane so two tab rows never stack
    [
      '  const hideHeaderStrip = pane2.active === "sessions" && pane2.tabs.length === 1 && !__shineSplitActive;',
      '  const hideHeaderStrip = /* shine-fe-v2-single-canvas-header */hasSessionsTab && pane2.active === "sessions";',
      '/* shine-fe-v2-single-canvas-header */',
      'Always hide redundant inner tab strip on active sessions pane',
    ],
    // 8g. Add crisp bottom divider to visible secondary pane tab strips so preview/browser content never looks sliced
    [
      '!hideHeaderStrip && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", className: "flex h-8 flex-shrink-0 items-center gap-1 bg-bg-primary px-2", children: [',
      '!hideHeaderStrip && /* shine-fe-v2-pane-strip-divider *//* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", className: "flex h-9 flex-shrink-0 items-center gap-1 border-b border-border/50 bg-bg-primary px-2.5", children: [',
      '/* shine-fe-v2-pane-strip-divider */',
      'Add crisp hairline bottom divider to visible secondary pane header strips',
    ],
    // 9a. Import WebLlmControlsUI helper
    [
      'let __shineLiveCacheComp = null;\nfunction getShineLiveCacheIndicator() {\n  if (!__shineLiveCacheComp) __shineLiveCacheComp = createLiveCacheIndicatorUI({ reactExports, jsxRuntimeExports, useSessionStore, createPortal: reactDomExports.createPortal }).LiveCacheIndicator;\n  return __shineLiveCacheComp;\n}',
      '/* shine-fe-v2-webllm-ctrl-import */import { createWebLlmControlsUI } from "./dev-web-llm-controls.mjs";\nlet __shineLiveCacheComp = null;\nfunction getShineLiveCacheIndicator() {\n  if (!__shineLiveCacheComp) __shineLiveCacheComp = createLiveCacheIndicatorUI({ reactExports, jsxRuntimeExports, useSessionStore, createPortal: reactDomExports.createPortal }).LiveCacheIndicator;\n  return __shineLiveCacheComp;\n}\nlet __shineWebLlmCtrlUI = null;\nfunction getShineWebLlmControlsUI() {\n  if (!__shineWebLlmCtrlUI) __shineWebLlmCtrlUI = createWebLlmControlsUI({ React: reactExports, jsx: jsxRuntimeExports.jsx, jsxs: jsxRuntimeExports.jsxs, language: () => instance.language });\n  return __shineWebLlmCtrlUI;\n}',
      '/* shine-fe-v2-webllm-ctrl-import */',
      'Import and memoize WebLlmControlsUI helper',
    ],
    // 9b. Detect web-llm session and subscribe to per-site sub-model & thinking controls in SessionToolbar
    [
      '  const isOpenAiApiSession = adapterType === "openai-api";\n  const supportsReasoningEffort2 = isCodexSession || isClaudeSdkSession || isGrokSession || isOpenAiApiSession;',
      '  const isOpenAiApiSession = adapterType === "openai-api";\n  /* shine-fe-v2-webllm-session */const isWebLlmSession = adapterType === "web-llm";\n  const supportsReasoningEffort2 = isCodexSession || isClaudeSdkSession || isGrokSession || isOpenAiApiSession;',
      '/* shine-fe-v2-webllm-session */',
      'Track isWebLlmSession in SessionToolbar',
    ],
    // 9c. Format composer model chip label with active web sub-model / thinking effort suffix
    [
      '  const modelButtonLabel = reactExports.useMemo(() => {\n    const name2 = (currentModel || currentProvider?.defaultModel || "").trim();\n    return name2 || instance.t("conversationSessionToolbar:model.selectPlaceholder");\n  }, [currentModel, currentProvider?.defaultModel]);',
      '  /* shine-fe-v2-webllm-label */const __webLlmCtrlUI = getShineWebLlmControlsUI();\n  const webLlmCtrl = __webLlmCtrlUI.useWebLlmSiteControl({ enabled: isWebLlmSession, siteId: currentModel || currentProvider?.defaultModel || "", sessionId: draft ? "" : sid });\n  const modelButtonLabel = reactExports.useMemo(() => {\n    const name2 = (currentModel || currentProvider?.defaultModel || "").trim();\n    const base = name2 || instance.t("conversationSessionToolbar:model.selectPlaceholder");\n    return isWebLlmSession ? __webLlmCtrlUI.formatWebLlmButtonLabel(base, webLlmCtrl.control, instance.language.startsWith("zh")) : base;\n  }, [currentModel, currentProvider?.defaultModel, isWebLlmSession, webLlmCtrl.control, __webLlmCtrlUI]);',
      '/* shine-fe-v2-webllm-label */',
      'Subscribe to Web LLM controls and enrich model chip label in SessionToolbar',
    ],
    // 9d. Render Web LLM sub-model & thinking sections inside the composer model dropdown popover
    [
      '                effortHint && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "px-1 pt-1 text-tiny text-accent-blue", children: effortHint })\n                ] })\n              ] }),',
      '                effortHint && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "px-1 pt-1 text-tiny text-accent-blue", children: effortHint })\n                ] })\n              ] }),\n              /* shine-fe-v2-webllm-popover */isWebLlmSession && jsxRuntimeExports.jsx(__webLlmCtrlUI.WebLlmComposerSections, {\n                siteId: currentModel || currentProvider?.defaultModel || "",\n                ModelMenuSummary,\n                ...webLlmCtrl\n              }),',
      '/* shine-fe-v2-webllm-popover */',
      'Mount WebLlmComposerSections inside composer model popover',
    ],
    // 9e. Render Web LLM per-site default model & thinking card in Settings -> Web models
    [
      '          activeNav === "general" && /* @__PURE__ */ jsxRuntimeExports.jsx(GeneralContent, { isNoviceMode }),',
      '          activeNav === "general" && /* @__PURE__ */ jsxRuntimeExports.jsx(GeneralContent, { isNoviceMode }),\n          /* shine-fe-v2-webllm-settings */activeNav === "web-llm" && jsxRuntimeExports.jsx(getShineWebLlmControlsUI().WebLlmSettingsDefaultsCard, {}),',
      '/* shine-fe-v2-webllm-settings */',
      'Mount WebLlmSettingsDefaultsCard in Settings -> Web models',
    ],
    // 10. Hide legacy persisted transient Codex reconnect notices while keeping terminal failure notices visible
    [
      '    const isSwitchMessage = visibleSystemContent.includes("🔄") || visibleSystemContent.includes("模型已切换");\n    if (!isTeamWorkspace && !hasSystemImages) {\n      if (isSwitchMessage) {',
      '    const isSwitchMessage = visibleSystemContent.includes("🔄") || visibleSystemContent.includes("模型已切换");\n    if (!isTeamWorkspace && !hasSystemImages) {\n      /* shine-fe-v2-hide-codex-reconnect */if (/^(?:⚠️\\s*)?(?:Codex\\s*连接中断[，,]?\\s*正在重连|Reconnecting\\b[^\\n]*\\d+\\/\\d+)/i.test(String(visibleSystemContent || "").trim())) return null;\n      if (isSwitchMessage) {',
      '/* shine-fe-v2-hide-codex-reconnect */',
      'Hide transient Codex reconnecting system bubbles in ConversationView',
    ],
    // 11a. Keep terminated session visible when requested via sidebar/header menu, check IPC result, always refresh list
    [
      '  // 终止会话\n  terminateSession: async (id2) => {\n    try {\n      await window.shineAI.session.terminate(id2);\n      await get2().fetchSessions();\n    } catch (error2) {\n      console.error("Failed to terminate session:", error2);\n      throw error2;\n    }\n  },',
      '  // 终止会话\n  /* shine-fe-v2-terminate-keep */terminateSession: async (id2, options2) => {\n    const keepVisible = options2?.keepVisible === true && get2().selectedSessionId === id2;\n    if (keepVisible) {\n      try {\n        useUIStore.getState().setTemporaryTab(id2);\n      } catch {\n      }\n    }\n    try {\n      const result2 = await window.shineAI.session.terminate(id2);\n      if (result2 && result2.success === false) {\n        throw new Error(result2.error || "Failed to terminate session");\n      }\n    } catch (error2) {\n      console.error("Failed to terminate session:", error2);\n      throw error2;\n    } finally {\n      try {\n        await get2().fetchSessions();\n      } catch {\n      }\n    }\n  },',
      '/* shine-fe-v2-terminate-keep */',
      'Harden terminateSession with optional keepVisible and result checking',
    ],
    // 11b. Sidebar context menu "终止会话" keeps currently viewed session open instead of kicking user away into a folded drawer
    [
      '                if (confirmed) terminateSession(sid);',
      '                if (confirmed) /* shine-fe-v2-sidebar-term-keep */terminateSession(sid, { keepVisible: true });',
      '/* shine-fe-v2-sidebar-term-keep */',
      'Keep currently viewed session visible on sidebar terminate',
    ],
    // 11c. Session header menu "终止会话" keeps currently viewed session open so it never vanishes or shows session.notFound
    [
      '          if (confirmed) await terminateSession(sessionId);',
      '          if (confirmed) /* shine-fe-v2-header-term-keep */await terminateSession(sessionId, { keepVisible: true });',
      '/* shine-fe-v2-header-term-keep */',
      'Keep currently viewed session visible on header terminate',
    ],
    // 11d. Retain selected / secondary / temporaryTab sessions in fetchSessions via getByIds so SessionHeader never renders "会话未找到"
    [
      '          const currentFavoriteIds = get2().favoriteSessionIds;\n          const loadedIds = new Set(allSessions.map((s2) => s2.id));\n          const missingFavoriteIds = Array.from(currentFavoriteIds).filter((id2) => !loadedIds.has(id2));\n          if (missingFavoriteIds.length > 0) {\n            try {\n              const getByIds = window.shineAI.session.getByIds;\n              if (getByIds) {\n                const fetchedFavSessions = await getByIds(missingFavoriteIds);\n                for (const s2 of fetchedFavSessions) {\n                  const context2 = s2.context;\n                  if (context2) activeContextInfos[s2.id] = mergeContextInfo(activeContextInfos[s2.id], context2);\n                }\n                const fetchedIds = new Set(fetchedFavSessions.map((s2) => s2.id));\n                const extraSessions = fetchedFavSessions.filter((s2) => !isWorkflowSession(s2));\n                if (extraSessions.length > 0) {\n                  allSessions = sortSessionsByLatest([...allSessions, ...extraSessions]);\n                }\n                confirmedDeletedFavoriteIds = new Set(missingFavoriteIds.filter((id2) => !fetchedIds.has(id2)));\n              }\n            } catch (favErr) {',
      '          /* shine-fe-v2-retain-active-selection */const currentFavoriteIds = get2().favoriteSessionIds;\n          const uiStateKeep = useUIStore.getState();\n          const pinnedVisibleIds = new Set(currentFavoriteIds);\n          for (const keepId of [get2().selectedSessionId, uiStateKeep.secondarySessionId, uiStateKeep.temporaryTabId]) {\n            if (typeof keepId === "string" && keepId) pinnedVisibleIds.add(keepId);\n          }\n          const loadedIds = new Set(allSessions.map((s2) => s2.id));\n          const missingFavoriteIds = Array.from(pinnedVisibleIds).filter((id2) => !loadedIds.has(id2));\n          if (missingFavoriteIds.length > 0) {\n            try {\n              const getByIds = window.shineAI.session.getByIds;\n              if (getByIds) {\n                const fetchedFavSessions = await getByIds(missingFavoriteIds);\n                for (const s2 of fetchedFavSessions) {\n                  const context2 = s2.context;\n                  if (context2) activeContextInfos[s2.id] = mergeContextInfo(activeContextInfos[s2.id], context2);\n                }\n                const fetchedIds = new Set(fetchedFavSessions.map((s2) => s2.id));\n                const extraSessions = fetchedFavSessions.filter((s2) => !isWorkflowSession(s2));\n                if (extraSessions.length > 0) {\n                  allSessions = sortSessionsByLatest([...allSessions, ...extraSessions]);\n                }\n                confirmedDeletedFavoriteIds = new Set(Array.from(currentFavoriteIds).filter((id2) => !loadedIds.has(id2) && !fetchedIds.has(id2)));\n              }\n            } catch (favErr) {',
      '/* shine-fe-v2-retain-active-selection */',
      'Retain selected, secondary, and temporaryTab sessions in fetchSessions',
    ],
    // 12. Mount LiveCacheIndicator on the unified top canvas action bar beside ShadowCheckpointsControl
    [
      '        /* @__PURE__ */ jsxRuntimeExports.jsx(getShineCheckpointsControl(), {}),\n        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-ag2-canvas-sep", "aria-hidden": true }),',
      '        /* @__PURE__ */ jsxRuntimeExports.jsx(getShineCheckpointsControl(), {}),\n        /* shine-fe-v2-cache-topbar *//* @__PURE__ */ jsxRuntimeExports.jsx(getShineLiveCacheIndicator(), { language: instance.language, placement: "bottom" }),\n        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-ag2-canvas-sep", "aria-hidden": true }),',
      '/* shine-fe-v2-cache-topbar */',
      'Mount LiveCacheIndicator on unified top canvas bar',
    ],
    // 13a. P0: Keep compact search icon anchored in TitleBar across all workspaces (no jarring pill jump in Settings)
    [
      `          /* @__PURE__ */ jsxRuntimeExports.jsx(Brand, {}),
          activeWorkspace === "project" ? /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                "data-shine-sidebar-toggle": "true",
                "aria-label": sidebarCollapsed ? "展开侧边栏" : "收起侧边栏",
                title: sidebarCollapsed ? "展开侧边栏" : "收起侧边栏",
                onClick: () => useUIStore.getState().toggleSidebar(),
                className: "shine-ag-title-icon-btn",
                children: /* @__PURE__ */ jsxRuntimeExports.jsx(SidebarIcon, { className: "h-4 w-4" })
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                "data-shine-command-entry": true,
                title: \`\${t2("titleBar.searchPlaceholder")} (\${toPlatformShortcutLabel("Ctrl+K")})\`,
                "aria-label": "搜索与命令面板",
                onClick: () => useUIStore.getState().setCommandPaletteOpen(true),
                className: "shine-ag-title-icon-btn",
                children: /* @__PURE__ */ jsxRuntimeExports.jsx(Search$1, { className: "h-3.5 w-3.5" })
              }
            )
          ] }) : activeWorkspace !== "settings" ? /* @__PURE__ */ jsxRuntimeExports.jsx(
            "button",
            {
              type: "button",
              "aria-label": "项目会话",
              "data-shine-back-sessions": "true",
              onClick: () => useUIStore.getState().setActiveWorkspace("project"),
              className: "shine-ag-title-back-btn",
              children: "← 返回会话"
            }
          ) : null`,
      `          /* shine-fe-v2-p0-titlebar-left *//* @__PURE__ */ jsxRuntimeExports.jsx(Brand, {}),
          activeWorkspace === "project" && /* @__PURE__ */ jsxRuntimeExports.jsx(
            "button",
            {
              type: "button",
              "data-shine-sidebar-toggle": "true",
              "aria-label": sidebarCollapsed ? "展开侧边栏" : "收起侧边栏",
              title: sidebarCollapsed ? "展开侧边栏" : "收起侧边栏",
              onClick: () => useUIStore.getState().toggleSidebar(),
              className: "shine-ag-title-icon-btn",
              children: /* @__PURE__ */ jsxRuntimeExports.jsx(SidebarIcon, { className: "h-4 w-4" })
            }
          ),
          /* @__PURE__ */ jsxRuntimeExports.jsx(
            "button",
            {
              type: "button",
              "data-shine-command-entry": true,
              title: \`\${t2("titleBar.searchPlaceholder")} (\${toPlatformShortcutLabel("Ctrl+K")})\`,
              "aria-label": "搜索与命令面板",
              onClick: () => useUIStore.getState().setCommandPaletteOpen(true),
              className: "shine-ag-title-icon-btn",
              children: /* @__PURE__ */ jsxRuntimeExports.jsx(Search$1, { className: "h-3.5 w-3.5" })
            }
          ),
          activeWorkspace !== "project" && activeWorkspace !== "settings" && /* @__PURE__ */ jsxRuntimeExports.jsx(
            "button",
            {
              type: "button",
              "aria-label": "项目会话",
              "data-shine-back-sessions": "true",
              onClick: () => useUIStore.getState().setActiveWorkspace("project"),
              className: "shine-ag-title-back-btn",
              children: "← 返回会话"
            }
          )`,
      '/* shine-fe-v2-p0-titlebar-left */',
      'Anchor compact command palette button consistently across all workspaces',
    ],
    [
      `        ] }) : /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex flex-1 items-center justify-center", children: /* @__PURE__ */ jsxRuntimeExports.jsxs(
          "button",
          {
            type: "button",
            "data-shine-command-entry": true, title: "命令面板",
            onClick: () => useUIStore.getState().setCommandPaletteOpen(true),
            style: { WebkitAppRegion: "no-drag" },
            className: "flex h-6 w-full max-w-[380px] items-center gap-2 rounded-md border border-transparent bg-bg-hover/50 px-2.5 text-xs text-text-muted btn-transition hover:border-border/30 hover:bg-bg-hover hover:text-text-secondary",
            children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx(Search$1, { size: 12, className: "flex-shrink-0" }),
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "flex-1 truncate text-left", children: t2("titleBar.searchPlaceholder") }),
              /* @__PURE__ */ jsxRuntimeExports.jsx("kbd", { className: "flex-shrink-0 rounded border-0 bg-bg-hover/70 px-1.5 py-0.5 text-tiny font-sans text-text-muted", children: toPlatformShortcutLabel("Ctrl+K") })
            ]
          }
        ) }) }),`,
      `        ] }) : /* shine-fe-v2-p0-titlebar-mid *//* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex min-w-0 flex-1 items-center gap-2", style: { WebkitAppRegion: "no-drag" }, children: activeWorkspace === "settings" ? /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[13px] font-medium text-text-primary", children: isZh ? "设置" : "Settings" }) : null }) }),`,
      '/* shine-fe-v2-p0-titlebar-mid */',
      'Keep stable left-aligned workspace title instead of morphing search bar in Settings',
    ],
    // 13b. P0: Pixel-align Settings subTabs with content column below & remove redundant blue bottom underline inside active pill
    [
      `        showSubTabs && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex-shrink-0 border-b border-border px-8", children: /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: \`w-full min-w-0 mx-auto \${contentWidth}\`, children: /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex gap-1 -mb-px py-1 overflow-x-auto", style: { scrollbarWidth: "thin" }, children: currentCat.subTabs.map((tab2) => {
          const isTabActive = activeNav === tab2.id;
          return /* @__PURE__ */ jsxRuntimeExports.jsxs(
            "button",
            {
              type: "button",
              "aria-current": isTabActive ? "page" : void 0,
              "data-settings-subtab": tab2.id,
              "data-active": isTabActive ? "true" : "false",
              onClick: () => setActiveNav(tab2.id),
              className: [
                "px-3.5 py-2 rounded-md text-sm btn-transition relative",
                isTabActive ? "bg-accent-blue/10 text-accent-blue font-semibold" : "text-text-muted hover:text-text-primary hover:bg-bg-hover/60"
              ].join(" "),
              children: [
                tab2.label,
                isTabActive && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "absolute -bottom-1 left-1.5 right-1.5 h-0.5 bg-accent-blue rounded-full" })
              ]
            },
            tab2.id
          );
        }) }) }) }),`,
      `        /* shine-fe-v2-p0-settings-align */showSubTabs && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex-shrink-0 border-b border-border", children: /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: \`w-full min-w-0 mx-auto px-8 \${contentWidth}\`, children: /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex gap-1 py-2 overflow-x-auto", style: { scrollbarWidth: "thin" }, children: currentCat.subTabs.map((tab2) => {
          const isTabActive = activeNav === tab2.id;
          return /* @__PURE__ */ jsxRuntimeExports.jsx(
            "button",
            {
              type: "button",
              "aria-current": isTabActive ? "page" : void 0,
              "data-settings-subtab": tab2.id,
              "data-active": isTabActive ? "true" : "false",
              onClick: () => setActiveNav(tab2.id),
              className: [
                "px-3 py-1.5 rounded-lg text-sm btn-transition relative",
                isTabActive ? "bg-accent-blue/10 text-accent-blue font-medium" : "text-text-muted hover:text-text-primary hover:bg-bg-hover/60"
              ].join(" "),
              children: tab2.label
            },
            tab2.id
          );
        }) }) }) }),`,
      '/* shine-fe-v2-p0-settings-align */',
      'Align Settings subTabs flush with content column and remove redundant blue underline',
    ],
    // 13c. P0: Replace duplicate Globe icon on "工作工具" (cat-local-tools) with Wrench
    [
      '{id:"cat-local-tools",label:instance.language.startsWith("zh")?"工作工具":"Work tools",icon:jsxRuntimeExports.jsx(Globe,{className:"w-4 h-4"}),subTabs:',
      '/* shine-fe-v2-p0-settings-icon */{id:"cat-local-tools",label:instance.language.startsWith("zh")?"工作工具":"Work tools",icon:jsxRuntimeExports.jsx(Wrench,{className:"w-4 h-4"}),subTabs:',
      '/* shine-fe-v2-p0-settings-icon */',
      'Use Wrench icon for Work tools instead of duplicating Network Globe icon',
    ],
    // 13d. P0: Compact right-side secondary pane header strip & sleek segmented Markdown/HTML preview toolbar
    [
      '!hideHeaderStrip && /* shine-fe-v2-pane-strip-divider *//* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", className: "flex h-9 flex-shrink-0 items-center gap-1 border-b border-border/50 bg-bg-primary px-2.5", children: [',
      '!hideHeaderStrip && /* shine-fe-v2-pane-strip-divider *//* shine-fe-v2-p0-pane-compact *//* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", "data-shine-pane-strip": "true", className: "flex h-8 flex-shrink-0 items-center gap-1 border-b border-border/50 bg-bg-primary px-2", children: [',
      '/* shine-fe-v2-p0-pane-compact */',
      'Slim secondary pane header strip height and tag with data-shine-pane-strip',
    ],
    [
      `  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", className: "flex items-center gap-1 px-3 py-1.5 border-b border-border bg-bg-primary select-none", children: [
    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-xs text-text-muted mr-2", children: label2 }),
    buttons2.map((btn2) => {
      const active = mode2 === btn2.id;
      return /* @__PURE__ */ jsxRuntimeExports.jsxs(
        "button",
        {
          type: "button",
          onClick: () => onChange(btn2.id),
          className: "flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors " + (active ? "bg-accent-blue/15 text-accent-blue" : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"),
          title: btn2.label,
          children: [
            btn2.icon,
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: btn2.label })
          ]
        },
        btn2.id
      );
    })
  ] });`,
      `  /* shine-fe-v2-p0-md-toolbar */return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", "data-shine-md-toolbar": "true", className: "flex items-center justify-between gap-2 px-2.5 py-1 border-b border-border bg-bg-primary select-none", children: [
    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[11px] font-medium text-text-muted tracking-wide", children: label2 }),
    /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "shine-md-segmented inline-flex items-center gap-0.5 p-0.5 rounded-lg", children: buttons2.map((btn2) => {
      const active = mode2 === btn2.id;
      return /* @__PURE__ */ jsxRuntimeExports.jsxs(
        "button",
        {
          type: "button",
          "data-active": active ? "true" : "false",
          onClick: () => onChange(btn2.id),
          className: "shine-md-seg-btn flex items-center gap-1 px-2 py-0.5 rounded-md text-[11.5px] transition-colors " + (active ? "is-active" : "text-text-secondary hover:text-text-primary"),
          title: btn2.label,
          children: [
            btn2.icon,
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: btn2.label })
          ]
        },
        btn2.id
      );
    }) })
  ] });`,
      '/* shine-fe-v2-p0-md-toolbar */',
      'Compact monochrome segmented toolbar for Markdown and HTML preview panes',
    ],
    // 14a. P1: Import structured ToolDetailUI & unified duration formatter
    [
      'let __shineWebLlmCtrlUI = null;\nfunction getShineWebLlmControlsUI() {\n  if (!__shineWebLlmCtrlUI) __shineWebLlmCtrlUI = createWebLlmControlsUI({ React: reactExports, jsx: jsxRuntimeExports.jsx, jsxs: jsxRuntimeExports.jsxs, language: () => instance.language });\n  return __shineWebLlmCtrlUI;\n}',
      '/* shine-fe-v2-p1-tool-detail-import */import { createToolDetailUI, formatUnifiedElapsed } from "./dev-tool-detail-format.mjs";\nlet __shineWebLlmCtrlUI = null;\nfunction getShineWebLlmControlsUI() {\n  if (!__shineWebLlmCtrlUI) __shineWebLlmCtrlUI = createWebLlmControlsUI({ React: reactExports, jsx: jsxRuntimeExports.jsx, jsxs: jsxRuntimeExports.jsxs, language: () => instance.language });\n  return __shineWebLlmCtrlUI;\n}\nlet __shineToolDetailUI = null;\nfunction getShineToolDetailUI() {\n  if (!__shineToolDetailUI) __shineToolDetailUI = createToolDetailUI({ jsxRuntimeExports });\n  return __shineToolDetailUI;\n}',
      '/* shine-fe-v2-p1-tool-detail-import */',
      'Import and memoize structured ToolDetailUI and formatUnifiedElapsed',
    ],
    // 14b. P1: Render structured patch diff / multi-line fields instead of escaped JSON wall in ToolUseBlock input
    [
      `      !hasCommandContext && Object.keys(effectiveToolInput).length > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "mb-3", children: [
        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-text-muted mb-1", children: t2("toolUse.inputParams") }),
        /* @__PURE__ */ jsxRuntimeExports.jsx("pre", { className: "text-text-secondary whitespace-pre-wrap break-all", children: inputPreview })
      ] }),`,
      `      /* shine-fe-v2-p1-tool-input */!hasCommandContext && Object.keys(effectiveToolInput).length > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "mb-3", children: [
        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-text-muted mb-1", children: t2("toolUse.inputParams") }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(getShineToolDetailUI().FormattedToolInput, { input: effectiveToolInput, fallbackText: inputPreview })
      ] }),`,
      '/* shine-fe-v2-p1-tool-input */',
      'Render structured patch diff and clean multiline fields for tool input params',
    ],
    // 14c. P1: Replace full-block screaming red text wall on hard errors with top Error Summary Banner + calm neutral body
    [
      '        /* shine-resilience-v7-benign-output-tone */ jsxRuntimeExports.jsx("pre", { className: `whitespace-pre-wrap break-all ${isHardError ? "text-accent-red" : "text-text-secondary"}`, children: displayResult })',
      '        /* shine-resilience-v7-benign-output-tone *//* shine-fe-v2-p1-tool-result */ jsxRuntimeExports.jsx(getShineToolDetailUI().FormattedToolResult, { text: displayResult, isHardError, hasCommandContext, zh: instance.language?.startsWith("zh") })',
      '/* shine-fe-v2-p1-tool-result */',
      'Use scannable Error Summary Banner plus neutral body text for tool results',
    ],
    // 14d. P1: Unify turn-completed elapsed time format with the turn header duration format
    [
      '      const elapsedLabel = elapsedSec !== null && elapsedSec > 0 ? (zh2 ? `用时 ${formatLiveElapsed(elapsedSec)}` : formatLiveElapsed(elapsedSec)) : "";',
      '      /* shine-fe-v2-p1-turn-elapsed */const elapsedLabel = elapsedSec !== null && elapsedSec > 0 ? (zh2 ? `用时 ${formatUnifiedElapsed(elapsedSec, true)}` : formatUnifiedElapsed(elapsedSec, false)) : "";',
      '/* shine-fe-v2-p1-turn-elapsed */',
      'Unify Chinese/English elapsed duration format in turn-completed footer',
    ],
    // 14e. P1: Hide "已到对话起点" badge on short fresh conversations (< 6 messages)
    [
      '                  !conversationLoadingOlder && conversationHasMore === false && messages2.length > 0 && visibleMessageWindow.start === 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-shine-conversation-origin": "true",',
      '                  /* shine-fe-v2-p1-origin-threshold */!conversationLoadingOlder && conversationHasMore === false && messages2.length >= 6 && visibleMessageWindow.start === 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-shine-conversation-origin": "true",',
      '/* shine-fe-v2-p1-origin-threshold */',
      'Only display start-of-conversation origin badge when transcript has 6+ messages',
    ],
    // 14f. P1: Flow attach button inside [data-composer-tools] so wrapped narrow-pane lines align flush-left without a bottom-left gap
    [
      `            /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "button",
              {
                type: "button",
                "data-testid": "composer-attach-file",
                disabled: isDisabled,
                onMouseDown: (e3) => {
                  e3.preventDefault();
                },
                onClick: () => { void handlePickAttachments(); },
                title: instance.language?.startsWith("zh") ? "添加文件或图片（输入正文时可插在光标处）" : "Attach files or images (inserts at cursor when typing)",
                "aria-label": instance.language?.startsWith("zh") ? "添加文件" : "Attach file",
                className: \`\${COMPOSER_CHIP_CLASS} \${COMPOSER_CHIP_IDLE_CLASS} disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0\`,
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(Paperclip, { size: 13 }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: instance.language?.startsWith("zh") ? "添加文件" : "Attach" })
                ]
              }
            ),
            (sessionId && onSkillClick && onSkillExecute || draft) && /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
              "data-composer-tools": true,
              children: /* @__PURE__ */ jsxRuntimeExports.jsx(
                  SessionToolbar,
                  {
                    sessionId,
                    draft,
                    onSkillClick,
                    onSkillExecute,
                    onSendPrompt,
                    onAddExpertMention: handleToolbarAddExpert,
                    onAddExpertTeamMention: handleToolbarAddExpertTeam,
                    selectedExpertIds,
                    deepThinking,
                    onToggleDeepThinking: toggleDeepThinking,
                    onOptimizePrompt: handleOptimize,
                    optimizeDisabled: isDisabled || !text2.trim(),
                    optimizing,
                    canUndoOptimize: originalText !== null,
                    onUndoOptimize: handleUndoOptimize,
                    onOpenSessionSearch,
                    onOpenPrototypePicker: void 0,
                    onOpenGoalCompose: !sessionId && draft?.onStartGoal ? enterGoalComposeMode : void 0
                  }
              )
            }),`,
      `            /* shine-fe-v2-p1-composer-wrap */((attachBtn) => (sessionId && onSkillClick && onSkillExecute || draft) ? /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
              "data-composer-tools": true,
              children: [
                attachBtn,
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  SessionToolbar,
                  {
                    sessionId,
                    draft,
                    onSkillClick,
                    onSkillExecute,
                    onSendPrompt,
                    onAddExpertMention: handleToolbarAddExpert,
                    onAddExpertTeamMention: handleToolbarAddExpertTeam,
                    selectedExpertIds,
                    deepThinking,
                    onToggleDeepThinking: toggleDeepThinking,
                    onOptimizePrompt: handleOptimize,
                    optimizeDisabled: isDisabled || !text2.trim(),
                    optimizing,
                    canUndoOptimize: originalText !== null,
                    onUndoOptimize: handleUndoOptimize,
                    onOpenSessionSearch,
                    onOpenPrototypePicker: void 0,
                    onOpenGoalCompose: !sessionId && draft?.onStartGoal ? enterGoalComposeMode : void 0
                  }
                )
              ]
            }) : attachBtn)(/* @__PURE__ */ jsxRuntimeExports.jsxs(
              "button",
              {
                type: "button",
                "data-testid": "composer-attach-file",
                disabled: isDisabled,
                onMouseDown: (e3) => {
                  e3.preventDefault();
                },
                onClick: () => { void handlePickAttachments(); },
                title: instance.language?.startsWith("zh") ? "添加文件或图片（输入正文时可插在光标处）" : "Attach files or images (inserts at cursor when typing)",
                "aria-label": instance.language?.startsWith("zh") ? "添加文件" : "Attach file",
                className: \`\${COMPOSER_CHIP_CLASS} \${COMPOSER_CHIP_IDLE_CLASS} disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0\`,
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(Paperclip, { size: 13 }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: instance.language?.startsWith("zh") ? "添加文件" : "Attach" })
                ]
              }
            )),`,
      '/* shine-fe-v2-p1-composer-wrap */',
      'Flow attach button inside [data-composer-tools] for flush-left narrow-pane wrapping',
    ],
    // 15a. Ensure clicking "副栏" on the unified canvas bar activates sessions surface before opening split-2
    [
      '            const ui2 = useUIStore.getState();\n            const ss2 = useSessionStore.getState();\n            const triggerSide = () => {\n              window.dispatchEvent(new KeyboardEvent("keydown", { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true, bubbles: true }));\n            };\n            toggleSplitPaneState({ uiState: ui2, sessionState: ss2, openSideChat: triggerSide });',
      '            /* shine-fe-v2-split-ensure-surface */const ui2 = useUIStore.getState();\n            const ss2 = useSessionStore.getState();\n            if (ui2.sessionDisplayMode !== "split-2") {\n              ensureSessionsSurfaceVisible();\n            }\n            const triggerSide = () => {\n              window.dispatchEvent(new KeyboardEvent("keydown", { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true, bubbles: true }));\n            };\n            toggleSplitPaneState({ uiState: ui2, sessionState: ss2, openSideChat: triggerSide });',
      '/* shine-fe-v2-split-ensure-surface */',
      'Ensure sessions surface is visible when opening split pane from unified canvas bar',
    ],
    // 15b. Allow SessionSplitView to open directly from New Session / Welcome Hero screen (previously blocked by early returns)
    [
      `  const content2 = (() => {
    if (showNewSessionEntry) return /* @__PURE__ */ jsxRuntimeExports.jsx(TerminalTabs, { showNewSessionEntry: true });
    if (shouldShowUnifiedEmptyHero) return /* @__PURE__ */ jsxRuntimeExports.jsx(NoviceHeroScreen, {});
    if (sessionDisplayMode === "columns-4") return /* @__PURE__ */ jsxRuntimeExports.jsx(SessionColumnsView, {});
    if (sessionDisplayMode === "split-2") return /* @__PURE__ */ jsxRuntimeExports.jsx(SessionSplitView, {});
    if (hasSessions) return /* @__PURE__ */ jsxRuntimeExports.jsx(TerminalTabs, {});
    return /* @__PURE__ */ jsxRuntimeExports.jsx(NoviceHeroScreen, {});
  })();
  const heroEntryStage = showNewSessionEntry || shouldShowUnifiedEmptyHero || !hasSessions;`,
      `  /* shine-fe-v2-split-from-hero */const content2 = (() => {
    if (sessionDisplayMode === "split-2") return /* @__PURE__ */ jsxRuntimeExports.jsx(SessionSplitView, { showNewSessionEntry: showNewSessionEntry || shouldShowUnifiedEmptyHero || !hasSessions });
    if (showNewSessionEntry) return /* @__PURE__ */ jsxRuntimeExports.jsx(TerminalTabs, { showNewSessionEntry: true });
    if (shouldShowUnifiedEmptyHero) return /* @__PURE__ */ jsxRuntimeExports.jsx(NoviceHeroScreen, {});
    if (sessionDisplayMode === "columns-4") return /* @__PURE__ */ jsxRuntimeExports.jsx(SessionColumnsView, {});
    if (hasSessions) return /* @__PURE__ */ jsxRuntimeExports.jsx(TerminalTabs, {});
    return /* @__PURE__ */ jsxRuntimeExports.jsx(NoviceHeroScreen, {});
  })();
  const heroEntryStage = sessionDisplayMode !== "split-2" && (showNewSessionEntry || shouldShowUnifiedEmptyHero || !hasSessions);`,
      '/* shine-fe-v2-split-from-hero */',
      'Allow split-2 SessionSplitView to open from empty welcome and new-session entry states',
    ],
    // 15c. Thread showNewSessionEntry into SessionSplitView primary pane & fall back cleanly when 0 active sessions
    [
      'const SessionSplitView = () => {',
      '/* shine-fe-v2-split-primary-prop */const SessionSplitView = ({ showNewSessionEntry = false } = {}) => {',
      '/* shine-fe-v2-split-primary-prop */',
      'Accept showNewSessionEntry prop in SessionSplitView',
    ],
    [
      '      "data-shine-split-pane": "primary",\n      className: `shine-split-pane h-full min-h-0 ${paneFocusClass("primary")}`,\n      onMouseDown: () => setFocusedSplitPane("primary"),\n      children: /* @__PURE__ */ jsxRuntimeExports.jsx(TerminalTabs, {})',
      '      "data-shine-split-pane": "primary",\n      className: `shine-split-pane h-full min-h-0 ${paneFocusClass("primary")}`,\n      onMouseDown: () => setFocusedSplitPane("primary"),\n      /* shine-fe-v2-split-primary-tabs */children: /* @__PURE__ */ jsxRuntimeExports.jsx(TerminalTabs, { showNewSessionEntry })',
      '/* shine-fe-v2-split-primary-tabs */',
      'Pass showNewSessionEntry into SessionSplitView primary TerminalTabs',
    ],
    [
      '    /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex-1 min-h-0 relative", children: showNewSessionEntry ? /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex flex-col h-full", children: [',
      '    /* shine-fe-v2-tabs-empty-fallback *//* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex-1 min-h-0 relative", children: (showNewSessionEntry || displaySessions.length === 0) ? /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex flex-col h-full", children: [',
      '/* shine-fe-v2-tabs-empty-fallback */',
      'Render new-session composer in TerminalTabs when displaySessions is empty inside split view',
    ],
    // 15d. Ensure clicking "副栏" focuses/activates main sessions pane, refreshes store state, and bypasses stale boundSession early returns
    [
      `            /* shine-fe-v2-split-ensure-surface */const ui2 = useUIStore.getState();
            const ss2 = useSessionStore.getState();
            if (ui2.sessionDisplayMode !== "split-2") {
              ensureSessionsSurfaceVisible();
            }
            const triggerSide = () => {
              window.dispatchEvent(new KeyboardEvent("keydown", { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true, bubbles: true }));
            };
            toggleSplitPaneState({ uiState: ui2, sessionState: ss2, openSideChat: triggerSide });`,
      `            /* shine-fe-v2-split-ensure-surface *//* shine-fe-v2-split-ensure-surface-v2 */const uiBefore = useUIStore.getState();
            if (uiBefore.sessionDisplayMode !== "split-2") {
              ensureSessionsSurfaceVisible();
              const uiMid = useUIStore.getState();
              const mainPane = uiMid.layoutSpec?.root ? listPanes(uiMid.layoutSpec.root).find((p2) => p2.id === MAIN_PANE_ID) : null;
              if (mainPane) {
                if (isPaneCollapsed(mainPane)) uiMid.setPaneCollapsed?.(MAIN_PANE_ID, false);
                if (mainPane.active !== "sessions" && mainPane.tabs.some((tb) => tb.kind === "sessions")) {
                  uiMid.setActiveSurfaceInPane?.(MAIN_PANE_ID, "sessions");
                }
                uiMid.setFocusedPane?.(MAIN_PANE_ID);
                if (mainPane.sessionId && !useSessionStore.getState().selectedSessionId) {
                  useSessionStore.getState().selectSession(mainPane.sessionId);
                }
              }
              if (uiMid.projectSidebarTab !== "sessions") {
                uiMid.setProjectSidebarTab?.("sessions");
              }
            }
            const ui2 = useUIStore.getState();
            const ss2 = useSessionStore.getState();
            const triggerSide = () => {
              window.dispatchEvent(new KeyboardEvent("keydown", { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true, bubbles: true }));
            };
            toggleSplitPaneState({ uiState: ui2, sessionState: ss2, openSideChat: triggerSide });`,
      '/* shine-fe-v2-split-ensure-surface-v2 */',
      'Activate main sessions pane and use fresh store state when toggling split-2',
    ],
    [
      `  const boundSession = boundSessionId ? sessions2.find((s2) => s2.id === boundSessionId) : null;
  const renderBound = !!boundSession && shouldRenderBoundSession(boundSession, temporaryTabId);
  if (!showNewSessionEntry && boundSession && renderBound) {
    return /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "h-full min-h-0", children: /* @__PURE__ */ jsxRuntimeExports.jsx(TerminalPanel, { sessionId: boundSession.id, syncSelectionOnClick: false }) });
  }
  if (!showNewSessionEntry && shouldShowSessionPaneEmpty(unboundFallback, sessions2.length)) {
    return /* @__PURE__ */ jsxRuntimeExports.jsx(SessionPaneEmptyState, {});
  }`,
      `  /* shine-fe-v2-split-bound-bypass */const boundSession = boundSessionId ? sessions2.find((s2) => s2.id === boundSessionId) : null;
  const renderBound = !!boundSession && shouldRenderBoundSession(boundSession, temporaryTabId);
  const allowSplitOverride = sessionDisplayMode === "split-2" && (unboundFallback !== "empty" || isFocusedPane);
  if (!allowSplitOverride && !showNewSessionEntry && boundSession && renderBound) {
    return /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "h-full min-h-0", children: /* @__PURE__ */ jsxRuntimeExports.jsx(TerminalPanel, { sessionId: boundSession.id, syncSelectionOnClick: false }) });
  }
  if (!allowSplitOverride && !showNewSessionEntry && shouldShowSessionPaneEmpty(unboundFallback, sessions2.length)) {
    return /* @__PURE__ */ jsxRuntimeExports.jsx(SessionPaneEmptyState, {});
  }`,
      '/* shine-fe-v2-split-bound-bypass */',
      'Allow split-2 SessionSplitView even when main pane has a persisted boundSessionId from preview/browser multi-pane layouts',
    ],
    [
      `function bindSessionToLandingPane(sessionId) {
  if (isPrototypeSession$1(useSessionStore.getState().sessions.find((s2) => s2.id === sessionId))) {
    return false;
  }
  const ui2 = useUIStore.getState();
  const spec = ui2.layoutSpec;`,
      `function bindSessionToLandingPane(sessionId) {
  if (isPrototypeSession$1(useSessionStore.getState().sessions.find((s2) => s2.id === sessionId))) {
    return false;
  }
  const ui2 = useUIStore.getState();
  /* shine-fe-v2-split-no-bind */if (ui2.sessionDisplayMode === "split-2") return false;
  const spec = ui2.layoutSpec;`,
      '/* shine-fe-v2-split-no-bind */',
      'Do not hijack sidebar session clicks via pane binding while split-2 mode is active',
    ],
    // 15e. Pass useUIStore into ShadowCheckpointsControl so it respects newSessionEntryActive cleanly
    [
      '  if (!__shineCheckpointsComp) __shineCheckpointsComp = createShadowCheckpointsUI({ reactExports, jsxRuntimeExports, useSessionStore, createPortal: reactDomExports.createPortal }).ShadowCheckpointsControl;',
      '  /* shine-fe-v2-cp-ui-store */if (!__shineCheckpointsComp) __shineCheckpointsComp = createShadowCheckpointsUI({ reactExports, jsxRuntimeExports, useSessionStore, useUIStore, createPortal: reactDomExports.createPortal }).ShadowCheckpointsControl;',
      '/* shine-fe-v2-cp-ui-store */',
      'Pass useUIStore into ShadowCheckpointsControl',
    ],
    // 16a. Import dev-side-ask.mjs selection quote / side-ask floating pill & message builder
    [
      '/* shine-fe-v2-p1-tool-detail-import */import { createToolDetailUI, formatUnifiedElapsed } from "./dev-tool-detail-format.mjs";',
      '/* shine-fe-v2-p1-tool-detail-import */import { createToolDetailUI, formatUnifiedElapsed } from "./dev-tool-detail-format.mjs";\n/* shine-fe-v2-side-ask-import */import { createSideAskSelectionUI, buildSideAskMessage, requestSideAskFocus } from "./dev-side-ask.mjs";\nlet __shineSelectionAskComp = null;\nfunction activateShineSessionsMainPane() {\n  ensureSessionsSurfaceVisible();\n  const uiMid = useUIStore.getState();\n  const mainPane = uiMid.layoutSpec?.root ? listPanes(uiMid.layoutSpec.root).find((p2) => p2.id === MAIN_PANE_ID) : null;\n  if (mainPane) {\n    if (isPaneCollapsed(mainPane)) uiMid.setPaneCollapsed?.(MAIN_PANE_ID, false);\n    if (mainPane.active !== "sessions" && mainPane.tabs.some((tb) => tb.kind === "sessions")) {\n      uiMid.setActiveSurfaceInPane?.(MAIN_PANE_ID, "sessions");\n    }\n    uiMid.setFocusedPane?.(MAIN_PANE_ID);\n    if (mainPane.sessionId && !useSessionStore.getState().selectedSessionId) {\n      useSessionStore.getState().selectSession(mainPane.sessionId);\n    }\n  }\n  if (uiMid.projectSidebarTab !== "sessions") {\n    uiMid.setProjectSidebarTab?.("sessions");\n  }\n}\nfunction getShineSelectionAskPopover() {\n  if (!__shineSelectionAskComp) __shineSelectionAskComp = createSideAskSelectionUI({ React: reactExports, jsxRuntime: jsxRuntimeExports, createPortal: reactDomExports.createPortal, useUIStore, useSessionStore, activateSessionsMainPane: activateShineSessionsMainPane, language: () => instance.language }).SelectionAskPopover;\n  return __shineSelectionAskComp;\n}',
      '/* shine-fe-v2-side-ask-import */',
      'Import SelectionAskPopover and side-ask helpers from dev-side-ask.mjs',
    ],
    // 16b. Mount SelectionAskPopover inside MainPanel so text selection works across all session transcripts
    [
      '  const mainContent = /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "relative h-full", children: [\n    /* @__PURE__ */ jsxRuntimeExports.jsx(LayoutPanes, {}),\n    /* @__PURE__ */ jsxRuntimeExports.jsx(MeetingPanel, {})\n  ] });',
      '  /* shine-fe-v2-side-ask-mount */const mainContent = /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "relative h-full", children: [\n    /* @__PURE__ */ jsxRuntimeExports.jsx(LayoutPanes, {}),\n    /* @__PURE__ */ jsxRuntimeExports.jsx(MeetingPanel, {}),\n    /* @__PURE__ */ jsxRuntimeExports.jsx(getShineSelectionAskPopover(), {})\n  ] });',
      '/* shine-fe-v2-side-ask-mount */',
      'Mount SelectionAskPopover inside MainPanel',
    ],
    // 16c. Wire direct-input "新建侧边提问" submission, useCtrlEnter, and header title in SessionSplitView
    [
      `  const secondaryHeaderExtra = /* @__PURE__ */ jsxRuntimeExports.jsx(SecondaryHeaderToolbar, {
    zh,
    secondarySession: secondarySession && !secondaryIsPrototype ? secondarySession : null,
    primarySessionId: selectedSessionId,
    candidates,
    canSendToPrimary: Boolean(latestSecondarySummary),
    onSendToPrimary: handleSendToPrimary,
    onSelectSession: handleSelectSecondary,
    onCreateContextSideChat: handleCreateContextSideChat,
    canCreateContextSideChat: Boolean(primarySession),
    onSwapPosition: () => setSplitSecondaryOnLeft(!splitSecondaryOnLeft),
    onSwapWithPrimary: swapWithPrimary,
    onCloseSecondary: closeSecondary,
    labels: { swapPosition: t2("split.swapPosition"), swapWithPrimary: t2("split.swapWithPrimary"), closeSecondary: t2("split.closeSecondary") }
  });
  const secondaryPane2 = /* @__PURE__ */ jsxRuntimeExports.jsx(Ve$1.Pane, { minSize: 280, preferredSize: "44%", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      "data-shine-split-pane": "secondary",
      className: \`shine-split-pane flex h-full min-h-0 flex-col \${secondaryBorderClass} \${paneFocusClass("secondary")}\`,
      onMouseDown: () => setFocusedSplitPane("secondary"),
      children: secondarySessionId && secondarySession && !secondaryIsPrototype ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "min-h-0 flex-1", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
        TerminalPanel,
        {
          sessionId: secondarySessionId,
          syncSelectionOnClick: false,
          headerExtra: secondaryHeaderExtra
        }
      ) }) : /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", className: "shine-split-empty-header flex h-11 flex-shrink-0 items-center justify-between px-4", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-split-header-label", children: t2("split.secondary") }),
          secondaryHeaderExtra
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(SplitEmptyWorkspace, {
          zh,
          primarySession,
          candidates,
          onSelectSession: handleSelectSecondary,
          onCreateContextSideChat: handleCreateContextSideChat,
          onCreateBlankSideChat: handleCreateBlankSideChat,
          canCreateContextSideChat: Boolean(primarySession)
        })
      ] })
    }
  ) }, "secondary");`,
      `  /* shine-fe-v2-side-ask-submit */const sideAskUseCtrlEnter = useSettingsStore((state2) => Boolean(state2.settings?.useCtrlEnter));
  const handleNewSideQuestion = () => {
    setSecondarySessionId(null);
    setFocusedSplitPane("secondary");
    requestSideAskFocus();
  };
  const handleSubmitSideQuestion = async ({ question = "", quote = "", anchorMessageId = "", syncContext = true } = {}) => {
    const messageBody = buildSideAskMessage({ quote, question, zh });
    if (!messageBody) return false;
    const primaryId = useSessionStore.getState().selectedSessionId;
    const src = primarySession;
    const cfg = src?.config || {};
    let contextAppend = "";
    if (syncContext && primaryId && src) {
      let history = Array.isArray(useSessionStore.getState().conversations?.[primaryId]) ? useSessionStore.getState().conversations[primaryId] : [];
      try {
        const full = await window.shineAI?.session?.getConversation?.(primaryId);
        if (Array.isArray(full) && full.length > 0) history = full;
      } catch {}
      const anchorIndex = anchorMessageId ? history.findIndex((m) => String(m.id) === String(anchorMessageId)) : -1;
      const scoped = anchorIndex >= 0 ? history.slice(0, anchorIndex + 1) : history;
      const anchor = [...scoped].reverse().find((m) => m && m.id && !m.isStreamingDraft);
      contextAppend = __shineBuildSideChatContext({
        sourceSessionId: primaryId,
        sourceSessionName: src?.name,
        anchorMessageId: anchor ? String(anchor.id) : "",
        messages: scoped
      });
    }
    const rawTitle = (String(question || "").trim() || String(quote || "").trim()).replace(/\\s+/g, " ");
    const now2 = new Date();
    const stamp = String(now2.getHours()).padStart(2, "0") + ":" + String(now2.getMinutes()).padStart(2, "0");
    const sessionTitle = rawTitle ? (rawTitle.length > 22 ? rawTitle.slice(0, 22) + "…" : rawTitle) : ((zh ? "侧边提问 " : "Side question ") + stamp);
    try {
      const created = await createSession({
        name: sessionTitle,
        workingDirectory: cfg.workingDirectory || "",
        workspaceId: cfg.workspaceId,
        providerId: src?.providerId || cfg.providerId,
        builtinModelId: cfg.builtinModelId || void 0,
        model: cfg.model || src?.model || void 0,
        autoAccept: cfg.autoAccept,
        permissionMode: cfg.permissionMode,
        worktreeEnabled: false,
        directoryAccessMode: cfg.directoryAccessMode,
        additionalDirectories: cfg.additionalDirectories,
        systemPromptAppend: contextAppend || void 0
      });
      if (!created) return false;
      const ssNow = useSessionStore.getState();
      if (primaryId && ssNow.selectedSessionId !== primaryId) ssNow.selectSession(primaryId);
      setSecondarySessionId(created);
      setSessionDisplayMode("split-2");
      setFocusedSplitPane("secondary");
      await useSessionStore.getState().sendMessage(created, messageBody);
      return true;
    } catch (err) {
      console.error("[侧边提问] 发送失败:", err);
      showToast?.(zh ? "发起侧边提问失败" : "Failed to send side question", "error");
      return false;
    }
  };
  const secondaryHeaderExtra = /* @__PURE__ */ jsxRuntimeExports.jsx(SecondaryHeaderToolbar, {
    zh,
    secondarySession: secondarySession && !secondaryIsPrototype ? secondarySession : null,
    primarySessionId: selectedSessionId,
    candidates,
    canSendToPrimary: Boolean(latestSecondarySummary),
    onSendToPrimary: handleSendToPrimary,
    onSelectSession: handleSelectSecondary,
    onNewSideQuestion: handleNewSideQuestion,
    onCreateContextSideChat: handleCreateContextSideChat,
    canCreateContextSideChat: Boolean(primarySession),
    onSwapPosition: () => setSplitSecondaryOnLeft(!splitSecondaryOnLeft),
    onSwapWithPrimary: swapWithPrimary,
    onCloseSecondary: closeSecondary,
    labels: { swapPosition: t2("split.swapPosition"), swapWithPrimary: t2("split.swapWithPrimary"), closeSecondary: t2("split.closeSecondary") }
  });
  const secondaryPane2 = /* @__PURE__ */ jsxRuntimeExports.jsx(Ve$1.Pane, { minSize: 280, preferredSize: "44%", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      "data-shine-split-pane": "secondary",
      className: \`shine-split-pane flex h-full min-h-0 flex-col \${secondaryBorderClass} \${paneFocusClass("secondary")}\`,
      onMouseDown: () => setFocusedSplitPane("secondary"),
      children: secondarySessionId && secondarySession && !secondaryIsPrototype ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "min-h-0 flex-1", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
        TerminalPanel,
        {
          sessionId: secondarySessionId,
          syncSelectionOnClick: false,
          headerExtra: secondaryHeaderExtra
        }
      ) }) : /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", className: "shine-split-empty-header flex h-11 flex-shrink-0 items-center justify-between px-4", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-split-header-label", children: zh ? "新建侧边提问" : "New side question" }),
          secondaryHeaderExtra
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(SplitEmptyWorkspace, {
          zh,
          primarySession,
          candidates,
          onSelectSession: handleSelectSecondary,
          onSubmitSideQuestion: handleSubmitSideQuestion,
          onCreateContextSideChat: handleCreateContextSideChat,
          onCreateBlankSideChat: handleCreateBlankSideChat,
          canCreateContextSideChat: Boolean(primarySession),
          useCtrlEnter: sideAskUseCtrlEnter
        })
      ] })
    }
  ) }, "secondary");`,
      '/* shine-fe-v2-side-ask-submit */',
      'Wire direct-input 新建侧边提问 composer and header into SessionSplitView',
    ],
    // 16d. Per-session side-ask ownership: hide side-ask threads from left sidebar & main tabs,
    // auto-follow when switching main sessions, and inject rich live current-session context.
    [
      '/* shine-fe-v2-side-ask-import */import { createSideAskSelectionUI, buildSideAskMessage, requestSideAskFocus } from "./dev-side-ask.mjs";',
      '/* shine-fe-v2-side-ask-import *//* shine-fe-v2-side-ask-scoped-import */import { createSideAskSelectionUI, buildSideAskMessage, buildCurrentSessionSideAskContext, requestSideAskFocus, isSideAskSession, listSideAskSessionsForParent, setSideAskSessionForParent, resolveSecondarySessionForPrimary, getPendingSideAskState, clearPendingSideAskQuote } from "./dev-side-ask.mjs";',
      '/* shine-fe-v2-side-ask-scoped-import */',
      'Import per-session side-ask helpers and rich context builder from dev-side-ask.mjs',
    ],
    [
      'function isTopLevelListSession(session2) {\n  if (isRetiredSessionHistory(session2)) return true;\n  return !isAgentChildSession(session2) && !session2.config?.workflowExecutionId && !session2.config?.workflowBuilderMode && !session2.config?.internal && !isButlerGoalSessionConfig(session2.config) && !isPrototypeSession$1(session2);\n}',
      'function isTopLevelListSession(session2) {\n  /* shine-fe-v2-side-ask-hide-sidebar */if (isSideAskSession(session2)) return false;\n  if (isRetiredSessionHistory(session2)) return true;\n  return !isAgentChildSession(session2) && !session2.config?.workflowExecutionId && !session2.config?.workflowBuilderMode && !session2.config?.internal && !isButlerGoalSessionConfig(session2.config) && !isPrototypeSession$1(session2);\n}',
      '/* shine-fe-v2-side-ask-hide-sidebar */',
      'Hide per-session side-ask threads from top-level sidebar list',
    ],
    [
      'function getActiveDisplayableSessions(sessions2, options2 = {}) {\n  const { focusedProjectKey, includePrototypeSessions = false } = options2;\n  return sessions2.filter((session2) => {\n    if (session2.status === "completed" || session2.status === "terminated") return false;\n    if (isTeamRelatedSession(session2)) return false;',
      'function getActiveDisplayableSessions(sessions2, options2 = {}) {\n  const { focusedProjectKey, includePrototypeSessions = false } = options2;\n  return sessions2.filter((session2) => {\n    /* shine-fe-v2-side-ask-hide-tabs */if (isSideAskSession(session2)) return false;\n    if (session2.status === "completed" || session2.status === "terminated") return false;\n    if (isTeamRelatedSession(session2)) return false;',
      '/* shine-fe-v2-side-ask-hide-tabs */',
      'Hide per-session side-ask threads from main session tabs',
    ],
    [
      `  const handleSelectSecondary = (id2) => {
    if (!id2) return;
    if (selectedSessionId === id2) {
      setFocusedSplitPane("primary");
      return;
    }
    setSecondarySessionId(id2);
    setFocusedSplitPane("secondary");
  };`,
      `  /* shine-fe-v2-side-ask-follow */const handleSelectSecondary = (id2) => {
    if (!id2) return;
    if (selectedSessionId === id2) {
      setFocusedSplitPane("primary");
      return;
    }
    if (selectedSessionId) setSideAskSessionForParent(selectedSessionId, id2);
    setSecondarySessionId(id2);
    setFocusedSplitPane("secondary");
  };
  const prevPrimaryRef = reactExports.useRef(void 0);
  reactExports.useEffect(() => {
    const prevPrimary = prevPrimaryRef.current;
    prevPrimaryRef.current = selectedSessionId;
    if (!selectedSessionId) {
      if (secondarySessionId) setSecondarySessionId(null);
      return;
    }
    const pendingNow = getPendingSideAskState();
    const hasPendingQuoteForPrimary = Boolean(
      pendingNow.quote && (!pendingNow.sourceSessionId || pendingNow.sourceSessionId === selectedSessionId)
    );
    if (prevPrimary !== void 0 && prevPrimary !== selectedSessionId && pendingNow.sourceSessionId && pendingNow.sourceSessionId !== selectedSessionId) {
      clearPendingSideAskQuote();
    }
    if (prevPrimary === selectedSessionId) return;
    const nextSecondary = resolveSecondarySessionForPrimary({
      primarySessionId: selectedSessionId,
      sessions: sessionsAll,
      currentSecondaryId: secondarySessionId,
      hasPendingQuoteForPrimary
    });
    if (nextSecondary !== secondarySessionId) {
      setSecondarySessionId(nextSecondary);
    }
  }, [selectedSessionId, sessionsAll, secondarySessionId, setSecondarySessionId]);`,
      '/* shine-fe-v2-side-ask-follow */',
      'Bind secondary side-ask pane to current primary session and auto-follow on main session switches',
    ],
    [
      `  /* shine-fe-v2-side-ask-submit */const sideAskUseCtrlEnter = useSettingsStore((state2) => Boolean(state2.settings?.useCtrlEnter));
  const handleNewSideQuestion = () => {
    setSecondarySessionId(null);
    setFocusedSplitPane("secondary");
    requestSideAskFocus();
  };
  const handleSubmitSideQuestion = async ({ question = "", quote = "", anchorMessageId = "", syncContext = true } = {}) => {
    const messageBody = buildSideAskMessage({ quote, question, zh });
    if (!messageBody) return false;
    const primaryId = useSessionStore.getState().selectedSessionId;
    const src = primarySession;
    const cfg = src?.config || {};
    let contextAppend = "";
    if (syncContext && primaryId && src) {
      let history = Array.isArray(useSessionStore.getState().conversations?.[primaryId]) ? useSessionStore.getState().conversations[primaryId] : [];
      try {
        const full = await window.shineAI?.session?.getConversation?.(primaryId);
        if (Array.isArray(full) && full.length > 0) history = full;
      } catch {}
      const anchorIndex = anchorMessageId ? history.findIndex((m) => String(m.id) === String(anchorMessageId)) : -1;
      const scoped = anchorIndex >= 0 ? history.slice(0, anchorIndex + 1) : history;
      const anchor = [...scoped].reverse().find((m) => m && m.id && !m.isStreamingDraft);
      contextAppend = __shineBuildSideChatContext({
        sourceSessionId: primaryId,
        sourceSessionName: src?.name,
        anchorMessageId: anchor ? String(anchor.id) : "",
        messages: scoped
      });
    }
    const rawTitle = (String(question || "").trim() || String(quote || "").trim()).replace(/\\s+/g, " ");
    const now2 = new Date();
    const stamp = String(now2.getHours()).padStart(2, "0") + ":" + String(now2.getMinutes()).padStart(2, "0");
    const sessionTitle = rawTitle ? (rawTitle.length > 22 ? rawTitle.slice(0, 22) + "…" : rawTitle) : ((zh ? "侧边提问 " : "Side question ") + stamp);
    try {
      const created = await createSession({
        name: sessionTitle,
        workingDirectory: cfg.workingDirectory || "",
        workspaceId: cfg.workspaceId,
        providerId: src?.providerId || cfg.providerId,
        builtinModelId: cfg.builtinModelId || void 0,
        model: cfg.model || src?.model || void 0,
        autoAccept: cfg.autoAccept,
        permissionMode: cfg.permissionMode,
        worktreeEnabled: false,
        directoryAccessMode: cfg.directoryAccessMode,
        additionalDirectories: cfg.additionalDirectories,
        systemPromptAppend: contextAppend || void 0
      });
      if (!created) return false;
      const ssNow = useSessionStore.getState();
      if (primaryId && ssNow.selectedSessionId !== primaryId) ssNow.selectSession(primaryId);
      setSecondarySessionId(created);
      setSessionDisplayMode("split-2");
      setFocusedSplitPane("secondary");
      await useSessionStore.getState().sendMessage(created, messageBody);
      return true;
    } catch (err) {
      console.error("[侧边提问] 发送失败:", err);
      showToast?.(zh ? "发起侧边提问失败" : "Failed to send side question", "error");
      return false;
    }
  };
  const secondaryHeaderExtra = /* @__PURE__ */ jsxRuntimeExports.jsx(SecondaryHeaderToolbar, {
    zh,
    secondarySession: secondarySession && !secondaryIsPrototype ? secondarySession : null,
    primarySessionId: selectedSessionId,
    candidates,
    canSendToPrimary: Boolean(latestSecondarySummary),
    onSendToPrimary: handleSendToPrimary,
    onSelectSession: handleSelectSecondary,
    onNewSideQuestion: handleNewSideQuestion,
    onCreateContextSideChat: handleCreateContextSideChat,
    canCreateContextSideChat: Boolean(primarySession),
    onSwapPosition: () => setSplitSecondaryOnLeft(!splitSecondaryOnLeft),
    onSwapWithPrimary: swapWithPrimary,
    onCloseSecondary: closeSecondary,
    labels: { swapPosition: t2("split.swapPosition"), swapWithPrimary: t2("split.swapWithPrimary"), closeSecondary: t2("split.closeSecondary") }
  });
  const secondaryPane2 = /* @__PURE__ */ jsxRuntimeExports.jsx(Ve$1.Pane, { minSize: 280, preferredSize: "44%", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      "data-shine-split-pane": "secondary",
      className: \`shine-split-pane flex h-full min-h-0 flex-col \${secondaryBorderClass} \${paneFocusClass("secondary")}\`,
      onMouseDown: () => setFocusedSplitPane("secondary"),
      children: secondarySessionId && secondarySession && !secondaryIsPrototype ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "min-h-0 flex-1", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
        TerminalPanel,
        {
          sessionId: secondarySessionId,
          syncSelectionOnClick: false,
          headerExtra: secondaryHeaderExtra
        }
      ) }) : /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", className: "shine-split-empty-header flex h-11 flex-shrink-0 items-center justify-between px-4", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-split-header-label", children: zh ? "新建侧边提问" : "New side question" }),
          secondaryHeaderExtra
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(SplitEmptyWorkspace, {
          zh,
          primarySession,
          candidates,
          onSelectSession: handleSelectSecondary,
          onSubmitSideQuestion: handleSubmitSideQuestion,
          onCreateContextSideChat: handleCreateContextSideChat,
          onCreateBlankSideChat: handleCreateBlankSideChat,
          canCreateContextSideChat: Boolean(primarySession),
          useCtrlEnter: sideAskUseCtrlEnter
        })
      ] })
    }
  ) }, "secondary");`,
      `  /* shine-fe-v2-side-ask-submit *//* shine-fe-v2-side-ask-scoped-submit */const sideAskUseCtrlEnter = useSettingsStore((state2) => Boolean(state2.settings?.useCtrlEnter));
  const primaryMessages = useSessionStore((s2) => selectedSessionId ? s2.conversations[selectedSessionId] : void 0);
  const primaryMessageCount = reactExports.useMemo(
    () => (Array.isArray(primaryMessages) ? primaryMessages.filter((m) => m && (m.role === "user" || (m.role === "assistant" && !m.isThinking && !m.fileChange)) && typeof m.content === "string" && m.content.trim()).length : 0),
    [primaryMessages]
  );
  const sessionSideAsks = reactExports.useMemo(
    () => listSideAskSessionsForParent(sessionsAll, selectedSessionId),
    [sessionsAll, selectedSessionId]
  );
  const handleNewSideQuestion = () => {
    if (selectedSessionId) setSideAskSessionForParent(selectedSessionId, null);
    setSecondarySessionId(null);
    setFocusedSplitPane("secondary");
    requestSideAskFocus();
  };
  const handleSubmitSideQuestion = async ({ question = "", quote = "", anchorMessageId = "" } = {}) => {
    const messageBody = buildSideAskMessage({ quote, question, zh });
    if (!messageBody) return false;
    const primaryId = useSessionStore.getState().selectedSessionId;
    const src = primarySession;
    const cfg = src?.config || {};
    let contextAppend = "";
    if (primaryId && src) {
      let history = Array.isArray(useSessionStore.getState().conversations?.[primaryId]) ? useSessionStore.getState().conversations[primaryId] : [];
      try {
        const full = await window.shineAI?.session?.getConversation?.(primaryId);
        if (Array.isArray(full) && full.length > 0) history = full;
      } catch {}
      contextAppend = buildCurrentSessionSideAskContext({
        session: src,
        sourceSessionId: primaryId,
        sourceSessionName: src?.name,
        messages: history,
        anchorMessageId
      });
    }
    const rawTitle = (String(question || "").trim() || String(quote || "").trim()).replace(/\\s+/g, " ");
    const now2 = new Date();
    const stamp = String(now2.getHours()).padStart(2, "0") + ":" + String(now2.getMinutes()).padStart(2, "0");
    const sessionTitle = rawTitle ? (rawTitle.length > 22 ? rawTitle.slice(0, 22) + "…" : rawTitle) : ((zh ? "侧边提问 " : "Side question ") + stamp);
    try {
      const created = await createSession({
        name: sessionTitle,
        workingDirectory: cfg.workingDirectory || "",
        workspaceId: cfg.workspaceId,
        providerId: src?.providerId || cfg.providerId,
        builtinModelId: cfg.builtinModelId || void 0,
        model: cfg.model || src?.model || void 0,
        autoAccept: cfg.autoAccept,
        permissionMode: cfg.permissionMode,
        worktreeEnabled: false,
        directoryAccessMode: cfg.directoryAccessMode,
        additionalDirectories: cfg.additionalDirectories,
        systemPromptAppend: contextAppend || void 0,
        metadata: primaryId ? { sideAsk: true, sideAskParentSessionId: primaryId, sideAskParentName: src?.name || "" } : { sideAsk: true }
      });
      if (!created) return false;
      const ssNow = useSessionStore.getState();
      if (primaryId && ssNow.selectedSessionId !== primaryId) ssNow.selectSession(primaryId);
      if (primaryId) setSideAskSessionForParent(primaryId, created);
      setSecondarySessionId(created);
      setSessionDisplayMode("split-2");
      setFocusedSplitPane("secondary");
      await useSessionStore.getState().sendMessage(created, messageBody);
      return true;
    } catch (err) {
      console.error("[侧边提问] 发送失败:", err);
      showToast?.(zh ? "发起侧边提问失败" : "Failed to send side question", "error");
      return false;
    }
  };
  const secondaryHeaderExtra = /* @__PURE__ */ jsxRuntimeExports.jsx(SecondaryHeaderToolbar, {
    zh,
    secondarySession: secondarySession && !secondaryIsPrototype ? secondarySession : null,
    primarySessionId: selectedSessionId,
    sessionSideAsks,
    candidates,
    canSendToPrimary: Boolean(latestSecondarySummary),
    onSendToPrimary: handleSendToPrimary,
    onSelectSession: handleSelectSecondary,
    onNewSideQuestion: handleNewSideQuestion,
    onCreateContextSideChat: handleCreateContextSideChat,
    canCreateContextSideChat: Boolean(primarySession),
    onSwapPosition: () => setSplitSecondaryOnLeft(!splitSecondaryOnLeft),
    onSwapWithPrimary: swapWithPrimary,
    onCloseSecondary: closeSecondary,
    labels: { swapPosition: t2("split.swapPosition"), swapWithPrimary: t2("split.swapWithPrimary"), closeSecondary: t2("split.closeSecondary") }
  });
  const secondaryPane2 = /* @__PURE__ */ jsxRuntimeExports.jsx(Ve$1.Pane, { minSize: 280, preferredSize: "44%", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      "data-shine-split-pane": "secondary",
      className: \`shine-split-pane flex h-full min-h-0 flex-col \${secondaryBorderClass} \${paneFocusClass("secondary")}\`,
      onMouseDown: () => setFocusedSplitPane("secondary"),
      children: secondarySessionId && secondarySession && !secondaryIsPrototype ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "min-h-0 flex-1", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
        TerminalPanel,
        {
          sessionId: secondarySessionId,
          syncSelectionOnClick: false,
          headerExtra: secondaryHeaderExtra
        }
      ) }) : /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "chrome", className: "shine-split-empty-header flex h-11 flex-shrink-0 items-center justify-between px-4", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-split-header-label", children: zh ? "新建侧边提问" : "New side question" }),
          secondaryHeaderExtra
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(SplitEmptyWorkspace, {
          zh,
          primarySession,
          primaryMessageCount,
          candidates,
          onSelectSession: handleSelectSecondary,
          onSubmitSideQuestion: handleSubmitSideQuestion,
          onCreateContextSideChat: handleCreateContextSideChat,
          onCreateBlankSideChat: handleCreateBlankSideChat,
          canCreateContextSideChat: Boolean(primarySession),
          useCtrlEnter: sideAskUseCtrlEnter
        })
      ] })
    }
  ) }, "secondary");`,
      '/* shine-fe-v2-side-ask-scoped-submit */',
      'Always inject rich current-session context and tag side-ask sessions to their parent primary session',
    ],
    // 16e. Harden per-session side-ask isolation across createSession, NoviceHeroScreen,
    // getDisplayableSessionTabs, Ctrl+Shift+S handleNewSideChat, and cold-boot hydration.
    [
      '      if (result2?.sessionId) {\n        if (!bindSessionToLandingPane(result2.sessionId)) {\n          placeSessionInFocusedPane(result2.sessionId);\n        }',
      '      /* shine-fe-v2-side-ask-no-hijack */if (result2?.sessionId) {\n        if (!config2?.metadata?.sideAsk && !bindSessionToLandingPane(result2.sessionId)) {\n          placeSessionInFocusedPane(result2.sessionId);\n        }',
      '/* shine-fe-v2-side-ask-no-hijack */',
      'Prevent side-ask session creation from hijacking primary selectedSessionId or focused pane',
    ],
    [
      '  const topLevelSessions = reactExports.useMemo(() => {\n    return sessions2.filter((session2) => !session2.config?.parentSessionId).slice().sort((a2, b2) => new Date(b2.startedAt).getTime() - new Date(a2.startedAt).getTime());\n  }, [sessions2]);',
      '  /* shine-fe-v2-side-ask-hide-hero */const topLevelSessions = reactExports.useMemo(() => {\n    return sessions2.filter((session2) => !session2.config?.parentSessionId && !isSideAskSession(session2)).slice().sort((a2, b2) => new Date(b2.startedAt).getTime() - new Date(a2.startedAt).getTime());\n  }, [sessions2]);',
      '/* shine-fe-v2-side-ask-hide-hero */',
      'Exclude side-ask threads from NoviceHeroScreen topLevelSessions continue target',
    ],
    [
      '  if (!temporarySession || isTeamRelatedSession(temporarySession) || !includePrototypeSessions && isPrototypeSession$1(temporarySession) && !isRetiredSessionHistory(temporarySession)) {',
      '  /* shine-fe-v2-side-ask-hide-temptab */if (!temporarySession || isSideAskSession(temporarySession) || isTeamRelatedSession(temporarySession) || !includePrototypeSessions && isPrototypeSession$1(temporarySession) && !isRetiredSessionHistory(temporarySession)) {',
      '/* shine-fe-v2-side-ask-hide-temptab */',
      'Exclude side-ask threads from getDisplayableSessionTabs temporaryTabId',
    ],
    [
      '  const prevPrimaryRef = reactExports.useRef(void 0);\n  reactExports.useEffect(() => {\n    const prevPrimary = prevPrimaryRef.current;\n    prevPrimaryRef.current = selectedSessionId;',
      '  const prevPrimaryRef = reactExports.useRef(void 0);\n  reactExports.useEffect(() => {\n    /* shine-fe-v2-side-ask-follow-hydrate */if (selectedSessionId && sessionsAll.length === 0) return;\n    const prevPrimary = prevPrimaryRef.current;\n    prevPrimaryRef.current = selectedSessionId;',
      '/* shine-fe-v2-side-ask-follow-hydrate */',
      'Wait for sessions hydration before locking prevPrimaryRef in SessionSplitView',
    ],
    [
      `  if (ui2.secondarySessionId === sessionId) {
    ui2.setFocusedSplitPane("secondary");
    return;
  }
  if (ui2.focusedSplitPane === "secondary") {
    ui2.setSecondarySessionId(sessionId);
    return;
  }
  session2.selectSession(sessionId);
  if (ui2.secondarySessionId === sessionId) {
    ui2.setSecondarySessionId(null);
  }`,
      `  /* shine-fe-v2-side-ask-primary-nav */session2.selectSession(sessionId);
  ui2.setFocusedSplitPane("primary");
  if (ui2.secondarySessionId === sessionId) {
    ui2.setSecondarySessionId(null);
  }`,
      '/* shine-fe-v2-side-ask-primary-nav */',
      'Route sidebar and new-session navigation to the primary pane so side-ask automatically follows the active main conversation',
    ],
    // 17. Perf: prevent MessageNavRail from rebinding scroll listeners on every streaming delta
    //     and throttle getBoundingClientRect() layout reads to avoid 30fps forced reflow jank
    [
      `  /* shine-fe-v2-navrail */reactExports.useEffect(() => {
    const container = scrollContainerRef?.current;
    if (!container || ticks2.length < 3) return;
    let rafId = null;
    const syncActive = () => {
      rafId = null;
      const cRect = container.getBoundingClientRect();
      const anchorY = cRect.top + cRect.height * 0.35;
      let bestId = null;
      let bestDist = Infinity;
      for (const item of ticks2) {
        const el2 = container.querySelector(\`[data-message-id="\${escapeSelectorValue(item.id)}"]\`);
        if (!el2) continue;
        const dist = Math.abs(el2.getBoundingClientRect().top - anchorY);
        if (dist < bestDist) { bestDist = dist; bestId = item.id; }
      }
      if (bestId) setActiveId((prev) => (prev === bestId ? prev : bestId));
    };
    const onScroll = () => { if (rafId == null) rafId = requestAnimationFrame(syncActive); };
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => { container.removeEventListener("scroll", onScroll); if (rafId != null) cancelAnimationFrame(rafId); };
  }, [scrollContainerRef, ticks2]);`,
      `  /* shine-fe-v2-navrail *//* shine-fe-v2-navrail-perf */const navTicksKey = ticks2.map((item) => item.id).join("\\0");
  const navTicksRef = reactExports.useRef(ticks2);
  navTicksRef.current = ticks2;
  reactExports.useEffect(() => {
    const container = scrollContainerRef?.current;
    if (!container || navTicksRef.current.length < 3) return;
    let rafId = null;
    let throttleTimer = null;
    let lastRunAt = 0;
    const nodeCache = /* @__PURE__ */ new Map();
    const syncActive = () => {
      rafId = null;
      lastRunAt = Date.now();
      const liveTicks = navTicksRef.current;
      if (liveTicks.length < 3) return;
      const cRect = container.getBoundingClientRect();
      const anchorY = cRect.top + cRect.height * 0.35;
      let bestId = null;
      let bestDist = Infinity;
      for (const item of liveTicks) {
        let el2 = nodeCache.get(item.id);
        if (!el2 || !el2.isConnected) {
          el2 = container.querySelector(\`[data-message-id="\${escapeSelectorValue(item.id)}"]\`);
          if (el2) nodeCache.set(item.id, el2);
        }
        if (!el2) continue;
        const dist = Math.abs(el2.getBoundingClientRect().top - anchorY);
        if (dist < bestDist) { bestDist = dist; bestId = item.id; }
      }
      if (bestId) setActiveId((prev) => (prev === bestId ? prev : bestId));
    };
    const scheduleSync = () => {
      if (rafId != null || throttleTimer != null) return;
      const wait = Math.max(0, 180 - (Date.now() - lastRunAt));
      if (wait === 0) {
        rafId = requestAnimationFrame(syncActive);
      } else {
        throttleTimer = setTimeout(() => {
          throttleTimer = null;
          if (rafId == null) rafId = requestAnimationFrame(syncActive);
        }, wait);
      }
    };
    container.addEventListener("scroll", scheduleSync, { passive: true });
    return () => {
      container.removeEventListener("scroll", scheduleSync);
      if (throttleTimer != null) clearTimeout(throttleTimer);
      if (rafId != null) cancelAnimationFrame(rafId);
    };
  }, [scrollContainerRef, navTicksKey]);`,
      '/* shine-fe-v2-navrail-perf */',
      'Debounce MessageNavRail scroll active tracking and stabilize listener dependencies across streaming deltas',
    ],
    // 17a. Import Antigravity-style Unified Preview & Browser Workbench (`dev-unified-preview.mjs`)
    [
      '/* shine-fe-v2-side-ask-import *//* shine-fe-v2-side-ask-scoped-import */import { createSideAskSelectionUI, buildSideAskMessage, buildCurrentSessionSideAskContext, requestSideAskFocus, isSideAskSession, listSideAskSessionsForParent, setSideAskSessionForParent, resolveSecondarySessionForPrimary, getPendingSideAskState, clearPendingSideAskQuote } from "./dev-side-ask.mjs";',
      '/* shine-fe-v2-side-ask-import *//* shine-fe-v2-side-ask-scoped-import */import { createSideAskSelectionUI, buildSideAskMessage, buildCurrentSessionSideAskContext, requestSideAskFocus, isSideAskSession, listSideAskSessionsForParent, setSideAskSessionForParent, resolveSecondarySessionForPrimary, getPendingSideAskState, clearPendingSideAskQuote } from "./dev-side-ask.mjs";\n/* shine-fe-v2-unified-preview-import */import { createUnifiedPreviewUI, isUnifiedPreviewKind, isPureUnifiedPreviewPane, dedupeUnifiedPaneTabs, resolveToggleUnifiedPaneAction, notifyUnifiedSurfaceIntent } from "./dev-unified-preview.mjs";\nlet __shineUnifiedPreviewUI = null;\nfunction getShineUnifiedPreviewUI() {\n  if (!__shineUnifiedPreviewUI) {\n    __shineUnifiedPreviewUI = createUnifiedPreviewUI({\n      React: reactExports,\n      jsxRuntime: jsxRuntimeExports,\n      useUIStore,\n      useFileTabStore,\n      useFileManagerStore,\n      useSessionStore,\n      FilePane,\n      BrowserPaneHost,\n      FileIcon,\n      ContextMenu: ContextMenu$2,\n      Icons: {\n        PanelRightOpen,\n        Globe,\n        Plus: Plus$1,\n        X: X$1,\n        ChevronsRight,\n        Maximize2,\n        FolderTree,\n        FolderOpen,\n        Copy,\n        SquareX,\n        RefreshCw,\n        ExternalLink,\n        Circle\n      },\n      getBrowserBridge,\n      filterTabsForSession,\n      collectSessionFamilyIds,\n      countOtherSessionTabs,\n      useEmbeddedBrowserSuppression,\n      openInBuiltinBrowser,\n      toPlatformShortcutLabel,\n      getLanguage: () => instance.language,\n      tFileManager: (key, opts) => instance.t(`fileManager:${key}`, opts),\n      tKanban: (key, opts) => instance.t(`kanban:${key}`, opts)\n    });\n  }\n  return __shineUnifiedPreviewUI;\n}',
      '/* shine-fe-v2-unified-preview-import */',
      'Import and memoize Antigravity-style UnifiedPreviewUI module',
    ],
    // 17b. Broadcast unified surface intent whenever openViewBesideMain targets files or browser
    [
      '  openViewBesideMain: (content2, dir = "row") => {\n    set2((state2) => {',
      '  openViewBesideMain: (content2, dir = "row") => {\n    /* shine-fe-v2-unified-open-intent */if (content2 === "files") notifyUnifiedSurfaceIntent("file");\n    else if (content2 === "browser") notifyUnifiedSurfaceIntent("browser", { allowBlank: true });\n    set2((state2) => {',
      '/* shine-fe-v2-unified-open-intent */',
      'Emit unified workbench surface intent when openViewBesideMain opens files or browser',
    ],
    // 17c. Suppress duplicate inner FileTabs when FilePane is hosted inside UnifiedPreviewWorkbench
    [
      'function FilePane() {\n  const { t: t2 } = useTranslation("fileManager");\n  const { tabs: tabs2, activeTabId } = useFileTabStore();\n  const mountedTabsRef = reactExports.useRef(/* @__PURE__ */ new Set());\n  if (activeTabId) mountedTabsRef.current.add(activeTabId);\n  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "shell", className: "h-full flex flex-col bg-bg-primary", children: [\n    /* @__PURE__ */ jsxRuntimeExports.jsx(FileTabs, {}),',
      'function FilePane() {\n  /* shine-fe-v2-unified-filepane */const __unifiedHost = getShineUnifiedPreviewUI().useUnifiedPreviewHost();\n  const { t: t2 } = useTranslation("fileManager");\n  const { tabs: tabs2, activeTabId } = useFileTabStore();\n  const mountedTabsRef = reactExports.useRef(/* @__PURE__ */ new Set());\n  if (activeTabId) mountedTabsRef.current.add(activeTabId);\n  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "shell", className: "h-full flex flex-col bg-bg-primary", children: [\n    !__unifiedHost?.hideTabStrip && /* @__PURE__ */ jsxRuntimeExports.jsx(FileTabs, {}),',
      '/* shine-fe-v2-unified-filepane */',
      'Hide inner FileTabs strip when FilePane is hosted inside UnifiedPreviewWorkbench',
    ],
    // 17d. Bridge BrowserPaneHost occlusion suppression, session scope, actions, and tab-strip hiding to UnifiedPreviewWorkbench
    [
      '  ] }) : void 0;\n  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "shell", "data-shine-browser-pane": "true", className: "flex h-full min-h-0 flex-col bg-bg-primary", children: [\n    /* @__PURE__ */ jsxRuntimeExports.jsx(\n      BrowserTabStrip,',
      '  ] }) : void 0;\n  /* shine-fe-v2-unified-browserhost */const __unifiedHost = getShineUnifiedPreviewUI().useUnifiedPreviewHost();\n  useEmbeddedBrowserSuppression(Boolean(__unifiedHost?.suppressBrowser));\n  reactExports.useEffect(() => {\n    if (__unifiedHost?.scopeMode && __unifiedHost.scopeMode !== tabScopeMode) {\n      setTabScopeMode(__unifiedHost.scopeMode);\n    }\n  }, [__unifiedHost?.scopeMode]);\n  reactExports.useEffect(() => {\n    if (__unifiedHost?.setScopeMode && tabScopeMode !== __unifiedHost.scopeMode) {\n      __unifiedHost.setScopeMode(tabScopeMode);\n    }\n  }, [tabScopeMode]);\n  reactExports.useEffect(() => {\n    __unifiedHost?.reportBrowserHost?.({\n      aiActiveTabIds,\n      canReopenClosed,\n      zoomFactor,\n      canZoom,\n      actions: {\n        createTab,\n        activateTab,\n        closeTab,\n        openUrl,\n        reloadTab,\n        duplicateTab,\n        closeOtherTabs,\n        closeTabsToRight,\n        reopenClosedTab,\n        takeoverTab,\n        resetZoom\n      }\n    });\n  }, [__unifiedHost, aiActiveTabIds, canReopenClosed, zoomFactor, canZoom, createTab, activateTab, closeTab, openUrl, reloadTab, duplicateTab, closeOtherTabs, closeTabsToRight, reopenClosedTab, takeoverTab, resetZoom]);\n  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "shell", "data-shine-browser-pane": "true", className: "flex h-full min-h-0 flex-col bg-bg-primary", children: [\n    !__unifiedHost?.hideTabStrip && /* @__PURE__ */ jsxRuntimeExports.jsx(\n      BrowserTabStrip,',
      '/* shine-fe-v2-unified-browserhost */',
      'Connect BrowserPaneHost occlusion, scope sync, and tab-strip hiding to UnifiedPreviewWorkbench',
    ],
    // 17e. PaneContainer: hide redundant outer strip on pure unified preview panes, deduplicate files+browser into one UnifiedPreviewWorkbench, and unify fallback toggle
    [
      '  const hasSessionsTab = items.some((item) => item.kind === "sessions");\n  const hideHeaderStrip = /* shine-fe-v2-single-canvas-header */hasSessionsTab && pane2.active === "sessions";',
      '  const hasSessionsTab = items.some((item) => item.kind === "sessions");\n  /* shine-fe-v2-unified-pane-strip */const isPureUnifiedPane = isPureUnifiedPreviewPane(pane2);\n  const hideHeaderStrip = /* shine-fe-v2-single-canvas-header */(hasSessionsTab && pane2.active === "sessions") || isPureUnifiedPane;',
      '/* shine-fe-v2-unified-pane-strip */',
      'Hide duplicate outer pane strip on pure unified preview secondary panes',
    ],
    [
      `          hasSessionsTab && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
            "data-testid": "session-sidepane-toggles",
            className: "shine-sidepane-toggles mr-1",
            children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                type: "button",
                "data-testid": "toggle-preview-pane",
                "aria-pressed": previewPaneActive,
                title: instance.language?.startsWith("zh") ? "打开或收起右侧本地文件预览栏（代码 / 文档 / 图片 / HTML）" : "Toggle local file Preview pane",
                onClick: () => toggleRightSurface("files"),
                className: \`shine-sidepane-toggle-btn \${previewPaneActive ? "is-active" : ""}\`,
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(PanelRightOpen, { size: 12.5 }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: instance.language?.startsWith("zh") ? "预览" : "Preview" })
                ]
              }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                type: "button",
                "data-testid": "toggle-browser-pane",
                "aria-pressed": browserPaneActive,
                title: instance.language?.startsWith("zh") ? "打开或收起右侧内置浏览器（真实网页 / localhost / 网页大模型 / AI 通道）" : "Toggle built-in Browser pane",
                onClick: () => toggleRightSurface("browser"),
                className: \`shine-sidepane-toggle-btn \${browserPaneActive ? "is-active" : ""}\`,
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(Globe, { size: 12.5 }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: instance.language?.startsWith("zh") ? "浏览器" : "Browser" })
                ]
              })
            ]
          }),`,
      `          /* shine-fe-v2-unified-pane-toggle */hasSessionsTab && /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
            "data-testid": "session-sidepane-toggles",
            className: "shine-sidepane-toggles mr-1",
            children: /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
              type: "button",
              "data-testid": "toggle-preview-pane",
              "aria-pressed": previewPaneActive || browserPaneActive,
              title: instance.language?.startsWith("zh") ? "打开或收起右侧统一预览工作台（文件 / 代码 / 网页 / localhost）" : "Toggle unified Preview & Browser workbench",
              onClick: () => {
                const ui2 = useUIStore.getState();
                const curSec = secondaryPane(ui2.layoutSpec);
                const decision = resolveToggleUnifiedPaneAction({
                  secPane: curSec,
                  secOpen: Boolean(curSec && !isPaneCollapsed(curSec)),
                  activeFileCount: useFileTabStore.getState().tabs.length,
                  activeBrowserCount: 0
                });
                if (decision.action === "collapse") ui2.setPaneCollapsed(decision.paneId, true);
                else if (decision.action === "expand") ui2.setPaneCollapsed(decision.paneId, false);
                else ui2.openViewBesideMain(decision.kind);
              },
              className: \`shine-sidepane-toggle-btn \${previewPaneActive || browserPaneActive ? "is-active" : ""}\`,
              children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx(PanelRightOpen, { size: 12.5 }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: instance.language?.startsWith("zh") ? "预览" : "Preview" })
              ]
            })
          }),`,
      '/* shine-fe-v2-unified-pane-toggle */',
      'Merge fallback PaneContainer preview and browser buttons into one unified toggle',
    ],
    [
      `              pane2.tabs.filter((tab2) => LIGHT_SURFACES.includes(tab2.kind) || pane2.active === tab2.kind).map((tab2) => /* @__PURE__ */ jsxRuntimeExports.jsx(
                "div",
                {
                  className: "absolute inset-0 flex flex-col",
                  style: { display: pane2.active === tab2.kind ? "flex" : "none" },
                  children: /* @__PURE__ */ jsxRuntimeExports.jsx(
                    SurfaceHost,
                    {
                      kind: tab2.kind,
                      boundSessionId: tab2.kind === "sessions" ? pane2.sessionId : void 0,
                      unboundFallback: tab2.kind === "sessions" ? sessionsFallback : void 0,
                      isFocusedPane
                    }
                  )
                },
                tab2.kind
              )),`,
      `              /* shine-fe-v2-unified-pane-body */(pane2.id !== MAIN_PANE_ID ? dedupeUnifiedPaneTabs(pane2.tabs) : pane2.tabs).filter((tab2) => LIGHT_SURFACES.includes(tab2.kind) || pane2.active === tab2.kind || (tab2.__unifiedPreviewSlot && isUnifiedPreviewKind(pane2.active))).map((tab2) => {
                if (tab2.__unifiedPreviewSlot) {
                  const unifiedVisible = isUnifiedPreviewKind(pane2.active);
                  return /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "div",
                    {
                      className: "absolute inset-0 flex flex-col",
                      style: { display: unifiedVisible ? "flex" : "none" },
                      children: /* @__PURE__ */ jsxRuntimeExports.jsx(
                        getShineUnifiedPreviewUI().UnifiedPreviewWorkbench,
                        {
                          paneId: pane2.id,
                          paneActiveKind: unifiedVisible ? pane2.active : "files",
                          paneCollapsed: isPaneCollapsed(pane2),
                          isVisible: unifiedVisible,
                          showPaneControls: isPureUnifiedPane,
                          showCollapse,
                          onToggleCollapse,
                          showMaximize,
                          onMaximize,
                          showClosePane,
                          onClosePane
                        }
                      )
                    },
                    "unified-preview"
                  );
                }
                return /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "div",
                  {
                    className: "absolute inset-0 flex flex-col",
                    style: { display: pane2.active === tab2.kind ? "flex" : "none" },
                    children: /* @__PURE__ */ jsxRuntimeExports.jsx(
                      SurfaceHost,
                      {
                        kind: tab2.kind,
                        boundSessionId: tab2.kind === "sessions" ? pane2.sessionId : void 0,
                        unboundFallback: tab2.kind === "sessions" ? sessionsFallback : void 0,
                        isFocusedPane
                      }
                    )
                  },
                  tab2.kind
                );
              }),`,
      '/* shine-fe-v2-unified-pane-body */',
      'Mount single UnifiedPreviewWorkbench inside secondary pane for files and browser surfaces',
    ],
    // 17f. Preserve UnifiedPreviewWorkbench when secondary preview/browser pane is maximized
    [
      `      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "relative min-h-0 flex-1", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
        SurfaceHost,
        {
          kind: maximized.kind,
          boundSessionId: maximized.kind === "sessions" ? maximizedPane?.sessionId : void 0,
          unboundFallback: maximized.kind === "sessions" ? resolveSessionsFallback(sessionPaneCount) : void 0,
          isFocusedPane: heroOwnerPaneId === null || maximized.paneId === heroOwnerPaneId
        }
      ) })`,
      `      /* shine-fe-v2-unified-maximize *//* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "relative min-h-0 flex-1", children: maximized.paneId !== MAIN_PANE_ID && isUnifiedPreviewKind(maximized.kind) ? /* @__PURE__ */ jsxRuntimeExports.jsx(
        getShineUnifiedPreviewUI().UnifiedPreviewWorkbench,
        {
          paneId: maximized.paneId,
          paneActiveKind: maximized.kind,
          paneCollapsed: false,
          isVisible: true,
          showPaneControls: false
        }
      ) : /* @__PURE__ */ jsxRuntimeExports.jsx(
        SurfaceHost,
        {
          kind: maximized.kind,
          boundSessionId: maximized.kind === "sessions" ? maximizedPane?.sessionId : void 0,
          unboundFallback: maximized.kind === "sessions" ? resolveSessionsFallback(sessionPaneCount) : void 0,
          isFocusedPane: heroOwnerPaneId === null || maximized.paneId === heroOwnerPaneId
        }
      ) })`,
      '/* shine-fe-v2-unified-maximize */',
      'Keep unified preview mixed tab bar when right pane is maximized',
    ],
    // 17g. Top canvas header: consolidate separate "预览" + "浏览器" buttons into one Antigravity-style unified "预览" toggle
    [
      `        /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
          type: "button",
          "data-testid": "canvas-toggle-preview-pane",
          "aria-pressed": canvasPreviewActive,
          title: canvasIsZh ? "打开或收起右侧本地文件预览栏（代码 / 文档 / 图片 / HTML）" : "Toggle local file Preview pane",
          onClick: () => toggleCanvasRightSurface("files"),
          className: \`shine-ag2-canvas-action \${canvasPreviewActive ? "is-active" : ""}\`,
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(PanelRightOpen, { size: 13 }),
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: canvasIsZh ? "预览" : "Preview" })
          ]
        }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
          type: "button",
          "data-testid": "canvas-toggle-browser-pane",
          "aria-pressed": canvasBrowserActive,
          title: canvasIsZh ? "打开或收起右侧内置浏览器（真实网页 / localhost / 网页大模型 / AI 通道）" : "Toggle built-in Browser pane",
          onClick: () => toggleCanvasRightSurface("browser"),
          className: \`shine-ag2-canvas-action \${canvasBrowserActive ? "is-active" : ""}\`,
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(Globe, { size: 13 }),
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: canvasIsZh ? "浏览器" : "Browser" })
          ]
        })`,
      `        /* shine-fe-v2-unified-topbar-btn *//* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
          type: "button",
          "data-testid": "canvas-toggle-preview-pane",
          "aria-pressed": canvasPreviewActive || canvasBrowserActive,
          title: canvasIsZh ? "打开或收起右侧统一预览工作台（本地文件 / 代码 / 网页 / localhost 同栏切换）" : "Toggle unified Preview & Browser workbench",
          onClick: () => {
            const ui2 = useUIStore.getState();
            const mainPane = listPanes(ui2.layoutSpec.root).find((p2) => p2.id === MAIN_PANE_ID);
            if (mainPane && mainPane.tabs.length > 1) {
              for (const stray of ["files", "browser"]) {
                if (mainPane.tabs.some((tb) => tb.kind === stray)) ui2.closeSurfaceInPane(MAIN_PANE_ID, stray);
              }
            }
            const curSec = secondaryPane(useUIStore.getState().layoutSpec);
            const decision = resolveToggleUnifiedPaneAction({
              secPane: curSec,
              secOpen: Boolean(curSec && !isPaneCollapsed(curSec)),
              activeFileCount: useFileTabStore.getState().tabs.length,
              activeBrowserCount: 0
            });
            if (decision.action === "collapse") useUIStore.getState().setPaneCollapsed(decision.paneId, true);
            else if (decision.action === "expand") useUIStore.getState().setPaneCollapsed(decision.paneId, false);
            else useUIStore.getState().openViewBesideMain(decision.kind);
          },
          className: \`shine-ag2-canvas-action \${canvasPreviewActive || canvasBrowserActive ? "is-active" : ""}\`,
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(PanelRightOpen, { size: 13 }),
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: canvasIsZh ? "预览" : "Preview" })
          ]
        })`,
      '/* shine-fe-v2-unified-topbar-btn */',
      'Unify top canvas Preview and Browser buttons into a single Antigravity-style workbench toggle',
    ],
    // 17h. TitleBar compact tool buttons: merge separate preview + browser buttons into one unified preview toggle
    [
      `          /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
            type: "button",
            "data-testid": "toggle-preview-pane",
            "aria-pressed": previewPaneActive,
            title: isZh ? "预览栏（代码 / 文档 / 图片 / HTML）" : "Toggle Preview pane",
            onClick: () => toggleRightSurface("files"),
            className: \`shine-ag2-title-tool-btn \${previewPaneActive ? "is-active" : ""}\`,
            children: /* @__PURE__ */ jsxRuntimeExports.jsx(PanelRightOpen, { size: 15 })
          }),
          /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
            type: "button",
            "data-testid": "toggle-browser-pane",
            "aria-pressed": browserPaneActive,
            title: isZh ? "内置浏览器" : "Toggle Browser pane",
            onClick: () => toggleRightSurface("browser"),
            className: \`shine-ag2-title-tool-btn \${browserPaneActive ? "is-active" : ""}\`,
            children: /* @__PURE__ */ jsxRuntimeExports.jsx(Globe, { size: 15 })
          }),`,
      `          /* shine-fe-v2-unified-titlebar-btn *//* @__PURE__ */ jsxRuntimeExports.jsx("button", {
            type: "button",
            "data-testid": "toggle-preview-pane",
            "aria-pressed": previewPaneActive || browserPaneActive,
            title: isZh ? "预览工作台（文件 / 代码 / 网页 / localhost 同栏切换）" : "Toggle unified Preview & Browser workbench",
            onClick: () => {
              const ui2 = useUIStore.getState();
              const curSec = secondaryPane(ui2.layoutSpec);
              const decision = resolveToggleUnifiedPaneAction({
                secPane: curSec,
                secOpen: Boolean(curSec && !isPaneCollapsed(curSec)),
                activeFileCount: useFileTabStore.getState().tabs.length,
                activeBrowserCount: 0
              });
              if (decision.action === "collapse") ui2.setPaneCollapsed(decision.paneId, true);
              else if (decision.action === "expand") ui2.setPaneCollapsed(decision.paneId, false);
              else ui2.openViewBesideMain(decision.kind);
            },
            className: \`shine-ag2-title-tool-btn \${previewPaneActive || browserPaneActive ? "is-active" : ""}\`,
            children: /* @__PURE__ */ jsxRuntimeExports.jsx(PanelRightOpen, { size: 15 })
          }),`,
      '/* shine-fe-v2-unified-titlebar-btn */',
      'Merge TitleBar preview and browser buttons into one unified toggle',
    ],
    // 18a. ProviderModelSection.handlePickerConfirm: re-sync defaultModel if user unchecked the active default model
    [
      `    const patch2 = {
      availableModels: next2.length > 0 ? next2 : void 0
    };
    if (defaultModelEmpty && appended.length > 0) patch2.defaultModel = appended[0];
    onChange(patch2);
    closePicker();`,
      `    /* shine-fe-v2-picker-default-sync */const patch2 = {
      availableModels: next2.length > 0 ? next2 : void 0
    };
    const currentDefault2 = typeof draft.defaultModel === "string" ? draft.defaultModel.trim() : "";
    if (defaultModelEmpty && appended.length > 0) patch2.defaultModel = appended[0];
    else if (currentDefault2 && pickerModels.includes(currentDefault2) && !next2.includes(currentDefault2)) {
      patch2.defaultModel = next2.length > 0 ? pickDefaultModel(next2) : void 0;
    }
    onChange(patch2);
    closePicker();`,
      '/* shine-fe-v2-picker-default-sync */',
      'Sync defaultModel when user unchecks the current default model in FetchModelsPicker',
    ],
    // 18b. Key ProviderModelSection by provider identity in simpleCreate so picker/fetch state never leaks across switches
    [
      `                  compact: true,
                  autoApplyFetchedModels: true,
                  onChange,
                  onFetchModels,
                  poolEnabled,
                  lockModel,
                  onFetchModelsFromPool: poolEnabled ? handleFetchModelsFromPool : void 0
                }
              )`,
      `                  compact: true,
                  autoApplyFetchedModels: true,
                  onChange,
                  onFetchModels,
                  poolEnabled,
                  lockModel,
                  onFetchModelsFromPool: poolEnabled ? handleFetchModelsFromPool : void 0
                },
                /* shine-fe-v2-model-sec-key-simple */isCreating ? "__new__" : provider2?.id ?? "__none__"
              )`,
      '/* shine-fe-v2-model-sec-key-simple */',
      'Key simpleCreate ProviderModelSection by provider identity',
    ],
    // 18c. Key ProviderModelSection by provider identity in full detail form so switching same-adapter providers resets fetch/picker state
    [
      `                  autoApplyFetchedModels: isCreating,
                  onChange,
                  onFetchModels,
                  poolEnabled,
                  lockModel,
                  onFetchModelsFromPool: poolEnabled ? handleFetchModelsFromPool : void 0
                }
              ),`,
      `                  autoApplyFetchedModels: isCreating,
                  onChange,
                  onFetchModels,
                  poolEnabled,
                  lockModel,
                  onFetchModelsFromPool: poolEnabled ? handleFetchModelsFromPool : void 0
                },
                /* shine-fe-v2-model-sec-key-full */isCreating ? "__new__" : provider2?.id ?? "__none__"
              ),`,
      '/* shine-fe-v2-model-sec-key-full */',
      'Key full ProviderModelSection by provider identity',
    ],
    // 19a. hasSettledFinalAssistant must NOT treat a mid-turn preamble before trailing tool_use/tool_result as a final reply
    [
      `    if (isStreamingDraftMessage$1(message2)) continue;
    if (message2.role === "tool_use" || message2.role === "tool_result") continue;
    if (message2.role === "user" || message2.role === "system") return false;`,
      `    if (isStreamingDraftMessage$1(message2)) continue;
    /* shine-fe-v2-settled-tool-guard */if (message2.role === "tool_use" || message2.role === "tool_result") return false;
    if (message2.role === "user" || message2.role === "system") return false;`,
      '/* shine-fe-v2-settled-tool-guard */',
      'Do not treat mid-turn assistant preamble before tool calls as a settled final answer',
    ],
    // 19b. Unify top liveFooterActive with unsettled running sessions so >4min waits never falsely show "本轮已结束"
    [
      `  const liveFooterState = (() => {
    const recoveringActive = Boolean(streamRecovery?.active);
    const liveFooterActive = Boolean((recoveringActive || isStreaming || statusLive || (sessionLive && statusRunning) || status2 === "starting") && (recoveringActive || (status2 !== "error" && status2 !== "failed" && status2 !== "stopped" && status2 !== "completed" && status2 !== "interrupted")) && !pendingAskQuestion && !pendingPlanApproval);`,
      `  const liveFooterState = (() => {
    /* shine-fe-v2-unified-running-truth */const recoveringActive = Boolean(streamRecovery?.active);
    const manuallyStopped2 = isShineManuallyStopped(sessionId);
    const runningUnsettled2 = !manuallyStopped2 && statusRunning && !sessionSettled;
    const liveFooterActive = Boolean((recoveringActive || (!manuallyStopped2 && (isStreaming || statusLive || runningUnsettled2 || (sessionLive && statusRunning) || status2 === "starting"))) && (recoveringActive || (status2 !== "error" && status2 !== "failed" && status2 !== "stopped" && status2 !== "completed" && status2 !== "interrupted")) && !pendingAskQuestion && !pendingPlanApproval);`,
      '/* shine-fe-v2-unified-running-truth */',
      'Keep liveFooterActive true for unsettled running sessions even past 4-minute silence grace window',
    ],
    // 20a. Import openHtmlFileInUnifiedPreview helper from dev-unified-preview.mjs
    [
      '/* shine-fe-v2-unified-preview-import */import { createUnifiedPreviewUI, isUnifiedPreviewKind, isPureUnifiedPreviewPane, dedupeUnifiedPaneTabs, resolveToggleUnifiedPaneAction, notifyUnifiedSurfaceIntent } from "./dev-unified-preview.mjs";',
      '/* shine-fe-v2-unified-preview-import *//* shine-fe-v2-unified-html-preview-import */import { createUnifiedPreviewUI, isUnifiedPreviewKind, isPureUnifiedPreviewPane, dedupeUnifiedPaneTabs, resolveToggleUnifiedPaneAction, notifyUnifiedSurfaceIntent, openHtmlFileInUnifiedPreview } from "./dev-unified-preview.mjs";',
      '/* shine-fe-v2-unified-html-preview-import */',
      'Import openHtmlFileInUnifiedPreview alongside unified preview helpers',
    ],
    // 20b. Hide redundant 32px CollapsedPaneStrip for unified preview panes (top toolbar already has unified Preview toggle)
    [
      `      collapsedPanes.map((pane2) => /* @__PURE__ */ jsxRuntimeExports.jsx(
        CollapsedPaneStrip,
        {
          paneId: pane2.id,
          vertical: isVertical,
          kind: pane2.active,
          onExpand: () => setPaneCollapsed2(pane2.id, false)
        },
        pane2.id
      ))`,
      `      /* shine-fe-v2-hide-unified-collapsed-strip */collapsedPanes.filter((pane2) => !isPureUnifiedPreviewPane(pane2)).map((pane2) => /* @__PURE__ */ jsxRuntimeExports.jsx(
        CollapsedPaneStrip,
        {
          paneId: pane2.id,
          vertical: isVertical,
          kind: pane2.active,
          onExpand: () => setPaneCollapsed2(pane2.id, false)
        },
        pane2.id
      ))`,
      '/* shine-fe-v2-hide-unified-collapsed-strip */',
      'Skip redundant 32px CollapsedPaneStrip for collapsed unified preview panes',
    ],
    // 20c. Retire legacy right-edge ArtifactDockPanel and its overlapping [PanelRightOpen | N] pill in favor of unified Preview Workbench
    [
      `      !artifactDockNarrow && /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [
        !dockCollapsed && /* @__PURE__ */ jsxRuntimeExports.jsx(ResizeHandle, { side: "right", onResize: handleDockResize }),
        /* @__PURE__ */ jsxRuntimeExports.jsx(
          "div",
          {
            className: \`group h-full overflow-hidden flex-shrink-0 \${transitionClass}\`,
            style: { width: dockCollapsed ? 0 : dockWidth },
            children: /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "h-full relative", style: { width: dockWidth, minWidth: dockWidth }, children: /* @__PURE__ */ jsxRuntimeExports.jsx(
              ArtifactDockPanel,
              {
                onRequestExpand: expandDock,
                onCollapse: collapseDock,
                onTabCountChange: setDockTabCount
              }
            ) })
          }
        )
      ] }),
      !artifactDockNarrow && dockCollapsed && dockTabCount > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs(
        "button",
        {
          type: "button",
          "aria-label": t2("project.expandArtifactPanel"),
          title: t2("project.expandArtifactPanel"),
          onClick: expandDock,
          className: "absolute right-1 top-1/2 z-30 flex h-7 -translate-y-1/2 items-center justify-center gap-1 rounded-full border border-border bg-bg-primary/90 px-2 text-caption text-text-muted shadow-sm backdrop-blur-sm transition-all duration-200 hover:bg-bg-hover hover:text-text-primary",
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(PanelRightOpen, { className: "h-3.5 w-3.5" }),
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: dockTabCount })
          ]
        }
      )`,
      `      /* shine-fe-v2-retire-artifact-dock */null`,
      '/* shine-fe-v2-retire-artifact-dock */',
      'Retire duplicate legacy ArtifactDockPanel and floating right-edge pill',
    ],
    // 20d. Route openProduct preview for HTML & Markdown into unified right Preview Workbench instead of legacy ArtifactDockPanel
    [
      `      if (isMarkdownPreviewPath(path2) && dispatchProductPreview(path2, "doc")) {
        return { ok: true };
      }
      if (isHtmlPreviewPath(path2) && dispatchProductPreview(path2, "html")) {
        return { ok: true };
      }`,
      `      /* shine-fe-v2-product-preview-unified */if (isMarkdownPreviewPath(path2)) {
        return editorOpener(path2);
      }
      if (isHtmlPreviewPath(path2)) {
        const openedUnified = await openHtmlFileInUnifiedPreview({ filePath: path2, useUIStore, useSessionStore, getBrowserBridge });
        if (openedUnified) return { ok: true };
        if (dispatchProductPreview(path2, "html")) return { ok: true };
      }`,
      '/* shine-fe-v2-product-preview-unified */',
      'Route HTML and Markdown product card previews directly into unified Preview Workbench',
    ],
    // 20e. Auto-hide completed bottom 任务进度 (5/5) card once turn is no longer live and all steps are done (even if an intermediate tool failed and recovered), unless user explicitly expands turn
    [
      `/* shine-plan-flow */ (() => {
                    const flowTurn = agentView.last;
                    if (!flowTurn || !flowTurn.steps.length) return null;
                    const flowFoldable = flowTurn.state !== "live" && !!settings3.collapseProcessMessages;
                    if (flowFoldable && !(turnOpenOverrides.get(flowTurn.id) ?? flowTurn.defaultOpen)) return null;`,
      `/* shine-plan-flow *//* shine-fe-v2-plan-auto-hide-done */ (() => {
                    const flowTurn = agentView.last;
                    if (!flowTurn || !flowTurn.steps.length) return null;
                    if (flowTurn.state !== "live" && flowTurn.done >= flowTurn.steps.length && turnOpenOverrides.get(flowTurn.id) !== true) return null;
                    const flowFoldable = flowTurn.state !== "live" && !!settings3.collapseProcessMessages;
                    if (flowFoldable && !(turnOpenOverrides.get(flowTurn.id) ?? flowTurn.defaultOpen)) return null;`,
      '/* shine-fe-v2-plan-auto-hide-done */',
      'Auto-hide completed bottom task-progress checklist when turn finishes with all steps done unless user manually expands it',
    ],
    // 21a. Import inline reasoning effort formatting helpers
    [
      `/* shine-fe-v2-webllm-ctrl-import */import { createWebLlmControlsUI } from "./dev-web-llm-controls.mjs";`,
      `/* shine-fe-v2-webllm-ctrl-import */import { createWebLlmControlsUI } from "./dev-web-llm-controls.mjs";
/* shine-fe-v2-reasoning-ctrl-import */import { formatModelButtonLabelWithEffort, localizeEffortOption } from "./dev-reasoning-control.mjs";`,
      '/* shine-fe-v2-reasoning-ctrl-import */',
      'Import inline reasoning effort control helpers in renderer bundle',
    ],
    // 21b. Sync reasoningEffort state cleanly when switching to sessions with default/empty effort
    [
      `    getEffort(sid).then((result2) => {
      if (result2?.success && result2.effort) {
        setReasoningEffort(result2.effort);
      }
    }).catch(() => {`,
      `    getEffort(sid).then((result2) => {
      /* shine-fe-v2-reasoning-sync-clear */if (result2?.success) {
        setReasoningEffort(result2.effort || "");
      }
    }).catch(() => {`,
      '/* shine-fe-v2-reasoning-sync-clear */',
      'Clear stale reasoningEffort state when switching to a session with default effort',
    ],
    // 21c. Display active reasoning effort directly on the composer Model chip (`✦ gemini-4-neon · 高`)
    [
      `  const modelButtonLabel = reactExports.useMemo(() => {
    const name2 = (currentModel || currentProvider?.defaultModel || "").trim();
    const base = name2 || instance.t("conversationSessionToolbar:model.selectPlaceholder");
    return isWebLlmSession ? __webLlmCtrlUI.formatWebLlmButtonLabel(base, webLlmCtrl.control, instance.language.startsWith("zh")) : base;
  }, [currentModel, currentProvider?.defaultModel, isWebLlmSession, webLlmCtrl.control, __webLlmCtrlUI]);`,
      `  /* shine-fe-v2-model-effort-label */const modelButtonLabel = reactExports.useMemo(() => {
    const name2 = (currentModel || currentProvider?.defaultModel || "").trim();
    const base = name2 || instance.t("conversationSessionToolbar:model.selectPlaceholder");
    const isZh2 = instance.language.startsWith("zh");
    if (isWebLlmSession) return __webLlmCtrlUI.formatWebLlmButtonLabel(base, webLlmCtrl.control, isZh2);
    return formatModelButtonLabelWithEffort({ baseLabel: base, effort: reasoningEffort, showEffort: supportsReasoningEffort2, zh: isZh2 });
  }, [currentModel, currentProvider?.defaultModel, isWebLlmSession, webLlmCtrl.control, __webLlmCtrlUI, reasoningEffort, supportsReasoningEffort2]);`,
      '/* shine-fe-v2-model-effort-label */',
      'Show active reasoning effort inline on the composer model button label',
    ],
    // 21d. Promote reasoning effort inside the Model popover from a hidden collapsed <details> to an always-visible one-click segmented strip
    [
      `              showReasoningControl && jsxRuntimeExports.jsxs("details", { "data-shine-model-option-section": "reasoning", children: [
                jsxRuntimeExports.jsx(ModelMenuSummary, { label: instance.t("conversationSessionToolbar:more.reasoningEffort"), value: reasoningEffortOptions.find(opt => opt.value === reasoningEffort)?.label ?? "—" }),
                jsxRuntimeExports.jsxs("div", { className: "px-2 pb-2", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex flex-wrap gap-1", children: reasoningEffortOptions.map((opt) => {
                  const active = reasoningEffort === opt.value;
                  return /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "button",
                    {
                      type: "button",
                      onClick: () => handleReasoningEffortChange(opt.value),
                      className: \`px-1.5 py-0.5 rounded-md text-tiny font-medium transition-colors
                            \${active ? "bg-accent-blue/15 text-accent-blue" : "text-text-muted hover:bg-bg-hover hover:text-text-secondary"}\`,
                      children: opt.label
                    },
                    opt.value || "default"
                  );
                }) }),
                effortHint && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "px-1 pt-1 text-tiny text-accent-blue", children: effortHint })
                ] })
              ] }),`,
      `              /* shine-fe-v2-reasoning-inline-strip */showReasoningControl && (() => {
                const isZh2 = instance.language.startsWith("zh");
                const localizedOpts = reasoningEffortOptions.map((opt) => localizeEffortOption(opt, isZh2));
                const activeMeta = localizedOpts.find((opt) => opt.value === (reasoningEffort || "")) || localizedOpts[0];
                return jsxRuntimeExports.jsxs("div", {
                  "data-shine-model-option-section": "reasoning",
                  className: "shine-effort-section border-t border-border/60 px-2.5 py-2",
                  children: [
                    jsxRuntimeExports.jsxs("div", {
                      className: "flex items-center justify-between gap-2 mb-1.5",
                      children: [
                        jsxRuntimeExports.jsx("span", { className: "text-[11px] font-medium text-text-muted", children: instance.t("conversationSessionToolbar:more.reasoningEffort") }),
                        activeMeta && jsxRuntimeExports.jsx("span", { className: "text-[11px] text-text-secondary truncate", children: activeMeta.label })
                      ]
                    }),
                    jsxRuntimeExports.jsx("div", {
                      className: "shine-effort-strip",
                      role: "radiogroup",
                      "aria-label": instance.t("conversationSessionToolbar:more.reasoningEffort"),
                      children: localizedOpts.map((opt) => {
                        const active = (reasoningEffort || "") === opt.value;
                        return jsxRuntimeExports.jsx(
                          "button",
                          {
                            type: "button",
                            role: "radio",
                            "aria-checked": active,
                            title: opt.title,
                            "data-shine-effort-opt": opt.value || "default",
                            onClick: () => handleReasoningEffortChange(opt.value),
                            className: \`shine-effort-pill \${active ? "is-active" : ""}\`,
                            children: opt.label
                          },
                          opt.value || "default"
                        );
                      })
                    }),
                    effortHint && jsxRuntimeExports.jsx("div", { className: "pt-1 text-[11px] text-text-muted", children: effortHint })
                  ]
                });
              })(),`,
      '/* shine-fe-v2-reasoning-inline-strip */',
      'Always display one-click reasoning effort segmented strip inside the composer Model popover',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchFrontendV2Files(baseRoot = root) {
  const rendererFile = path.join(baseRoot, 'src/renderer/assets/index-0LVJEr5c.js');
  const res = patchFrontendV2Renderer(fs.readFileSync(rendererFile, 'utf8'));
  if (res.changed) fs.writeFileSync(rendererFile, res.source, 'utf8');
  return { rendererChanged: res.changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchFrontendV2Files(), null, 2));
}
