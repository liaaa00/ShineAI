import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
function once(s, before, after) {
  if(s.includes(after)) return s;
  if(s.split(before).length!==2) throw Error('Session feedback anchor changed: '+before.slice(0,100));
  return s.replace(before,()=>after);
}
export function patchSessionFeedbackRenderer(s) {
  s=once(s,`    return initData?.model || currentProvider?.defaultModel || "";
  }, [draft, initData?.model, currentProvider]);`, `    return initData?.model || currentSession?.config?.model || currentSession?.config?.builtinModelId || currentProvider?.defaultModel || "";
  }, [draft, initData?.model, currentSession?.config?.model, currentSession?.config?.builtinModelId, currentProvider]);`);
  s=once(s,`    return initData?.model || currentProvider?.defaultModel || "";
  }, [initData?.model, currentProvider]);`, `    return initData?.model || currentSession?.config?.model || currentSession?.config?.builtinModelId || currentProvider?.defaultModel || "";
  }, [initData?.model, currentSession?.config?.model, currentSession?.config?.builtinModelId, currentProvider]);`);
  s=once(s,'    pushModel(draft?.model);','    pushModel(draft?.model);\n    pushModel(currentModel);');
  s=once(s,'  }, [currentProvider, initData?.model, draft?.model]);','  }, [currentProvider, initData?.model, draft?.model, currentModel]);');
  s=once(s,'        model: initData?.model || currentProvider?.defaultModel || "",','        model: currentModel,');
  s=once(s,'          effectiveActive && wbRenderLiveSpinner(13, "wb-tool-active-spinner"),','          effectiveActive && /* @__PURE__ */ jsxRuntimeExports.jsx(ToolSegmentIcon, { size: 13, className: "wb-tool-icon flex-shrink-0", "aria-hidden": true }),');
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
  s=once(s,before,`                    stopAction: canAbortCurrentTurn && /* @__PURE__ */ jsxRuntimeExports.jsx(ShineStopButton, {
                      onStop: abortSession, label: t2("composer.stopGenerating"), title: t2("composer.stopThinking") || t2("composer.stopGenerating")
                    }),`);
  s=once(s,'      await abortSession2(sessionIdRef.current);','      const result = await abortSession2(sessionIdRef.current);\n      if (result?.success === false) throw new Error(result.error || "Stop request failed");');
  s=once(s,'      console.error("[useConversation] Failed to abort session:", err);','      console.error("[useConversation] Failed to abort session:", err);\n      throw err;');
  return s;
}
export function patchSessionFeedbackMain(s) {
  s=once(s,'if(!a03)return void hr["warn"]("[ClaudeSdkAdapter] abortCurrentTurn: no abortController for "+a02);','if(!a03){require("./extensions/transient-stream-recovery.cjs").cancelSession(a02);const session=this.sessions.get(a02);if(session&&session.status==="running"){this.softAbortSessions.add(a02);this.handleSoftAbortCleanup(a02,session);}return;}');
  s=once(s,'this["softAbortSessions"]["add"](a02),a03["abort"]()','this["softAbortSessions"]["add"](a02),a03["abort"](),this["handleSoftAbortCleanup"](a02,a04)');
  s=once(s,'if(this["softAbortSessions"]["delete"](a02),!a03)return;', 'if(!a03||(!this["softAbortSessions"]["has"](a02)&&a03.status==="waiting_input"))return;this["softAbortSessions"]["delete"](a02);');
  s=once(s,'hr["info"]("[ClaudeSdkAdapter] Soft abort cleanup for "+a02+(", staging fresh rebuild for next input"));const a04=', 'hr["info"]("[ClaudeSdkAdapter] Soft abort cleanup for "+a02+(", staging fresh rebuild for next input"));require("./extensions/claude-effort.cjs").stopOwnedQueryProcesses(this,a02);const a04=');
  return s;
}
export function patchSessionFeedbackFiles(){
  for(const [rel,fn]of [['../src/main/index.js',patchSessionFeedbackMain],['../src/renderer/assets/index-0LVJEr5c.js',patchSessionFeedbackRenderer]]){
    const file=new URL(rel,import.meta.url); const s=fs.readFileSync(file,'utf8'); const next=fn(s);if(next!==s)fs.writeFileSync(file,next);
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))patchSessionFeedbackFiles();
