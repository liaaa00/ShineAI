import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
function once(s, before, after) {
  if(s.includes(after)) return s;
  if(s.split(before).length!==2) throw Error('Session feedback anchor changed: '+before.slice(0,100));
  return s.replace(before,()=>after);
}
export function patchSessionFeedbackRenderer(s) {
  const stopState = `const shineManuallyStoppedSessions = /* @__PURE__ */ new Set();
function isShineManuallyStopped(sessionId) {
  return !!sessionId && shineManuallyStoppedSessions.has(sessionId);
}
function clearShineManuallyStopped(sessionId) {
  if (sessionId) shineManuallyStoppedSessions.delete(sessionId);
}
function finalizeShineStoppedTurn(sessionId) {
  if (!sessionId) return;
  shineManuallyStoppedSessions.add(sessionId);
  useSessionStore?.setState?.((state2) => {
    const existing = state2.conversations[sessionId] || [];
    const stoppedId = \`stopped-\${sessionId}-\${Date.now()}\`;
    _pendingConversationDeltas.delete(sessionId);
    const messages = existing.flatMap((message2) => {
      if (message2.id === \`delta-\${sessionId}\`) {
        const { isDelta, isDraftSnapshot, ...rest } = message2;
        return [{ ...rest, id: stoppedId, isDelta: false }];
      }
      if (message2.id === \`thinking-\${sessionId}\`) {
        return [];
      }
      return [message2];
    });
    const streamingSessions = new Set(state2.streamingSessions);
    streamingSessions.delete(sessionId);
    const heartbeats = { ...state2.heartbeats };
    delete heartbeats[sessionId];
    return { conversations: { ...state2.conversations, [sessionId]: messages }, streamingSessions, heartbeats };
  });
}
`;
  const stopStart = s.indexOf('const shineManuallyStoppedSessions =');
  const stopEnd = s.indexOf('function isStreamingDraftMessage$1(msg) {');
  if (stopEnd < 0 || stopStart > stopEnd) throw Error('Session stop state anchor changed');
  s = s.slice(0, stopStart < 0 ? stopEnd : stopStart) + stopState + s.slice(stopEnd);
  s=once(s,'function markStreamingSessionActive(sessionId, set2) {','function markStreamingSessionActive(sessionId, set2) {\n  if (isShineManuallyStopped(sessionId)) return;');
  s=once(s,'function resolveConversationIsStreaming(input2) {\n  const { sessionId, messages: messages2, status: status2, agents, streamingSessions } = input2;','function resolveConversationIsStreaming(input2) {\n  const { sessionId, messages: messages2, status: status2, agents, streamingSessions } = input2;\n  if (isShineManuallyStopped(sessionId)) return false;');
  s=s.replaceAll('      if (msg.isDelta) {\n        queueConversationDelta(sessionId, msg);','      if (msg.isDelta) {\n        if (isShineManuallyStopped(sessionId)) return;\n        queueConversationDelta(sessionId, msg);');
  s=once(s,`    return initData?.model || currentProvider?.defaultModel || "";
  }, [draft, initData?.model, currentProvider]);`, `    return initData?.model || currentSession?.config?.model || currentSession?.config?.builtinModelId || currentProvider?.defaultModel || "";
  }, [draft, initData?.model, currentSession?.config?.model, currentSession?.config?.builtinModelId, currentProvider]);`);
  s=once(s,`    return initData?.model || currentProvider?.defaultModel || "";
  }, [initData?.model, currentProvider]);`, `    return initData?.model || currentSession?.config?.model || currentSession?.config?.builtinModelId || currentProvider?.defaultModel || "";
  }, [initData?.model, currentSession?.config?.model, currentSession?.config?.builtinModelId, currentProvider]);`);
  s=once(s,'    pushModel(draft?.model);','    pushModel(draft?.model);\n    pushModel(currentModel);');
  s=once(s,'  }, [currentProvider, initData?.model, draft?.model]);','  }, [currentProvider, initData?.model, draft?.model, currentModel]);');
  s=once(s,'        model: initData?.model || currentProvider?.defaultModel || "",','        model: currentModel,');
  if (!s.includes('"data-shine-tool-flow": true')) s=once(s,'          effectiveActive && wbRenderLiveSpinner(13, "wb-tool-active-spinner"),' ,'          effectiveActive && /* @__PURE__ */ jsxRuntimeExports.jsx(ToolSegmentIcon, { size: 13, className: "wb-tool-icon flex-shrink-0", "aria-hidden": true }),');
  s=once(s,'      wbRenderLiveSpinner(13),','      /* @__PURE__ */ jsxRuntimeExports.jsx(Clock, { size:13, "aria-hidden":true }),');
  const anchor='function wbRenderLiveSpinner(size = 13.5, extraClass = "") {';
  if(!s.includes('function ShineStopButton(')) s=once(s,anchor,`function ShineStopButton({ onStop, label, title }) {
  const [stopping, setStopping] = reactExports.useState(false);
  const [error, setError] = reactExports.useState("");
  const pending = reactExports.useRef(false);
  const zh = instance.language.startsWith("zh");
  const caption = stopping ? (zh ? "正在停止…" : "Stopping…") : label;
  return jsxRuntimeExports.jsxs("div", { "data-testid": "stop-generating-row", children: [
    jsxRuntimeExports.jsxs("button", { type: "button", "aria-label": caption, "aria-busy": stopping, disabled: stopping, title: stopping ? caption : title, "data-stop-tip": caption,
      onClick: async () => { if(pending.current)return; pending.current=true;setStopping(true);setError("");try{await onStop();}catch(e){setError(zh?"停止失败，请重试":"Could not stop. Please retry");}finally{pending.current=false;setStopping(false);} },
      children: [jsxRuntimeExports.jsx("span", {className:"shine-stop-square", "aria-hidden":true})] }),
    stopping && jsxRuntimeExports.jsx("span", {className:"shine-stop-feedback",role:"status",children:caption}),
    error && jsxRuntimeExports.jsx("span", {className:"shine-stop-feedback",role:"alert",children:error})
  ] });
}
`+anchor);
  const before=`                    stopAction: canAbortCurrentTurn && /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      "data-testid": "stop-generating-row",
                      children: /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                        type: "button",
                        "aria-label": t2("composer.stopGenerating"),
                        title: t2("composer.stopThinking") || t2("composer.stopGenerating"),
                        "data-stop-tip": t2("composer.stopGenerating"),
                        onClick: abortSession,
                        children: [/* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-stop-square", "aria-hidden": true })]
                      })
                    }),`;
  s = s.replace('onStop: abortSession, onStopped: () => finalizeShineStoppedTurn(sessionIdRef.current), label:', 'onStop: abortSession, label:');
  s=once(s,before,`                    stopAction: canAbortCurrentTurn && /* @__PURE__ */ jsxRuntimeExports.jsx(ShineStopButton, {
                      onStop: abortSession, label: t2("composer.stopGenerating"), title: t2("composer.stopThinking") || t2("composer.stopGenerating")
                    }),`);
  s=once(s,'  const canAbortCurrentTurn = (status2 === "running" || isStreaming) && !isSessionEnded;','  const canAbortCurrentTurn = !isShineManuallyStopped(sessionId) && (status2 === "running" || isStreaming) && !isSessionEnded;');
  const legacyStop = '      const result = await abortSession2(sessionIdRef.current);\n      if (result?.success === false) throw new Error(result.error || "Stop request failed");';
  const stopRequest = `      const stoppedSessionId = sessionIdRef.current;
      const latestUser = () => useSessionStore.getState().conversations[stoppedSessionId]?.findLast(message => message.role === "user")?.id;
      const stoppedTurn = latestUser();
      const result = await abortSession2(stoppedSessionId);
      if (result?.success === false) throw new Error(result.error || "Stop request failed");
      if (latestUser() === stoppedTurn) finalizeShineStoppedTurn(stoppedSessionId);`;
  s=once(s,s.includes(legacyStop) ? legacyStop : '      await abortSession2(sessionIdRef.current);',stopRequest);
  s=once(s,'      console.error("[useConversation] Failed to abort session:", err);','      console.error("[useConversation] Failed to abort session:", err);\n      throw err;');
  s=once(s,'    const currentSession = store2.sessions.find((session2) => session2.id === targetSessionId);\n    let alreadyResumed = false;','    const currentSession = store2.sessions.find((session2) => session2.id === targetSessionId);\n    clearShineManuallyStopped(targetSessionId);\n    let alreadyResumed = false;');
  return s;
}
export function patchSessionFeedbackMain(s) {
  if (!s.includes('/* shine-agent-lifecycle-guard */')) {
    s=once(s,'["finishCompleteAgent"](a02,a03,a04,a05){const fRM=a7z,a06=','["finishCompleteAgent"](a02,a03,a04,a05){const fRM=a7z;/* shine-agent-lifecycle-guard */a05=require("./extensions/agent-lifecycle.cjs").normalizeFailure(a03,a05);const a06=');
    s=once(s,"this[\"autoCommitWorktreeChanges\"](a05,a07)['finally'](()=>{","require(\"./extensions/agent-lifecycle.cjs\").settleWorktreeCommit(this[\"autoCommitWorktreeChanges\"](a05,a07))['finally'](()=>{");
  }
  if(!s.includes('/* shine-immediate-stop-status */')) {
    s=once(s,'this["softAbortSessions"]["add"](a02),a03["abort"](),this["handleSoftAbortCleanup"](a02,a04)','this["softAbortSessions"]["add"](a02),this["handleSoftAbortCleanup"](a02,a04),a03["abort"]()');
    s=once(s,'hr["info"]("[ClaudeSdkAdapter] Soft abort cleanup for "+a02+(", staging fresh rebuild for next input"));require("./extensions/claude-effort.cjs").stopOwnedQueryProcesses(this,a02);','hr["info"]("[ClaudeSdkAdapter] Soft abort cleanup for "+a02+(", staging fresh rebuild for next input"));require("./extensions/claude-stop.cjs").markImmediateStop(this,a02,a03);/* shine-immediate-stop-status */require("./extensions/claude-effort.cjs").stopOwnedQueryProcesses(this,a02);');
  }
  s=once(s,'if(!a03)return void hr["warn"]("[ClaudeSdkAdapter] abortCurrentTurn: no abortController for "+a02);','if(!a03){require("./extensions/transient-stream-recovery.cjs").cancelSession(a02);const session=this.sessions.get(a02);if(session&&session.status==="running"){this.softAbortSessions.add(a02);this.handleSoftAbortCleanup(a02,session);}return;}');
  const oldGuard='if(this["softAbortSessions"]["delete"](a02),!a03)return;';
  if (s.includes(oldGuard)) s=once(s,oldGuard,'if(!a03||(!this["softAbortSessions"]["has"](a02)&&a03.status==="waiting_input"))return;this["softAbortSessions"]["delete"](a02);');
  return s;
}
export function patchSessionFeedbackFiles(){
  for(const [rel,fn]of [['../src/main/index.js',patchSessionFeedbackMain],['../src/renderer/assets/index-0LVJEr5c.js',patchSessionFeedbackRenderer]]){
    const file=new URL(rel,import.meta.url); const s=fs.readFileSync(file,'utf8'); const next=fn(s);if(next!==s)fs.writeFileSync(file,next);
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))patchSessionFeedbackFiles();
