import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 对话区信息降噪：让过程信息的呈现与 WorkBuddy 对齐。
//   工具组只负责配对调用和结果。逐条显示操作，原始命令与输出由用户按行展开。
//   保留过程旁白、真实任务计划和最终答复；仅手动收起已结束轮次。
// 只改展示层，不改数据来源、状态判定与任何消息内容。

function replaceOnce(source, before, after, label) {
  if (source.includes(after)) return source;
  const count = source.split(before).length - 1;
  if (count !== 1) throw Error(`Chat noise anchor "${label}" matched ${count} times`);
  return source.replace(before, after);
}

function section(source, start, end, transform) {
  const left = source.indexOf(start);
  const right = source.indexOf(end, left + start.length);
  if (left < 0 || right < 0 || left !== source.lastIndexOf(start)) throw Error('Chat step anchor changed: ' + start);
  return source.slice(0, left) + transform(source.slice(left, right)) + source.slice(right);
}

// Keep the existing input/result pairing and image extraction. Only an individual
// tool card owns a disclosure; a group is a layout boundary, not another button.
function patchStepList(source) {
  const start = source.includes('function getCollapsedLiveSummary(operations, effectiveActive) {')
    ? 'function getCollapsedLiveSummary(operations, effectiveActive) {' : 'const ToolOperationGroup = React$1.memo(function ToolOperationGroup2(';
  return section(source, start, 'ToolOperationGroup.displayName = "ToolOperationGroup";', previous => {
    const images = previous.indexOf('  const groupImages = reactExports.useMemo(');
    const end = previous.indexOf('  }, [operations]);', images);
    if (images < 0 || end < 0 || !previous.includes('aggregateOperations(messages2)')) throw Error('Tool group body changed');
    const extract = previous.slice(images, end + '  }, [operations]);'.length);
    return `const ToolOperationGroup = React$1.memo(function ToolOperationGroup2({ messages: messages2, isActive: isActive2, isSessionStreaming, backgroundReveal }) {
  const [expandedSearchRuns, setExpandedSearchRuns] = reactExports.useState({});
  const operations = reactExports.useMemo(() => aggregateOperations(messages2), [messages2]);
  const annotatedOperations = reactExports.useMemo(() => operations.map((op, idx) => op.result?.isError ? { ...op, outcomeStatus: classifyOperationOutcome(op, idx, operations) } : op), [operations]);
  const displayEntries = reactExports.useMemo(() => groupConsecutiveSearchRuns(annotatedOperations), [annotatedOperations]);
  const failed = annotatedOperations.filter(op => op.outcomeStatus === "failed").length;
  const allFailed = failed > 0 && failed === operations.length;
  const zh = instance.language?.startsWith("zh") !== false;
${extract}
  if (!operations.length) return null;
  return jsxRuntimeExports.jsxs("div", { className: "wb-tool-group", "data-shine-tool-flow": true,
    "data-failed": failed > 0 ? "true" : "false", "data-all-failed": allFailed ? "true" : "false", children: [
    jsxRuntimeExports.jsx("div", { "data-shine-tool-steps": true, children: displayEntries.map((entry) => {
      if (entry.type !== "search_batch") {
        const operation = entry.operation;
        return jsxRuntimeExports.jsx(ToolUseCard$1, { operation, compact: true, backgroundReveal, stepLive: !!isActive2 && isSessionStreaming !== false }, operation.id);
      }
      const isOpen = Boolean(expandedSearchRuns[entry.id]);
      const isToolDiscovery = entry.category === "tool_discovery";
      const baseVerb = isToolDiscovery
        ? (zh ? "查找可用工具" : "Find available tools")
        : entry.category === "content_search"
          ? (zh ? "搜索内容" : "Search content")
          : (zh ? "搜索文件" : "Find files");
      const BatchIcon = isToolDiscovery ? Wrench : FolderOpen;
      const preview = entry.patterns.length > 0 ? (entry.patterns.slice(0, 3).join("、") + (entry.patterns.length > 3 ? (zh ? " 等" : " …") : "")) : "";
      return jsxRuntimeExports.jsxs("div", { className: "wb-search-batch my-0.5 mx-1", "data-shine-search-batch": entry.count, "data-shine-search-category": entry.category, children: [
        jsxRuntimeExports.jsxs("button", {
          type: "button",
          "aria-expanded": isOpen,
          onClick: () => setExpandedSearchRuns((prev) => ({ ...prev, [entry.id]: !prev[entry.id] })),
          className: "wb-tool-row wb-search-batch-row w-full text-left flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-mono transition-colors bg-bg-tertiary/60 text-text-secondary border border-border-faint",
          children: [
            jsxRuntimeExports.jsx(BatchIcon, { size: 13, className: "wb-tool-row-icon flex-shrink-0", "aria-hidden": true }),
            jsxRuntimeExports.jsx("span", { className: "wb-tool-row-label truncate", children: \`\${baseVerb} ×\${entry.count}\` }),
            preview && jsxRuntimeExports.jsx("span", { className: "wb-search-batch-preview truncate", children: preview }),
            jsxRuntimeExports.jsx(isOpen ? ChevronDown : ChevronRight, { size: 13, className: "shine-tool-step-caret", "aria-hidden": true })
          ]
        }),
        isOpen && jsxRuntimeExports.jsx("div", { className: "wb-search-batch-children", children: entry.operations.map((operation) => jsxRuntimeExports.jsx(ToolUseCard$1, { operation, compact: true, backgroundReveal, stepLive: !!isActive2 && isSessionStreaming !== false }, operation.id)) })
      ] }, entry.id);
    }) }),
    groupImages.length > 0 && jsxRuntimeExports.jsx("div", { className: "wb-tool-group-images", children: jsxRuntimeExports.jsx(ChatToolResultImages, { paths: groupImages }) })
  ] });
});
`;
  });
}

export function patchChatNoiseRenderer(source) {

  // 依赖注入：摘要生成函数来自可读扩展。
  // 后续步骤会扩展这条 import；已存在任何来自该模块的 import 就跳过。
  if (!source.includes('from "./dev-tool-summary.mjs";')) source = replaceOnce(source,
    'import { backgroundVisibleGroups } from "./dev-background-collapse.mjs";',
    'import { backgroundVisibleGroups } from "./dev-background-collapse.mjs";\nimport { describeToolGroup } from "./dev-tool-summary.mjs";',
    'tool summary import');

  // 2. 旧版曾在未展开时隐藏短过程旁白。WorkBuddy 进行中会完整显示「说一句、做一步」，
  //    撤销旧注入，兼容已打过旧补丁的 bundle。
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
  //    相邻工具也各自显示一行。
  source = replaceOnce(source,
    'if (candidate.type !== "message" || !isBridgeableProcessAssistantMessage(candidate.message)) break;',
    'break; /* wb-no-bridge-merge: 任何消息都打断合并 */ if (candidate.type !== "message" || !isBridgeableProcessAssistantMessage(candidate.message)) break;',
    'no merge across narration');

  // 5. 进行中的一轮完整展示「正文 / 工具行」交替的过程，与 WorkBuddy 一致；
  //    结束后只响应用户的手动收起。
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
  // Only the conversation labels change; the model's reasoning control is separate.
  source = replaceOnce(source,
    source.includes('  thinkingProcess: "深度思考",') ? '  thinkingProcess: "深度思考",' : '  thinkingProcess: "思考过程",',
    '  thinkingProcess: "分析详情",', 'thinking label zh');
  const livePrefix = '  systemNote: "系统说明",\n  thinking: ';
  source = replaceOnce(source, livePrefix + (source.includes(livePrefix + '"深度思考",') ? '"深度思考",' : '"思考中",'),
    livePrefix + '"分析详情",', 'live thinking label zh');
  if (source.includes('const [thinkingFolded, setThinkingFolded]')) {
    source = replaceOnce(source, 'const [thinkingFolded, setThinkingFolded] = reactExports.useState(false);',
      'const [thinkingFolded, setThinkingFolded] = reactExports.useState(true);', 'collapse new messages');
    source = replaceOnce(source, 'durationMs, initialExpanded = true }) => {',
      'durationMs, initialExpanded = false }) => {', 'collapse history');
    source = source.replace('// Fold state for the live "深度思考" block while reasoning is still streaming.', '// Analysis details are opt-in for each message.')
      .replace('// the body stays visible by default but can be folded at any time.', '// keep it out of the transcript until explicitly opened.');
    source = replaceOnce(source, '    const canFold = Boolean(liveThinkingText);',
      '    if (!liveThinkingText) return null;\n    const canFold = Boolean(liveThinkingText);', 'no empty analysis disclosure');
    source = replaceOnce(source, '          "aria-expanded": canFold ? !thinkingFolded : void 0,',
      '          "aria-expanded": canFold ? !thinkingFolded : void 0,\n          title: thinkingElapsed > 0 ? t2("bubble.thoughtFor", { duration: elapsedLabel }) : void 0,', 'analysis duration tooltip');
    source = source.replace(`            thinkingElapsed > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "tabular-nums", children: [
              "· ",
              elapsedLabel
            ] }),
`, '');
    source = replaceOnce(source, '        onClick: () => setExpanded(!expanded),\n        title: durationLabel ?',
      '        onClick: () => setExpanded(!expanded),\n        "aria-expanded": expanded,\n        title: durationLabel ?', 'history disclosure state');
  }
  if (!source.includes('wb-thinking-live')) {
    source = replaceOnce(source,
`      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "w-1.5 h-1.5 rounded-full bg-accent-purple/80 animate-pulse" }),
      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: t2("bubble.thinking") }),`,
`      /* @__PURE__ */ jsxRuntimeExports.jsx(Clock, { size:13, "aria-hidden":true }),
      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-thinking-live", children: t2("bubble.thinking") }),`,
      'live thinking no purple dot');
  } else {
    source = source.replace('className: "wb-thinking-live wb-shimmer-text"', 'className: "wb-thinking-live"');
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

  // 7. 老版本上的工具组会被逐行视图整体替换，不再挂载组级计时器和摘要。
  if (!source.includes('"data-shine-tool-flow": true') || !source.includes('groupConsecutiveSearchRuns(annotatedOperations)') || !source.includes('entry.category === "tool_discovery"')) {
    source = patchStepList(source);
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

  // 8. 运行态等待占位与底部常驻动态执行条。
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
  })();`;

  if (source.includes('const waitingPlaceholder = (() => {')) {
    const wStart = source.indexOf('  const waitingPlaceholder = (() => {');
    const wEnd = source.indexOf('\n  const turnStartGroupIndex =', wStart);
    const existingBlock = wStart >= 0 && wEnd > wStart ? source.slice(wStart, wEnd) : '';
    if (wStart >= 0 && wEnd > wStart && existingBlock !== nextWaitingBlock && !existingBlock.includes('formatTransientRecoveryLabel(')) {
      source = source.slice(0, wStart) + nextWaitingBlock + source.slice(wEnd);
    }
  } else if (!source.includes('const agentStatusPlaceholder = (() => {')) {
    source = replaceOnce(source,
      '  const turnStartGroupIndex = reactExports.useMemo(',
      nextWaitingBlock + '\n  const turnStartGroupIndex = reactExports.useMemo(',
      'waiting placeholder memo');
  }

  // Upgrade the old sliding window without changing the history paging boundary.
  if (source.includes('  const liveProcessWindow = reactExports.useMemo(')) {
    source = section(source, '  const liveProcessWindow = reactExports.useMemo(', '  const turnStartGroupIndex = reactExports.useMemo(', () => '');
  }
  if (source.includes('if (liveProcessWindow?.anchorKey === gKey)')) {
    source = section(source, 'if (liveProcessWindow?.anchorKey === gKey)', 'if (group2.type === "tool_group")', () => '');
  }
  source = source.replace('formatCompactFileChangePath, computeLiveProcessWindow, ', 'formatCompactFileChangePath, ');

  // 占位渲染在对话流末尾（flatMap 之后、子任务列表之前）。
  if (!source.includes('\n                  waitingPlaceholder,')) source = replaceOnce(source,
    '                      return elements;\n                    })\n                  ] }),\n                  /* @__PURE__ */ jsxRuntimeExports.jsx(\n                    SubAgentRoster,',
    '                      return elements;\n                    })\n                  ] }),\n                  waitingPlaceholder,\n                  /* @__PURE__ */ jsxRuntimeExports.jsx(\n                    SubAgentRoster,',
    'waiting placeholder render');

  return patchStepRows(patchTurnDisclosure(patchAgentPresentation(source)));
}

function patchStepRows(source) {
  if (!/import \{[^\n]*groupConsecutiveSearchRuns[^\n]*\} from "\.\/dev-tool-summary\.mjs";/.test(source)) {
    source = source.replace(/^import \{ ([^\n]+) \} from "\.\/dev-tool-summary\.mjs";$/m, (m, names) =>
      names.includes('groupConsecutiveSearchRuns') ? m : `import { ${names}, groupConsecutiveSearchRuns } from "./dev-tool-summary.mjs";`
    );
  }
  if (source.includes('if (toolName === "Grep" || toolName === "grep" || toolName === "Glob" || toolName === "glob") return FolderOpen;') && !source.includes('toolName === "repo_map"')) {
    source = source.replace(
      'if (toolName === "Grep" || toolName === "grep" || toolName === "Glob" || toolName === "glob") return FolderOpen;',
      'if (toolName === "Grep" || toolName === "grep" || toolName === "Glob" || toolName === "glob") return FolderOpen;\n  if (toolName === "repo_map") return Code;'
    );
  }
  if (source.includes('const stepTitle = stepLabel(')) return source;
  source = source.replace(/^import \{ [^\n]+ \} from "\.\/dev-tool-summary\.mjs";$/m,
    'import { classifyOperationOutcome, parseStepInput, stepLabel, stepFailureLabel, formatCompactFileChangePath, deriveLiveFooterStatus, formatLiveElapsed, formatToolResultSummary, formatCommandSummary, WAITING_HINTS_ZH, WAITING_HINTS_EN, groupConsecutiveSearchRuns } from "./dev-tool-summary.mjs";');
  source = section(source, 'function mergeToolInputs(...inputs) {', 'function buildSummary({', block => block.replace('...current\n', '...parseStepInput(current)\n'));
  source = section(source, 'const ToolUseCard = ({', 'const CopyAllButton =', card => {
    const swap = (from, to) => { card = replaceOnce(card, from, to, 'individual tool details'); };
    swap('compact = false, backgroundReveal }) => {', 'compact = false, backgroundReveal, stepLive = true }) => {');
    swap('const isHardError = Boolean(isError && effectiveOutcome === "failed");', 'const isHardError = Boolean(isError && (backgroundJob || effectiveOutcome === "failed"));');
    card = section(card, '  const activityTool =', '  const showHumanToolLabel =', () => '');
    card = section(card, '  const summary2 = reactExports.useMemo(', '  const displayResult =', () => `  const stepZh = instance.language.startsWith("zh");
  const stepTitle = stepLabel(effectiveToolName, effectiveToolInput, stepZh, { fileLink: !!filePath, fallback: showHumanToolLabel ? style2.label : "" });
  const awaitingResult = !backgroundJob && (isPending || isStreamingResult);
  const resultText = effectiveToolResult || resolvedOperation.result?.content || resolvedOperation.liveResult?.content || "";
`);
    swap('truncateToolOutput(effectiveToolResult, isStreamingResult ? 16e3 : 12e3),\n    [effectiveToolResult, isStreamingResult]', 'truncateToolOutput(String(resultText), isStreamingResult ? 16e3 : 12e3),\n    [resultText, isStreamingResult]');
    card = card.replace('  const latestStream = effectiveOutputs[effectiveOutputs.length - 1]?.stream;\n', '');
    card = card.replace('  reactExports.useEffect(() => {\n    if (isHardError && !compact) {\n      setExpanded(true);\n    }\n  }, [compact, isHardError]);\n', '');
    card = section(card, '          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-tiny", children: expanded ? "▼" : "▶" })', '          /* @__PURE__ */ jsxRuntimeExports.jsx(wbToolIcon,', () => '');
    card = section(card, '          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: `wb-tool-row-label', '            /* @__PURE__ */ jsxRuntimeExports.jsx(\n              "span",', () => `          jsxRuntimeExports.jsx("span", { className: "wb-tool-row-label truncate", children: stepTitle }),
          filePath && jsxRuntimeExports.jsx("span", { className: "wb-tool-file truncate", children:
`);
    card = section(card, '            ),\n            effectiveSummary2 &&', '          isHtmlFile && filePath &&', () => `            ) }),
`);
    card = section(card, '          latestStream && isStreamingResult', '          isResult && isError && effectiveOutcome === "benign_miss"', () => `          awaitingResult && jsxRuntimeExports.jsx("span", { className: "shine-step-state text-tiny", "data-running": stepLive, children: stepLive ? (stepZh ? "执行中" : "Running") : (stepZh ? "未返回结果" : "No result") }),
          isResult && isHardError && jsxRuntimeExports.jsx("span", { className: "shine-tool-error text-tiny text-accent-red", children: stepFailureLabel(resultText,stepZh) }),
`);
    card = card.replace('isPending && !hasLiveOutput && !hasFinalResult &&', 'stepLive && isPending && !hasLiveOutput && !hasFinalResult &&');
    card = card.replace('jsxRuntimeExports.jsx(CopyAllButton, { text: effectiveToolResult })','jsxRuntimeExports.jsx(CopyAllButton, { text: String(resultText) })');
    return card;
  });
  // There is no longer a collapsed tool group for the optional output preview.
  const livePreview = source.indexOf('title: t2("general.settings.showLiveToolPreview.title")');
  if (livePreview !== -1) {
    const row = '      /* @__PURE__ */ jsxRuntimeExports.jsx(\n        SettingRow,';
    const left = source.lastIndexOf(row, livePreview), right = source.indexOf(row, livePreview);
    if (left < 0 || right < 0 || right - left > 1200) throw Error('Live preview preference moved');
    source = source.slice(0,left) + source.slice(right);
  }
  return source;
}

function patchTurnDisclosure(source) {
  if (source.includes('const [turnOpenOverrides, setTurnOpenOverrides]')) return source;
  const swap = (from, to) => { source = replaceOnce(source, from, to, 'manual turn disclosure'); };
  swap('import { agentTurns, createAgentUI }', 'import { agentTurns, createAgentUI, turnInitiallyOpen }');
  swap('const [expandedTurns, setExpandedTurns] = reactExports.useState(() => /* @__PURE__ */ new Set());', 'const [turnOpenOverrides, setTurnOpenOverrides] = reactExports.useState(() => new Map());');
  swap('setExpandedTurns(/* @__PURE__ */ new Set());', 'setTurnOpenOverrides(new Map());');
  swap('setExpandedTurns(prev=>new Set([...prev,turnId]))', 'setTurnOpenOverrides(prev=>new Map(prev).set(turnId,true))');
  swap('isStreaming, expandedTurns, sessionLive = false', 'isStreaming, turnOpenOverrides, sessionLive = false');
  swap('      expandedTurns,\n      sessionLive,', '      turnOpenOverrides,\n      sessionLive,');
  swap('statusLive, expandedTurns, turnDurationMetaByMessageId', 'statusLive, turnOpenOverrides, turnDurationMetaByMessageId');
  swap('const isExpanded = hasCollapsibleContent && expandedTurns.has(turn.turnId);', 'const isExpanded = hasCollapsibleContent && (turnOpenOverrides.get(turn.turnId) ?? turnInitiallyOpen(turnGroups, turnToolSummaries?.[turn.userGroupIdx >= 0 ? turn.turnId : "__orphan__"]));');
  source = source.replace('    continue; /* ag2-keep-progress-visible */\n', '');
  source = section(source, '  const handleToggleTurnCollapse = reactExports.useCallback(', '  const approxTokenCount =', () => `  const handleToggleTurnCollapse = reactExports.useCallback((turnId, wasOpen) => {
    setTurnOpenOverrides(previous => new Map(previous).set(turnId, !wasOpen));
    if (!wasOpen) void conversationPaging.loadTurn(sessionId, turnId.startsWith("orphan-") ? "__orphan__" : turnId);
  }, [sessionId]);
`);
  swap('const agentOpen = !canFoldAgent || expandedTurns.has(agentTurn.id);', 'const agentOpen = !canFoldAgent || (turnOpenOverrides.get(agentTurn.id) ?? agentTurn.defaultOpen);');
  swap('toggle:()=>handleToggleTurnCollapse(agentTurn.id)', 'toggle:()=>handleToggleTurnCollapse(agentTurn.id, agentOpen)');
  swap('() => handleToggleTurnCollapse(collapseHeader.turnId)', '() => handleToggleTurnCollapse(collapseHeader.turnId, collapseHeader.expanded)');
  source = section(source, '                      if (!agentFinal && agentTurn?.steps.length && agentTurn.planOnly.has(group2))', '                      if (!agentTurn && showCollapseHeader && collapseHeader)', () => `                      if (!agentOpen && group2 !== agentTurn.answer && !backgroundResults.preservedAnswers.has(group2.message?.id) && !backgroundResults.byAnswer.has(group2.message?.id) &&
                          (group2.type === "tool_group" || group2.type === "file_change" || group2.message?.role === "assistant" && !group2.message.attachments?.length && !group2.message.isError)) return elements;
`);
  swap('if (turnCollapseData?.hiddenGroupKeys.has(gKey) && !backgroundResults.preservedAnswers.has(group2.message?.id)) return elements;', 'if (!agentTurn && turnCollapseData?.hiddenGroupKeys.has(gKey) && !backgroundResults.preservedAnswers.has(group2.message?.id)) return elements;');
  swap('isActive: group2.isActive && isStreaming,\n                              isSessionStreaming: isStreaming,', 'isActive: group2.isActive && isStreaming && (agentTurn ? !agentFinal : idx === arr.length - 1),\n                              isSessionStreaming: isStreaming,');
  for (const [from,to] of [
    ['折叠 AI 思考和工具调用过程','允许手动收起执行过程'], ['每轮 AI 回复中的思考和工具调用默认收起，只显示最终总结','执行步骤默认展开，任务结束后可整轮收起。分析详情和工具输出默认隐藏。'], ['折叠过程消息','手动收起执行过程'],
    ['Collapse AI Thinking & Tool Calls','Allow collapsing completed turns'], ['Automatically collapse intermediate thinking and tool call steps after each turn completes, showing only the final summary.','Actions stay visible until collapsed. Analysis and tool output start closed.'], ['Collapse Process Messages','Manual turn folding']
  ]) source = source.replace(from, to);
  return source;
}

function patchActivity(source) {
  // Upgrade bundles that used recent tool receipts as a substitute for the task plan.
  source = source.replace('agentOpen && (agentTurn?.steps.length || agentTurn?.progress.length) && agentTurn.anchor', 'agentOpen && agentTurn?.steps.length && agentTurn.anchor');
  source = source.replace(/activityTitle: agentTurn\?\.[^\n]*? : null, isActive: group2\.isActive && isStreaming,/, 'isActive: group2.isActive && isStreaming,');
  if (source.includes('const stepTitle = stepLabel(')) return source;
  const swap = (a,b) => { source = replaceOnce(source,a,b,'tool details'); };
  swap('const showHumanToolLabel = humanInfo.kind',`const activityTool = String(effectiveToolName || '').split('__').pop().toLowerCase();
  const toolLookup = /^(toolsearch|tool_search)$/.test(activityTool);
  const showHumanToolLabel = humanInfo.kind`);
  swap('children: showHumanToolLabel ? style2.label : effectiveToolName || style2.label', 'children: toolLookup ? (document.documentElement.lang.startsWith("en") ? "Find tools" : "查找可用工具") : showHumanToolLabel ? style2.label : effectiveToolName || style2.label');
  swap('] }) : effectiveSummary2 })', `] }) : toolLookup || (activityTool === 'search_skills' && /^[\\s[\\]{}]*$/.test(effectiveSummary2)) ? null : effectiveSummary2 })`);
  return source;
}

function patchAgentPresentation(source) {
  if (source.includes('const agentView = reactExports.useMemo(')) return patchActivity(source);
  const after = (anchor, block) => { source = replaceOnce(source,anchor,anchor+'\n'+block,'agent presentation'); };
  source = 'import { agentTurns, createAgentUI } from "./dev-agent-presentation.mjs";\n' + source;
  after('  }, [displayMessageGroups, visibleGroupCount, turnStartGroupIndex]);', `  const AgentUI = reactExports.useMemo(() => createAgentUI({ React: reactExports, icons: { ListChecks, Check, CircleCheck, CircleAlert, ChevronRight, FolderOpen, FileCode }, openProduct, resolvePath: resolvePathWithSession, context: getCurrentFileManagerContext }), []);
  const agentBusy = pendingPermission || pendingAskQuestion || pendingPlanApproval || hasActiveAgents || backgroundJobs?.some(j => j.sessionId === sessionId && j.status === "running");
  const agentView = reactExports.useMemo(() => agentTurns(visibleMessageWindow.groups, {
    live: liveFooterState.liveFooterActive, waiting: agentBusy, status: status2, summaries: pagingMeta.summaries, todos: liveTodos
  }), [visibleMessageWindow.groups, liveFooterState.liveFooterActive, agentBusy, status2, pagingMeta.summaries, liveTodos]);
  const waitingPlaceholder = agentView.last && !liveFooterState.liveFooterActive ? null : agentStatusPlaceholder;`);
  source = replaceOnce(source, '  const waitingPlaceholder = (() => {\n    const { recoveringActive, liveFooterActive, zh2, effectiveSeconds, elapsedShort, liveStatus } = liveFooterState;', '  const agentStatusPlaceholder = (() => {\n    const { recoveringActive, liveFooterActive, zh2, effectiveSeconds, elapsedShort, liveStatus } = liveFooterState;', 'separate settled footer');
  source = replaceOnce(source,'if (showCollapseHeader && collapseHeader) {',`const agentTurn = agentView.byGroup.get(group2);
                      const agentFinal = agentTurn && agentTurn.state !== "live";
                      const canFoldAgent = agentFinal && !!settings3.collapseProcessMessages;
                      const agentOpen = !canFoldAgent || expandedTurns.has(agentTurn.id);
                      const agentZh = liveFooterState.zh2;
                      if (canFoldAgent && agentTurn.first === group2) {
                        elements.push(jsxRuntimeExports.jsx("div", { className: processRowIndent, children: jsxRuntimeExports.jsx(AgentUI.Summary, {
                          turn:agentTurn, zh:agentZh, expanded:agentOpen, toggle:()=>handleToggleTurnCollapse(agentTurn.id)
                        }) }, "agent-summary-"+agentTurn.id));
                      }
                      if (agentOpen && agentTurn?.steps.length && agentTurn.anchor === group2) {
                        elements.push(jsxRuntimeExports.jsx("div", { className:processRowIndent, children:jsxRuntimeExports.jsx(AgentUI.Plan,{turn:agentTurn,zh:agentZh}) }, "agent-plan-"+agentTurn.id));
                      }
                      if (!agentFinal && agentTurn?.steps.length && agentTurn.planOnly.has(group2)) return elements;
                      if (!agentOpen && agentTurn.state === "done" && group2 !== agentTurn.answer && !backgroundResults.preservedAnswers.has(group2.message?.id) && !backgroundResults.byAnswer.has(group2.message?.id) &&
                          (group2.type === "tool_group" || group2.type === "file_change" || group2.message?.role === "assistant" && !group2.message.attachments?.length)) return elements;
                      if (!agentOpen && agentTurn.state !== "done" && agentTurn.planOnly.has(group2)) return elements;
                      if (!agentTurn && showCollapseHeader && collapseHeader) {`,'turn summary');
  after('const isTurnFinalAssistant = !!turnDurationMetaByMessageId.get(msg.id)?.isLastAssistantTextInTurn && !turnDurationMetaByMessageId.get(msg.id)?.hasFollowingActivity && !(collapseHeader?.mode === "live" || (isStreaming && idx === arr.length - 1));',`                        const agentFile = agentFinal && agentTurn.answer === group2 && agentTurn.product;`);
  const bg = 'if(backgroundResults.byAnswer.has(msg.id)) elements.push(';
  source = replaceOnce(source,bg,`if(agentFile && !isPrototypeSession2) elements.push(jsxRuntimeExports.jsx("div",{className:processRowIndent,children:jsxRuntimeExports.jsx(AgentUI.Product,{path:agentFile,sessionId,zh:agentZh})},"agent-file-"+sessionId+"-"+msg.id+"-"+agentFile));
                        `+bg,'file delivery');
  source = replaceOnce(source,'const SessionTodoPanel = ({ sessionId }) => {','const SessionTodoPanel = ({ sessionId, inlinePlan }) => {','plan panel');
  after('  if (!todos || !grouped || grouped.total === 0) return null;', '  if (inlinePlan && !reviewPending && !grouped.cancelled.length) return null;');
  source = replaceOnce(source,'jsxRuntimeExports.jsx(SessionTodoPanel$1, { sessionId }),','jsxRuntimeExports.jsx(SessionTodoPanel$1, { sessionId, inlinePlan: !!agentView.last?.steps.length }),','single plan');
  return patchActivity(source);
}

export function patchChatNoiseFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const target = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  fs.writeFileSync(target, patchChatNoiseRenderer(fs.readFileSync(target, 'utf8')));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchChatNoiseFiles();
