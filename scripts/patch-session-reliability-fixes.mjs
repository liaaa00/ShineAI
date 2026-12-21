import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function once(source, before, after, label) {
  const first = source.indexOf(before);
  if (first === -1 || first !== source.lastIndexOf(before)) {
    throw new Error(`Session reliability anchor changed (${label}): ${before.slice(0, 110)}`);
  }
  return source.replace(before, () => after);
}

export function patchSessionModeSyncMain(source) {
  const marker = '/* shine-session-mode-sync-v1 */';
  if (source.includes(marker)) return source;
  const anchor = 'this["stripSessionModePromptBlocks"](a0b,"supervisor"===a03?["awareness_prompt","mission_mode_prompt","supervisor_mode_prompt"]:["supervisor_mode_prompt","mission_mode_prompt"]),this["database"]?.["updateSession"]?.(a02,{\'config\':a0b})';
  const replacement = 'this["stripSessionModePromptBlocks"](a0b,"supervisor"===a03?["awareness_prompt","mission_mode_prompt","supervisor_mode_prompt"]:["supervisor_mode_prompt","mission_mode_prompt"]),'
    + marker + 'require("./extensions/session-mode-sync.cjs").syncSessionModeChange({sessionManager:this,sessionId:a02,session:a04,prevConfig:a06,nextConfig:a0b,mode:a03,adapterType:a08}),'
    + 'this["database"]?.["updateSession"]?.(a02,{\'config\':a0b})';
  return once(source, anchor, replacement, 'updateSessionMode live sync');
}

export function patchAgentStallGuardMain(source) {
  const progressMarker = '/* shine-agent-stall-progress-v1 */';
  if (!source.includes(progressMarker)) {
    const anchor = 'this["sessionManager"][\'on\']("activity",this["onSessionActivity"]);';
    source = once(
      source,
      anchor,
      anchor + progressMarker + 'require("./extensions/agent-stall-guard.cjs").installChildProgressListeners(this);',
      'AgentManagerV2 child progress listeners',
    );
  }
  const guardMarker = '/* shine-agent-stall-guard-v1 */';
  if (!source.includes(guardMarker)) {
    const anchor = 'const a07=this["parseTimestampMs"](this["oneShotDetector"]["getActivityAt"](a02)||a03[\'info\']["createdAt"]);if(!a07)return;const a08=Date["now"]()-a07;if(a08<_Ke)return;';
    const replacement = guardMarker
      + 'const __stallEval=require("./extensions/agent-stall-guard.cjs").evaluateAgentStall(this,a02,a03,a05);if(__stallEval.suppress)return;const a07=__stallEval.latestActivityMs;if(!a07)return;const a08=__stallEval.elapsedMs;';
    source = once(source, anchor, replacement, 'AgentManagerV2 checkAgentStalled');
  }
  return source;
}

export function patchOpenAiStreamRecoveryMain(source) {
  // 1. Expand FV() transport abort classifier
  const fvMarker = '/* shine-transport-abort-v1 */';
  if (!source.includes(fvMarker)) {
    const anchor = 'function FV(a02){const bw8=a7z;if($V(a02))return!0x0;if(!a02||"object"!=typeof a02)return!0x1;const a03=a02,a04=String(a03["message"]??\'\');return!("ECONNRESET"!==String(a03[\'code\']??\'\')&&!/econnreset/i["test"](a04)&&!/socket hang up/i["test"](a04));}';
    const replacement = 'function FV(a02){' + fvMarker + 'if($V(a02))return!0x0;return require("./extensions/openai-stream-recovery.cjs").isTransportAbortError(a02);}';
    source = once(source, anchor, replacement, 'FV transport abort classifier');
  }

  // 2. Lower default streamIdleTimeout to 180s (preserving explicit overrides)
  const idleDefaultMarker = '/* shine-stream-idle-default-v1 */';
  if (!source.includes(idleDefaultMarker)) {
    const anchor = "this[\"config\"]={'maxTokens':0x1000,'temperature':0x0,'timeout':0x1d4c0,'streamIdleTimeout':0x493e0,'maxRetries':0x3,...a02}";
    const replacement = "this[\"config\"]={'maxTokens':0x1000,'temperature':0x0,'timeout':0x1d4c0,'streamIdleTimeout':" + idleDefaultMarker + 'require("./extensions/openai-stream-recovery.cjs").DEFAULT_STREAM_IDLE_TIMEOUT_MS,\'maxRetries\':0x3,...a02}';
    source = once(source, anchor, replacement, 'ApiClient default streamIdleTimeout');
  }

  // 3. Guard IncomingMessage 'aborted' & premature 'close' in fetchViaNode
  const streamGuardMarker = '/* shine-incoming-stream-guard-v1 */';
  if (!source.includes(streamGuardMarker)) {
    const anchor = 'const a0q=a0p;let a0r=null;const a0s=()=>{a0r&&(clearTimeout(a0r),a0r=null);},a0t=new ReadableStream({\'start\':a0x=>{const bxS=bxQ,a0y=()=>{a05<=0x0||(a0s(),a0r=setTimeout(()=>{const bxR=a01;a0r=null,hr["warn"]("[ApiClient] Stream stalled: no data for "+a05+("ms, dropping connection for retry")),a0q["destroy"](),a0x["error"](this[\'apiError\']("Stream stalled: no data received for "+a05+\'ms\',0x1f8,!0x0));},a05));};a0y(),a0q[\'on\'](\'data\',a0z=>{a0y(),a0x[\'enqueue\'](new Uint8Array(a0z));}),a0q[\'on\']("end",()=>{const bxT=bxS;a0s(),a0x["close"]();}),a0q[\'on\']("error",a0z=>{const bxU=bxS;a0s(),!FV(a0z)||a09&&a09["aborted"]?a0x[\'error\'](a0z):a0x["error"](Object["assign"](new Error(\'API\\x20连接中断\'),{\'name\':"AbortError"}));});},\'cancel\':()=>{const bxV=bxQ;a0s(),a0q["destroy"]();}})';
    const replacement = streamGuardMarker
      + 'const a0q=a0p,a0t=require("./extensions/openai-stream-recovery.cjs").createGuardedIncomingReadableStream({res:a0q,signal:a09,streamIdleMs:a05,onWarn:msg=>hr["warn"](msg),createStallError:ms=>this["apiError"]("Stream stalled: no data received for "+ms+"ms",0x1f8,!0x0)})';
    source = once(source, anchor, replacement, 'fetchViaNode guarded ReadableStream');
  }

  // 4. Do not record broken Responses continuation state on aborted SSE stream
  const respAbortMarker = '/* shine-responses-abort-reset-v1 */';
  if (!source.includes(respAbortMarker)) {
    const anchor = 'const a0j=await this["consumeResponsesSSEStream"](a0f[\'body\'],a0g,a06);return this["updateResponsesContinuationState"](a02["length"]),a0j;';
    const replacement = 'const a0j=await this["consumeResponsesSSEStream"](a0f[\'body\'],a0g,a06);' + respAbortMarker
      + 'if("abort"===a0j?.["finishReason"])return this["resetResponsesContinuationForCompact"]?.("responses_stream_abort"),a0j;'
      + 'return this["updateResponsesContinuationState"](a02["length"]),a0j;';
    source = once(source, anchor, replacement, 'doResponsesRequest abort reset');
  }

  // 5. AgentLoop: track visible text separately from thinking, support transient continuation message,
  //    never push empty/thinking-only assistant messages on abort, and never emit contradictory recoverable:true
  const loopMarker = '/* shine-agentloop-stream-recovery-v1 */';
  if (!source.includes(loopMarker)) {
    const a0pAnchor = 'const a0p=[a0o,...this["contextManager"]["getCompressedMessages"]({\'freezePrefix\':this["turnPrefixFrozen"]})]';
    const a0pReplacement = 'const a0p=' + loopMarker + 'require("./extensions/openai-stream-recovery.cjs").appendContinuationIfNeeded(this,[a0o,...this["contextManager"]["getCompressedMessages"]({\'freezePrefix\':this["turnPrefixFrozen"]})])';
    source = once(source, a0pAnchor, a0pReplacement, 'AgentLoop outgoing continuation message');

    const outerVisAnchor = 'let a0d=!0x1;this["lastAttemptHadVisibleOutput"]=!0x1;try{';
    const outerVisReplacement = 'let a0d=!0x1,__shineVisLen=0x0;this["lastAttemptHadVisibleOutput"]=!0x1;try{';
    source = once(source, outerVisAnchor, outerVisReplacement, 'AgentLoop outer visible text var');

    const deltaAnchor = 'a0d=!0x1,this["lastAttemptHadVisibleOutput"]=!0x1;const a0s=()=>{const gcl=gcj;a0d=!0x0,this["lastAttemptHadVisibleOutput"]=!0x0;},a0t=a0y=>{const gcm=gcj;this[\'aborted\']||("string"==typeof a0y&&a0y["length"]>0x0&&a0s(),this["emit"]("text_delta",a0y));}';
    const deltaReplacement = '__shineVisLen=0x0,a0d=!0x1,this["lastAttemptHadVisibleOutput"]=!0x1;const a0s=()=>{const gcl=gcj;a0d=!0x0,this["lastAttemptHadVisibleOutput"]=!0x0;},a0t=a0y=>{const gcm=gcj;this[\'aborted\']||("string"==typeof a0y&&a0y["length"]>0x0&&(a0s(),a0y["trim"]()["length"]>0x0&&(__shineVisLen+=a0y["trim"]()["length"])),this["emit"]("text_delta",a0y));}';
    source = once(source, deltaAnchor, deltaReplacement, 'AgentLoop visible text tracking');

    const catchAnchor = 'if(FV(a0y)){if(!a0d&&await a0a("API call interrupted by connection abort"))continue;return this[\'aborted\']?(hr[\'info\']("[AgentLoop] API call aborted"+(this["userInitiatedAbort"]?" by user":\'\')+(" during transport retry")),void this[\'setState\']("aborted")):(hr["warn"](a0d?"[AgentLoop] API call interrupted after partial visible output; skip internal retry":"[AgentLoop] API call interrupted by connection abort; retries exhausted"),this["setState"]("error"),void this["emit"](\'error\',{\'message\':a0d?"API 连接中断，已保留部分响应内容，无法自动重发。请重试。":"API 连接中断，请检查网络或 API 服务状态后重试。",' + "'recoverable':!0x0}));}";
    const catchReplacement = 'if(FV(a0y)){this["apiClient"]?.["resetResponsesContinuationForCompact"]?.("stream_abort_catch");const __hadVis=__shineVisLen>0x0;if(!__hadVis&&await a0a("API call interrupted by connection abort"))continue;if(this[\'aborted\'])return hr[\'info\']("[AgentLoop] API call aborted"+(this["userInitiatedAbort"]?" by user":\'\')+(" during transport retry")),void this[\'setState\']("aborted");hr["warn"](__hadVis?"[AgentLoop] API call interrupted after partial visible text":"[AgentLoop] API call interrupted by connection abort; retries exhausted");this["setState"]("error");return void this["emit"](\'error\',{\'message\':__hadVis?"API 连接中断，已保留已输出的部分内容，请稍后发送“继续”接着完成。":"API 连接中断，已自动重试仍未恢复，请检查网络或 API 服务状态后重试。",' + "'recoverable':!0x1});}";
    source = once(source, catchAnchor, catchReplacement, 'AgentLoop catch FV recovery');

    const abortAnchor = 'if("abort"===a0c["finishReason"]){const a0B=a0d||!!(a0c["content"]&&a0c["content"]["length"]>0x0)||!!(a0c["reasoning"]&&a0c["reasoning"]["length"]>0x0);if(!a0B&&await a0a("Stream finished with abort (no partial data)"))continue;return this[\'aborted\']?void this["setState"]("aborted"):(hr["warn"](a0B?"[AgentLoop] Stream aborted with partial data; skip internal retry":"[AgentLoop] Stream aborted; retries exhausted, ending turn"),(a0c["content"]||a0c["reasoning"])&&this["contextManager"]["addMessage"]({\'role\':"assistant",\'content\':a0c["content"]||\'\',\'reasoning_content\':a0c["reasoning"]}),this["setState"](\'error\'),void this[\'emit\'](\'error\',{\'message\':a0B?"API 连接中断，已保留部分响应内容，无法自动重发。请重试。":"API 连接中断，已保留部分响应内容。请重试。",' + "'recoverable':!0x0}));}";
    const abortReplacement = 'if("abort"===a0c["finishReason"]){const __sr=require("./extensions/openai-stream-recovery.cjs");this["apiClient"]?.["resetResponsesContinuationForCompact"]?.("stream_abort_finish");const __hasVis=__sr.hasVisibleAssistantText(a0c["content"]);if(!__hasVis){if(await a0a("Stream finished with abort (no visible text)"))continue;if(this[\'aborted\'])return void this["setState"]("aborted");hr["warn"]("[AgentLoop] Stream aborted without visible text; retries exhausted");this["setState"](\'error\');return void this[\'emit\'](\'error\',{\'message\':"API 连接中断，已自动重试仍未恢复，请检查网络或 API 服务状态后重试。",' + "'recoverable':!0x1});}this[\"contextManager\"][\"addMessage\"]({'role':\"assistant\",'content':a0c[\"content\"],'reasoning_content':a0c[\"reasoning\"]});a09+=a0c[\"content\"]||'';this._shineNeedsContinuationUserMsg=!0x0;if(await a0a(\"Stream aborted after partial visible text; auto-continuing\"))continue;this._shineNeedsContinuationUserMsg=!0x1;if(this['aborted'])return void this[\"setState\"](\"aborted\");hr[\"warn\"](\"[AgentLoop] Stream aborted with partial text; auto-continue retries exhausted\");this[\"setState\"]('error');return void this['emit']('error',{'message':\"API 连接中断，已保留已输出的部分内容，自动续接未成功，请点击重试或发送“继续”。\",'recoverable':!0x1});}";
    source = once(source, abortAnchor, abortReplacement, 'AgentLoop finishReason=abort recovery');
  }

  // 5b. Upgrade v1 -> v2: ensure partial text accumulated before auto-continue is preserved in turn_complete content (`a09`)
  const partialAccAnchor = 'this["contextManager"]["addMessage"]({\'role\':"assistant",\'content\':a0c["content"],\'reasoning_content\':a0c["reasoning"]});this._shineNeedsContinuationUserMsg=!0x0;';
  if (source.includes(partialAccAnchor)) {
    source = once(
      source,
      partialAccAnchor,
      'this["contextManager"]["addMessage"]({\'role\':"assistant",\'content\':a0c["content"],\'reasoning_content\':a0c["reasoning"]});a09+=a0c["content"]||\'\';this._shineNeedsContinuationUserMsg=!0x0;',
      'AgentLoop accumulate partial text into a09',
    );
  }

  // 6. OpenAiApiAdapter outer auto-retry: clean retry notice & sanitize context before retryLastTurn
  const outerMarker = '/* shine-openai-outer-retry-v1 */';
  if (!source.includes(outerMarker)) {
    const noticeAnchor = 'const a0m=this["createConversationMessage"](a02,"system","⚠️ API 请求失败 ("+a0b+(")，正在自动重试 (")+a03["autoRetryCount"]+\'/\'+a0g+")……");';
    const noticeReplacement = 'const a0m=this["createConversationMessage"](a02,"system",' + outerMarker + 'require("./extensions/openai-stream-recovery.cjs").formatAutoRetryNotice(a0b,a03["autoRetryCount"],a0g));';
    source = once(source, noticeAnchor, noticeReplacement, 'OpenAiApiAdapter clean retry notice');

    const retryAnchor = 'a0n["agentLoop"]["resetToIdle"](),a0n["status"]=\'running\',this["emit"]("status-change",a02,\'running\'),a0n["agentLoop"]["retryLastTurn"]()';
    const retryReplacement = 'require("./extensions/openai-stream-recovery.cjs").prepareSessionForRetry(a0n),a0n["agentLoop"]["resetToIdle"](),a0n["status"]=\'running\',this["emit"]("status-change",a02,\'running\'),a0n["agentLoop"]["retryLastTurn"]()';
    source = once(source, retryAnchor, retryReplacement, 'OpenAiApiAdapter prepareSessionForRetry');
  }

  return source;
}

export function patchSessionReliabilityMain(source) {
  source = patchSessionModeSyncMain(source);
  source = patchAgentStallGuardMain(source);
  source = patchOpenAiStreamRecoveryMain(source);
  return source;
}

export function patchSessionReliabilityFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainFile = path.join(root, 'src/main/index.js');
  const before = fs.readFileSync(mainFile, 'utf8');
  const after = patchSessionReliabilityMain(before);
  if (after !== before) {
    fs.writeFileSync(mainFile, after, 'utf8');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  patchSessionReliabilityFiles();
  console.log('Applied session reliability fixes (mode sync, stall guard, OpenAI stream recovery)');
}
