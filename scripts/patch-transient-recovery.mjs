import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function once(source, from, to, label) {
  if (source.includes(to)) return source;
  // Later session-feedback refinement keeps these same recovery hooks.
  if (label === 'claude abort cancels recovery' && (source.includes('this["softAbortSessions"]["add"](a02),a03["abort"](),this["handleSoftAbortCleanup"](a02,a04)') || source.includes('this["softAbortSessions"]["add"](a02),this["handleSoftAbortCleanup"](a02,a04),a03["abort"]()'))) return source;
  if (label === 'claude soft abort cleanup cancels recovery' && source.includes('if(!a03||(!this["softAbortSessions"]["has"](a02)&&a03.status==="waiting_input"))return;')) return source;
  if (label === 'codex turn/completed transient recovery' && source.includes('/* shine-codex-turn-err-dedup */')) return source;
  if (label === 'codex user message resets recovery' && source.includes('/* shine-codex-user-reset-err */')) return source;
  if (source.split(from).length !== 2) {
    throw new Error(`Transient recovery anchor changed (${label}): ${from.slice(0, 90)}`);
  }
  return source.replace(from, to);
}

const recoveryMod = 'require("./extensions/transient-stream-recovery.cjs")';

export function patchTransientRecoveryMain(source) {
  // 1. Register SessionManager instance for one-click manual resume.
  source = once(
    source,
    'this[\'database\']=a02,require("./extensions/running-input.cjs").installManager(this),this["sessionMemory"]=new xz',
    `this['database']=a02,require("./extensions/running-input.cjs").installManager(this),${recoveryMod}.installManager(this),this["sessionMemory"]=new xz`,
    'install manager'
  );

  // 2. Expose hidden internal auto-continue helper on Claude stream context.
  source = once(
    source,
    "'forceAbandonTurn':this[\"forceAbandonTurn\"][\"bind\"](this),'handleStaleRecoveryOutput':",
    `'forceAbandonTurn':this["forceAbandonTurn"]["bind"](this),'sendInternalAutoContinue':(id,prompt)=>this["sendMessageInternal"](id,prompt,{'source':"system_internal"},!0x0),'handleStaleRecoveryOutput':`,
    'claude stream context sendInternalAutoContinue'
  );

  // 3. Intercept raw transient API error assistant messages (e.g. "API Error: 499 status code (no body)").
  source = once(
    source,
    'if(a0Z&&a02["isAssistantHistoryCorruptedError"](a0Z))return hr["warn"]("[ClaudeSdkAdapter] Assistant history corruption (thinking block) surfaced as assistant text for "+a0W',
    `if(a0Z&&${recoveryMod}.interceptClaudeAssistantError(a02,a0W,a0X,a0Y,a0Z,a11))return a12&&(a12["assistantText"]='',a12["thinkingText"]=''),a04["delete"](a0W),void(a0c(a0W),a03["delete"](a0W));if(a0Z&&a02["isAssistantHistoryCorruptedError"](a0Z))return hr["warn"]("[ClaudeSdkAdapter] Assistant history corruption (thinking block) surfaced as assistant text for "+a0W`,
    'claude assistant transient intercept'
  );

  // 4. Clear transient recovery state once substantive assistant reply or tool_use arrives.
  source = once(
    source,
    'if(a0Z){a12&&(a12["assistantText"]=a0Z),a0s["set"](a0W,!0x0);const a16={\'id\':a0Y["uuid"]||Ur()',
    `if(a0Z){${recoveryMod}.markProgress(a0W);a12&&(a12["assistantText"]=a0Z),a0s["set"](a0W,!0x0);const a16={'id':a0Y["uuid"]||Ur()`,
    'claude assistant progress reset'
  );
  source = once(
    source,
    'a11["length"]>0x0){a0v["set"](a0W,!0x0),a0s["delete"](a0W);let a17=a0l["get"](a0W);',
    `a11["length"]>0x0){${recoveryMod}.markProgress(a0W);a0v["set"](a0W,!0x0),a0s["delete"](a0W);let a17=a0l["get"](a0W);`,
    'claude tool_use progress reset'
  );

  // 5. Handle transient failures on Claude result event with backoff auto-continue & circuit breaker.
  source = once(
    source,
    'if(!a0Z&&a0Y["result"]){if(a02["isContextOverflowError"](a0Y["result"]))return hr["warn"]("[ClaudeSdkAdapter] Context overflow detected for "+a0W',
    `{const __trRes=${recoveryMod}.handleClaudeResult(a02,a0W,a0X,a0Y,{createId:Ur,pushMessage:pO,emitTurnComplete:()=>a0d(0x0,{'type':"turn_complete",'sessionId':a0W,'timestamp':new Date()["toISOString"](),'data':{'usage':a12?nJe(a12):{'inputTokens':0x0,'outputTokens':0x0},'text':void 0x0,'exitCode':0x1,'final':!0x0}})});if(__trRes==="scheduled"||__trRes==="already_scheduled")return a0y["add"](a0W),a0c(a0W),a03["delete"](a0W),!0x1;if(__trRes==="exhausted")return a0A(a0W),a0s["delete"](a0W),a0v["delete"](a0W),a0w["delete"](a0W),a0x["delete"](a0W),a05["delete"](a0W),a06["delete"](a0W),a0c(a0W),a03["delete"](a0W),!0x1;}if(!a0Z&&a0Y["result"]){if(a02["isContextOverflowError"](a0Y["result"]))return hr["warn"]("[ClaudeSdkAdapter] Context overflow detected for "+a0W`,
    'claude result transient recovery'
  );

  // 6. Keep turn alive cleanly when CLI stream closes right after a transient error was scheduled.
  source = once(
    source,
    'if(a0Y&&a1a){hr[\'warn\']("[ClaudeSdkAdapter] In-stream continue enqueued but stream ended for "+a0V',
    `if(${recoveryMod}.handleClaudePrematureClose(a02,a0V,a0X,{createId:Ur,pushMessage:pO,emitTurnComplete:()=>a0d(0x0,{'type':"turn_complete",'sessionId':a0V,'timestamp':new Date()["toISOString"](),'data':{'usage':{'inputTokens':0x0,'outputTokens':0x0},'exitCode':0x1,'final':!0x0}})}))return;if(a0Y&&a1a){hr['warn']("[ClaudeSdkAdapter] In-stream continue enqueued but stream ended for "+a0V`,
    'claude premature stream close recovery'
  );

  // 7. Catch transient stream exceptions (or stderr 499/5xx) before marking session error.
  source = once(
    source,
    'const a1g=/process exited with code/i["test"](a1f["message"]),a1h=/ENOENT/i["test"](a1f["message"]||\'\'),a1i=(a02["sessionStderr"]["get"](a0V)||[])["join"](\'\\x0a\');a02["sessionStderr"]["delete"](a0V);',
    `const a1g=/process exited with code/i["test"](a1f["message"]),a1h=/ENOENT/i["test"](a1f["message"]||''),a1i=(a02["sessionStderr"]["get"](a0V)||[])["join"]('\\x0a');a02["sessionStderr"]["delete"](a0V);if(${recoveryMod}.handleClaudeStreamException(a02,a0V,a0X,a1f,a1i,{createId:Ur,pushMessage:pO,emitTurnComplete:()=>a0d(0x0,{'type':"turn_complete",'sessionId':a0V,'timestamp':new Date()["toISOString"](),'data':{'usage':{'inputTokens':0x0,'outputTokens':0x0},'exitCode':0x1,'final':!0x0}})}))return;`,
    'claude stream exception recovery'
  );

  // 8. Cancel recovery on Claude user abort and reset on fresh user message.
  source = once(
    source,
    'a04&&\'running\'===a04[\'status\']?(hr[\'info\']("[ClaudeSdkAdapter] Soft abort for session "+a02),this["softAbortSessions"]["add"](a02),a03["abort"]()):',
    `a04&&'running'===a04['status']?(hr['info']("[ClaudeSdkAdapter] Soft abort for session "+a02),${recoveryMod}.cancelSession(a02),this["softAbortSessions"]["add"](a02),a03["abort"]()):`,
    'claude abort cancels recovery'
  );
  source = once(
    source,
    '["handleSoftAbortCleanup"](a02,a03){const fXb=a7z;if(this["softAbortSessions"]["delete"](a02),!a03)return;',
    `["handleSoftAbortCleanup"](a02,a03){const fXb=a7z;${recoveryMod}.cancelSession(a02);if(this["softAbortSessions"]["delete"](a02),!a03)return;`,
    'claude soft abort cleanup cancels recovery'
  );
  source = once(
    source,
    'if(a05||(this["errorAutoContinueCounters"]["delete"](a02),this["watchdogFreshRebuildCounters"]["delete"](a02),',
    `if(a05||(${recoveryMod}.resetSession(a02),this["errorAutoContinueCounters"]["delete"](a02),this["watchdogFreshRebuildCounters"]["delete"](a02),`,
    'claude new user message resets recovery'
  );

  // 9. Codex transient turn/completed failure recovery, progress reset, and abort cancellation.
  source = once(
    source,
    'if(\'failed\'===i["status"]&&i["error"]){const a=i["error"]["message"]||JSON["stringify"](i["error"]);this["emitCodexQuota"](e,t,tL(i["error"]),\'*\'),console["error"]("[CodexAdapter]["+e+("] turn failed: ")+a["slice"](0x0,0x1f4));const s=qN(a,t["lastUpstreamError"]),n={\'id\':Ur(),\'sessionId\':e,\'role\':"system",\'content\':"⚠️ Codex 请求失败: "+s["slice"](0x0,0x1f4),\'timestamp\':r};t["adapter"]["messages"]["push"](n),this[\'emit\']("conversation-message",e,n);}this["finalizeTurn"](e,t,r);',
    `if('failed'===i["status"]&&i["error"]){if(${recoveryMod}.handleCodexTurnFailed(this,e,t,r,i["error"]))return;const a=i["error"]["message"]||JSON["stringify"](i["error"]);this["emitCodexQuota"](e,t,tL(i["error"]),'*'),console["error"]("[CodexAdapter]["+e+("] turn failed: ")+a["slice"](0x0,0x1f4));const s=qN(a,t["lastUpstreamError"]),n={'id':Ur(),'sessionId':e,'role':"system",'content':"⚠️ Codex 请求失败: "+s["slice"](0x0,0x1f4),'timestamp':r};t["adapter"]["messages"]["push"](n),this['emit']("conversation-message",e,n);}else ${recoveryMod}.markProgress(e);this["finalizeTurn"](e,t,r);`,
    'codex turn/completed transient recovery'
  );
  source = once(
    source,
    '["abortCurrentTurn"](a02){const aW4=a7z,a03=this["sessions"]["get"](a02);if(a03){this["_userAbortedSessions"]["add"](a02),',
    `["abortCurrentTurn"](a02){const aW4=a7z,a03=this["sessions"]["get"](a02);if(a03){${recoveryMod}.cancelSession(a02),this["_userAbortedSessions"]["add"](a02),`,
    'codex abort cancels recovery'
  );
  source = once(
    source,
    'const a06=a04?.["syntheticMeta"];if(a06||(a05["autoRecoveryStreak"]=0x0,a05["autoRecoveryScheduledForLastAbortAt"]=void 0x0),',
    `const a06=a04?.["syntheticMeta"];if(a06||(${recoveryMod}.resetSession(a02),a05["autoRecoveryStreak"]=0x0,a05["autoRecoveryScheduledForLastAbortAt"]=void 0x0),`,
    'codex user message resets recovery'
  );

  return patchCodexRecoveryDispatch(source);
}

export function patchCodexRecoveryDispatch(source) {
  source = once(source,
    'this["pushSessionMessage"](a02,a05,a0n),this["emit"]("conversation-message",a02,a0n);const a0o=this["resolveTurnId"](a0m);',
    'if(!String(a06?.source||"").startsWith("transient_stream_recovery")){this["pushSessionMessage"](a02,a05,a0n);this["emit"]("conversation-message",a02,a0n);}const a0o=this["resolveTurnId"](a0m);',
    'codex recovery input stays internal');
  source = once(source,
    'a04["lastServerEventAt"]=Date["now"](),"thread/tokenUsage/updated"===a05["method"]||"codex/event/token_count"===a05["method"]||"keepalive"===a05["method"]||"codex/event/keepalive"===a05[\'method\']||(a04["lastSubstantiveEventAt"]=Date[\'now\']())',
    'a04["lastServerEventAt"]=Date["now"](),/* transport events are not model progress */0',
    'codex transport clock');
  source = once(source,
    'const a08=this["notificationHandlers"][a03];a08?a08(a02,a05,a07,a04)',
    `const __recoveryTurn=a04.turnId||a04.turn_id||a04.turn?.id;if(__recoveryTurn&&a05._recoveryRetiredTurns?.has(__recoveryTurn))return;${recoveryMod}.observeCodexProgress(a02,a05,a03,a04);const a08=this["notificationHandlers"][a03];a08?a08(a02,a05,a07,a04)`,
    'codex substantive recovery progress');
  // The endpoint path does not prove a WebSocket fallback. Preserve the normal
  // reconnect limit and report only the actual connection state.
  const fallbackStart = 'if(n["includes"]("/v1/responses")||i["includes"]("/v1/responses"))';
  const fallbackEnd = "const c=n||i,l=Boolean";
  if (source.includes(fallbackStart)) {
    const start = source.indexOf(fallbackStart), end = source.indexOf(fallbackEnd, start);
    if (end < start) throw Error('Codex reconnect fallback anchor changed');
    source = source.slice(0, start) + '/* reconnect uses real retry counts, not endpoint inference */' + source.slice(end);
  }
  source = once(source,
    '["finalizeReconnectFailureTurn"](a02,a03,a04,a05){const aWB=a7z;',
    `["finalizeReconnectFailureTurn"](a02,a03,a04,a05){if(${recoveryMod}.handleCodexTurnFailed(this,a02,a03,a04,{message:a05||"Error: stream closed prematurely"}))return;const aWB=a7z;`,
    'codex exhausted reconnect enters bounded recovery');
  source = once(source,
    'const a08=qN(a07,a03["lastUpstreamError"]),a09={',
    `if(${recoveryMod}.handleCodexTurnFailed(this,a02,a03,a04,{message:a07}))return;const a08=qN(a07,a03["lastUpstreamError"]),a09={`,
    'codex terminal error recovery');
  const hintStart = 'if(a05["turnHeartbeatHints"]+=0x1,';
  if (source.includes(hintStart)) {
    const start = source.indexOf(hintStart), end = source.indexOf('},0x7530);this["heartbeatTimers"]', start);
    if (end < start) throw Error('Codex heartbeat hint anchor changed');
    source = source.slice(0, start) + '/* heartbeat stays in the live status, never chat history */' + source.slice(end);
  }
  return source;
}

export function patchTransientRecoveryPreload(source) {
  if (source.includes('streamRecovery: {')) return source;
  return once(
    source,
    'getRequestSummary: (sessionId) => electron.ipcRenderer.invoke("dev:request-summary", sessionId),',
    `streamRecovery: { get: id => electron.ipcRenderer.invoke("dev:stream-recovery:get", id), continue: id => electron.ipcRenderer.invoke("dev:stream-recovery:continue", id), onChanged: callback => { const listener = (_event, value) => callback(value); electron.ipcRenderer.on("dev:stream-recovery:changed", listener); return () => electron.ipcRenderer.removeListener("dev:stream-recovery:changed", listener); } },\n  getRequestSummary: (sessionId) => electron.ipcRenderer.invoke("dev:request-summary", sessionId),`,
    'preload streamRecovery bridge'
  );
}

export function patchTransientRecoveryRenderer(source) {
  source = source.replace(/\r\n/g, '\n');

  if (!source.includes('import { createStreamRecoveryUI,')) {
    source = 'import { createStreamRecoveryUI, formatTransientRecoveryLabel, formatTransientRecoveryHint, isTransientExhaustedMessage } from "./dev-stream-recovery.mjs";\n' + source;
  }

  if (!source.includes('const { useStreamRecovery, TransientContinueAction } = createStreamRecoveryUI(')) {
    source = once(
      source,
      'const {useSendPreview,SendPreview}=createSendPreviewUI({React:reactExports,jsx:jsxRuntimeExports,language:()=>instance.language});',
      'const {useSendPreview,SendPreview}=createSendPreviewUI({React:reactExports,jsx:jsxRuntimeExports,language:()=>instance.language});\nconst { useStreamRecovery, TransientContinueAction } = createStreamRecoveryUI({ React: reactExports, jsx: jsxRuntimeExports, language: () => instance.language });',
      'stream recovery ui factory'
    );
  }

  // Subscribe in ConversationView
  if (!source.includes('const streamRecovery = useStreamRecovery(sessionId);')) {
    source = once(
      source,
      '  const sendPreview = useSendPreview(sessionId,messages2,reloadConversation);',
      '  const sendPreview = useSendPreview(sessionId,messages2,reloadConversation);\n  const streamRecovery = useStreamRecovery(sessionId);',
      'conversation view useStreamRecovery'
    );
  }

  // Integrate streamRecovery into bottom live spinner bar
  if (!source.includes('LiveStatusUI.LiveTurnStatusBlock')) {
    source = once(
      source,
      '    const liveFooterActive = Boolean((isStreaming || statusLive || sessionLive && status2 === "running") && status2 !== "error" && status2 !== "failed" && status2 !== "stopped" && status2 !== "completed" && status2 !== "interrupted" && !pendingAskQuestion && !pendingPlanApproval);',
      '    const recoveringActive = Boolean(streamRecovery?.active);\n    const liveFooterActive = Boolean((recoveringActive || isStreaming || statusLive || sessionLive && status2 === "running") && (recoveringActive || (status2 !== "error" && status2 !== "failed" && status2 !== "stopped" && status2 !== "completed" && status2 !== "interrupted")) && !pendingAskQuestion && !pendingPlanApproval);',
      'liveFooterActive with recovery'
    );
    source = once(
      source,
      '    const tipIndex = Math.floor(effectiveSeconds / 8);\n    if (liveStatus.waitingFirstReply) {',
      '    const tipIndex = Math.floor(effectiveSeconds / 8);\n    if (recoveringActive) {\n      const recLabel = formatTransientRecoveryLabel(streamRecovery, zh2);\n      const recHint = formatTransientRecoveryHint(streamRecovery, zh2);\n      return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "wb-live-tip wb-live-tip--recovering", "data-testid": "live-process-tip", "data-live-phase": "recovering", "data-recovery-attempt": String(streamRecovery.attempt || 0), children: [\n        /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "wb-live-status-main", children: [\n          wbRenderLiveSpinner(13.5),\n          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-action wb-shimmer-text", children: recLabel }),\n          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-elapsed", children: "· " + elapsedShort })\n        ] }),\n        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-tip-bar", "aria-hidden": true }),\n        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "wb-live-tip-hint", children: recHint })\n      ] }, "live-process-tip");\n    }\n    if (liveStatus.waitingFirstReply) {',
      'live footer recovering banner'
    );
  }

  // Render clean one-click "继续执行" button on circuit-breaker exhausted system notice
  source = once(
    source,
    '      return /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex justify-center my-2", children: /* @__PURE__ */ jsxRuntimeExports.jsx(\n        "span",\n        {\n          className: "text-text-muted bg-bg-tertiary px-3 py-1 rounded-full",\n          style: { fontSize: `${fontSize}px` },\n          children: visibleSystemContent\n        }\n      ) });',
    '      if (isTransientExhaustedMessage(message2)) {\n        return /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex justify-center my-2.5", "data-testid": "transient-recovery-exhausted-notice", children: /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {\n          className: "wb-recovery-exhausted-card",\n          style: { fontSize: `${Math.max(12.5, fontSize - 1)}px` },\n          children: [\n            /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "wb-recovery-exhausted-text", children: visibleSystemContent }),\n            /* @__PURE__ */ jsxRuntimeExports.jsx(TransientContinueAction, { sessionId: message2.sessionId, message: message2 })\n          ]\n        }) });\n      }\n      return /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex justify-center my-2", children: /* @__PURE__ */ jsxRuntimeExports.jsx(\n        "span",\n        {\n          className: "text-text-muted bg-bg-tertiary px-3 py-1 rounded-full",\n          style: { fontSize: `${fontSize}px` },\n          children: visibleSystemContent\n        }\n      ) });',
    'system bubble transient exhausted continue button'
  );

  return source;
}

export function patchTransientRecoveryFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  for (const [rel, patch] of [
    ['src/main/index.js', patchTransientRecoveryMain],
    ['src/preload/index.js', patchTransientRecoveryPreload],
    ['src/renderer/assets/index-0LVJEr5c.js', patchTransientRecoveryRenderer],
  ]) {
    const file = path.join(root, rel);
    fs.writeFileSync(file, patch(fs.readFileSync(file, 'utf8')));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  patchTransientRecoveryFiles();
}
