import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 对话区信息降噪：让过程信息的呈现与 WorkBuddy 对齐。
//   1. 收起态的工具组摘要改成「动词 + 目标」（如「修改、运行校验：a.ts」），
//      不再显示「已运行 N 个操作」这类聚合计数，也不再拼接「工具名(次数)」chip；
//   2. 弱过程旁白（很短的进度叙述）不再单独成行，避免同一轮反复出现灰字；
//   3. 我加的运行状态条不再与工具组摘要重复计数，改为只显示当前阶段与用时。
// 只改展示层，不改数据来源、状态判定与任何消息内容。

function replaceOnce(source, before, after, label) {
  if (source.includes(after)) return source;
  const count = source.split(before).length - 1;
  if (count !== 1) throw Error(`Chat noise anchor "${label}" matched ${count} times`);
  return source.replace(before, after);
}

export function patchChatNoiseRenderer(source) {
  // 1. 收起态摘要：WorkBuddy 用「动词 + 目标」概括一轮操作，
  //    例如「修改、运行校验：chat-noise-preview.mjs」，不再显示聚合计数。
  // 第 7 步会再把这段换成一行摘要；已换过则跳过，保持可重放。
  if (!source.includes('return toolSegment.text;')) source = replaceOnce(source,
    '    const parts = [t2("toolGroup.ranOperations", { count: toolCount })];\n    if (failedCount > 0) parts.push(t2("toolGroup.failedCount", { count: failedCount }));\n    if (pendingCount > 0) parts.push(t2("toolGroup.pendingCount", { count: pendingCount }));\n    if (completedDuration) parts.push(completedDuration);\n    return parts.join(" · ");',
    '    const parts = [];\n    const groupSummary = describeToolGroup(operations);\n    if (groupSummary) parts.push(groupSummary);\n    if (failedCount > 0) parts.push(t2("toolGroup.failedCount", { count: failedCount }));\n    if (pendingCount > 0) parts.push(t2("toolGroup.pendingCount", { count: pendingCount }));\n    if (completedDuration) parts.push(completedDuration);\n    return parts.join(" · ");',
    'tool group summary label');

  // 依赖注入：摘要生成函数来自可读扩展。
  // 后续步骤会扩展这条 import；已存在任何来自该模块的 import 就跳过。
  if (!source.includes('from "./dev-tool-summary.mjs";')) source = replaceOnce(source,
    'import { backgroundVisibleGroups } from "./dev-background-collapse.mjs";',
    'import { backgroundVisibleGroups } from "./dev-background-collapse.mjs";\nimport { describeToolGroup } from "./dev-tool-summary.mjs";',
    'tool summary import');

  // 2. 旧版曾在未展开时隐藏短过程旁白。WorkBuddy 进行中会完整显示「说一句、做一步」，
  //    结束轮已由折叠逻辑整体收起，因此这里撤销旧注入（兼容已打过旧补丁的 bundle）。
  const narrationGuard = '\n                      if (turnCollapseData?.collapseHeaders.has(gKey) && !expandedTurns.has(turnCollapseData.collapseHeaders.get(gKey).turnId) && group2.type === "message" && group2.message?.role === "assistant" && (isWeakProcessNarration(group2.message) || isProcessOnlyAssistantMessage(group2.message))) return elements;';
  if (source.split(narrationGuard).length > 2) throw Error('Chat noise anchor "process narration guard" matched more than once');
  source = source.replace(narrationGuard, '');

  // ---- 以下按 WorkBuddy 的对话形态（metaFold）重做工具行 ----
  if (source.includes('import { describeToolGroup, summarizeToolSegment, runningToolSummary, formatCompactFileChangePath, computeLiveProcessWindow, WAITING_HINTS_ZH, WAITING_HINTS_EN } from "./dev-tool-summary.mjs";')) {
    source = replaceOnce(source,
      'import { describeToolGroup, summarizeToolSegment, runningToolSummary, formatCompactFileChangePath, computeLiveProcessWindow, WAITING_HINTS_ZH, WAITING_HINTS_EN } from "./dev-tool-summary.mjs";',
      'import { describeToolGroup, summarizeToolSegment, runningToolSummary, formatCompactFileChangePath, computeLiveProcessWindow, deriveLiveFooterStatus, formatLiveElapsed, WAITING_HINTS_ZH, WAITING_HINTS_EN } from "./dev-tool-summary.mjs";',
      'tool segment import live footer upgrade');
  } else if (source.includes('import { describeToolGroup, summarizeToolSegment, runningToolSummary } from "./dev-tool-summary.mjs";')) {
    source = replaceOnce(source,
      'import { describeToolGroup, summarizeToolSegment, runningToolSummary } from "./dev-tool-summary.mjs";',
      'import { describeToolGroup, summarizeToolSegment, runningToolSummary, formatCompactFileChangePath, computeLiveProcessWindow, deriveLiveFooterStatus, formatLiveElapsed, WAITING_HINTS_ZH, WAITING_HINTS_EN } from "./dev-tool-summary.mjs";',
      'tool segment import upgrade');
  } else if (!source.includes('deriveLiveFooterStatus')) {
    source = replaceOnce(source,
      'import { describeToolGroup } from "./dev-tool-summary.mjs";',
      'import { describeToolGroup, summarizeToolSegment, runningToolSummary, formatCompactFileChangePath, computeLiveProcessWindow, deriveLiveFooterStatus, formatLiveElapsed, WAITING_HINTS_ZH, WAITING_HINTS_EN } from "./dev-tool-summary.mjs";',
      'tool segment import');
  }

  // 4. 工具行严格夹在正文之间：被正文（包括简短过程叙述）隔开的工具不再合并成一块，
  //    只有中间没有任何消息的连续工具才合成一行。
  source = replaceOnce(source,
    'if (candidate.type !== "message" || !isBridgeableProcessAssistantMessage(candidate.message)) break;',
    'break; /* wb-no-bridge-merge: 任何消息都打断合并 */ if (candidate.type !== "message" || !isBridgeableProcessAssistantMessage(candidate.message)) break;',
    'no merge across narration');

  // 5. 进行中的一轮完整展示「正文 / 工具行」交替的过程，与 WorkBuddy 一致；
  //    结束后仍整轮折叠成一行。
  source = replaceOnce(source,
    '    if (lightCollapseLastTurn) {\n',
    '    if (lightCollapseLastTurn) continue; /* wb-show-live-turn */\n    if (lightCollapseLastTurn) {\n',
    'live turn fully visible');

  // 6. 轮次头文案：处理中「已处理 Xs」，结束「已完成 Xs」（WorkBuddy streamingDuration / fold.completed）。
  source = replaceOnce(source,
    'processed: "已处理",\n  processing: "处理中"',
    'processed: "已完成",\n  processing: "已处理"',
    'turn duration zh');
  source = replaceOnce(source,
    'const turnDuration$1 = {\n  processed: "Processed",\n  processing: "Processing"\n};',
    'const turnDuration$1 = {\n  processed: "Completed",\n  processing: "Processed"\n};',
    'turn duration en');

  // 6.1 进行中轮次头前缀改用 WorkBuddy 的「已处理」（保留已完成轮次的「用时」以兼容现有回归断言）。
  source = replaceOnce(source,
    'const durationPrefix = inProgressLastTurn ? (instance.language.startsWith("zh") ? "进行中" : "In progress") : (instance.language.startsWith("zh") ? "用时" : "Elapsed");',
    'const durationPrefix = inProgressLastTurn ? (instance.language.startsWith("zh") ? "已处理" : "Processed") : (instance.language.startsWith("zh") ? "用时" : "Elapsed");',
    'live turn duration prefix');

  // 6.2 思考过程文案与样式对齐 WorkBuddy 的「深度思考」一行灰字 + 细折叠箭头（无紫色呼吸圆点）。
  //     同时放行非 openai-api 会话中「仅含思考过程、随后紧接工具调用」的步骤消息，使其像 WorkBuddy 一样在时间线中逐条展示「深度思考」。
  source = replaceOnce(source,
    'if (msg.role === "assistant" && isThinkingOnlyAssistantMessage(msg)) {\n                        return elements;\n                      }',
    'if (msg.role === "assistant" && hideOpenAiThinking && isThinkingOnlyAssistantMessage(msg)) {\n                        return elements;\n                      }',
    'render thinking-only steps in non-openai sessions');
  source = replaceOnce(source,
    '  thinkingProcess: "思考过程",',
    '  thinkingProcess: "深度思考",',
    'thinking label zh');
  source = replaceOnce(source,
    '  systemNote: "系统说明",\n  thinking: "思考中",',
    '  systemNote: "系统说明",\n  thinking: "深度思考",',
    'live thinking label zh');
  if (!source.includes('wb-thinking-live')) {
    source = replaceOnce(source,
`      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "w-1.5 h-1.5 rounded-full bg-accent-purple/80 animate-pulse" }),
      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: t2("bubble.thinking") }),`,
`      wbRenderLiveSpinner(13),
      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-thinking-live wb-shimmer-text", children: t2("bubble.thinking") }),`,
      'live thinking no purple dot');
  } else if (!source.includes('wb-thinking-live wb-shimmer-text')) {
    source = replaceOnce(source,
      '      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-thinking-live", children: t2("bubble.thinking") }),',
      '      wbRenderLiveSpinner(13),\n      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-thinking-live wb-shimmer-text", children: t2("bubble.thinking") }),',
      'live thinking spinner and shimmer');
  }
  if (!source.includes('wb-thinking-block')) {
    source = replaceOnce(source,
`  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "my-1", children: [
    /* @__PURE__ */ jsxRuntimeExports.jsxs(
      "button",
      {
        type: "button",
        onClick: () => setExpanded(!expanded),
        className: "group inline-flex items-center gap-1 text-caption text-text-muted hover:text-text-secondary transition-colors",
        children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-tiny text-text-muted/60 opacity-70 group-hover:opacity-100", children: expanded ? "▼" : "▶" }),
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: durationLabel ? t2("bubble.thoughtFor", { duration: durationLabel }) : t2("bubble.thinkingProcess") })
        ]
      }
    ),
    expanded && /* @__PURE__ */ jsxRuntimeExports.jsx(
      "div",
      {
        className: "mt-0.5 pl-3.5 text-caption text-text-muted/60 whitespace-pre-wrap",`,
`  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "wb-thinking-block my-1", "data-expanded": expanded ? "true" : "false", children: [
    /* @__PURE__ */ jsxRuntimeExports.jsxs(
      "button",
      {
        type: "button",
        onClick: () => setExpanded(!expanded),
        title: durationLabel ? t2("bubble.thoughtFor", { duration: durationLabel }) : void 0,
        className: "wb-thinking-toggle group inline-flex items-center gap-1.5 text-caption text-text-muted hover:text-text-primary transition-colors",
        children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: t2("bubble.thinkingProcess") }),
          /* @__PURE__ */ jsxRuntimeExports.jsx(ChevronDown, { size: 13, className: "wb-tool-caret flex-shrink-0", "aria-hidden": true, style: { transform: expanded ? "rotate(180deg)" : "none", transition: "transform .15s ease" } })
        ]
      }
    ),
    expanded && /* @__PURE__ */ jsxRuntimeExports.jsx(
      "div",
      {
        className: "wb-thinking-body mt-1 pl-3 text-caption text-text-muted/75 whitespace-pre-wrap",`,
      'thinking block workbuddy style');
  } else if (source.includes('children: durationLabel ? t2("bubble.thoughtFor", { duration: durationLabel }) : t2("bubble.thinkingProcess")')) {
    source = replaceOnce(source,
`        className: "wb-thinking-toggle group inline-flex items-center gap-1.5 text-caption text-text-muted hover:text-text-primary transition-colors",
        children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: durationLabel ? t2("bubble.thoughtFor", { duration: durationLabel }) : t2("bubble.thinkingProcess") }),`,
`        title: durationLabel ? t2("bubble.thoughtFor", { duration: durationLabel }) : void 0,
        className: "wb-thinking-toggle group inline-flex items-center gap-1.5 text-caption text-text-muted hover:text-text-primary transition-colors",
        children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: t2("bubble.thinkingProcess") }),`,
      'thinking block concise label');
  }

  // 6.3 文件改动行：优先显示相对工作目录路径（超深或目录外路径缩为「…/父目录/文件名」），悬停显示完整绝对路径；同时保留 +N -M（含 -0）及右侧折叠箭头。
  source = replaceOnce(source,
    '    return s2.sessions.find((x2) => x2.id === sid)?.config?.workingDirectory ?? "";',
    '    const sess2 = s2.sessions.find((x2) => x2.id === sid);\n    return sess2?.worktreePath ?? sess2?.config?.worktreePath ?? sess2?.config?.workingDirectory ?? sess2?.workingDirectory ?? "";',
    'file card working directory fallback');
  if (!source.includes('wb-file-caret')) {
    source = replaceOnce(source,
`              title: isHtml ? t2("fileChange.clickToPreviewHtml") : t2("fileChange.clickToOpen"),
              onClick: (e3) => {
                e3.stopPropagation();
                void runOpen(isHtml ? "preview" : defaultAction);
              },
              children: fileName
            }
          ),`,
`              title: (filePath ? filePath + "\\n" : "") + (isHtml ? t2("fileChange.clickToPreviewHtml") : t2("fileChange.clickToOpen")),
              onClick: (e3) => {
                e3.stopPropagation();
                void runOpen(isHtml ? "preview" : defaultAction);
              },
              children: formatCompactFileChangePath(filePath, workingDirectory) || fileName
            }
          ),`,
      'file card compact relative path');
    source = replaceOnce(source,
`          /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "flex items-center gap-1.5 flex-shrink-0", children: [
            fc2.additions > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "flex items-center gap-0.5 text-accent-green", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx(Plus$1, { size: 10 }),
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: fc2.additions })
            ] }),
            fc2.deletions > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "flex items-center gap-0.5 text-accent-red", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx(Minus, { size: 10 }),
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: fc2.deletions })
            ] })
          ] })`,
`          /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "wb-file-stats flex items-center gap-1.5 flex-shrink-0", children: [
            (fc2.additions > 0 || fc2.deletions > 0) && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-accent-green", children: "+" + (fc2.additions || 0) }),
            (fc2.additions > 0 || fc2.deletions > 0) && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-accent-red", children: "-" + (fc2.deletions || 0) }),
            /* @__PURE__ */ jsxRuntimeExports.jsx(ChevronDown, { size: 13, className: "wb-file-caret wb-tool-caret flex-shrink-0 text-text-muted", "aria-hidden": true, style: { transform: expanded ? "rotate(180deg)" : "none", transition: "transform .15s ease" } })
          ] })`,
      'file card workbuddy stats and caret');
  } else if (source.includes('children: filePath || fileName')) {
    source = replaceOnce(source,
`              title: isHtml ? t2("fileChange.clickToPreviewHtml") : t2("fileChange.clickToOpen"),
              onClick: (e3) => {
                e3.stopPropagation();
                void runOpen(isHtml ? "preview" : defaultAction);
              },
              children: filePath || fileName`,
`              title: (filePath ? filePath + "\\n" : "") + (isHtml ? t2("fileChange.clickToPreviewHtml") : t2("fileChange.clickToOpen")),
              onClick: (e3) => {
                e3.stopPropagation();
                void runOpen(isHtml ? "preview" : defaultAction);
              },
              children: formatCompactFileChangePath(filePath, workingDirectory) || fileName`,
      'file card upgrade to compact relative path');
  }

  // 6.4 进行中一轮已逐条展示文件改动行（路径 +143 -0 ˅），不再紧跟重复渲染「已编辑 N 个文件 进行中 / 撤销 / 审核」汇总条。
  source = replaceOnce(source,
    '  const { products, totalFiles, totalAdditions, totalDeletions, status: status2 } = summary2;\n  if (totalFiles < 1) return null;',
    '  const { products, totalFiles, totalAdditions, totalDeletions, status: status2 } = summary2;\n  if (totalFiles < 1 || status2 === "streaming") return null;',
    'hide redundant streaming turn product summary');

  // 7. 工具行：「图标 + 动作 目标」一行灰字，不带耗时与计数；进行中写作「正在…」；
  //    失败行换成红色标记。
  //    插在后台补丁的 useEffect 之后，避免夹在它的锚点中间导致该补丁重复注入。
  if (!source.includes('const waitingPlaceholder = (() => {')) source = replaceOnce(source,
    '  reactExports.useEffect(()=>{if(backgroundReveal?.toolUseId && operations.some(op=>op.toolUseId===backgroundReveal.toolUseId))setExpanded(true);},[backgroundReveal,operations]);\n',
    '  reactExports.useEffect(()=>{if(backgroundReveal?.toolUseId && operations.some(op=>op.toolUseId===backgroundReveal.toolUseId))setExpanded(true);},[backgroundReveal,operations]);\n  const toolSegment = reactExports.useMemo(() => summarizeToolSegment(operations), [operations]);\n  const ToolSegmentIcon = toolSegment.failed > 0 ? CircleAlert : ({ read: FileText, search: FolderOpen, research: Globe, modify: Pencil, command: SquareTerminal, diagnostics: Wrench, plan: ListTodo, collab: Users, external: Plug })[toolSegment.group] || Wrench;\n',
    'tool segment state');
  source = replaceOnce(source,
    '    if (effectiveActive) {\n      const activeName',
    '    if (effectiveActive) return runningToolSummary(toolSegment.text); /* wb-tool-line */\n    if (effectiveActive) {\n      const activeName',
    'running tool line');
  source = replaceOnce(source,
    '    const parts = [];\n    const groupSummary = describeToolGroup(operations);\n    if (groupSummary) parts.push(groupSummary);\n    if (failedCount > 0) parts.push(t2("toolGroup.failedCount", { count: failedCount }));\n    if (pendingCount > 0) parts.push(t2("toolGroup.pendingCount", { count: pendingCount }));\n    if (completedDuration) parts.push(completedDuration);\n    return parts.join(" · ");',
    '    return toolSegment.text;',
    'settled tool line');
  if (!source.includes('"data-failed": toolSegment.failed > 0 ? "true" : "false"')) {
    source = replaceOnce(source,
      'wb-tool-group my-1 ${expanded ? "rounded-md border border-border-faint/60 bg-bg-tertiary/15 overflow-hidden" : ""}`, "data-expanded": expanded ? "true" : "false", children: [',
      'wb-tool-group my-1 ${expanded ? "rounded-md border border-border-faint/60 bg-bg-tertiary/15 overflow-hidden" : ""}`, "data-expanded": expanded ? "true" : "false", "data-active": effectiveActive ? "true" : "false", "data-failed": toolSegment.failed > 0 ? "true" : "false", children: [',
      'tool line failed flag');
  }
  if (!source.includes('wb-tool-icon')) {
    source = replaceOnce(source,
      '/* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-tiny text-text-muted/60 flex-shrink-0 opacity-70 group-hover:opacity-100", children: expanded ? "▼" : "▶" }),',
      '!effectiveActive && /* @__PURE__ */ jsxRuntimeExports.jsx(ToolSegmentIcon, { size: 13, className: `wb-tool-icon flex-shrink-0 ${toolSegment.failed > 0 ? "text-accent-red" : "text-text-muted"}`, "aria-hidden": true }),',
      'tool line icon');
  }
  if (!source.includes('wb-tool-failed')) {
    source = replaceOnce(source,
      '          hasError && !isMixedState && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-tiny text-accent-red/80 flex-shrink-0", children: "ERROR" }),\n          isMixedState && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-tiny text-accent-yellow/80 flex-shrink-0", children: "MIXED" })',
      '          toolSegment.failed > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-tool-failed text-tiny text-accent-red flex-shrink-0", children: instance.language.startsWith("zh") ? `${toolSegment.failed} 个失败` : `${toolSegment.failed} failed` })',
      'tool line failure mark');
  }

  if (!source.includes('wb-tool-active-spinner') && !source.includes('function ShineStopButton(')) {
    source = replaceOnce(source,
      '"data-expanded": expanded ? "true" : "false", "data-failed": toolSegment.failed > 0 ? "true" : "false", children: [',
      '"data-expanded": expanded ? "true" : "false", "data-active": effectiveActive ? "true" : "false", "data-failed": toolSegment.failed > 0 ? "true" : "false", children: [',
      'tool line active flag');
    source = replaceOnce(source,
      '          effectiveActive && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "inline-block w-2 h-2 border border-text-muted/50 border-t-transparent rounded-full animate-spin flex-shrink-0" }),\n          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-caption text-text-muted flex-shrink-0 truncate", children: summaryLabel2 }),',
      '          effectiveActive && wbRenderLiveSpinner(13, "wb-tool-active-spinner"),\n          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: `text-caption text-text-muted flex-shrink-0 truncate${effectiveActive ? " wb-shimmer-text" : ""}`, children: summaryLabel2 }),',
      'tool line refined spinner and shimmer');
  }

  // 7.1 标题行末尾的折叠箭头：WorkBuddy 的「运行命令 ˅」在文字右侧有个细箭头，
  //     展开时朝上、收起时朝下。上游用 ▼/▶ 文字符号，这里换成 SVG 箭头并加过渡。
  if (!source.includes('wb-tool-caret')) {
    source = replaceOnce(source,
      '          toolSegment.failed > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-tool-failed text-tiny text-accent-red flex-shrink-0", children: instance.language.startsWith("zh") ? `${toolSegment.failed} 个失败` : `${toolSegment.failed} failed` })',
      '          toolSegment.failed > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-tool-failed text-tiny text-accent-red flex-shrink-0", children: instance.language.startsWith("zh") ? `${toolSegment.failed} 个失败` : `${toolSegment.failed} failed` }),\n          /* @__PURE__ */ jsxRuntimeExports.jsx(ChevronDown, { size: 13, className: "wb-tool-caret flex-shrink-0", "aria-hidden": true, style: { transform: expanded ? "rotate(180deg)" : "none", transition: "transform .15s ease" } })',
      'tool line caret');
  }

  // 7.2 工具行的 emoji 图标（📖🔎💻◇🧰）换成正交线性图标。
  //     这些 emoji 在不同系统上字形、基线、颜色都不一样，混在一列灰字里显得杂乱；
  //     WorkBuddy 全程用 1.5px 描边的单色线性图标。
  //     helper 放在 DEFAULT_STYLE 之后：那里已经在 lucide 图标作用域内，且只注入一次。
  if (!source.includes('function wbRenderLiveSpinner(')) {
    source = replaceOnce(source,
      'const DEFAULT_STYLE = { icon: "🧰", color: "text-text-secondary", label: "Tool" };\n',
      'const DEFAULT_STYLE = { icon: "🧰", color: "text-text-secondary", label: "Tool" };\n'
      + '// WorkBuddy 风格细线缺口旋转刷新环：低对比度底轨 + 270° 圆头旋转弧线。\n'
      + 'function wbRenderLiveSpinner(size = 13.5, extraClass = "") {\n'
      + '  return /* @__PURE__ */ jsxRuntimeExports.jsxs("svg", {\n'
      + '    width: size,\n'
      + '    height: size,\n'
      + '    viewBox: "0 0 16 16",\n'
      + '    fill: "none",\n'
      + '    "aria-hidden": true,\n'
      + '    className: ("wb-live-spinner flex-shrink-0 " + extraClass).trim(),\n'
      + '    children: [\n'
      + '      /* @__PURE__ */ jsxRuntimeExports.jsx("circle", { cx: 8, cy: 8, r: 6, stroke: "currentColor", strokeOpacity: 0.2, strokeWidth: 1.75 }),\n'
      + '      /* @__PURE__ */ jsxRuntimeExports.jsx("path", { d: "M14 8a6 6 0 0 0-6-6", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round" })\n'
      + '    ]\n'
      + '  });\n'
      + '}\n',
      'live spinner svg helper');
  }
  if (!source.includes('function wbToolIconOf(')) {
    source = replaceOnce(source,
      'const DEFAULT_STYLE = { icon: "🧰", color: "text-text-secondary", label: "Tool" };\n',
      'const DEFAULT_STYLE = { icon: "🧰", color: "text-text-secondary", label: "Tool" };\n'
      + '// 工具行图标：按工具类型挑同族的线性图标，替代原先的 emoji。\n'
      + 'function wbToolIconOf(toolName, kind, legacy) {\n'
      + '  if (toolName === "Grep" || toolName === "grep" || toolName === "Glob" || toolName === "glob") return FolderOpen;\n'
      + '  if (kind === "image" || kind === "imageRead" || kind === "screenshot") return Image$1;\n'
      + '  if (kind === "command" || kind === "test") return SquareTerminal;\n'
      + '  if (kind === "change") return Pencil;\n'
      + '  if (kind === "read") return FileText;\n'
      + '  if (kind === "skill" || kind === "skillSearch") return Code;\n'
      + '  if (toolName === "Read" || toolName === "read_file") return FileText;\n'
      + '  if (toolName === "Write" || toolName === "write_file" || toolName === "Edit" || toolName === "edit_file") return Pencil;\n'
      + '  if (toolName === "Bash" || toolName === "bash" || toolName === "shell" || toolName === "localShellCall") return SquareTerminal;\n'
      + '  return Wrench;\n'
      + '}\n',
      'tool row icon helper');
  }
  if (!source.includes('const wbToolIcon = ')) {
    // 必须放在 humanInfo / style2 之后：这两个是 const，提前引用会命中 TDZ。
    // 锚点选 filePath 那行，它在同一个组件作用域里、且唯一。
    source = replaceOnce(source,
      '  const filePath = operationInfo(resolvedOperation).evidence || (FILE_TOOLS.has(effectiveToolName)',
      '  const wbToolIcon = wbToolIconOf(effectiveToolName, humanInfo.kind);\n  const filePath = operationInfo(resolvedOperation).evidence || (FILE_TOOLS.has(effectiveToolName)',
      'tool row icon resolve');
    source = replaceOnce(source,
      '          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: style2.icon }),\n          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: `font-semibold ${style2.color}`, children: showHumanToolLabel ? style2.label : effectiveToolName || style2.label }),',
      '          /* @__PURE__ */ jsxRuntimeExports.jsx(wbToolIcon, { size: 13, className: "wb-tool-row-icon flex-shrink-0", "aria-hidden": true }),\n          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: `wb-tool-row-label ${style2.color}`, children: showHumanToolLabel ? style2.label : effectiveToolName || style2.label }),',
      'tool row icon');
  }

  // 8. 运行态等待占位、底部常驻动态执行条 & 超长步骤滑动窗口收拢（WorkBuddy 极简克制风）。
  //    - 首包到达前：显示「已处理 Xs」+「⟳ 等待模型响应 · Xs  |  沉稳状态说明」。
  //    - 进入生成/工具执行后：底部常驻显示「⟳ 正在xxx · 1m 24s  |  实用贴士」，带旋转刷新环与柔和文字流光；一旦本轮结束/报错/停止立即收起。
  const nextWaitingBlock = `  const waitingPlaceholder = (() => {
    const liveFooterActive = Boolean((isStreaming || statusLive || sessionLive && status2 === "running") && status2 !== "error" && status2 !== "failed" && status2 !== "stopped" && status2 !== "completed" && status2 !== "interrupted" && !pendingAskQuestion && !pendingPlanApproval);
    if (!liveFooterActive) return null;
    const zh2 = instance.language.startsWith("zh");
    let turnUserTs = 0;
    for (let i2 = displayMessageGroups.length - 1; i2 >= 0; i2--) {
      const g2 = displayMessageGroups[i2];
      if (g2.type === "message" && g2.message?.role === "user") {
        const parsed2 = g2.message.timestamp ? new Date(g2.message.timestamp).getTime() : 0;
        if (Number.isFinite(parsed2) && parsed2 > 0) turnUserTs = parsed2;
        break;
      }
    }
    const nowMs = liveNowTick || Date.now();
    const turnElapsedSecs = turnUserTs > 0 && nowMs >= turnUserTs && nowMs - turnUserTs < 864e5 ? Math.floor((nowMs - turnUserTs) / 1e3) : 0;
    const effectiveSeconds = Math.max(thinkingSeconds, turnElapsedSecs);
    const elapsedShort = formatLiveElapsed(effectiveSeconds);
    const elapsedText = (zh2 ? "已处理 " : "Processed ") + elapsedShort;
    const liveStatus = deriveLiveFooterStatus({
      groups: displayMessageGroups,
      toolStatus: toolStatus2,
      lastActivity,
      workingDirectory,
      zh: zh2
    });
    const liveTipsZh = [
      "点右上角「副栏」可并排对照另一个会话，不打断当前任务",
      "执行过程中可直接发送新消息，会自动排队等待处理",
      "在设置里可按需切换模型与推理强度，复杂任务更稳",
      "按 Ctrl+K 可快速搜索命令、会话、Skill 与 MCP 设置",
      "展开任意步骤可查看命令输出与文件改动详情"
    ];
    const liveTipsEn = [
      "Open Split Pane to compare another session side by side",
      "You can queue follow-up messages while the assistant is running",
      "Press Ctrl+K to jump across commands, sessions, skills, and settings",
      "Expand any step to inspect tool outputs and file diffs"
    ];
    const tipIndex = Math.floor(effectiveSeconds / 8);
    if (liveStatus.waitingFirstReply) {
      const hints = zh2 ? WAITING_HINTS_ZH : WAITING_HINTS_EN;
      const hint = hints[Math.floor(effectiveSeconds / 4) % hints.length];
      const waitingBase = zh2 ? "等待模型响应" : "Waiting for model";
      return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "wb-waiting-placeholder", "data-testid": "waiting-model-placeholder", "data-live-phase": liveStatus.phase, children: [
        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "wb-waiting-elapsed", children: elapsedText }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "wb-waiting-subline wb-live-tip-row", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "wb-live-status-main", children: [
            wbRenderLiveSpinner(13.5),
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-action wb-shimmer-text", children: waitingBase }),
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-elapsed", children: "· " + elapsedShort })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-tip-bar", "aria-hidden": true }),
          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-tip-hint", children: hint })
        ] })
      ] }, "waiting-model-placeholder");
    }
    const tips = zh2 ? liveTipsZh : liveTipsEn;
    return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "wb-live-tip", "data-testid": "live-process-tip", "data-live-phase": liveStatus.phase, children: [
      /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "wb-live-status-main", children: [
        wbRenderLiveSpinner(13.5),
        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-action wb-shimmer-text", children: liveStatus.label }),
        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-elapsed", children: "· " + elapsedShort })
      ] }),
      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-tip-bar", "aria-hidden": true }),
      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-tip-hint", children: tips[tipIndex % tips.length] })
    ] }, "live-process-tip");
  })();
  const liveProcessWindow = reactExports.useMemo(
    () => settings3.collapseProcessMessages ? computeLiveProcessWindow(displayMessageGroups, {
      isLive: Boolean(isStreaming || sessionLive || statusLive),
      expandedTurns
    }) : null,
    [displayMessageGroups, settings3.collapseProcessMessages, isStreaming, sessionLive, statusLive, expandedTurns]
  );`;

  if (source.includes('const waitingPlaceholder = (() => {')) {
    const wStart = source.indexOf('  const waitingPlaceholder = (() => {');
    const wEnd = source.indexOf('\n  const turnStartGroupIndex =', wStart);
    const existingBlock = wStart >= 0 && wEnd > wStart ? source.slice(wStart, wEnd) : '';
    if (wStart >= 0 && wEnd > wStart && existingBlock !== nextWaitingBlock && !existingBlock.includes('formatTransientRecoveryLabel(')) {
      source = source.slice(0, wStart) + nextWaitingBlock + source.slice(wEnd);
    }
  } else {
    source = replaceOnce(source,
      '  const turnStartGroupIndex = reactExports.useMemo(',
      nextWaitingBlock + '\n  const turnStartGroupIndex = reactExports.useMemo(',
      'waiting placeholder memo');
  }

  // 8.1 超长运行轮次的滑动收拢提示条与早期已完成步骤隐藏。
  source = replaceOnce(source,
    '                      if (turnCollapseData?.hiddenGroupKeys.has(gKey) && !backgroundResults.preservedAnswers.has(group2.message?.id)) return elements;',
    '                      if (turnCollapseData?.hiddenGroupKeys.has(gKey) && !backgroundResults.preservedAnswers.has(group2.message?.id)) return elements;\n                      if (liveProcessWindow?.anchorKey === gKey) {\n                        const zhFold = instance.language.startsWith("zh");\n                        const foldLabel = liveProcessWindow.expanded ? (zhFold ? `收起前 ${liveProcessWindow.foldedCount} 步` : `Collapse ${liveProcessWindow.foldedCount} earlier steps`) : (zhFold ? `已完成前 ${liveProcessWindow.foldedCount} 步` : `Completed ${liveProcessWindow.foldedCount} earlier steps`);\n                        elements.push(/* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: `wb-live-window-fold ${processRowIndent}`, "data-testid": "wb-live-window-fold", children: /* @__PURE__ */ jsxRuntimeExports.jsxs("button", { type: "button", "aria-expanded": liveProcessWindow.expanded ? "true" : "false", onClick: () => handleToggleTurnCollapse(liveProcessWindow.turnId), className: "wb-thinking-toggle group inline-flex items-center gap-1.5 text-caption text-text-muted hover:text-text-primary transition-colors", children: [/* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: foldLabel }), /* @__PURE__ */ jsxRuntimeExports.jsx(ChevronDown, { size: 13, className: "wb-tool-caret flex-shrink-0", "aria-hidden": true, style: { transform: liveProcessWindow.expanded ? "rotate(180deg)" : "none", transition: "transform .15s ease" } })] }) }, `live-window-fold-${liveProcessWindow.turnId}`));\n                      }\n                      if (liveProcessWindow?.hiddenKeys.has(gKey) && !backgroundResults.preservedAnswers.has(group2.message?.id)) return elements;',
    'live process sliding window');

  // 占位渲染在对话流末尾（flatMap 之后、子任务列表之前）。
  if (!source.includes('\n                  waitingPlaceholder,')) source = replaceOnce(source,
    '                      return elements;\n                    })\n                  ] }),\n                  /* @__PURE__ */ jsxRuntimeExports.jsx(\n                    SubAgentRoster,',
    '                      return elements;\n                    })\n                  ] }),\n                  waitingPlaceholder,\n                  /* @__PURE__ */ jsxRuntimeExports.jsx(\n                    SubAgentRoster,',
    'waiting placeholder render');

  return source;
}

export function patchChatNoiseFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const target = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  fs.writeFileSync(target, patchChatNoiseRenderer(fs.readFileSync(target, 'utf8')));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchChatNoiseFiles();
