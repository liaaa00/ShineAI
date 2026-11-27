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
  source = replaceOnce(source,
    'import { describeToolGroup } from "./dev-tool-summary.mjs";',
    'import { describeToolGroup, summarizeToolSegment, runningToolSummary } from "./dev-tool-summary.mjs";',
    'tool segment import');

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
  source = replaceOnce(source,
    '"data-expanded": expanded ? "true" : "false", children: [',
    '"data-expanded": expanded ? "true" : "false", "data-failed": toolSegment.failed > 0 ? "true" : "false", children: [',
    'tool line failed flag');
  source = replaceOnce(source,
    '/* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-tiny text-text-muted/60 flex-shrink-0 opacity-70 group-hover:opacity-100", children: expanded ? "▼" : "▶" }),',
    '!effectiveActive && /* @__PURE__ */ jsxRuntimeExports.jsx(ToolSegmentIcon, { size: 13, className: `wb-tool-icon flex-shrink-0 ${toolSegment.failed > 0 ? "text-accent-red" : "text-text-muted"}`, "aria-hidden": true }),',
    'tool line icon');
  source = replaceOnce(source,
    '          hasError && !isMixedState && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-tiny text-accent-red/80 flex-shrink-0", children: "ERROR" }),\n          isMixedState && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-tiny text-accent-yellow/80 flex-shrink-0", children: "MIXED" })',
    '          toolSegment.failed > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-tool-failed text-tiny text-accent-red flex-shrink-0", children: instance.language.startsWith("zh") ? `${toolSegment.failed} 个失败` : `${toolSegment.failed} failed` })',
    'tool line failure mark');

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

  // 8. 消息已发出、模型还没回任何内容时的空白期：WorkBuddy 会在用户消息下显示
  //    「已处理 Xs / 等待模型响应」两行灰字。原实现在 turnGroups 为空时直接跳过，
  //    造成"消息发出后没有任何提示、任务条也消失"的观感。
  //    占位声明在 ConversationView 作用域（turnCollapseData 之后、flatMap 之前），
  //    条件：会话在跑（isStreaming）、最后一条消息是用户消息（从 displayMessageGroups 判断）。
  //    thinkingSeconds 已有每秒计时器，直接复用，不新建 interval。
  if (!source.includes('const waitingPlaceholder = (() => {')) source = replaceOnce(source,
    '  }, [displayMessageGroups, settings3.collapseProcessMessages, isStreaming, sessionLive, sessionSettled, statusLive, expandedTurns, turnDurationMetaByMessageId]);\n',
    `  }, [displayMessageGroups, settings3.collapseProcessMessages, isStreaming, sessionLive, sessionSettled, statusLive, expandedTurns, turnDurationMetaByMessageId]);
  const waitingPlaceholder = (() => {
    if (!isStreaming) return null;
    for (let i = displayMessageGroups.length - 1; i >= 0; i--) {
      const g2 = displayMessageGroups[i];
      if (g2.type !== "message") return null;
      if (g2.message.role !== "user") return null;
      break;
    }
    const zh2 = instance.language.startsWith("zh");
    return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "wb-waiting-placeholder", "data-testid": "waiting-model-placeholder", children: [
      jsxRuntimeExports.jsx("div", { className: "text-xs text-text-muted", children: (zh2 ? "已处理 " : "Processed ") + (thinkingSeconds < 60 ? thinkingSeconds + "s" : Math.floor(thinkingSeconds / 60) + "m " + thinkingSeconds % 60 + "s") }),
      jsxRuntimeExports.jsx("div", { className: "text-xs text-text-muted/70 wb-waiting-subline", children: zh2 ? "等待模型响应" : "Waiting for the model" })
    ] }, "waiting-model-placeholder");
  })();
`,
    'waiting placeholder memo');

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
