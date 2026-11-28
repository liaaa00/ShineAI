import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 派生会话「没有返回主会话的地方」+ 新增「侧边聊天」。
//
// 现状（已用 E:\AI\claudeops.db 真实数据确认）：
//   会话 session-1793956551243-a5z9 的 config 里只有 derivedFromSessionId，
//   parentSessionId 为 null。
//
// 而常驻的「← 返回主会话 › 当前会话」面包屑（ConversationParentBreadcrumb）
// 只读 config.parentSessionId —— 那是「子 Agent 会话」用的字段，派生会话不写它。
// 于是派生会话完全拿不到常驻返回入口，只能靠消息流顶部那条
// derivedSourcePreviewNode，而它随消息一起滚动，往下翻就看不见了。
//
// 修复 1：面包屑读不到 parentSessionId 时回落到 derivedFromSessionId，
//   派生会话从此有常驻的「返回主会话」。
// 修复 2：气泡菜单加「在侧边聊天中派生」——创建派生会话后放进副栏（split-2），
//   源会话留在主栏，两边可对照，这就是 Codex 那种侧边聊天形态。
const once = (s, from, to, label) => {
  if (s.includes(to)) return s;
  if (s.split(from).length !== 2) throw new Error('Derived session anchor changed: ' + label);
  return s.replace(from, to);
};

// 修复 3：把面包屑从「一行小灰字」变成明确的返回条。
//
// 实测（真实派生会话 session-1793956551243-a5z9ju，Chromium 渲染）：
//   顶部 DOM 里确实有「原会话名 › 当前会话」，但按钮文字是原会话名，
//   没有「返回」二字，字号还是 text-caption + text-text-muted。
//   能返回，却没人看得出来能返回。所以这里换成一个带底色和边框的条目，
//   左边是蓝色「← 返回主会话」，右边才是当前会话名。
const BREADCRUMB_HEAD =
  '  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "mx-4 mt-2 mb-1 flex items-center gap-1 min-w-0 text-caption text-text-muted", children: [';
const BREADCRUMB_TAIL =
  '    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "truncate min-w-0 text-text-secondary/80", title: currentName, children: currentName })\n  ] });\n';
function patchDerivedReturnBar(s) {
  if (s.includes('data-shine-derived-return')) return s;
  const start = s.indexOf(BREADCRUMB_HEAD);
  if (start < 0) throw new Error('Derived session anchor changed: breadcrumb head');
  const end = s.indexOf(BREADCRUMB_TAIL, start);
  if (end < 0) throw new Error('Derived session anchor changed: breadcrumb tail');
  const bar =
    '  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-shine-derived-return": "1", className: "mx-4 mt-2 mb-1 flex items-center gap-2 rounded-lg border border-accent-blue/25 bg-accent-blue/5 px-2 py-1.5 text-xs min-w-0", children: [\n' +
    '    /* @__PURE__ */ jsxRuntimeExports.jsxs(\n' +
    '      "button",\n' +
    '      {\n' +
    '        type: "button",\n' +
    '        onClick: () => backToParentSession(parentSessionId),\n' +
    '        className: "inline-flex flex-shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium text-accent-blue transition-colors hover:bg-accent-blue/10",\n' +
    '        title: buttonLabel,\n' +
    '        "aria-label": t2("breadcrumb.backToMain"),\n' +
    '        children: [\n' +
    '          /* @__PURE__ */ jsxRuntimeExports.jsx(ArrowLeft, { className: "w-3.5 h-3.5" }),\n' +
    '          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: t2("breadcrumb.backToMain") })\n' +
    '        ]\n' +
    '      }\n' +
    '    ),\n' +
    '    parentName && /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "flex min-w-0 items-center gap-1 text-text-muted", children: [\n' +
    '      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { "aria-hidden": true, className: "opacity-50", children: "·" }),\n' +
    '      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "truncate", title: parentName, children: parentName })\n' +
    '    ] }),\n' +
    '    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "flex-1" }),\n' +
    '    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "max-w-[16rem] flex-shrink-0 truncate text-text-secondary/80", title: currentName, children: currentName })\n' +
    '  ] });\n';
  return s.slice(0, start) + bar + s.slice(end + BREADCRUMB_TAIL.length);
}

const NEW_SESSION_BUTTON =
  '              onClick: () => openNewSessionEntry(),\n' +
  '              className: "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary",\n' +
  '              children: /* @__PURE__ */ jsxRuntimeExports.jsx(Plus$1, { size: 13 })\n' +
  '            }\n' +
  '          ),\n';
// 按钮第一版接的是派生链路（createDerivedSession → 带 derivedFromSessionId 的子会话），
// 语义是「从某条消息分出去」，不是「两个窗口并行」。这里同时保留旧块用于替换。
const SIDE_BUTTON_OLD =
  '          /* @__PURE__ */ jsxRuntimeExports.jsx(\n' +
  '            "button",\n' +
  '            {\n' +
  '              type: "button",\n' +
  '              "data-shine-new-side-chat": "1",\n' +
  '              "aria-label": "新建侧边聊天",\n' +
  '              title: "新建侧边聊天：从当前会话最后一条消息分出一个侧边对话（Ctrl+Shift+S）",\n' +
  '              onClick: () => { const openSideChat = window.__shineOpenSideChat; if (openSideChat) openSideChat(); },\n' +
  '              className: "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary",\n' +
  '              children: /* @__PURE__ */ jsxRuntimeExports.jsx(MessageSquare, { size: 13 })\n' +
  '            }\n' +
  '          ),\n';
const SIDE_BUTTON =
  '          /* @__PURE__ */ jsxRuntimeExports.jsx(\n' +
  '            "button",\n' +
  '            {\n' +
  '              type: "button",\n' +
  '              "data-shine-new-side-chat": "1",\n' +
  '              "aria-label": "新建侧边聊天",\n' +
  '              title: "新建侧边聊天：在当前会话旁边新开一个独立对话，主会话留在左栏（Ctrl+Shift+S）",\n' +
  '              onClick: () => { const open = window.__shineNewSideChat; if (open) open(); },\n' +
  '              className: "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary",\n' +
  '              children: /* @__PURE__ */ jsxRuntimeExports.jsx(MessageSquare, { size: 13 })\n' +
  '            }\n' +
  '          ),\n';
function patchSideChatButton(s) {
  if (s.includes(SIDE_BUTTON) || s.includes('data-shine-new-side-chat')) return s;
  if (s.includes(SIDE_BUTTON_OLD)) return s.replace(SIDE_BUTTON_OLD, SIDE_BUTTON);
  if (s.split(NEW_SESSION_BUTTON).length !== 2) throw new Error('Derived session anchor changed: new session button');
  return s.replace(NEW_SESSION_BUTTON, NEW_SESSION_BUTTON + SIDE_BUTTON);
}

// 「新建侧边聊天」第二版：副栏新开一个**独立**对话。
//
// 第一版走 createDerivedSession，产出的是带 derivedFromSessionId 的子会话：
// 它会继承源会话的 systemPromptAppend、挂在源会话下面、在侧栏显示成子节点。
// 用户要的是 Codex 那种「两个聊天窗口并行」——主会话不动，右边是一个干净的
// 新对话，可以问别的事，也可以关掉，不产生父子关系。
//
// 关键顺序（读 placeSessionInFocusedPane 得到）：
//   先把焦点切到 secondary 并进入 split-2，再 createSession；
//   store 内部会把新会话放进焦点分栏，而不是 selectSession 抢走主栏。
//   创建完成后仍显式再设一次，防止 split-2 在 secondary 为空时被折叠回单栏。
const NEW_SIDE_CHAT_CALLBACK_V1 =
  '  const handleNewSideChat = reactExports.useCallback(async () => {\n' +
  '    const uiState = useUIStore.getState();\n' +
  '    const sessionState = useSessionStore.getState();\n' +
  '    const primaryId = sessionState.selectedSessionId || sessionId;\n' +
  '    if (uiState.sessionDisplayMode !== "split-2") uiState.setSessionDisplayMode("split-2");\n' +
  '    uiState.setFocusedSplitPane("secondary");\n' +
  '    const cfg = session2?.config || {};\n' +
  '    try {\n' +
  '      const now2 = new Date();\n' +
  '      const stamp = String(now2.getHours()).padStart(2, "0") + ":" + String(now2.getMinutes()).padStart(2, "0");\n' +
  '      const created = await createSession({\n' +
  '        name: (instance.language?.startsWith("zh") ? "侧边聊天 " : "Side chat ") + stamp,\n' +
  '        workingDirectory: cfg.workingDirectory || "",\n' +
  '        workspaceId: cfg.workspaceId,\n' +
  '        providerId: session2?.providerId || cfg.providerId,\n' +
  '        builtinModelId: cfg.builtinModelId || void 0,\n' +
  '        model: cfg.model || session2?.model || void 0,\n' +
  '        autoAccept: cfg.autoAccept,\n' +
  '        permissionMode: cfg.permissionMode,\n' +
  '        worktreeEnabled: false,\n' +
  '        directoryAccessMode: cfg.directoryAccessMode,\n' +
  '        additionalDirectories: cfg.additionalDirectories\n' +
  '      });\n' +
  '      if (!created) return;\n' +
  '      const after = useUIStore.getState();\n' +
  '      const sessionsNow = useSessionStore.getState();\n' +
  '      if (sessionsNow.selectedSessionId !== primaryId) sessionsNow.selectSession(primaryId);\n' +
  '      after.setSecondarySessionId(created);\n' +
  '      after.setSessionDisplayMode("split-2");\n' +
  '      after.setFocusedSplitPane("secondary");\n' +
  '    } catch (err) {\n' +
  '      console.error("[侧边聊天] 新建失败:", err);\n' +
  '      void alertAsync({ message: instance.language?.startsWith("zh") ? "新建侧边聊天失败" : "Could not open a side chat", danger: true });\n' +
  '    }\n' +
  '  }, [createSession, session2, sessionId]);\n';

// 「新建侧边聊天」第三版：独立会话 + 继承上下文。
//
// 第二版是干净的新会话（无 derivedFromSessionId，不在侧栏变成子节点），
// 但也因此完全没有上下文：用户问「刚才那个问题」，它什么都不知道。
// Codex 里 side chat 是带着当前对话上下文开的临时线程，branch chat 才是
// 从某条消息 fork 出新的正式会话。这里对齐前者：
//   - 仍然 createSession（独立、无父子关系、不进会话树）
//   - 但把源会话「到锚点为止」的历史压成摘要，塞进 systemPromptAppend
// 锚点默认取最后一条非草稿消息；已知这条链路是上游派生会话在用的字段，
// 主进程会把它拼进系统提示（src/main/index.js 的 alwaysReplyInChinese 同一处）。
const SIDE_CHAT_CONTEXT_HELPER =
  '// 侧边聊天上下文摘要：沿用派生会话的预算（最近 80 条 / 3 万字 / 每条 600 字预览），\n' +
  '// 额外保留最开始那条用户消息，避免长会话被截断后丢掉「最初要做什么」。\n' +
  'function __shineBuildSideChatContext(params) {\n' +
  '  const MAX_MESSAGES = 80;\n' +
  '  const MAX_CHARS = 3e4;\n' +
  '  const PREVIEW_CHARS = 600;\n' +
  '  const list = Array.isArray(params?.messages) ? params.messages : [];\n' +
  '  const textRoles = new Set(["user", "assistant", "system"]);\n' +
  '  const usable = list.filter(\n' +
  '    (m) => m && textRoles.has(m.role) && typeof m.content === "string" && m.content.trim() && !m.isThinking && !m.fileChange\n' +
  '  );\n' +
  '  if (usable.length === 0) return "";\n' +
  '  const tail = usable.slice(-MAX_MESSAGES);\n' +
  '  let budget = MAX_CHARS;\n' +
  '  let startIdx = tail.length;\n' +
  '  while (startIdx > 0) {\n' +
  '    const len = (tail[startIdx - 1].content || "").length;\n' +
  '    if (budget < len) break;\n' +
  '    budget -= len;\n' +
  '    startIdx -= 1;\n' +
  '  }\n' +
  '  let kept = tail.slice(startIdx);\n' +
  '  if (kept.length === 0) kept = [tail[tail.length - 1]];\n' +
  '  const head = usable.find((m) => m.role === "user");\n' +
  '  const headCovered = !head || kept.some((m) => String(m.id) === String(head.id));\n' +
  '  const label = (m) => m.role === "user" ? "用户" : m.role === "assistant" ? "AI助手" : "系统";\n' +
  '  const render = (m) => "[" + label(m) + "]: " + String(m.content || "").slice(0, PREVIEW_CHARS).trimEnd();\n' +
  '  const parts = [];\n' +
  '  if (!headCovered && head) {\n' +
  '    parts.push(render(head));\n' +
  '    const omitted = usable.length - kept.length - 1;\n' +
  '    if (omitted > 0) parts.push("…（此处省略较早的 " + omitted + " 条消息，只保留最初目标与最近进展）…");\n' +
  '  }\n' +
  '  for (const m of kept) parts.push(render(m));\n' +
  '  const sourceId = String(params.sourceSessionId || "");\n' +
  '  const sourceName = params.sourceSessionName ? "「" + params.sourceSessionName + "」" : "";\n' +
  '  const anchorLabel = params.anchorMessageId ? "到消息 " + params.anchorMessageId + " 为止" : "到最新一条消息为止";\n' +
  '  return [\n' +
  '    "---",\n' +
  '    `这是从主会话 ${sourceName}（ID: ${sourceId}）打开的侧边聊天，继承${anchorLabel}的对话摘要。`,\n' +
  '    "下面是主会话的背景摘要（只读）。请把它当作当前任务的既有背景继续工作：不要声称自己拿不到原会话上下文，也不要主动复述整段历史。",\n' +
  '    "侧边聊天里的回复不会写回主会话。",\n' +
  '    "",\n' +
  '    parts.join("\\n\\n") || "（原会话还没有可继承的文本消息）",\n' +
  '    "",\n' +
  '    "如果用户的问题依赖更完整的原会话细节、文件、命令或工具结果，或者你发现上面的背景被省略了，请先查询原会话再回答：",\n' +
  '    `- 优先调用 shineai-agent MCP 的 get_session_messages，参数 { "sessionId": "${sourceId}", "limit": 120, "includeToolMessages": true }。`,\n' +
  '    "- 查询后基于原会话事实继续回答，不要把「只继承了摘要」当作无法完成的理由。",\n' +
  '    "---"\n' +
  '  ].join("\\n");\n' +
  '}\n';

const NEW_SIDE_CHAT_CALLBACK_V2 =
  '  const handleNewSideChat = reactExports.useCallback(async () => {\n' +
  '    const uiState = useUIStore.getState();\n' +
  '    const sessionState = useSessionStore.getState();\n' +
  '    const primaryId = sessionState.selectedSessionId || sessionId;\n' +
  '    if (uiState.sessionDisplayMode !== "split-2") uiState.setSessionDisplayMode("split-2");\n' +
  '    uiState.setFocusedSplitPane("secondary");\n' +
  '    const cfg = session2?.config || {};\n' +
  '    let history = Array.isArray(messages2) ? messages2 : [];\n' +
  '    try {\n' +
  '      const full = await window.shineAI.session.getConversation?.(primaryId);\n' +
  '      if (Array.isArray(full) && full.length > 0) history = full;\n' +
  '    } catch {\n' +
  '    }\n' +
  '    const anchor = [...history].reverse().find((m) => m && m.id && !m.isStreamingDraft);\n' +
  '    const contextAppend = __shineBuildSideChatContext({\n' +
  '      sourceSessionId: primaryId,\n' +
  '      sourceSessionName: session2?.name,\n' +
  '      anchorMessageId: anchor ? String(anchor.id) : "",\n' +
  '      messages: history\n' +
  '    });\n' +
  '    try {\n' +
  '      const now2 = new Date();\n' +
  '      const stamp = String(now2.getHours()).padStart(2, "0") + ":" + String(now2.getMinutes()).padStart(2, "0");\n' +
  '      const created = await createSession({\n' +
  '        name: (instance.language?.startsWith("zh") ? "侧边聊天 " : "Side chat ") + stamp,\n' +
  '        workingDirectory: cfg.workingDirectory || "",\n' +
  '        workspaceId: cfg.workspaceId,\n' +
  '        providerId: session2?.providerId || cfg.providerId,\n' +
  '        builtinModelId: cfg.builtinModelId || void 0,\n' +
  '        model: cfg.model || session2?.model || void 0,\n' +
  '        autoAccept: cfg.autoAccept,\n' +
  '        permissionMode: cfg.permissionMode,\n' +
  '        worktreeEnabled: false,\n' +
  '        directoryAccessMode: cfg.directoryAccessMode,\n' +
  '        additionalDirectories: cfg.additionalDirectories,\n' +
  '        systemPromptAppend: contextAppend || void 0\n' +
  '      });\n' +
  '      if (!created) return;\n' +
  '      const after = useUIStore.getState();\n' +
  '      const sessionsNow = useSessionStore.getState();\n' +
  '      if (sessionsNow.selectedSessionId !== primaryId) sessionsNow.selectSession(primaryId);\n' +
  '      after.setSecondarySessionId(created);\n' +
  '      after.setSessionDisplayMode("split-2");\n' +
  '      after.setFocusedSplitPane("secondary");\n' +
  '    } catch (err) {\n' +
  '      console.error("[侧边聊天] 新建失败:", err);\n' +
  '      void alertAsync({ message: instance.language?.startsWith("zh") ? "新建侧边聊天失败" : "Could not open a side chat", danger: true });\n' +
  '    }\n' +
  '  }, [createSession, session2, sessionId, messages2]);\n';

// 第四版：接受锚点消息。消息菜单点「在此处开侧边聊天」时要继承到那条为止，
// 而不是永远继承到最新一条 —— Codex 的 side chat 就是从当前这一步展开的。
const NEW_SIDE_CHAT_CALLBACK_V3 =
  '  const handleNewSideChat = reactExports.useCallback(async (anchorMessageId) => {\n' +
  '    const uiState = useUIStore.getState();\n' +
  '    const sessionState = useSessionStore.getState();\n' +
  '    const primaryId = sessionState.selectedSessionId || sessionId;\n' +
  '    if (uiState.sessionDisplayMode !== "split-2") uiState.setSessionDisplayMode("split-2");\n' +
  '    uiState.setFocusedSplitPane("secondary");\n' +
  '    const cfg = session2?.config || {};\n' +
  '    let history = Array.isArray(messages2) ? messages2 : [];\n' +
  '    try {\n' +
  '      const full = await window.shineAI.session.getConversation?.(primaryId);\n' +
  '      if (Array.isArray(full) && full.length > 0) history = full;\n' +
  '    } catch {\n' +
  '    }\n' +
  '    const anchorIndex = anchorMessageId ? history.findIndex((m) => String(m.id) === String(anchorMessageId)) : -1;\n' +
  '    const scoped = anchorIndex >= 0 ? history.slice(0, anchorIndex + 1) : history;\n' +
  '    const anchor = [...scoped].reverse().find((m) => m && m.id && !m.isStreamingDraft);\n' +
  '    const contextAppend = __shineBuildSideChatContext({\n' +
  '      sourceSessionId: primaryId,\n' +
  '      sourceSessionName: session2?.name,\n' +
  '      anchorMessageId: anchor ? String(anchor.id) : "",\n' +
  '      messages: scoped\n' +
  '    });\n' +
  '    try {\n' +
  '      const now2 = new Date();\n' +
  '      const stamp = String(now2.getHours()).padStart(2, "0") + ":" + String(now2.getMinutes()).padStart(2, "0");\n' +
  '      const created = await createSession({\n' +
  '        name: (instance.language?.startsWith("zh") ? "侧边聊天 " : "Side chat ") + stamp,\n' +
  '        workingDirectory: cfg.workingDirectory || "",\n' +
  '        workspaceId: cfg.workspaceId,\n' +
  '        providerId: session2?.providerId || cfg.providerId,\n' +
  '        builtinModelId: cfg.builtinModelId || void 0,\n' +
  '        model: cfg.model || session2?.model || void 0,\n' +
  '        autoAccept: cfg.autoAccept,\n' +
  '        permissionMode: cfg.permissionMode,\n' +
  '        worktreeEnabled: false,\n' +
  '        directoryAccessMode: cfg.directoryAccessMode,\n' +
  '        additionalDirectories: cfg.additionalDirectories,\n' +
  '        systemPromptAppend: contextAppend || void 0\n' +
  '      });\n' +
  '      if (!created) return;\n' +
  '      const after = useUIStore.getState();\n' +
  '      const sessionsNow = useSessionStore.getState();\n' +
  '      if (sessionsNow.selectedSessionId !== primaryId) sessionsNow.selectSession(primaryId);\n' +
  '      after.setSecondarySessionId(created);\n' +
  '      after.setSessionDisplayMode("split-2");\n' +
  '      after.setFocusedSplitPane("secondary");\n' +
  '    } catch (err) {\n' +
  '      console.error("[侧边聊天] 新建失败:", err);\n' +
  '      void alertAsync({ message: instance.language?.startsWith("zh") ? "新建侧边聊天失败" : "Could not open a side chat", danger: true });\n' +
  '    }\n' +
  '  }, [createSession, session2, sessionId, messages2]);\n';

// 消息菜单那一项原来接的是 createDerivedSession（子会话 + 返回条），
// 名字却叫「侧边聊天」。改成真正的侧边聊天：独立会话、继承到这条消息为止，
// 正式的分支留给上游本来那项「从此处派生」。
const SIDE_CHAT_HANDLER_V2 =
  '  const handleSideChat = reactExports.useCallback(async (anchorMessageId) => {\n' +
  '    const openAt = window.__shineSideChatAt;\n' +
  '    if (!openAt) {\n' +
  '      console.warn("[侧边聊天] 入口尚未挂载，忽略本次点击");\n' +
  '      return;\n' +
  '    }\n' +
  '    await openAt(anchorMessageId);\n' +
  '  }, []);\n';

const SIDE_CHAT_EFFECT_OLD =
  '  reactExports.useEffect(() => {\n' +
  '    const open = () => {\n' +
  '      const list = Array.isArray(messages2) ? messages2 : [];\n' +
  '      for (let index = list.length - 1; index >= 0; index -= 1) {\n' +
  '        const message = list[index];\n' +
  '        if (message && message.id && !message.isStreamingDraft) { void handleSideChat(message.id); return; }\n' +
  '      }\n' +
  '    };\n' +
  '    window.__shineOpenSideChat = open;\n' +
  '    const onKeyDown = event => {\n' +
  '      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;\n' +
  '      if (String(event.key).toLowerCase() !== "s") return;\n' +
  '      event.preventDefault();\n' +
  '      open();\n' +
  '    };\n' +
  '    window.addEventListener("keydown", onKeyDown);\n' +
  '    return () => { delete window.__shineOpenSideChat; window.removeEventListener("keydown", onKeyDown); };\n' +
  '  }, [handleSideChat, messages2]);\n';

const SIDE_CHAT_EFFECT =
  '  reactExports.useEffect(() => {\n' +
  '    window.__shineNewSideChat = () => { void handleNewSideChat(); };\n' +
  '    const onKeyDown = event => {\n' +
  '      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;\n' +
  '      if (String(event.key).toLowerCase() !== "s") return;\n' +
  '      event.preventDefault();\n' +
  '      void handleNewSideChat();\n' +
  '    };\n' +
  '    window.addEventListener("keydown", onKeyDown);\n' +
  '    return () => { delete window.__shineNewSideChat; window.removeEventListener("keydown", onKeyDown); };\n' +
  '  }, [handleNewSideChat]);\n';

// 消息菜单需要一个「带锚点」的入口，而 handleSideChat 定义在
// handleNewSideChat 之前（const，提前引用会踩 TDZ），所以走一次全局转接。
const SIDE_CHAT_EFFECT_V2 =
  '  reactExports.useEffect(() => {\n' +
  '    window.__shineNewSideChat = () => { void handleNewSideChat(); };\n' +
  '    window.__shineSideChatAt = (anchorMessageId) => handleNewSideChat(anchorMessageId);\n' +
  '    const onKeyDown = event => {\n' +
  '      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;\n' +
  '      if (String(event.key).toLowerCase() !== "s") return;\n' +
  '      event.preventDefault();\n' +
  '      void handleNewSideChat();\n' +
  '    };\n' +
  '    window.addEventListener("keydown", onKeyDown);\n' +
  '    return () => { delete window.__shineNewSideChat; delete window.__shineSideChatAt; window.removeEventListener("keydown", onKeyDown); };\n' +
  '  }, [handleNewSideChat]);\n';

export function patchDerivedSessionNav(s) {  s = s.replace(/\r\n/g, '\n');

  // 1) 面包屑：回落 derivedFromSessionId
  s = once(
    s,
    '    const raw = s2.sessions.find((x2) => x2.id === sessionId)?.config?.parentSessionId;\n    return raw?.trim() || "";',
    '    const cfg = s2.sessions.find((x2) => x2.id === sessionId)?.config;\n    const raw = cfg?.parentSessionId || cfg?.derivedFromSessionId;\n    return raw?.trim() || "";',
    'breadcrumb parent session source',
  );

  // 2) MessageBubble 增加 onSideChat 参数
  s = once(
    s,
    '  onDerive,\n  onRollbackToMessage,',
    '  onDerive,\n  onSideChat,\n  onRollbackToMessage,',
    'MessageBubble onSideChat prop',
  );

  // 3) 气泡菜单：派生项后面追加「在侧边聊天中派生」（user / assistant 两处相同，一起替换）
  const deriveMenu =
    '    ...!isStreamingDraft && onDerive ? [\n' +
    '      { key: "div-derive", type: "divider" },\n' +
    '      {\n' +
    '        key: "derive-session",\n' +
    '        label: t2("bubble.deriveFromHere"),\n' +
    '        icon: /* @__PURE__ */ jsxRuntimeExports.jsx(GitBranch, { size: 14 }),\n' +
    '        onClick: () => onDerive(message2.id)\n' +
    '      }\n' +
    '    ] : []';
  const deriveMenuWithSideChat =
    '    ...!isStreamingDraft && onDerive ? [\n' +
    '      { key: "div-derive", type: "divider" },\n' +
    '      {\n' +
    '        key: "derive-session",\n' +
    '        label: t2("bubble.deriveFromHere"),\n' +
    '        icon: /* @__PURE__ */ jsxRuntimeExports.jsx(GitBranch, { size: 14 }),\n' +
    '        onClick: () => onDerive(message2.id)\n' +
    '      },\n' +
    '      ...onSideChat ? [{\n' +
    '        key: "derive-side-chat",\n' +
    '        label: instance.language?.startsWith("zh") ? "在此处开侧边聊天" : "Side chat from here",\n' +
    '        icon: /* @__PURE__ */ jsxRuntimeExports.jsx(Columns2, { size: 14 }),\n' +
    '        onClick: () => onSideChat(message2.id)\n' +
    '      }] : []\n' +
    '    ] : []';
  if (s.split(deriveMenu).length !== 3) {
    if (!s.includes('derive-side-chat')) throw new Error('Derived session anchor changed: bubble derive menu');
  } else {
    s = s.split(deriveMenu).join(deriveMenuWithSideChat);
  }

  // 3b) 这一项历史上的两个名字都不能再留：最早的「在侧边聊天中派生」会产出
  //     带 derivedFromSessionId 的子会话，中间的「从此消息分叉」又和上游
  //     本来就有的「从此处派生」重复。最终语义：独立的侧边聊天，
  //     上下文继承到这条消息为止，正式分支交给上游那项。
  s = s
    .split('"在侧边聊天中派生" : "Derive into side chat"')
    .join('"在此处开侧边聊天" : "Side chat from here"')
    .split('"从此消息分叉（新分支）" : "Branch from this message"')
    .join('"在此处开侧边聊天" : "Side chat from here"');

  // 4) handleSideChat：创建派生会话 → 源会话留主栏，新会话放副栏
  const deriveCallback =
    '  const handleEditUserMessage = reactExports.useCallback(async (messageId, content2) => {';
  const sideChatCallback =
    '  const handleSideChat = reactExports.useCallback(async (anchorMessageId) => {\n' +
    '    if (derivingForMessage) return;\n' +
    '    setDerivingForMessage(anchorMessageId);\n' +
    '    try {\n' +
    '      const sideSessionId = await createDerivedSession({\n' +
    '        sourceSessionId: sessionId,\n' +
    '        source: session2,\n' +
    '        anchorMessageId,\n' +
    '        fallbackMessages: messages2,\n' +
    '        providers,\n' +
    '        autoWorktreeDefault: settings3.autoWorktree,\n' +
    '        name: t2("derivedSession.derivedName", { name: session2?.name || sessionId.slice(0, 8) }),\n' +
    '        createSession\n' +
    '      });\n' +
    '      if (!sideSessionId) return;\n' +
    '      const uiState = useUIStore.getState();\n' +
    '      const sessionState = useSessionStore.getState();\n' +
    '      if (sessionState.selectedSessionId !== sessionId) sessionState.selectSession(sessionId);\n' +
    '      uiState.setSecondarySessionId(sideSessionId);\n' +
    '      uiState.setSessionDisplayMode("split-2");\n' +
    '      uiState.setFocusedSplitPane("secondary");\n' +
    '    } catch (err) {\n' +
    '      console.error("[侧边聊天] 创建失败:", err);\n' +
    '      void alertAsync({ message: t2("derivedSession.createFailed"), danger: true });\n' +
    '    } finally {\n' +
    '      setDerivingForMessage(null);\n' +
    '    }\n' +
    '  }, [derivingForMessage, messages2, sessionId, session2, createSession, providers, settings3.autoWorktree]);\n' +
    '  const handleEditUserMessage = reactExports.useCallback(async (messageId, content2) => {';
  // 已插入时不要再插一次：快捷键段落会把「handleSideChat 结尾 + handleEditUserMessage 开头」
  // 这段连续文本打断，靠整段字符串包含判断会误判成「没插过」，于是重复注入。
  // 只认函数体本身：4b 会把 handleNewSideChat 插在它后面，整段（含
  // handleEditUserMessage 开头）在打过多轮补丁的 bundle 上早就对不上了。
  const sideChatCallbackBody = sideChatCallback.slice(0, sideChatCallback.length - deriveCallback.length);
  if (!s.includes(SIDE_CHAT_HANDLER_V2)) {
    if (s.includes(sideChatCallbackBody)) {
      s = s.replace(sideChatCallbackBody, SIDE_CHAT_HANDLER_V2);
    } else if (!s.includes('const handleSideChat = reactExports.useCallback')) {
      s = once(s, deriveCallback, SIDE_CHAT_HANDLER_V2 + deriveCallback, 'handleSideChat callback');
    } else {
      throw new Error('Derived session anchor changed: handleSideChat has an unknown shape');
    }
  }

  // 4b) 独立的副栏新对话 + 上下文摘要：主栏保持当前会话，副栏是独立新会话，
  //     但系统提示里带上源会话到锚点为止的历史，避免开出来是个「什么都不知道」的空壳。
  if (!s.includes('function __shineBuildSideChatContext')) {
    s = once(
      s,
      'async function createDerivedSession(input2) {',
      SIDE_CHAT_CONTEXT_HELPER + 'async function createDerivedSession(input2) {',
      'side chat context helper',
    );
  }
  if (!s.includes('anchorMessageId ? history.findIndex')) {
    if (s.includes(NEW_SIDE_CHAT_CALLBACK_V2)) {
      s = s.replace(NEW_SIDE_CHAT_CALLBACK_V2, NEW_SIDE_CHAT_CALLBACK_V3);
    } else if (s.includes(NEW_SIDE_CHAT_CALLBACK_V1)) {
      s = s.replace(NEW_SIDE_CHAT_CALLBACK_V1, NEW_SIDE_CHAT_CALLBACK_V3);
    } else if (!s.includes('const handleNewSideChat = reactExports.useCallback')) {
      s = once(s, deriveCallback, NEW_SIDE_CHAT_CALLBACK_V3 + deriveCallback, 'new side chat callback');
    } else {
      throw new Error('Derived session anchor changed: handleNewSideChat has an unknown shape');
    }
  }

  // 4c) 快捷键 / 全局入口：Ctrl+Shift+S 与标签栏按钮都走这条。
  //     旧版把快捷键绑在「从最后一条消息派生」上，和按钮语义不一致；
  //     这里把旧副作用整段换成新的，已打过补丁的 bundle 也能升级。
  if (!s.includes(SIDE_CHAT_EFFECT_V2)) {
    if (s.includes(SIDE_CHAT_EFFECT_OLD)) {
      s = s.replace(SIDE_CHAT_EFFECT_OLD, SIDE_CHAT_EFFECT_V2);
    } else if (s.includes(SIDE_CHAT_EFFECT)) {
      s = s.replace(SIDE_CHAT_EFFECT, SIDE_CHAT_EFFECT_V2);
    } else {
      s = once(s, deriveCallback, SIDE_CHAT_EFFECT_V2 + deriveCallback, 'side chat shortcut');
    }
  }

  // 5) 两处 MessageBubble 调用点传 onSideChat（用整行 + 下一行做锚点，
  //    避免 36 空格版本把 28 空格版本当子串吞掉）
  s = once(
    s,
    '                                    onDerive: handleDerive,\n                                    onRollbackToMessage: handleRollbackToMessage,',
    '                                    onDerive: handleDerive,\n                                    onSideChat: handleSideChat,\n                                    onRollbackToMessage: handleRollbackToMessage,',
    'MessageBubble call site (nested)',
  );
  s = once(
    s,
    '                            onDerive: handleDerive,\n                            onRollbackToMessage: handleRollbackToMessage,',
    '                            onDerive: handleDerive,\n                            onSideChat: handleSideChat,\n                            onRollbackToMessage: handleRollbackToMessage,',
    'MessageBubble call site (flat)',
  );

  // 6) 返回条：小灰字 → 明确的「← 返回主会话」
  s = patchDerivedReturnBar(s);

  // 7) 标签栏「新建会话 +」旁边加一个「新建侧边聊天」。
  //    侧边聊天原来只藏在消息右键菜单里，要先在对话里翻到某条消息才看得到；
  //    这里给它一个和「新建会话」并排的常驻入口。
  s = patchSideChatButton(s);

  return s;
}

export function patchDerivedSessionNavFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const file = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  fs.writeFileSync(file, patchDerivedSessionNav(fs.readFileSync(file, 'utf8')));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchDerivedSessionNavFiles();
