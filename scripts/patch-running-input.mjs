import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
function once(s,from,to){if(s.includes(to))return s;if(s.split(from).length!==2)throw Error('Running input anchor changed: '+from.slice(0,100));return s.replace(from,to);}
const flow='require("./extensions/running-input.cjs")';
export function patchRunningInputMain(s){
 // Other extensions may initialize between running-input and sessionMemory.
 // Detect our own initializer rather than requiring the entire adjacency.
 if(!s.includes(`${flow}.installManager(this),`)) s=once(s,`this['database']=a02,this["sessionMemory"]=new xz`, `this['database']=a02,${flow}.installManager(this),this["sessionMemory"]=new xz`);
 // Claude Code 的 SDK 输入流是"当前轮"的队列：一轮收尾时塞进去的消息不会被执行，
 // 而管理层队列已把它移走，于是消息静默丢失。改为只在本轮结束的安全边界发送，
 // 与 WorkBuddy 的 drainLeftoverQueue 一致（排队是"下一轮"，不是"塞进正在收尾的这轮"）。
 s=once(s,"'nativeSkillDir':\".claude/commands\"},'nativeFileTools':!0x0,'liveRunningInput':!0x0}],[\"codex\"", "'nativeSkillDir':\".claude/commands\"},'nativeFileTools':!0x0,'liveRunningInput':!0x1}],[\"codex\"");
 // Read at the start of a request round, not just after a tool round. Messages
 // that arrive during retry/backoff are also included at the next safe boundary.
 s=once(s,'for(const a0G of this["roundInputSource"]?.()??[])this["contextManager"]["addMessage"]({\'role\':"user",\'content\':a0G});', '/* Running input is collected before building the next request. */');
 s=once(s,'try{const a0o=this["systemPromptBuilder"]["buildAsMessage"]();','try{for(const input of this["roundInputSource"]?.()??[])this["contextManager"]["addMessage"]({role:"user",content:input});const a0o=this["systemPromptBuilder"]["buildAsMessage"]();');
 s=once(s,`'description':"记录/更新当前多步骤任务的进度列表。任务复杂或需多步时先调用它规划步骤，每完成一步再调用更新状态。",'parameters':{'type':"object",'properties':{'steps':`, `'description':"记录或更新任务计划。收到新的用户要求后，继续操作前先核对计划，并填写该要求中的 input_revision；步骤不变也要确认。过时任务使用 cancelled，不要伪装成 completed。",'parameters':{'type':"object",'properties':{'input_revision':{'type':'integer','description':'本次已核对的最新用户输入版本；仅在核对新要求时填写'},'steps':`);
 // Scope the status enum to update_plan, leaving unrelated tool schemas alone.
 const start=s.indexOf(`{'name':"update_plan",`),end=s.indexOf(`{'name':"ask_user_question",`,start);
 let tool=s.slice(start,end);tool=tool.replace(`'enum':["pending","in_progress","completed"]`,`'enum':["pending","in_progress","completed","cancelled"]`);s=s.slice(0,start)+tool+s.slice(end);
 s=once(s,'"pending"===a0h||"in_progress"===a0h||"completed"===a0h?a0h:null;', '"pending"===a0h||"in_progress"===a0h||"completed"===a0h||"cancelled"===a0h?a0h:null;');
 s=once(s,'if(a07){const a0a=function(a0b){const gfi=gfh;',`if(a07){${flow}.review(a06,a04.input_revision);const a0a=function(a0b){const gfi=gfh;`);
 s=once(s,'a03["lastPlanTodosSignature"]!==a0a&&(a03["lastPlanTodosSignature"]=a0a,',`(a03["lastPlanTodosSignature"]!==a0a||Number.isSafeInteger(a04.input_revision))&&(a03["lastPlanTodosSignature"]=a0a,`);
 return s;
}
export function patchRunningInputRenderer(s){
 s=s.replace(/\r\n/g,'\n');
 if(!s.includes('import { createInputFlowUI'))s='import { createInputFlowUI } from "./dev-running-input.mjs";\n'+s;
 if(s.includes('import { createSendPreviewUI } from "./dev-send-preview.mjs";'))s=s.replace('import { createSendPreviewUI } from "./dev-send-preview.mjs";','import { createSendPreviewUI, isRecoverableSendError } from "./dev-send-preview.mjs";');
 if(!s.includes('import { createSendPreviewUI, isRecoverableSendError }'))s='import { createSendPreviewUI, isRecoverableSendError } from "./dev-send-preview.mjs";\n'+s;
 // Other conversation modules may add their initializer before ConversationView.
 // Detect this declaration independently of its adjacency to that component.
 if(!s.includes('const {useSendPreview,SendPreview}=createSendPreviewUI('))s=once(s,'const ConversationView = ({ sessionId,', 'const {useSendPreview,SendPreview}=createSendPreviewUI({React:reactExports,jsx:jsxRuntimeExports,language:()=>instance.language});\nconst ConversationView = ({ sessionId,');
 s=s.replace('  const sendPreview = useSendPreview(sessionId,messages2);','  const sendPreview = useSendPreview(sessionId,messages2,reloadConversation);');
 if(!s.includes('  const sendPreview = useSendPreview(sessionId,messages2,reloadConversation);')) s=once(s,'  } = useConversation(sessionId);\n  const [resuming,', '  } = useConversation(sessionId);\n  const sendPreview = useSendPreview(sessionId,messages2,reloadConversation);\n  const [resuming,');
 const sendPreviewRunOld='const sendWithSmartScheduling = reactExports.useCallback((text2, options2) => sendPreview.run(text2,options2,async () => {';
 const sendPreviewRunNew='const sendWithSmartScheduling = reactExports.useCallback((text2, options2) => sendPreview.run(text2,options2,async (previewCtx) => {';
 if(s.includes(sendPreviewRunOld))s=s.replace(sendPreviewRunOld,sendPreviewRunNew);
 else s=once(s,'const sendWithSmartScheduling = reactExports.useCallback(async (text2, options2) => {',sendPreviewRunNew);
 s=once(s,'    await refreshQueue();\n  }, [\n    reloadConversation,','    await refreshQueue();\n    return dispatch2;\n  }), [\n    reloadConversation,');
 const sendStart=s.indexOf('const sendWithSmartScheduling ='),sendEnd=s.indexOf('  const handleDecisionTableSubmit',sendStart);
 let sendBlock=s.slice(sendStart,sendEnd);
 sendBlock=sendBlock.replace('showToast(t2("send.failed"), "error");\n      return;', 'showToast(t2("send.failed"), "error");\n      throw Error("消息未进入发送流程");');
 sendBlock=sendBlock.replace('if (queueHint.state === "hidden") {\n      removeTentativeDeferred();\n      return;', 'if (queueHint.state === "hidden") {\n      removeTentativeDeferred();\n      return dispatch2;');
 sendBlock=sendBlock.replace('      return;\n    }\n    removeTentativeDeferred();','      return dispatch2;\n    }\n    removeTentativeDeferred();');
 s=s.slice(0,sendStart)+sendBlock+s.slice(sendEnd);
 const sendPreviewCallOld='                  jsxRuntimeExports.jsx(SendPreview,{flow:sendPreview,sessionId}),';
 const sendPreviewCallNew='                  jsxRuntimeExports.jsx(SendPreview,{flow:sendPreview,sessionId,onRetry:async (retryText,retryOptions)=>{ const hadSameDraft=(useUIStore.getState().draftInputs?.[sessionId]??"")===retryText; if(hadSameDraft)setDraftReplacement({id:"retry-clear:"+Date.now(),text:"",append:false}); try{ return await sendWithSmartScheduling(retryText,retryOptions); }catch(err){ if(hadSameDraft)setDraftReplacement({id:"retry-restore:"+Date.now(),text:retryText,append:false}); throw err; } }}),';
 if(s.includes(sendPreviewCallOld))s=s.replace(sendPreviewCallOld,sendPreviewCallNew);
 else s=once(s,'                  decisionPanelItems &&', sendPreviewCallNew+'\n                  decisionPanelItems &&');
 s=once(s,`    const dispatch2 = await sendMessage(
      outboundText,
      Object.keys(sendOptions).length > 0 ? sendOptions : void 0
    );`,`    const dispatch2 = await sendMessage(
      outboundText,
      Object.keys(sendOptions).length > 0 ? sendOptions : void 0,
      { onRecovering: previewCtx?.markRecovering }
    );`);
 const sendMessageWithHooks = `  const sendMessage = reactExports.useCallback(async (text2, options2, hooks2) => {
    if (!text2.trim()) return void 0;
    const originalSessionId = sessionIdRef.current;`;
 if (s.includes('clearShineManuallyStopped(targetSessionId);') && s.includes(sendMessageWithHooks)) {
   // Session feedback already added the current send lifecycle; keep this patch idempotent.
 } else s=once(s,`  const sendMessage = reactExports.useCallback(async (text2, options2) => {
    if (!text2.trim()) return void 0;
    let targetSessionId = sessionIdRef.current;
    const store2 = useSessionStore.getState();
    const currentSession = store2.sessions.find((session2) => session2.id === targetSessionId);
    if (currentSession && TERMINAL_STATUSES.has(currentSession.status)) {
      const resumeResult = await store2.resumeSession(targetSessionId);
      if (!resumeResult.success) {
        console.error("[useConversation] Failed to resume before sending:", resumeResult.error);
        throw Error(resumeResult.error || "会话恢复失败");
      }
      targetSessionId = resumeResult.sessionId || targetSessionId;
      store2.selectSession(targetSessionId);
      console.log(\`[useConversation] Lazy resume triggered by first message: \${sessionIdRef.current} -> \${targetSessionId}\`);
    }
    useSessionStore.setState((state2) => ({
      streamingSessions: /* @__PURE__ */ new Set([...state2.streamingSessions, targetSessionId])
    }));
    try {
      const dispatch2 = await store2.sendMessage(targetSessionId, text2, options2);`,`  const sendMessage = reactExports.useCallback(async (text2, options2, hooks2) => {
    if (!text2.trim()) return void 0;
    const originalSessionId = sessionIdRef.current;
    let targetSessionId = originalSessionId;
    const store2 = useSessionStore.getState();
    const currentSession = store2.sessions.find((session2) => session2.id === targetSessionId);
    let alreadyResumed = false;
    if (currentSession && TERMINAL_STATUSES.has(currentSession.status)) {
      const resumeResult = await store2.resumeSession(targetSessionId);
      if (!resumeResult.success) {
        console.error("[useConversation] Failed to resume before sending:", resumeResult.error);
        throw Error(resumeResult.error || "会话恢复失败");
      }
      alreadyResumed = true;
      targetSessionId = resumeResult.sessionId || targetSessionId;
      if (sessionIdRef.current === originalSessionId) store2.selectSession(targetSessionId);
      console.log(\`[useConversation] Lazy resume triggered by first message: \${originalSessionId} -> \${targetSessionId}\`);
    }
    useSessionStore.setState((state2) => ({
      streamingSessions: /* @__PURE__ */ new Set([...state2.streamingSessions, targetSessionId])
    }));
    try {
      let dispatch2;
      try {
        dispatch2 = await store2.sendMessage(targetSessionId, text2, options2);
      } catch (firstErr) {
        if (alreadyResumed || !isRecoverableSendError(firstErr)) throw firstErr;
        console.warn("[useConversation] Send failed with recoverable disconnect, attempting auto-resume once:", firstErr?.message || firstErr);
        hooks2?.onRecovering?.();
        const resumeResult = await store2.resumeSession(targetSessionId);
        if (!resumeResult.success) {
          throw Error(resumeResult.error || firstErr?.message || "会话自动恢复失败");
        }
        targetSessionId = resumeResult.sessionId || targetSessionId;
        if (sessionIdRef.current === originalSessionId && targetSessionId !== originalSessionId) store2.selectSession(targetSessionId);
        useSessionStore.setState((state2) => ({
          streamingSessions: /* @__PURE__ */ new Set([...state2.streamingSessions, targetSessionId])
        }));
        dispatch2 = await store2.sendMessage(targetSessionId, text2, options2);
      }`);
 s=once(s,'  }, [sessionId]);\n  reactExports.useLayoutEffect(() => {\n    const anchor = olderLoadAnchorRef.current;', '  }, [sessionId]);\n  reactExports.useLayoutEffect(() => {\n    if (sendPreview.items.length) handleJumpToBottom();\n  }, [sendPreview.items.at(-1)?.id, handleJumpToBottom]);\n  reactExports.useLayoutEffect(() => {\n    const anchor = olderLoadAnchorRef.current;');
 s=once(s,'console.error("[useConversation] Failed to resume before sending:", resumeResult.error);\n        return void 0;', 'console.error("[useConversation] Failed to resume before sending:", resumeResult.error);\n        throw Error(resumeResult.error || "会话恢复失败");');
 s=once(s,'console.error("[useConversation] Failed to send message:", err);\n      return void 0;', 'console.error("[useConversation] Failed to send message:", err);\n      throw err;');
 s=once(s,'setText((cur) => cur || text2);','setText((cur) => cur || fullMessage);');
 s=once(s,'const STATUS_META = {\n  in_progress:', 'const STATUS_META = {\n  cancelled: {get label(){return instance.language.startsWith("zh")?"已取消":"Cancelled";},dotClass:"bg-text-muted",textClass:"text-text-muted line-through",badgeClass:"border-border/60 text-text-muted"},\n  in_progress:');
 s=once(s,'  const meta2 = STATUS_META[item.status];','  const meta2 = STATUS_META[item.status] || STATUS_META.pending;');
 if(!s.includes('  const inputFlow = useInputFlow(sessionId);'))s=once(s,'const SessionTodoPanel = ({ sessionId }) => {','const { InputFlowStatus, useInputFlow } = createInputFlowUI({React:reactExports,jsx:jsxRuntimeExports,language:()=>instance.language});\nconst SessionTodoPanel = ({ sessionId }) => {\n  const inputFlow = useInputFlow(sessionId);\n  const reviewPending = inputFlow && inputFlow.requiredRevision > inputFlow.reviewedRevision;');
 s=once(s,'    const completed = [];\n    for (const item of todos.items)', '    const completed = [];\n    const cancelled = [];\n    for (const item of todos.items)');
 s=once(s,'      } else {\n        completed.push(item);\n      }\n    }\n    return {\n      total: todos.items.length,', '      } else if(item.status === "cancelled") {\n        cancelled.push(item);\n      } else {\n        completed.push(item);\n      }\n    }\n    return {\n      cancelled,\n      total: todos.items.length,');
 s=once(s,'const completionPercent = Math.round(grouped.completed.length / grouped.total * 100);', 'const completionPercent = Math.round(grouped.completed.length / Math.max(1,grouped.total-grouped.cancelled.length) * 100);');
 s=once(s,'const currentItem = grouped.inProgress[0] ?? grouped.pending[0] ?? grouped.completed[grouped.completed.length - 1];','const currentItem = grouped.inProgress[0] ?? grouped.pending[0] ?? grouped.completed[grouped.completed.length - 1] ?? grouped.cancelled.at(-1);');
 s=once(s,'const currentLabel = grouped.inProgress.length > 0 ? t2("todoPanel.currently") : grouped.pending.length > 0 ? t2("todoPanel.next") : t2("todoPanel.complete");','const currentLabel = grouped.cancelled.length === grouped.total ? (instance.language.startsWith("zh")?"已取消":"Cancelled") : grouped.inProgress.length > 0 ? t2("todoPanel.currently") : grouped.pending.length > 0 ? t2("todoPanel.next") : t2("todoPanel.complete");');
 s=once(s,'${unfinishedCount === 0 ? "bg-accent-green" : grouped.inProgress.length > 0 ? "bg-accent-blue" : "bg-accent-yellow"}','${grouped.cancelled.length === grouped.total ? "bg-text-muted" : unfinishedCount === 0 ? "bg-accent-green" : grouped.inProgress.length > 0 ? "bg-accent-blue" : "bg-accent-yellow"}');
 s=once(s,'            grouped.total,\n            " · ",\n            completionPercent,','            grouped.total-grouped.cancelled.length,\n            " · ",\n            completionPercent,');
 s=once(s,'const statusLabel2 = unfinishedCount === 0 ? t2("todoPanel.allCompleted") : t2("todoPanel.unfinished", { count: unfinishedCount });','const statusLabel2 = reviewPending ? (instance.language.startsWith("zh") ? "计划待核对" : "Plan needs review") : grouped.cancelled.length === grouped.total ? (instance.language.startsWith("zh") ? "任务已取消" : "Tasks cancelled") : unfinishedCount === 0 ? t2("todoPanel.allCompleted") : t2("todoPanel.unfinished", { count: unfinishedCount });');
 s=once(s,'jsxRuntimeExports.jsx("div", { className: "px-4 pb-0.5 pt-0.5", children:', 'jsxRuntimeExports.jsx("div", { "data-testid":"session-todo-panel", className: "px-4 pb-0.5 pt-0.5", children:');
 s=once(s,'items: grouped.completed, muted: true })\n      ]', 'items: grouped.completed, muted: true }),\n        jsxRuntimeExports.jsx(TodoGroup, {title:instance.language.startsWith("zh")?"已取消（不计入完成）":"Cancelled (not completed)",items:grouped.cancelled,muted:true})\n      ]');
 if(!s.includes('jsxRuntimeExports.jsx(InputFlowStatus,'))s=once(s,'jsxRuntimeExports.jsx(SessionTodoPanel$1, { sessionId }),','jsxRuntimeExports.jsx(InputFlowStatus, { sessionId }),\n          jsxRuntimeExports.jsx(SessionTodoPanel$1, { sessionId }),');
 const inputFlowCall='jsxRuntimeExports.jsx(InputFlowStatus, { sessionId, onRestore: (text, inputId) => { setDraftReplacement({id:inputId+":"+Date.now(),text,append:true}); void reloadConversation(); void refreshQueue(); } }),';
 if(!s.includes(inputFlowCall)){
  const priorCall='jsxRuntimeExports.jsx(InputFlowStatus, { sessionId, isStreaming, onRestore: (text, inputId) => { setDraftReplacement({id:inputId+":"+Date.now(),text,append:true}); void reloadConversation(); void refreshQueue(); } }),';
  s=s.includes(priorCall)?s.replace(priorCall,inputFlowCall):once(s,'jsxRuntimeExports.jsx(InputFlowStatus, { sessionId }),',inputFlowCall);
 }
 s=once(s,'    const nextText = draftReplacement.text ?? "";', '    const restoredText = draftReplacement.text ?? "";\n    const nextText = draftReplacement.append && text2 ? text2 + "\\n\\n" + restoredText : restoredText;');
 if(!s.includes('const { InputFlowStatus, useInputFlow, useWithdrawnDraft,')){
  s=once(s,'const { InputFlowStatus, useInputFlow } = createInputFlowUI','const { InputFlowStatus, useInputFlow, pruneWithdrawnNotices } = createInputFlowUI');
  s=once(s,'const { InputFlowStatus, useInputFlow, pruneWithdrawnNotices }','const { InputFlowStatus, useInputFlow, useWithdrawnDraft, pruneWithdrawnNotices }');
 }
 s=once(s,'  }, [text2, draftKey, setDraftInput]);','  }, [text2, draftKey, setDraftInput]);\n  useWithdrawnDraft(sessionId, text2, next => { setDraftInput(sessionId, next); setText(next); setOriginalText(null); });');
 s=once(s,'  const [deferredLiveEntries, setDeferredLiveEntries] = reactExports.useState([]);',`  const [deferredLiveEntries, setDeferredLiveEntries] = reactExports.useState([]);
  const withdrawalFlow = useInputFlow(sessionId);
  reactExports.useEffect(() => {
    setLiveInsertedItems(prev => pruneWithdrawnNotices(prev,withdrawalFlow?.inputs));
    setDeferredLiveEntries(prev => pruneWithdrawnNotices(prev,withdrawalFlow?.inputs));
  }, [withdrawalFlow?.version,liveInsertedItems,deferredLiveEntries]);`);
 s=once(s,'    const queueHint = resolvePromptOptimizerQueueHint(dispatch2);',`    if(dispatch2.inputId) setDeferredLiveEntries(prev => prev.map(entry => entry.normalizedText===normalizedText && entry.sentAt===sentAt ? {...entry,inputId:dispatch2.inputId} : entry));
    const queueHint = resolvePromptOptimizerQueueHint(dispatch2);`);
 s=once(s,'setLiveInsertedItems((prev) => [...prev, { id: liveId, text: outboundText, expiresAt }]);','setLiveInsertedItems((prev) => [...prev, { id: liveId, inputId:dispatch2.inputId, text: outboundText, expiresAt }]);');
 // The fallback entry is created after dispatch and can carry its input id immediately.
 const withdrawalSendStart=s.indexOf('const sendWithSmartScheduling ='),withdrawalSendEnd=s.indexOf('  const handleDecisionTableSubmit',withdrawalSendStart);
 let withdrawalSend=s.slice(withdrawalSendStart,withdrawalSendEnd);
 withdrawalSend=once(withdrawalSend,'          { normalizedText, sentAt, anchorBeforeTs, expiresAt: sentAt + 12e4 }','          { inputId:dispatch2.inputId, normalizedText, sentAt, anchorBeforeTs, expiresAt: sentAt + 12e4 }');
 s=s.slice(0,withdrawalSendStart)+withdrawalSend+s.slice(withdrawalSendEnd);
 s=patchStopButtonLayout(s);
  // The dispatch boundary varies by adapter. Claude Code waits for the current turn to end.
  s=once(s,
    'placeholderLiveRunning: "The AI is running; you can insert a new message directly. It is queued and inserted at the next tool-round boundary."',
    'placeholderLiveRunning: "The AI is running. You can still send a message and it will be queued."');
  s=once(s,
    'placeholderLiveRunning: "AI 正在执行中，可直接插入新消息，消息会排队并在工具轮边界插入执行。"',
    'placeholderLiveRunning: "AI 正在执行中，仍可发送新消息，消息将排队等待处理。"');
 s=once(s,'text: "已插入当前运行输入流，AI 会在当前回合接收"','text: "消息已排队，等待后续模型请求"');
 // 排队即"本轮结束后自动发送"：文案要说清会自动执行，否则看起来像消息丢了。
 s=once(s,'return { state: "queue_after_turn", text: "当前任务执行中，消息已排队" };','return { state: "queue_after_turn", text: instance.language.startsWith("zh") ? "当前任务执行中 · 本轮结束后自动发送" : "Running · sends automatically when this turn ends" };');
 s=s.replaceAll('已插入当前运行输入流 · AI 会在当前回合接收','消息已排队 · 等待后续模型请求').replaceAll('Inserted into the running input stream · the AI will receive it this turn','Queued · waiting for a subsequent model request');
 // Existing eight-second optimistic notices must not look like delivery proof.
 s=s.replaceAll('已插入当前运行输入流','消息已排队').replaceAll('AI 会在当前回合接收','等待后续模型请求').replaceAll('等待后续模型请求（不是等待下一轮）','等待后续模型请求').replaceAll('Inserted into the current running input stream · the AI receives it this turn (not the next round)','Queued · waiting for a subsequent model request');
 return patchQueueDisclosure(patchDraftIsolation(s));
}
export function patchQueueDisclosure(s){
 const marker='// Queue details are explicitly expanded in normal document flow.';
 if(s.includes(marker))return s;
 s=once(s,'import { createInputFlowUI } from "./dev-running-input.mjs";', 'import { createInputFlowUI, createQueueDetailsUI, isInternalQueuedMessage, describeQueuedMessage, queuedMessageSummary } from "./dev-running-input.mjs";');
 s=once(s,'const ConversationView = ({ sessionId,',`${marker}
const QueueMessageDetails = createQueueDetailsUI({jsx:jsxRuntimeExports,language:()=>instance.language});
const ConversationView = ({ sessionId,`);
 const begin=s.indexOf('                queuedMessages.length > 0 && (() => {');
 const end=s.indexOf('                (sessionExpertSeats.length > 0',begin);
 if(begin<0||end<begin)throw Error('Queue disclosure boundary changed');
 let block=s.slice(begin,end);
 block=block.replace(/                  const queueEffectiveCount[^\n]+\n                  const queueCountLabel[^\n]+/, '                  const queueCountLabel = queuedMessageSummary(queuedMessages, instance.language.startsWith("zh"));');
 block=once(block,'className: "px-4 pb-1", children:', '"data-testid":"scheduled-queue", className: "px-4 pb-1", children:');
 block=once(block,'queueHintText || t2("queue.received"),','null,');
 block=once(block,'                      /* @__PURE__ */ jsxRuntimeExports.jsx(\n                        "button",','                      queuedMessages.every(msg => !isInternalQueuedMessage(msg)) && /* @__PURE__ */ jsxRuntimeExports.jsx(\n                        "button",');
 block=once(block,'const previewText = msg.displayText ?? msg.text;', 'const internalNotice = isInternalQueuedMessage(msg);\n                      const previewText = describeQueuedMessage(msg, instance.language.startsWith("zh"));');
 block=once(block,'const canEditQueueItem = isQueueMessageUserEditable(msg);','const canEditQueueItem = !internalNotice && isQueueMessageUserEditable(msg);');
 block=once(block,'const canEditQueueText = !canEditQueueItem &&','const canEditQueueText = !internalNotice && !canEditQueueItem &&');
 block=once(block,'                            draggable: canEditQueueItem,','                            "data-testid":"scheduled-queue-row",\n                            "data-internal":internalNotice,\n                            draggable: canEditQueueItem,');
 block=once(block,'jsxRuntimeExports.jsx(GripVertical,','!internalNotice && jsxRuntimeExports.jsx(GripVertical,');
 const hoverStart=block.indexOf('                              !isDragging2 && !isExpanded &&');
 const hoverEnd=block.indexOf('\n                            ]',hoverStart);
 if(hoverStart<0||hoverEnd<hoverStart)throw Error('Queue hover anchor changed');
 block=block.slice(0,hoverStart)+block.slice(hoverEnd);
 // Three actions in the collapsed row: promote, edit and remove.
 block=block.replaceAll('                              /* @__PURE__ */ jsxRuntimeExports.jsx(\n                                "button",','                              !internalNotice && /* @__PURE__ */ jsxRuntimeExports.jsx(\n                                "button",');
 block=once(block,'className: "mt-1 rounded-md border border-accent-blue/30 bg-bg-primary/70 px-2 py-1.5"', '"data-testid":"queue-inline-details", className: "shine-queue-inline-details"');
 block=once(block,'isEditingQueueText ? t2("queue.editTextTitle") : t2("queue.fullContent")','isEditingQueueText ? t2("queue.editTextTitle") : internalNotice ? (instance.language.startsWith("zh") ? "通知详情" : "Notification details") : t2("queue.fullContent")');
 block=once(block,'navigator.clipboard.writeText(msg.text)','navigator.clipboard.writeText(internalNotice ? previewText : msg.text)');
 block=once(block,'title: t2("queue.copyFull"),','title: internalNotice ? (instance.language.startsWith("zh") ? "复制摘要" : "Copy summary") : t2("queue.copyFull"),');
 block=once(block,'/* @__PURE__ */ jsxRuntimeExports.jsx("pre", { className: "mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-caption leading-5 text-text-secondary", children: msg.text })','/* @__PURE__ */ jsxRuntimeExports.jsx(QueueMessageDetails, { message: msg })');
 block=once(block,'!canEditQueueItem && !isEditingQueueText &&','!internalNotice && !canEditQueueItem && !isEditingQueueText &&');
 return s.slice(0,begin)+block+s.slice(end);
}
export function patchDraftIsolation(s){
 const marker='// Draft ownership: one composer instance per session or new-session draft.';
 if(s.includes(marker))return s;
 s=once(s,'const MessageInput = ({','const SessionMessageInput = ({');
 s=once(s,'MessageInput.displayName = "MessageInput";',`${marker}
const MessageInput = (props) => jsxRuntimeExports.jsx(SessionMessageInput, props, props.sessionId ?? props.draft?.draftKey ?? "unbound-composer");
MessageInput.displayName = "MessageInput";`);
 s=once(s,'reactExports.useState(storedDraft || globalDraft || "")','reactExports.useState(storedDraft || (!draftKey ? globalDraft : "") || "")');
 s=once(s,'    if (globalDraft) {\n      setText((prev) => prev || globalDraft);','    if (!draftKey && globalDraft) {\n      setText((prev) => prev || globalDraft);');
 s=once(s,'  }, [globalDraft]);','  }, [globalDraft, draftKey]);');
 s=once(s,'    useSessionStore.getState().setDraftInput(nextText);','    if (!draftKey) useSessionStore.getState().setDraftInput(nextText);');
 const start=s.indexOf('const SessionMessageInput = ({'),end=s.indexOf(marker,start);
 let input=s.slice(start,end);
 input=input.replaceAll('useSessionStore.getState().setDraftInput("");','if (!draftKey) useSessionStore.getState().setDraftInput("");');
 input=once(input,'  const imeComposingRef = reactExports.useRef(false);',`  const imeComposingRef = reactExports.useRef(false);
  const draftMountedRef = reactExports.useRef(false);
  reactExports.useLayoutEffect(() => {
    draftMountedRef.current = true;
    const element = textareaRef.current;
    const restore = event => {
      if (event.detail?.key !== draftKey) return;
      setText(current => current || event.detail.text);
    };
    const commitComposition = () => {
      if (!imeComposingRef.current || !element) return;
      imeComposingRef.current = false;
      setText(element.value);
      if (draftKey) setDraftInput(draftKey, element.value);
    };
    element?.addEventListener("blur", commitComposition);
    window.addEventListener("shine:draft-send-failed", restore);
    return () => {
      draftMountedRef.current = false;
      element?.removeEventListener("blur", commitComposition);
      window.removeEventListener("shine:draft-send-failed", restore);
      if (draftKey && imeComposingRef.current && element) setDraftInput(draftKey, element.value);
    };
  }, [draftKey, setDraftInput]);`);
 input=once(input,'    if (sessionId) appendInputHistory(sessionId, trimmed, attachments.map',`    // Translation may finish after the user has navigated away. Keep the original draft.
    if (!draftMountedRef.current) return;
    if (sessionId) appendInputHistory(sessionId, trimmed, attachments.map`);
 input=once(input,'      setText((cur) => cur || fullMessage);',`      if (draftKey) {
        const currentDraft = useUIStore.getState().draftInputs[draftKey] || "";
        const restoredDraft = currentDraft || fullMessage;
        setDraftInput(draftKey, restoredDraft);
        window.dispatchEvent(new CustomEvent("shine:draft-send-failed", {detail:{key:draftKey,text:restoredDraft}}));
      } else if (draftMountedRef.current) setText((cur) => cur || fullMessage);`);
 s=s.slice(0,start)+input+s.slice(end);
 return s;
}
function patchStopButtonLayout(s){
 const centered='"data-testid":"stop-generating-row", className: "flex justify-center px-4 py-2 shrink-0"';
 if(s.includes(centered)||s.includes('"data-shine-composer": true'))return s;
 s=s.replace('className: "absolute -top-10 left-0 right-0 flex justify-center z-10 pointer-events-none"','"data-testid":"stop-generating-row", className: "flex justify-end px-4 py-1"');
 const start='                canAbortCurrentTurn && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { "data-testid":"stop-generating-row", className: "flex justify-end px-4 py-1",';
 const begin=s.indexOf(start),end=s.indexOf('\n                isTeamLeaderSession &&',begin);
 if(begin<0||end<begin||s.indexOf(start,begin+1)!==-1)throw Error('Stop button layout anchor changed');
 const old=s.slice(begin,end);
 const moved=old.replace('canAbortCurrentTurn &&','!isSessionEnded && canAbortCurrentTurn &&').replace('"data-testid":"stop-generating-row", className: "flex justify-end px-4 py-1"',centered);
 s=s.slice(0,begin)+s.slice(end);
 return once(s,'          jsxRuntimeExports.jsx(SessionTodoPanel$1, { sessionId }),',moved+'\n          jsxRuntimeExports.jsx(SessionTodoPanel$1, { sessionId }),');
}
export function patchRunningInputPreload(s){
 if(!s.includes('inputFlow: {'))s=once(s,'getRequestSummary: (sessionId) => electron.ipcRenderer.invoke("dev:request-summary", sessionId),',`inputFlow: {get: id => electron.ipcRenderer.invoke("dev:input-flow:get",id),retry:(id,inputId)=>electron.ipcRenderer.invoke("dev:input-flow:retry",id,inputId),update:(id,inputId,text)=>electron.ipcRenderer.invoke("dev:input-flow:update",id,inputId,text),move:(id,inputId,direction)=>electron.ipcRenderer.invoke("dev:input-flow:move",id,inputId,direction),clear:(id)=>electron.ipcRenderer.invoke("dev:input-flow:clear",id),sendNow:(id,inputId)=>electron.ipcRenderer.invoke("dev:input-flow:send-now",id,inputId),onChanged:callback=>{const listener=(_event,value)=>callback(value);electron.ipcRenderer.on("dev:input-flow:changed",listener);return()=>electron.ipcRenderer.removeListener("dev:input-flow:changed",listener);}},\n  getRequestSummary: (sessionId) => electron.ipcRenderer.invoke("dev:request-summary", sessionId),`);
 // Settling must not depend on the resolve flow already being present.
 if(!s.includes('dev:input-flow:settle'))s=once(s,'dev:input-flow:resolve",id,inputId,action),','dev:input-flow:resolve",id,inputId,action),settle:(id)=>electron.ipcRenderer.invoke("dev:input-flow:settle",id),');
 if(!s.includes('dev:input-flow:update'))s=once(s,'dev:input-flow:retry",id,inputId),','dev:input-flow:retry",id,inputId),update:(id,inputId,text)=>electron.ipcRenderer.invoke("dev:input-flow:update",id,inputId,text),move:(id,inputId,direction)=>electron.ipcRenderer.invoke("dev:input-flow:move",id,inputId,direction),');
 if(!s.includes('dev:input-flow:send-now'))s=once(s,'dev:input-flow:move",id,inputId,direction),','dev:input-flow:move",id,inputId,direction),clear:(id)=>electron.ipcRenderer.invoke("dev:input-flow:clear",id),sendNow:(id,inputId)=>electron.ipcRenderer.invoke("dev:input-flow:send-now",id,inputId),');
 if(s.includes('resolve:(id,inputId,action)'))return s;
 s=once(s,'inputFlow: {get:', 'inputFlow: {cancel:(id,inputId)=>electron.ipcRenderer.invoke("dev:input-flow:cancel",id,inputId),get:');
 return once(s,'dev:input-flow:cancel",id,inputId),get:', 'dev:input-flow:cancel",id,inputId),resolve:(id,inputId,action)=>electron.ipcRenderer.invoke("dev:input-flow:resolve",id,inputId,action),get:');
}
export function patchRunningInputFiles(){const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');for(const [name,patch]of [['src/main/index.js',patchRunningInputMain],['src/renderer/assets/index-0LVJEr5c.js',patchRunningInputRenderer],['src/preload/index.js',patchRunningInputPreload]]){const file=path.join(root,name);fs.writeFileSync(file,patch(fs.readFileSync(file,'utf8')));}}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))patchRunningInputFiles();
