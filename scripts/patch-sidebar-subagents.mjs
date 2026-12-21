import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Optimize sidebar sub-agent display (`src/renderer/assets/index-0LVJEr5c.js`):
// 1. Tighten `agentCountBadge` on parent session rows so long titles don't collapse to 3 chars.
// 2. Strip redundant `Agent: ` prefix on child sub-agent rows and attach a full multi-line tooltip.
// 3. Replace the noisy bright-blue `已完成` wall with a calm 6px status dot; show concise status text
//    only for active (`running`/`pending`) or `failed` sub-agents.
// 4. Sort active sub-agents first, then newest first; show top 6 (plus all active) by default with an
//    expand/collapse toggle and bounded scroll height so 100+ historical sub-agents never flood the sidebar.

const MARKER_IMPORT = 'from "./dev-sidebar-subagents.mjs";';
const MARKER_BADGE = '/* shine-sidebar-agent-badge-compact */';
const MARKER_STATE = '/* shine-sidebar-subagent-state */';
const MARKER_SORT = '/* shine-sidebar-subagent-sort-v2 */';
const MARKER_LIST = '/* shine-sidebar-subagent-list */';

function replaceUnique(source, fromList, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const candidates = Array.isArray(fromList) ? fromList : [fromList];
  for (const from of candidates) {
    const idx = source.indexOf(from);
    if (idx !== -1 && idx === source.lastIndexOf(from)) {
      return { source: source.replace(from, () => to), changed: true };
    }
  }
  throw new Error(`Sidebar sub-agents anchor changed: ${label}`);
}

export function patchSidebarSubagentsSource(source) {
  let next = source;
  let changed = false;

  if (!next.includes(MARKER_IMPORT)) {
    next = `import { stripAgentPrefix, sortSidebarAgents, sliceVisibleSidebarAgents, getSidebarAgentVisual, buildSidebarAgentTooltip, DEFAULT_VISIBLE_SUBAGENTS } from "./dev-sidebar-subagents.mjs";\n` + next;
    changed = true;
  }

  const patches = [
    [
      `    if (onToggleAgentList) {\n      return /* @__PURE__ */ jsxRuntimeExports.jsxs(\n        "button",\n        {\n          type: "button",\n          className: \`\${badgeClass} cursor-pointer transition-colors hover:brightness-125\`,\n          title: t2("sessionItem.agentListToggleTooltip", {\n            tooltip: tooltip2,\n            action: agentListExpanded ? t2("sessionItem.agentListCollapse") : t2("sessionItem.agentListExpand")\n          }),\n          "aria-expanded": agentListExpanded,\n          onClick: (e3) => {\n            e3.stopPropagation();\n            e3.preventDefault();\n            onToggleAgentList();\n          },\n          children: [\n            /* @__PURE__ */ jsxRuntimeExports.jsx(Cpu, { className: "w-2.5 h-2.5" }),\n            agentSummary.total,\n            /* @__PURE__ */ jsxRuntimeExports.jsx(ChevronDown, { className: \`w-2 h-2 transition-transform duration-150 \${agentListExpanded ? "rotate-0" : "-rotate-90"}\` })\n          ]\n        }\n      );\n    }`,
      `    if (onToggleAgentList) { ${MARKER_BADGE}\n      return /* @__PURE__ */ jsxRuntimeExports.jsxs(\n        "button",\n        {\n          type: "button",\n          "data-shine-agent-badge": "true",\n          className: \`\${badgeClass} cursor-pointer transition-colors hover:brightness-110\`,\n          title: t2("sessionItem.agentListToggleTooltip", {\n            tooltip: tooltip2,\n            action: agentListExpanded ? t2("sessionItem.agentListCollapse") : t2("sessionItem.agentListExpand")\n          }),\n          "aria-expanded": agentListExpanded,\n          onClick: (e3) => {\n            e3.stopPropagation();\n            e3.preventDefault();\n            onToggleAgentList();\n          },\n          children: [\n            !allDone && /* @__PURE__ */ jsxRuntimeExports.jsx(Cpu, { className: "w-2.5 h-2.5" }),\n            agentSummary.total,\n            /* @__PURE__ */ jsxRuntimeExports.jsx(ChevronDown, { className: \`w-2.5 h-2.5 transition-transform duration-150 \${agentListExpanded ? "rotate-0" : "-rotate-90"}\` })\n          ]\n        }\n      );\n    }`,
      MARKER_BADGE,
      'compact agentCountBadge',
    ],
    [
      `const AgentSubList = React$1.memo(function AgentSubList2({ sessionId, agents, selectSession, hideToggle = false, expanded }) {\n  const { t: t2 } = useTranslation("layoutDesignLibrarySidebarView");\n  const fetchAgents = useSessionStore((s2) => s2.fetchAgents);`,
      `const AgentSubList = React$1.memo(function AgentSubList2({ sessionId, agents, selectSession, hideToggle = false, expanded }) { ${MARKER_STATE}\n  const { t: t2 } = useTranslation("layoutDesignLibrarySidebarView");\n  const fetchAgents = useSessionStore((s2) => s2.fetchAgents);\n  const selectedSessionId = useSessionStore((s2) => s2.selectedSessionId);\n  const [showAllAgents, setShowAllAgents] = reactExports.useState(false);\n  reactExports.useEffect(() => { setShowAllAgents(false); }, [sessionId, expanded]);`,
      MARKER_STATE,
      'AgentSubList selectedSessionId + showAllAgents state',
    ],
    [
      [
        `  if (expertAgents.length === 0 && normalAgents.length === 0) return null;\n  const hasRunningSubAgents = normalAgents.some((agent2) => agent2.status === "running" || agent2.status === "pending");\n  const hasRunningExperts = expertAgents.some(({ agent: agent2 }) => agent2.status === "running" || agent2.status === "pending");\n  const isExpanded = expanded !== void 0 ? expanded : expandOverride !== null ? expandOverride : hasRunningSubAgents;\n  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ml-4", children: [`,
        `  if (expertAgents.length === 0 && normalAgents.length === 0) return null;\n  const hasRunningSubAgents = normalAgents.some((agent2) => agent2.status === "running" || agent2.status === "pending");\n  const hasRunningExperts = expertAgents.some(({ agent: agent2 }) => agent2.status === "running" || agent2.status === "pending");\n  const isExpanded = expanded !== void 0 ? expanded : expandOverride !== null ? expandOverride : hasRunningSubAgents;\n  const sortedNormalAgents = reactExports.useMemo(() => sortSidebarAgents(normalAgents, sessionsById), [normalAgents, sessionsById]);\n  const { visible: visibleNormalAgents, hiddenCount: hiddenNormalCount } = reactExports.useMemo(() => sliceVisibleSidebarAgents(sortedNormalAgents, showAllAgents, DEFAULT_VISIBLE_SUBAGENTS), [sortedNormalAgents, showAllAgents]);\n  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "shine-subagent-tree", children: [`,
      ],
      `  ${MARKER_SORT}const sortedNormalAgents = reactExports.useMemo(() => sortSidebarAgents(normalAgents, sessionsById), [normalAgents, sessionsById]);\n  const { visible: visibleNormalAgents, hiddenCount: hiddenNormalCount } = reactExports.useMemo(() => sliceVisibleSidebarAgents(sortedNormalAgents, showAllAgents, DEFAULT_VISIBLE_SUBAGENTS), [sortedNormalAgents, showAllAgents]);\n  if (expertAgents.length === 0 && normalAgents.length === 0) return null;\n  const hasRunningSubAgents = normalAgents.some((agent2) => agent2.status === "running" || agent2.status === "pending");\n  const hasRunningExperts = expertAgents.some(({ agent: agent2 }) => agent2.status === "running" || agent2.status === "pending");\n  const isExpanded = expanded !== void 0 ? expanded : expandOverride !== null ? expandOverride : hasRunningSubAgents;\n  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "shine-subagent-tree", children: [`,
      MARKER_SORT,
      'AgentSubList sorted/sliced normalAgents (before early return)',
    ],
    [
      `      isExpanded && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "pl-2 border-l border-border space-y-1 mt-0.5", children: /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "space-y-0.5", children: normalAgents.map((agent2) => /* @__PURE__ */ jsxRuntimeExports.jsxs(\n        "div",\n        {\n          className: "group flex items-center gap-1.5 py-1 px-1.5 rounded hover:bg-bg-hover btn-transition cursor-pointer",\n          onClick: () => selectSession(agent2.childSessionId),\n          children: [\n            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-caption text-text-secondary truncate flex-1", children: agent2.name }),\n            /* @__PURE__ */ jsxRuntimeExports.jsx(\n              "span",\n              {\n                className: "text-tiny font-medium flex-shrink-0",\n                style: { color: AGENT_STATUS_COLORS[agent2.status] || "#8B949E" },\n                children: getAgentStatusLabel(agent2.status)\n              }\n            ),\n            (agent2.status === "running" || agent2.status === "pending") && /* @__PURE__ */ jsxRuntimeExports.jsx(\n              "button",\n              {\n                onClick: (e3) => {\n                  e3.stopPropagation();\n                  window.shineAI.agent.cancel(agent2.agentId);\n                },\n                title: t2("sessionItem.forceCloseAgent"),\n                className: "w-4 h-4 flex items-center justify-center rounded text-text-muted hover:text-accent-red hover:bg-accent-red/10 btn-transition flex-shrink-0 opacity-0 group-hover:opacity-100",\n                children: /* @__PURE__ */ jsxRuntimeExports.jsx(X$1, { className: "w-3 h-3" })\n              }\n            )\n          ]\n        },\n        agent2.agentId\n      )) }) })`,
      `      isExpanded && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "shine-subagent-branch", "data-shine-subagent-list": "true", children: [ ${MARKER_LIST}\n        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: showAllAgents || visibleNormalAgents.length > DEFAULT_VISIBLE_SUBAGENTS ? "shine-subagent-scroll space-y-0.5" : "space-y-0.5", children: visibleNormalAgents.map((agent2) => {\n          const visual = getSidebarAgentVisual(agent2.status);\n          const statusLabel = getAgentStatusLabel(agent2.status);\n          const childSession = sessionsById.get(agent2.childSessionId);\n          const displayName = stripAgentPrefix(agent2.name);\n          const isSelectedChild = Boolean(agent2.childSessionId && selectedSessionId === agent2.childSessionId);\n          return /* @__PURE__ */ jsxRuntimeExports.jsxs(\n            "div",\n            {\n              className: "group shine-subagent-row",\n              "data-selected": isSelectedChild ? "true" : void 0,\n              "data-agent-status": agent2.status,\n              title: buildSidebarAgentTooltip(agent2, statusLabel, childSession),\n              onClick: () => selectSession(agent2.childSessionId),\n              children: [\n                /* @__PURE__ */ jsxRuntimeExports.jsx("span", {\n                  className: \`shine-subagent-dot \${visual.pulse ? "animate-pulse" : ""}\`,\n                  style: { backgroundColor: visual.dotColor },\n                  "aria-hidden": true\n                }),\n                /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-caption truncate flex-1 min-w-0", children: displayName }),\n                visual.showLabel && /* @__PURE__ */ jsxRuntimeExports.jsx(\n                  "span",\n                  {\n                    className: "text-[11px] font-medium flex-shrink-0",\n                    style: { color: visual.labelColor },\n                    children: statusLabel\n                  }\n                ),\n                (agent2.status === "running" || agent2.status === "pending") && /* @__PURE__ */ jsxRuntimeExports.jsx(\n                  "button",\n                  {\n                    type: "button",\n                    onClick: (e3) => {\n                      e3.stopPropagation();\n                      window.shineAI.agent.cancel(agent2.agentId);\n                    },\n                    title: t2("sessionItem.forceCloseAgent"),\n                    className: "w-4 h-4 flex items-center justify-center rounded text-text-muted hover:text-accent-red hover:bg-accent-red/10 btn-transition flex-shrink-0 opacity-0 group-hover:opacity-100",\n                    children: /* @__PURE__ */ jsxRuntimeExports.jsx(X$1, { className: "w-3 h-3" })\n                  }\n                )\n              ]\n            },\n            agent2.agentId\n          );\n        }) }),\n        (hiddenNormalCount > 0 || (showAllAgents && sortedNormalAgents.length > DEFAULT_VISIBLE_SUBAGENTS)) && /* @__PURE__ */ jsxRuntimeExports.jsx(\n          "button",\n          {\n            type: "button",\n            "data-shine-subagent-toggle": showAllAgents ? "collapse" : "expand",\n            onClick: (e3) => {\n              e3.stopPropagation();\n              setShowAllAgents((prev) => !prev);\n            },\n            className: "shine-subagent-more",\n            children: showAllAgents\n              ? (instance.language.startsWith("zh") ? \`收起（共 \${sortedNormalAgents.length} 个）\` : \`Collapse (\${sortedNormalAgents.length})\`)\n              : (instance.language.startsWith("zh") ? \`展开其余 \${hiddenNormalCount} 个\` : \`Show \${hiddenNormalCount} more\`)\n          }\n        )\n      ] })`,
      MARKER_LIST,
      'AgentSubList compact row rendering and pagination',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchSidebarSubagents() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rendererPath = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  const res = patchSidebarSubagentsSource(fs.readFileSync(rendererPath, 'utf8'));
  if (res.changed) fs.writeFileSync(rendererPath, res.source);
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchSidebarSubagents() ? 'patched sidebar sub-agents' : 'already patched');
}
