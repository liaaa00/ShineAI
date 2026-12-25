import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const guardMod = 'require("./extensions/codex-error-guard.cjs")';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Codex error guard anchor mismatch (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchCodexErrorGuardMain(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Do not prematurely finalize reconnect failure when Codex starts attempt 5/5 (s === o).
    //    Only finalize when willRetry === false or attempt > maxAttempts; also record reconnect count.
    [
      'if(s>=o)return this["finalizeReconnectFailureTurn"](e,t,r,l),void console["warn"]("[CodexAdapter]["+e+("] Reconnecting exhausted ")+s+\'/\'+o+\':\\x20\'+i["slice"](0x0,0xc8));',
      `/* shine-codex-reconnect-guard */if(${guardMod}.shouldFinalizeCodexReconnect(t,{attempt:s,maxAttempts:o,willRetry:a["willRetry"]}))return this["finalizeReconnectFailureTurn"](e,t,r,l),void console["warn"]("[CodexAdapter]["+e+("] Reconnecting exhausted ")+s+'/'+o+':\\x20'+i["slice"](0x0,0xc8));`,
      '/* shine-codex-reconnect-guard */',
      'CodexAdapter waits for final reconnect attempt instead of failing on 5/5 start',
    ],

    // 2. Mark finalizeReconnectFailureTurn error event as alreadyEmittedMessage so SessionManagerV2
    //    does not persist a second identical system bubble in the same millisecond.
    [
      'this["emitEvent"](a02,{\'type\':\'error\',\'sessionId\':a02,\'timestamp\':a04,\'data\':{\'text\':a06}}),a03["adapter"][\'status\']="waiting_input"',
      'this["emitEvent"](a02,{\'type\':\'error\',\'sessionId\':a02,\'timestamp\':a04,\'data\':{\'text\':a06,/* shine-codex-reconnect-emitted */\'alreadyEmittedMessage\':!0x0}}),a03["adapter"][\'status\']="waiting_input"',
      '/* shine-codex-reconnect-emitted */',
      'CodexAdapter.finalizeReconnectFailureTurn marks error event alreadyEmittedMessage',
    ],

    // 3. Deduplicate onCodexError across v2 error / codex/event/error and mark alreadyEmittedMessage.
    [
      'a03["adapter"][\'messages\']["push"](a09),this["emit"]("conversation-message",a02,a09),this["emitEvent"](a02,{\'type\':"error",\'sessionId\':a02,\'timestamp\':a04,\'data\':{\'text\':a09["content"]}}),this["finalizeTurn"](a02,a03,a04);',
      `/* shine-codex-error-dedup */if(!${guardMod}.shouldSuppressDuplicateCodexError(a03,a08)){a03["adapter"]['messages']["push"](a09),this["emit"]("conversation-message",a02,a09),this["emitEvent"](a02,{'type':"error",'sessionId':a02,'timestamp':a04,'data':{'text':a09["content"],'alreadyEmittedMessage':!0x0}});}this["finalizeTurn"](a02,a03,a04);`,
      '/* shine-codex-error-dedup */',
      'CodexAdapter.onCodexError deduplicates repeated error bubbles and marks alreadyEmittedMessage',
    ],

    // 4. Deduplicate turn/completed(failed) against an error just emitted by onCodexError,
    //    and clear per-turn reconnect counter on non-failed turn completion.
    [
      'const s=qN(a,t["lastUpstreamError"]),n={\'id\':Ur(),\'sessionId\':e,\'role\':"system",\'content\':"⚠️ Codex 请求失败: "+s["slice"](0x0,0x1f4),\'timestamp\':r};t["adapter"]["messages"]["push"](n),this[\'emit\']("conversation-message",e,n);}else require("./extensions/transient-stream-recovery.cjs").markProgress(e);this["finalizeTurn"](e,t,r);',
      `const s=qN(a,t["lastUpstreamError"]),n={'id':Ur(),'sessionId':e,'role':"system",'content':"⚠️ Codex 请求失败: "+s["slice"](0x0,0x1f4),'timestamp':r};/* shine-codex-turn-err-dedup */if(!${guardMod}.shouldSuppressDuplicateCodexError(t,s)){t["adapter"]["messages"]["push"](n),this['emit']("conversation-message",e,n);}}else ${guardMod}.resetCodexTurnErrorState(t),require("./extensions/transient-stream-recovery.cjs").markProgress(e);this["finalizeTurn"](e,t,r);`,
      '/* shine-codex-turn-err-dedup */',
      'CodexAdapter turn/completed deduplicates terminal failure notice and resets reconnect counter on success',
    ],

    // 5. Reset Codex error/reconnect state when a fresh user message starts.
    [
      'const a06=a04?.["syntheticMeta"];if(a06||(require("./extensions/transient-stream-recovery.cjs").resetSession(a02),a05["autoRecoveryStreak"]=0x0,a05["autoRecoveryScheduledForLastAbortAt"]=void 0x0),',
      `const a06=a04?.["syntheticMeta"];if(a06||(/* shine-codex-user-reset-err */${guardMod}.resetCodexTurnErrorState(a05),require("./extensions/transient-stream-recovery.cjs").resetSession(a02),a05["autoRecoveryStreak"]=0x0,a05["autoRecoveryScheduledForLastAbortAt"]=void 0x0),`,
      '/* shine-codex-user-reset-err */',
      'CodexAdapter resets per-turn reconnect and error dedup state on new user message',
    ],

    // 6. SessionManagerV2 skips emitting a duplicate conversation-message for error events
    //    whose adapter already pushed and emitted the system message directly.
    [
      'if(\'error\'===a03["type"]&&a03["data"]["text"]&&this["emitConversationMessageGuarded"](a02,{\'id\':Ur(),\'sessionId\':a02,\'role\':"system",\'content\':a03["data"]["text"]||"Error",\'timestamp\':a03["timestamp"]}),',
      'if(\'error\'===a03["type"]&&a03["data"]["text"]&&/* shine-codex-sm-err-dedup */!a03["data"]["alreadyEmittedMessage"]&&this["emitConversationMessageGuarded"](a02,{\'id\':Ur(),\'sessionId\':a02,\'role\':"system",\'content\':a03["data"]["text"]||"Error",\'timestamp\':a03["timestamp"]}),',
      '/* shine-codex-sm-err-dedup */',
      'SessionManagerV2 respects alreadyEmittedMessage on error events to prevent duplicate bubbles',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchCodexErrorGuardRenderer(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. clearThinkingDrafts also purges queued thinking deltas in _pendingConversationDeltas
    //    so a queued tail reasoning delta cannot flush back into the list after turn settlement.
    [
      'function clearThinkingDrafts(sessionId, set2) {\n  set2((state2) => {',
      'function clearThinkingDrafts(sessionId, set2) {\n  /* shine-clear-pending-thinking-deltas */const pendingThinking = _pendingConversationDeltas.get(sessionId);\n  if (pendingThinking?.length) {\n    const kept = pendingThinking.filter((m2) => !(m2.isThinking || String(m2.id || "").startsWith("thinking-")));\n    if (kept.length) _pendingConversationDeltas.set(sessionId, kept);\n    else _pendingConversationDeltas.delete(sessionId);\n  }\n  set2((state2) => {',
      '/* shine-clear-pending-thinking-deltas */',
      'clearThinkingDrafts purges queued thinking deltas',
    ],

    // 2. Drop late orphan thinking deltas arriving after a session has already settled
    //    (e.g. Codex trailing reasoning summary emitted 30ms after codex/event/error).
    [
      '      if (msg.isDelta) {\n        if (isShineManuallyStopped(sessionId)) return;\n        queueConversationDelta(sessionId, msg);',
      '      if (msg.isDelta) {\n        if (isShineManuallyStopped(sessionId)) return;\n        /* shine-drop-late-thinking-delta */if (msg.isThinking) {\n          const curSt = get2().sessions.find((s2) => s2.id === sessionId)?.status;\n          if (curSt && curSt !== "running" && curSt !== "starting" && (_pendingStreamingClearTimers.has(sessionId) || !get2().streamingSessions.has(sessionId))) return;\n        }\n        queueConversationDelta(sessionId, msg);',
      '/* shine-drop-late-thinking-delta */',
      'addConversationMessage drops late thinking deltas on settled sessions',
    ],

    // 3. When the 1500ms non-running streaming debounce timer fires, also sweep any stray
    //    thinking draft if the session is still settled.
    [
      '            const timer2 = setTimeout(() => {\n              _pendingStreamingClearTimers.delete(sessionId);\n              clearStreamingSession(sessionId, set2);',
      '            const timer2 = setTimeout(() => {\n              _pendingStreamingClearTimers.delete(sessionId);\n              /* shine-debounce-clear-thinking */const curSt = get2().sessions.find((s2) => s2.id === sessionId)?.status;\n              if (!curSt || (curSt !== "running" && curSt !== "starting")) {\n                clearThinkingDrafts(sessionId, set2);\n              }\n              clearStreamingSession(sessionId, set2);',
      '/* shine-debounce-clear-thinking */',
      'streaming clear debounce timer sweeps stray thinking drafts',
    ],

    // 4. Never allow a stale trailing draft to keep isStreaming=true forever once the
    //    session is settled and streamingSessions no longer includes it.
    [
      'function resolveConversationIsStreaming(input2) {\n  const { sessionId, messages: messages2, status: status2, agents, streamingSessions } = input2;\n  if (isShineManuallyStopped(sessionId)) return false;\n  if (hasTrailingStreamingDraft(messages2)) return true;',
      'function resolveConversationIsStreaming(input2) {\n  const { sessionId, messages: messages2, status: status2, agents, streamingSessions } = input2;\n  if (isShineManuallyStopped(sessionId)) return false;\n  /* shine-settled-no-stale-stream */if (status2 && status2 !== "running" && status2 !== "starting" && !streamingSessions.has(sessionId)) return false;\n  if (hasTrailingStreamingDraft(messages2)) return true;',
      '/* shine-settled-no-stale-stream */',
      'resolveConversationIsStreaming returns false for settled non-streaming sessions',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchCodexErrorGuardFiles(baseRoot = root) {
  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const mainRes = patchCodexErrorGuardMain(fs.readFileSync(mainFile, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainFile, mainRes.source, 'utf8');

  const rendFile = path.join(baseRoot, 'src/renderer/assets/index-0LVJEr5c.js');
  const rendRes = patchCodexErrorGuardRenderer(fs.readFileSync(rendFile, 'utf8'));
  if (rendRes.changed) fs.writeFileSync(rendFile, rendRes.source, 'utf8');

  return { mainChanged: mainRes.changed, rendererChanged: rendRes.changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchCodexErrorGuardFiles(), null, 2));
}
