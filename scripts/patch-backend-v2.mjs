import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Backend v2 anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchBackendV2Main(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Extract Responses API `input_tokens_details.cached_tokens` (and generic `cached_tokens`) in xY()
    [
      '!a03["cacheReadTokens"]&&a02["prompt_cache_hit_tokens"]&&(a03["cacheReadTokens"]=a02["prompt_cache_hit_tokens"]),a03;}',
      '!a03["cacheReadTokens"]&&a02["prompt_cache_hit_tokens"]&&(a03["cacheReadTokens"]=a02["prompt_cache_hit_tokens"]),/* shine-be-v2-xy-responses-cache */!a03["cacheReadTokens"]&&a02["input_tokens_details"]?.["cached_tokens"]&&(a03["cacheReadTokens"]=a02["input_tokens_details"]["cached_tokens"]),!a03["cacheReadTokens"]&&a02["cached_tokens"]&&(a03["cacheReadTokens"]=a02["cached_tokens"]),a03;}',
      '/* shine-be-v2-xy-responses-cache */',
      'xY() extracts Responses API input_tokens_details.cached_tokens',
    ],
    // 2. Teach Claude SDK iJe() to preserve OpenAI-compatible cached token counts when proxied
    [
      'a07=aJe(a02["input_tokens"]),a08=aJe(a02["cache_creation_input_tokens"]),a09=aJe(a02["cache_read_input_tokens"]),a0a=aJe(a02["prompt_tokens"]);return{\'inputTokens\':a03?a07:a0a,\'outputTokens\':sJe(a02,"output_tokens")?aJe(a02["output_tokens"]):aJe(a02["completion_tokens"]),\'cacheCreationTokens\':a03?a08:0x0,\'cacheReadTokens\':a03?a09:0x0,\'contextTokens\':a03?a07+a08+a09:a04?a0a:0x0,',
      'a07=aJe(a02["input_tokens"]),a08=aJe(a02["cache_creation_input_tokens"]),a09=aJe(a02["cache_read_input_tokens"]),a0a=aJe(a02["prompt_tokens"]);/* shine-be-v2-ije-oai-cache */const __oaiCacheRead=a03?0x0:aJe(a02["prompt_tokens_details"]?.["cached_tokens"]??a02["prompt_cache_hit_tokens"]??a02["input_tokens_details"]?.["cached_tokens"]??a02["cached_tokens"]),__oaiUncached=a0a>=__oaiCacheRead?a0a-__oaiCacheRead:a0a;return{\'inputTokens\':a03?a07:__oaiUncached,\'outputTokens\':sJe(a02,"output_tokens")?aJe(a02["output_tokens"]):aJe(a02["completion_tokens"]),\'cacheCreationTokens\':a03?a08:0x0,\'cacheReadTokens\':a03?a09:__oaiCacheRead,\'contextTokens\':a03?a07+a08+a09:a04?a0a:0x0,',
      '/* shine-be-v2-ije-oai-cache */',
      'iJe() extracts cached tokens for OpenAI-compatible relays under Claude SDK',
    ],
    // 3. Emit real-time per-assistant-step cache telemetry in Claude SDK mid-turn
    [
      'if(!a0Y["parent_tool_use_id"]&&a0Y[\'message\']?.["usage"]){const a14=iJe(a0Y["message"]["usage"])["contextTokens"];a14>0x0&&(a0X["lastApiCallContextTokens"]=a14);}',
      'if(!a0Y["parent_tool_use_id"]&&a0Y[\'message\']?.["usage"]){/* shine-be-v2-claude-live-cache */const __clU=iJe(a0Y["message"]["usage"]),a14=__clU["contextTokens"];a14>0x0&&(a0X["lastApiCallContextTokens"]=a14,a0X["_shineUsageRoundCount"]=(a0X["_shineUsageRoundCount"]||0x0)+0x1,a02["emit"]("context-update",a0W,{\'currentTokens\':a14,\'inputTokens\':a14,\'maxTokens\':a02["getMaxContextTokens"]?.(a0W)??null,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':__clU["usageMode"],\'tokenUsage\':{...oJe(__clU),\'lastRoundInputTokens\':__clU["inputTokens"],\'lastRoundCacheReadTokens\':__clU["cacheReadTokens"],\'lastRoundCacheCreationTokens\':__clU["cacheCreationTokens"],\'roundCount\':a0X["_shineUsageRoundCount"]}}}));}',
      '/* shine-be-v2-claude-live-cache */',
      'Claude SDK emits live per-step cache telemetry via context-update',
    ],
    // 4. Emit real-time per-round usage from OpenAI AgentLoop.recordRoundUsage()
    [
      '["resetTurnUsage"](){const gc5=a7z;this["turnUsageTotal"]=null,this["lastRoundUsage"]=null;}["recordRoundUsage"](a02){const gc6=a7z,a03=y2e(a02["usage"])?{...a02["usage"]}:this["estimateRoundUsage"](a02);if(!a03)return;this["lastRoundUsage"]=a03;const a04=this["turnUsageTotal"];this["turnUsageTotal"]=a04?{\'promptTokens\':a04["promptTokens"]+a03["promptTokens"],\'completionTokens\':a04["completionTokens"]+a03["completionTokens"],\'totalTokens\':a04["totalTokens"]+a03["totalTokens"],\'cacheCreationTokens\':v2e(a04["cacheCreationTokens"],a03["cacheCreationTokens"]),\'cacheReadTokens\':v2e(a04["cacheReadTokens"],a03["cacheReadTokens"]),...a04["estimated"]||a03["estimated"]?{\'estimated\':!0x0}:{}}:a03;}',
      '["resetTurnUsage"](){const gc5=a7z;this["turnUsageTotal"]=null,this["lastRoundUsage"]=null,this["_shineUsageRoundCount"]=0x0;}["recordRoundUsage"](a02){const gc6=a7z,a03=y2e(a02["usage"])?{...a02["usage"]}:this["estimateRoundUsage"](a02);if(!a03)return;this["lastRoundUsage"]=a03;const a04=this["turnUsageTotal"];this["turnUsageTotal"]=a04?{\'promptTokens\':a04["promptTokens"]+a03["promptTokens"],\'completionTokens\':a04["completionTokens"]+a03["completionTokens"],\'totalTokens\':a04["totalTokens"]+a03["totalTokens"],\'cacheCreationTokens\':v2e(a04["cacheCreationTokens"],a03["cacheCreationTokens"]),\'cacheReadTokens\':v2e(a04["cacheReadTokens"],a03["cacheReadTokens"]),...a04["estimated"]||a03["estimated"]?{\'estimated\':!0x0}:{}}:a03;/* shine-be-v2-loop-round-usage */this["_shineUsageRoundCount"]=(this["_shineUsageRoundCount"]||0x0)+0x1;this["emit"]("round_usage",{\'round\':a03,\'turnTotal\':this["turnUsageTotal"],\'roundCount\':this["_shineUsageRoundCount"]});}',
      '/* shine-be-v2-loop-round-usage */',
      'AgentLoop emits round_usage after every API round',
    ],
    // 5. OpenAiApiAdapter listens to round_usage and includes tokenUsage metadata in context-update
    [
      'const a0d=a0a["contextUsage"]??a0a[\'usage\'];null!=a0d?.["promptTokens"]&&(a0d["promptTokens"]>0x0&&(a03["lastContextInputTokens"]=a0d["promptTokens"]),this["emit"]("context-update",a02,{\'currentTokens\':a0d["promptTokens"],\'maxTokens\':a03["config"]["maxContextTokens"]||0x1f400,\'supportsManualCompact\':!0x0}));}),a04[\'on\']("error",a0a=>{',
      'const a0d=a0a["contextUsage"]??a0a[\'usage\'];null!=a0d?.["promptTokens"]&&(a0d["promptTokens"]>0x0&&(a03["lastContextInputTokens"]=a0d["promptTokens"]),this["emit"]("context-update",a02,{\'currentTokens\':a0d["promptTokens"],\'maxTokens\':a03["config"]["maxContextTokens"]||0x1f400,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':"live_context",\'tokenUsage\':{\'lastRoundInputTokens\':y4e(a0d),\'lastRoundCacheReadTokens\':a0d["cacheReadTokens"]??0x0,\'lastRoundCacheCreationTokens\':a0d["cacheCreationTokens"]??0x0,\'turnInputTokens\':y4e(a0a["usage"]),\'turnCacheReadTokens\':a0a["usage"]?.["cacheReadTokens"]??0x0,\'turnCacheCreationTokens\':a0a["usage"]?.["cacheCreationTokens"]??0x0,\'estimated\':Boolean(a0d["estimated"])}}}));}),/* shine-be-v2-openai-live-cache */a04[\'on\']("round_usage",__ru=>{const __r=__ru?.["round"],__t=__ru?.["turnTotal"];null!=__r?.["promptTokens"]&&(__r["promptTokens"]>0x0&&(a03["lastContextInputTokens"]=__r["promptTokens"]),this["emit"]("context-update",a02,{\'currentTokens\':__r["promptTokens"],\'maxTokens\':a03["config"]["maxContextTokens"]||0x1f400,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':"live_context",\'tokenUsage\':{\'lastRoundInputTokens\':y4e(__r),\'lastRoundCacheReadTokens\':__r["cacheReadTokens"]??0x0,\'lastRoundCacheCreationTokens\':__r["cacheCreationTokens"]??0x0,\'turnInputTokens\':y4e(__t),\'turnCacheReadTokens\':__t?.["cacheReadTokens"]??0x0,\'turnCacheCreationTokens\':__t?.["cacheCreationTokens"]??0x0,\'roundCount\':__ru?.["roundCount"]||0x0,\'estimated\':Boolean(__r["estimated"])}}}));}),a04[\'on\']("error",a0a=>{',
      '/* shine-be-v2-openai-live-cache */',
      'OpenAiApiAdapter forwards per-round cache telemetry via context-update',
    ],
    // 6a. Preserve KV-cache: route transient guidance (a08 & shineRecovery.paused) into trailing user message instead of mutating system prompt a0o.content
    [
      'a08&&(a0o["content"]=a0o["content"]+\'\\x0a\\x0a\'+a08,a08=void 0x0);',
      '/* shine-be-v2-kv-transient-a08 */a08&&(this._shineTransientUserPrompt=a08,a08=void 0x0);if(shineRecovery.paused.size)this._shineTransientPausedNotice="本轮已暂停以下反复失败的工具，请换用其他方法或直接回答："+Array.from(shineRecovery.paused,k=>k.split("\\x00").join("/")).join(", ");',
      '/* shine-be-v2-kv-transient-a08 */',
      'Route a08 and paused tools to transient trailing user message instead of mutating system prompt',
    ],
    // 6b. Remove post-a0p system prompt mutation for shineRecovery.paused
    [
      'if(shineRecovery.paused.size)a0o.content+="\\n本轮已暂停以下反复失败的工具，请换用其他方法或直接回答："+Array.from(shineRecovery.paused,k=>k.split("\\x00").join("/")).join(", ");const a0r=this["frozenTurnTools"]',
      '/* shine-be-v2-kv-no-sys-mutate */const a0r=this["frozenTurnTools"]',
      '/* shine-be-v2-kv-no-sys-mutate */',
      'Stop mutating a0o.content for shineRecovery.paused',
    ],
    // 7. Coalesce consecutive plain assistant messages inside LV()
    [
      'return{\'messages\':a03,\'droppedToolMessages\':a04,\'droppedAssistantToolCallMessages\':a05};}',
      '/* shine-be-v2-lv-coalesce */return{\'messages\':require("./extensions/openai-stream-recovery.cjs").coalesceAdjacentAssistantMessages(a03),\'droppedToolMessages\':a04,\'droppedAssistantToolCallMessages\':a05};}',
      '/* shine-be-v2-lv-coalesce */',
      'LV() coalesces consecutive non-tool assistant messages',
    ],
    // 8. Handle response.failed, response.incomplete, and error SSE frames in consumeResponsesSSEStream()
    [
      'if("response.completed"===a0m||"response.completed"===a0n["type"]){const a0t=a0n["response"]??a0n;a0f=a0t,"string"==typeof a0t[\'id\']&&a0t[\'id\']&&(this["_capturedResponseId"]=a0t[\'id\']);const a0u=this["buildResponsesResult"](a0t,a0a,a0c,a0d,null,a0b);return a0u["content"]&&!a0a&&this["emit"]("text_delta",a0u["content"]),a0u["reasoning"]&&!a0b&&this[\'emit\'](\'thinking\',a0u["reasoning"]),this[\'emit\'](\'done\',a0u),void a05(a0u);}',
      '/* shine-be-v2-responses-sse-errors */if("response.failed"===a0m||"response.failed"===a0n["type"]||"error"===a0m||"error"===a0n["type"]){const __errObj=a0n["response"]?.["error"]??a0n["error"]??a0n,__errMsg=__errObj?.["message"]||"Responses API stream failed",__retryable=jV(__errMsg)&&!pY(__errMsg);return void a06(this["apiError"](__errMsg,__retryable?0x1f7:void 0x0,__retryable));}if("response.incomplete"===a0m||"response.incomplete"===a0n["type"]){const a0t=a0n["response"]??a0n;a0f=a0t,"string"==typeof a0t[\'id\']&&a0t[\'id\']&&(this["_capturedResponseId"]=a0t[\'id\']);const a0u=this["buildResponsesResult"](a0t,a0a,a0c,a0d,null,a0b);return a0u["content"]&&!a0a&&this["emit"]("text_delta",a0u["content"]),a0u["reasoning"]&&!a0b&&this[\'emit\'](\'thinking\',a0u["reasoning"]),this[\'emit\'](\'done\',a0u),void a05(a0u);}if("response.completed"===a0m||"response.completed"===a0n["type"]){const a0t=a0n["response"]??a0n;a0f=a0t,"string"==typeof a0t[\'id\']&&a0t[\'id\']&&(this["_capturedResponseId"]=a0t[\'id\']);const a0u=this["buildResponsesResult"](a0t,a0a,a0c,a0d,null,a0b);return a0u["content"]&&!a0a&&this["emit"]("text_delta",a0u["content"]),a0u["reasoning"]&&!a0b&&this[\'emit\'](\'thinking\',a0u["reasoning"]),this[\'emit\'](\'done\',a0u),void a05(a0u);}',
      '/* shine-be-v2-responses-sse-errors */',
      'consumeResponsesSSEStream handles response.failed, response.incomplete, and error events',
    ],
    // 9. Guide models to use one broad glob ("**/*" or brace pattern) instead of 30 single-extension glob calls
    [
      "{'name':'glob','description':\"Find files or directories with a glob pattern. Pattern may be absolute, or relative when path is provided. When path is omitted, the search spans all accessible roots. When path is provided, it must stay inside an accessible root. Automatically ignores node_modules, .git, dist, build, out, and coverage directories. Returns at most 1000 matches.\",",
      "/* shine-be-v2-glob-batch-hint */{'name':'glob','description':\"Find files or directories with a glob pattern. Pattern may be absolute, or relative when path is provided. When path is omitted, the search spans all accessible roots. When path is provided, it must stay inside an accessible root. Automatically ignores node_modules, .git, dist, build, out, and coverage directories. Returns at most 1000 matches. To inspect an unfamiliar or empty workspace or check multiple file/asset types, make ONE broad call like \\\"**/*\\\" (or a brace pattern like \\\"**/*.{png,jpg,mp4,glb}\\\") instead of issuing dozens of separate glob calls per extension.\",",
      '/* shine-be-v2-glob-batch-hint */',
      'glob tool description guides single broad call instead of per-extension fanout',
    ],
    // 10. Codex cloneUsageSnapshot normalizes cachedInputTokens / cacheWriteInputTokens idempotently
    [
      '["cloneUsageSnapshot"](a02){const aMO=a7z,a03={\'inputTokens\':this["normalizeUsageToken"](a02?.["inputTokens"]),\'outputTokens\':this["normalizeUsageToken"](a02?.["outputTokens"])},a04=this["normalizeUsageToken"](a02?.["cacheCreationTokens"]);a04>0x0&&(a03["cacheCreationTokens"]=a04);const a05=this["normalizeUsageToken"](a02?.["cacheReadTokens"]);return a05>0x0&&(a03["cacheReadTokens"]=a05),a03;}',
      '["cloneUsageSnapshot"](a02){/* shine-be-v2-codex-cache-norm */return require("./extensions/cache-usage-normalizer.cjs").normalizeCodexUsageSnapshot(a02,v=>this["normalizeUsageToken"](v));}',
      '/* shine-be-v2-codex-cache-norm */',
      'Codex cloneUsageSnapshot extracts cachedInputTokens and computes uncached inputTokens idempotently',
    ],
    // 11. Codex usageTracker.applyCumulativeUsageSnapshot supports tokenUsage.last + Turn-1 delta
    [
      '["applyCumulativeUsageSnapshot"](a02,a03){const aMQ=a7z,a04=a02["adapter"]["sessionId"],a05=this["cloneUsageSnapshot"](a03),a06=this["lastReportedCumulativeUsage"]["get"](a04),a07=null!=a06&&(a05["inputTokens"]<a06["inputTokens"]||a05["outputTokens"]<a06["outputTokens"]||(a05["cacheCreationTokens"]??0x0)<(a06["cacheCreationTokens"]??0x0)||(a05["cacheReadTokens"]??0x0)<(a06["cacheReadTokens"]??0x0));a06&&!a07?this["lastTurnUsageDelta"]["set"](a04,{\'inputTokens\':Math["max"](0x0,a05["inputTokens"]-a06["inputTokens"]),\'outputTokens\':Math[\'max\'](0x0,a05["outputTokens"]-a06["outputTokens"]),\'cacheCreationTokens\':Math["max"](0x0,(a05["cacheCreationTokens"]??0x0)-(a06["cacheCreationTokens"]??0x0)),\'cacheReadTokens\':Math["max"](0x0,(a05["cacheReadTokens"]??0x0)-(a06["cacheReadTokens"]??0x0))}):this["lastTurnUsageDelta"]["delete"](a04),this["lastReportedCumulativeUsage"]["set"](a04,a05);const a08=this["mergeCumulativeUsageSnapshots"](a02["adapter"]["totalUsage"],a03);return a02[\'adapter\']["totalUsage"]=a08,a08;}',
      '["applyCumulativeUsageSnapshot"](a02,a03,__rawLast){/* shine-be-v2-codex-last-delta */const a04=a02["adapter"]["sessionId"],a05=this["cloneUsageSnapshot"](a03),a06=this["lastReportedCumulativeUsage"]["get"](a04),__delta=require("./extensions/cache-usage-normalizer.cjs").resolveCodexLastTurnDelta(a06,a05,__rawLast,v=>this["normalizeUsageToken"](v));__delta?this["lastTurnUsageDelta"]["set"](a04,__delta):this["lastTurnUsageDelta"]["delete"](a04),this["lastReportedCumulativeUsage"]["set"](a04,a05);const a08=this["mergeCumulativeUsageSnapshots"](a02["adapter"]["totalUsage"],a05);return a02[\'adapter\']["totalUsage"]=a08,a08;}',
      '/* shine-be-v2-codex-last-delta */',
      'Codex applyCumulativeUsageSnapshot computes Turn-1 and per-request delta using tokenUsage.last',
    ],
    // 12. CodexAdapter.applyCumulativeUsageSnapshot forwards optional rawLast argument
    [
      '["applyCumulativeUsageSnapshot"](a02,a03){const aUb=a7z;return this["usageTracker"]["applyCumulativeUsageSnapshot"](a02,a03);}',
      '["applyCumulativeUsageSnapshot"](a02,a03,__rawLast){/* shine-be-v2-codex-adapter-delta-arg */return this["usageTracker"]["applyCumulativeUsageSnapshot"](a02,a03,__rawLast);}',
      '/* shine-be-v2-codex-adapter-delta-arg */',
      'CodexAdapter.applyCumulativeUsageSnapshot forwards optional rawLast argument',
    ],
    // 13. CodexAdapter.onThreadTokenUsageUpdated passes tokenUsage.last for exact latest-call cache telemetry
    [
      '["onThreadTokenUsageUpdated"](a02,a03,a04,a05){const aXG=a7z,a06=a05?.["tokenUsage"]?.["total"];if(!a06||"object"!=typeof a06)return;const a07=this["applyCumulativeUsageSnapshot"](a03,a06);this["emitCodexContextUpdate"](a02,a03,"thread/tokenUsage/updated",{\'usageSnapshot\':a07,\'tokenUsageParams\':a05});}',
      '["onThreadTokenUsageUpdated"](a02,a03,a04,a05){/* shine-be-v2-codex-token-usage-last */const a06=a05?.["tokenUsage"]?.["total"];if(!a06||"object"!=typeof a06)return;const a07=this["applyCumulativeUsageSnapshot"](a03,a06,a05?.["tokenUsage"]?.["last"]);this["emitCodexContextUpdate"](a02,a03,"thread/tokenUsage/updated",{\'usageSnapshot\':a07,\'tokenUsageParams\':a05});}',
      '/* shine-be-v2-codex-token-usage-last */',
      'CodexAdapter.onThreadTokenUsageUpdated forwards tokenUsage.last into applyCumulativeUsageSnapshot',
    ],
    // 14. Claude SDK live assistant handler records deduped lastRound + in-flight turn totals
    [
      'if(!a0Y["parent_tool_use_id"]&&a0Y[\'message\']?.["usage"]){/* shine-be-v2-claude-live-cache */const __clU=iJe(a0Y["message"]["usage"]),a14=__clU["contextTokens"];a14>0x0&&(a0X["lastApiCallContextTokens"]=a14,a0X["_shineUsageRoundCount"]=(a0X["_shineUsageRoundCount"]||0x0)+0x1,a02["emit"]("context-update",a0W,{\'currentTokens\':a14,\'inputTokens\':a14,\'maxTokens\':a02["getMaxContextTokens"]?.(a0W)??null,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':__clU["usageMode"],\'tokenUsage\':{...oJe(__clU),\'lastRoundInputTokens\':__clU["inputTokens"],\'lastRoundCacheReadTokens\':__clU["cacheReadTokens"],\'lastRoundCacheCreationTokens\':__clU["cacheCreationTokens"],\'roundCount\':a0X["_shineUsageRoundCount"]}}}));}',
      'if(!a0Y["parent_tool_use_id"]&&a0Y[\'message\']?.["usage"]){/* shine-be-v2-claude-live-cache *//* shine-be-v2-claude-live-round-save */const __clU=iJe(a0Y["message"]["usage"]),a14=__clU["contextTokens"];if(a14>0x0){a0X["lastApiCallContextTokens"]=a14;const __stepMeta=require("./extensions/cache-usage-normalizer.cjs").recordClaudeAssistantStepUsage(a0X,__clU,a0Y["message"]?.["id"]);a02["emit"]("context-update",a0W,{\'currentTokens\':a14,\'inputTokens\':a14,\'maxTokens\':a02["getMaxContextTokens"]?.(a0W)??null,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':__clU["usageMode"],\'tokenUsage\':{...oJe(__clU),...__stepMeta}}});}}',
      '/* shine-be-v2-claude-live-round-save */',
      'Claude SDK assistant usage deduplicates by message.id and records lastRound + in-flight turn totals',
    ],
    // 15. Claude SDK result context-update preserves lastRound instead of replacing it with multi-step sum
    [
      'const a13=a0X["lastApiCallContextTokens"];if(a0X["lastApiCallContextTokens"]=void 0x0,a0Z&&a12){const a16=a13||a12["contextTokens"];a16>0x0&&(a0X["lastContextInputTokens"]=a16),a02[\'emit\']("context-update",a0W,{\'currentTokens\':a16>0x0?a16:null,\'inputTokens\':a16,\'maxTokens\':a02["getMaxContextTokens"]?.(a0W)??null,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':a12["usageMode"],\'tokenUsage\':oJe(a12)}});}',
      'const a13=a0X["lastApiCallContextTokens"],__shineLastRound=a0X["_shineLastRoundUsage"];require("./extensions/cache-usage-normalizer.cjs").resetClaudeTurnUsageState(a0X);if(a0X["lastApiCallContextTokens"]=void 0x0,a0Z&&a12){/* shine-be-v2-claude-result-last-round */const a16=a13||a12["contextTokens"];a16>0x0&&(a0X["lastContextInputTokens"]=a16),a02[\'emit\']("context-update",a0W,{\'currentTokens\':a16>0x0?a16:null,\'inputTokens\':a16,\'maxTokens\':a02["getMaxContextTokens"]?.(a0W)??null,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':a12["usageMode"],\'tokenUsage\':require("./extensions/cache-usage-normalizer.cjs").buildClaudeResultTokenUsage(oJe(a12),a12,__shineLastRound)}});}',
      '/* shine-be-v2-claude-result-last-round */',
      'Claude SDK result context-update preserves lastRound single-call usage and resets turn counters',
    ],
    // 16. OpenAI-API tags round_usage with turnInFlight: true and turn_complete with turnInFlight: false
    [
      '\'turnCacheCreationTokens\':a0a["usage"]?.["cacheCreationTokens"]??0x0,\'estimated\':Boolean(a0d["estimated"])}}}));}),/* shine-be-v2-openai-live-cache */a04[\'on\']("round_usage",__ru=>{const __r=__ru?.["round"],__t=__ru?.["turnTotal"];null!=__r?.["promptTokens"]&&(__r["promptTokens"]>0x0&&(a03["lastContextInputTokens"]=__r["promptTokens"]),this["emit"]("context-update",a02,{\'currentTokens\':__r["promptTokens"],\'maxTokens\':a03["config"]["maxContextTokens"]||0x1f400,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':"live_context",\'tokenUsage\':{\'lastRoundInputTokens\':y4e(__r),\'lastRoundCacheReadTokens\':__r["cacheReadTokens"]??0x0,\'lastRoundCacheCreationTokens\':__r["cacheCreationTokens"]??0x0,\'turnInputTokens\':y4e(__t),\'turnCacheReadTokens\':__t?.["cacheReadTokens"]??0x0,\'turnCacheCreationTokens\':__t?.["cacheCreationTokens"]??0x0,\'roundCount\':__ru?.["roundCount"]||0x0,\'estimated\':Boolean(__r["estimated"])}}}));})',
      '\'turnCacheCreationTokens\':a0a["usage"]?.["cacheCreationTokens"]??0x0,\'turnInFlight\':!0x1,\'estimated\':Boolean(a0d["estimated"])}}}));}),/* shine-be-v2-openai-live-cache *//* shine-be-v2-openai-turn-inflight */a04[\'on\']("round_usage",__ru=>{const __r=__ru?.["round"],__t=__ru?.["turnTotal"];null!=__r?.["promptTokens"]&&(__r["promptTokens"]>0x0&&(a03["lastContextInputTokens"]=__r["promptTokens"]),this["emit"]("context-update",a02,{\'currentTokens\':__r["promptTokens"],\'maxTokens\':a03["config"]["maxContextTokens"]||0x1f400,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':"live_context",\'tokenUsage\':{\'lastRoundInputTokens\':y4e(__r),\'lastRoundCacheReadTokens\':__r["cacheReadTokens"]??0x0,\'lastRoundCacheCreationTokens\':__r["cacheCreationTokens"]??0x0,\'turnInputTokens\':y4e(__t),\'turnCacheReadTokens\':__t?.["cacheReadTokens"]??0x0,\'turnCacheCreationTokens\':__t?.["cacheCreationTokens"]??0x0,\'turnInFlight\':!0x0,\'roundCount\':__ru?.["roundCount"]||0x0,\'estimated\':Boolean(__r["estimated"])}}}));})',
      '/* shine-be-v2-openai-turn-inflight */',
      'OpenAI-API context-update tags round_usage as turnInFlight:true and turn_complete as turnInFlight:false',
    ],
    // 17. SessionManagerV2.mergeSessionContextUpdate preserves metadata.lifetimeUsage across context-update merges
    [
      'const a09={...a02,...a05,\'updatedAt\':new Date()["toISOString"]()},a0a=a03["lastCompact"],',
      'const a09=require("./extensions/cache-usage-normalizer.cjs").preserveLifetimeUsageInMergedContext(a02,{...a02,...a05,\'updatedAt\':new Date()["toISOString"]()},a04?.["lifetimeUsage"]),/* shine-be-v2-preserve-lifetime-usage */a0a=a03["lastCompact"],',
      '/* shine-be-v2-preserve-lifetime-usage */',
      'SessionManagerV2.mergeSessionContextUpdate preserves metadata.lifetimeUsage',
    ],
    // 18. Upgrade Claude result handler to pass inFlightTurnUsage so relays deferring cache to message_delta reconcile accurately
    [
      'const a13=a0X["lastApiCallContextTokens"],__shineLastRound=a0X["_shineLastRoundUsage"];require("./extensions/cache-usage-normalizer.cjs").resetClaudeTurnUsageState(a0X);if(a0X["lastApiCallContextTokens"]=void 0x0,a0Z&&a12){/* shine-be-v2-claude-result-last-round */const a16=a13||a12["contextTokens"];a16>0x0&&(a0X["lastContextInputTokens"]=a16),a02[\'emit\']("context-update",a0W,{\'currentTokens\':a16>0x0?a16:null,\'inputTokens\':a16,\'maxTokens\':a02["getMaxContextTokens"]?.(a0W)??null,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':a12["usageMode"],\'tokenUsage\':require("./extensions/cache-usage-normalizer.cjs").buildClaudeResultTokenUsage(oJe(a12),a12,__shineLastRound)}});}',
      'const a13=a0X["lastApiCallContextTokens"],__shineTurnState=require("./extensions/cache-usage-normalizer.cjs").consumeClaudeTurnUsageState(a0X);if(a0X["lastApiCallContextTokens"]=void 0x0,a0Z&&a12){/* shine-be-v2-claude-result-last-round *//* shine-be-v2-claude-result-delta-reconcile */const a16=a13||a12["contextTokens"];a16>0x0&&(a0X["lastContextInputTokens"]=a16),a02[\'emit\']("context-update",a0W,{\'currentTokens\':a16>0x0?a16:null,\'inputTokens\':a16,\'maxTokens\':a02["getMaxContextTokens"]?.(a0W)??null,\'supportsManualCompact\':!0x0,\'metadata\':{\'usageMode\':a12["usageMode"],\'tokenUsage\':require("./extensions/cache-usage-normalizer.cjs").buildClaudeResultTokenUsage(oJe(a12),a12,__shineTurnState["lastRound"],__shineTurnState["inFlightTurn"])}});}',
      '/* shine-be-v2-claude-result-delta-reconcile */',
      'Claude SDK result reconciles single-step and deferred-cache relay usage from message_delta',
    ],
    // 19a. Transparent Windows titleBarOverlay on main window (40px height matching .shine-ag2-titlebar, no white box over modals)
    [
      'a03&&(a06["titleBarOverlay"]={\'color\':"#FFFFFF",\'symbolColor\':"#1F2328",\'height\':0x24});',
      'a03&&(a06["titleBarOverlay"]=/* shine-be-v2-transparent-tbo-main */{\'color\':"#00000000",\'symbolColor\':"#1F2328",\'height\':0x28});',
      '/* shine-be-v2-transparent-tbo-main */',
      'Main window uses transparent 40px titleBarOverlay on Windows',
    ],
    // 19b. Theme titlebar sync keeps transparent caption overlay (#00000000) so dimmed modals never show an opaque white box
    [
      'const a0f={\'color\':a0d[\'colors\'][\'bg\']["primary"],\'symbolColor\':a0d["colors"]["text"]["primary"],\'height\':0x24};',
      'const a0f=/* shine-be-v2-transparent-tbo-theme */{\'color\':"#00000000",\'symbolColor\':a0d["colors"]["text"]["primary"],\'height\':0x28};',
      '/* shine-be-v2-transparent-tbo-theme */',
      'theme:update-title-bar keeps transparent 40px titleBarOverlay across light and dark themes',
    ],
    // 19c-g. Secondary BrowserWindows also use transparent 40px titleBarOverlay on Windows
    [
      '\'title\':p[\'t\']("mainAudit:browser.window.title"),\'backgroundColor\':"#FFFFFF",\'titleBarStyle\':a03?"hiddenInset":"hidden",...a03?{}:{\'titleBarOverlay\':{\'color\':"#FFFFFF",\'symbolColor\':"#1F2328",\'height\':0x24}},',
      '\'title\':p[\'t\']("mainAudit:browser.window.title"),\'backgroundColor\':"#FFFFFF",\'titleBarStyle\':a03?"hiddenInset":"hidden",...a03?{}:/* shine-be-v2-transparent-tbo-browser */{\'titleBarOverlay\':{\'color\':"#00000000",\'symbolColor\':"#1F2328",\'height\':0x28}},',
      '/* shine-be-v2-transparent-tbo-browser */',
      'Browser popout window uses transparent titleBarOverlay',
    ],
    [
      '\'title\':"Prototype Canvas",\'backgroundColor\':"#FFFFFF",\'titleBarStyle\':a06?"hiddenInset":"hidden",...a06?{}:{\'titleBarOverlay\':{\'color\':"#FFFFFF",\'symbolColor\':"#1F2328",\'height\':0x24}},',
      '\'title\':"Prototype Canvas",\'backgroundColor\':"#FFFFFF",\'titleBarStyle\':a06?"hiddenInset":"hidden",...a06?{}:/* shine-be-v2-transparent-tbo-proto */{\'titleBarOverlay\':{\'color\':"#00000000",\'symbolColor\':"#1F2328",\'height\':0x28}},',
      '/* shine-be-v2-transparent-tbo-proto */',
      'Prototype Canvas window uses transparent titleBarOverlay',
    ],
    [
      '\'title\':"ShineAI — "+a02,\'backgroundColor\':"#FFFFFF",\'titleBarStyle\':a04?"hiddenInset":"hidden",...a04?{}:{\'titleBarOverlay\':{\'color\':"#FFFFFF",\'symbolColor\':"#1F2328",\'height\':0x24}},',
      '\'title\':"ShineAI — "+a02,\'backgroundColor\':"#FFFFFF",\'titleBarStyle\':a04?"hiddenInset":"hidden",...a04?{}:/* shine-be-v2-transparent-tbo-popout */{\'titleBarOverlay\':{\'color\':"#00000000",\'symbolColor\':"#1F2328",\'height\':0x28}},',
      '/* shine-be-v2-transparent-tbo-popout */',
      'Popout window uses transparent titleBarOverlay',
    ],
    [
      '\'title\':a09,\'backgroundColor\':\'#FFFFFF\',\'titleBarStyle\':a08?"hiddenInset":"hidden",...a08?{}:{\'titleBarOverlay\':{\'color\':"#FFFFFF",\'symbolColor\':"#1F2328",\'height\':0x24}},',
      '\'title\':a09,\'backgroundColor\':\'#FFFFFF\',\'titleBarStyle\':a08?"hiddenInset":"hidden",...a08?{}:/* shine-be-v2-transparent-tbo-subwin */{\'titleBarOverlay\':{\'color\':"#00000000",\'symbolColor\':"#1F2328",\'height\':0x28}},',
      '/* shine-be-v2-transparent-tbo-subwin */',
      'Sub-window uses transparent titleBarOverlay',
    ],
    [
      '\'title\':"ShineAI — Mission Control",\'backgroundColor\':"#FFFFFF",\'titleBarStyle\':a04?"hiddenInset":\'hidden\',...a04?{}:{\'titleBarOverlay\':{\'color\':"#FFFFFF",\'symbolColor\':\'#1F2328\',\'height\':0x24}},',
      '\'title\':"ShineAI — Mission Control",\'backgroundColor\':"#FFFFFF",\'titleBarStyle\':a04?"hiddenInset":\'hidden\',...a04?{}:/* shine-be-v2-transparent-tbo-mission */{\'titleBarOverlay\':{\'color\':"#00000000",\'symbolColor\':\'#1F2328\',\'height\':0x28}},',
      '/* shine-be-v2-transparent-tbo-mission */',
      'Mission Control window uses transparent titleBarOverlay',
    ],
    // 20a. ApiClient retry helper zV() notifies OpenAI retry bridge before each backoff sleep
    [
      'if(0x1ad===a07["statusCode"]&&a07["retryAfterMs"]){console["warn"]("[ApiClient] Rate limited, waiting "+a07["retryAfterMs"]+("ms before retry ")+(a06+0x1)+\'/\'+a03),await a04(a07["retryAfterMs"]);continue;}if(a07["statusCode"]&&a07["statusCode"]>=0x1f4){const a09=Math["min"](0x3e8*Math[\'pow\'](0x2,a06),0x7530);console["warn"]("[ApiClient] Server error "+a07["statusCode"]+(", backing off ")+a09+("ms (retry ")+(a06+0x1)+\'/\'+a03+\')\'),await a04(a09);continue;}if((0x191===a07["statusCode"]||0x193===a07["statusCode"])&&qV(a07["message"])){const a0a=Math["min"](0x5dc*Math["pow"](0x2,a06),0x2ee0);console["warn"]("[ApiClient] Transient upstream auth "+a07["statusCode"]+(", backing off ")+a0a+("ms (retry ")+(a06+0x1)+\'/\'+a03+"): "+a07[\'message\']),await a04(a0a);continue;}if(a08){const a0b=Math["min"](0x3e8*Math["pow"](0x2,a06),0x7530);console["warn"]("[ApiClient] Transient upstream request failed, backing off "+a0b+("ms (retry ")+(a06+0x1)+\'/\'+a03+\'):\',a07["message"]),await a04(a0b);continue;}}if($V(a07))throw a07;if(a06<a03){const a0c=Math["min"](0x3e8*Math[\'pow\'](0x2,a06),0x7530);console["warn"]("[ApiClient] Request failed, backing off "+a0c+("ms (retry ")+(a06+0x1)+\'/\'+a03+\'):\',a07["message"]),await a04(a0c);continue;}',
      '/* shine-be-v2-zv-retry-notify */const __notifyRetry=(__ms)=>require("./extensions/openai-retry-bridge.cjs").notifyApiClientRetry({\'attempt\':a06+0x1,\'maxRetries\':a03,\'delayMs\':__ms,\'error\':a07});if(0x1ad===a07["statusCode"]&&a07["retryAfterMs"]){console["warn"]("[ApiClient] Rate limited, waiting "+a07["retryAfterMs"]+("ms before retry ")+(a06+0x1)+\'/\'+a03),__notifyRetry(a07["retryAfterMs"]),await a04(a07["retryAfterMs"]);continue;}if(a07["statusCode"]&&a07["statusCode"]>=0x1f4){const a09=Math["min"](0x3e8*Math[\'pow\'](0x2,a06),0x7530);console["warn"]("[ApiClient] Server error "+a07["statusCode"]+(", backing off ")+a09+("ms (retry ")+(a06+0x1)+\'/\'+a03+\')\'),__notifyRetry(a09),await a04(a09);continue;}if((0x191===a07["statusCode"]||0x193===a07["statusCode"])&&qV(a07["message"])){const a0a=Math["min"](0x5dc*Math["pow"](0x2,a06),0x2ee0);console["warn"]("[ApiClient] Transient upstream auth "+a07["statusCode"]+(", backing off ")+a0a+("ms (retry ")+(a06+0x1)+\'/\'+a03+"): "+a07[\'message\']),__notifyRetry(a0a),await a04(a0a);continue;}if(a08){const a0b=Math["min"](0x3e8*Math["pow"](0x2,a06),0x7530);console["warn"]("[ApiClient] Transient upstream request failed, backing off "+a0b+("ms (retry ")+(a06+0x1)+\'/\'+a03+\'):\',a07["message"]),__notifyRetry(a0b),await a04(a0b);continue;}}if($V(a07))throw a07;if(a06<a03){const a0c=Math["min"](0x3e8*Math[\'pow\'](0x2,a06),0x7530);console["warn"]("[ApiClient] Request failed, backing off "+a0c+("ms (retry ")+(a06+0x1)+\'/\'+a03+\'):\',a07["message"]),require("./extensions/openai-retry-bridge.cjs").notifyApiClientRetry({\'attempt\':a06+0x1,\'maxRetries\':a03,\'delayMs\':a0c,\'error\':a07}),await a04(a0c);continue;}',
      '/* shine-be-v2-zv-retry-notify */',
      'zV() surfaces ApiClient timeout/429/5xx retries to openai-retry-bridge',
    ],
    // 20b. OpenAiApiAdapter.installApiClientErrorCapture wraps requests with 30s heartbeat and live retry banner tracking
    [
      '["installApiClientErrorCapture"](a02){const gfS=a7z,a03=a02["apiClient"],a04=a03["chatCompletionStream"]["bind"](a03);a03["chatCompletionStream"]=async(...a06)=>{const gfT=gfS;try{return await a04(...a06);}catch(a07){throw a02["lastApiClientError"]=a07,a07;}};const a05=a03["chatCompletion"]["bind"](a03);a03["chatCompletion"]=async(...a06)=>{const gfU=gfS;try{return await a05(...a06);}catch(a07){throw a02["lastApiClientError"]=a07,a07;}};}',
      '["installApiClientErrorCapture"](a02){/* shine-be-v2-oai-req-heartbeat */const gfS=a7z,a03=a02["apiClient"],a04=a03["chatCompletionStream"]["bind"](a03),__rb=require("./extensions/openai-retry-bridge.cjs"),__tr=require("./extensions/transient-stream-recovery.cjs");a03["chatCompletionStream"]=async(...a06)=>{const gfT=gfS;try{return await __rb.runWithOpenAiRequestTracking({\'sessionId\':a02["sessionId"],\'adapter\':this,\'recoveryController\':__tr},()=>a04(...a06));}catch(a07){throw a02["lastApiClientError"]=a07,a07;}};const a05=a03["chatCompletion"]["bind"](a03);a03["chatCompletion"]=async(...a06)=>{const gfU=gfS;try{return await __rb.runWithOpenAiRequestTracking({\'sessionId\':a02["sessionId"],\'adapter\':this,\'recoveryController\':__tr},()=>a05(...a06));}catch(a07){throw a02["lastApiClientError"]=a07,a07;}};}',
      '/* shine-be-v2-oai-req-heartbeat */',
      'OpenAiApiAdapter emits periodic heartbeats and live retry status during ApiClient requests',
    ],
    // 20c. OpenAiApiAdapter clears in-flight retry status as soon as streaming progress (text/thinking/tool) resumes
    [
      'const a09=()=>{const ggd=a01;a03["turnHadSideEffects"]=!0x0;};a04[\'on\']("text_delta",',
      'const a09=()=>{/* shine-be-v2-oai-mark-progress */const ggd=a01;a03["turnHadSideEffects"]=!0x0,require("./extensions/transient-stream-recovery.cjs").markProgress(a02);};a04[\'on\']("text_delta",',
      '/* shine-be-v2-oai-mark-progress */',
      'OpenAiApiAdapter clears retry notice on first streamed progress',
    ],
    // 20d. OpenAiApiAdapter.sendMessage resets recovery cancellation state for the fresh turn
    [
      'a05["status"]="running",this["emit"]("status-change",a02,"running"),this["resetTurnKeyFailoverState"](a05);',
      '/* shine-be-v2-oai-send-reset-rec */require("./extensions/transient-stream-recovery.cjs").resetSession(a02),a05["status"]="running",this["emit"]("status-change",a02,"running"),this["resetTurnKeyFailoverState"](a05);',
      '/* shine-be-v2-oai-send-reset-rec */',
      'OpenAiApiAdapter.sendMessage resets transient recovery state for new turns',
    ],
    // 20e. OpenAiApiAdapter.abortCurrentTurn immediately cancels in-flight retry UI state
    [
      'hr["info"]("[OpenAiApiAdapter] Aborting current turn for "+a02),a03["turnGeneration"]++;',
      '/* shine-be-v2-oai-abort-cancel-rec */require("./extensions/transient-stream-recovery.cjs").cancelSession(a02),hr["info"]("[OpenAiApiAdapter] Aborting current turn for "+a02),a03["turnGeneration"]++;',
      '/* shine-be-v2-oai-abort-cancel-rec */',
      'OpenAiApiAdapter.abortCurrentTurn cancels active retry status immediately',
    ],
    // 21a. BrowserManager.captureInHiddenWindow allocates a real off-screen compositor surface (opacity:0 + showInactive) on Windows so hidden/collapsed browser tabs never fail with "Current display surface not available for capture"
    [
      'async["captureInHiddenWindow"](a02,a03){const ce8=a7z,a04=a02[\'view\'];if(this["parked"]["has"](a02[\'id\']))return this["captureWithRetry"](a04,a03);const a05=a04["getBounds"](),a06=a05[\'width\']>0x0?a05["width"]:yhe,a07=a05["height"]>0x0?a05["height"]:0x320,a08=new r["BrowserWindow"]({\'show\':!0x1,\'useContentSize\':!0x0,\'width\':a06,\'height\':a07,\'skipTaskbar\':!0x0,\'focusable\':!0x1});try{return a04["setBounds"]({\'x\':0x0,\'y\':0x0,\'width\':a06,\'height\':a07}),a08["contentView"]["addChildView"](a04),await this["captureWithRetry"](a04,a03);}',
      'async["captureInHiddenWindow"](a02,a03){/* shine-be-v2-capture-surface-fix */const ce8=a7z,a04=a02[\'view\'];if(this["parked"]["has"](a02[\'id\'])){if(this["parkWin"]&&!this["parkWin"]["isDestroyed"]()&&!this["parkWin"]["isVisible"]())try{this["parkWin"]["showInactive"]();}catch{}return this["captureWithRetry"](a04,a03);}const a05=a04["getBounds"](),a06=a05[\'width\']>0x0?a05["width"]:yhe,a07=a05["height"]>0x0?a05["height"]:0x320,a08=new r["BrowserWindow"]({\'show\':!0x1,\'x\':-0x7d00,\'y\':-0x7d00,\'useContentSize\':!0x0,\'width\':a06,\'height\':a07,\'frame\':!0x1,\'opacity\':0x0,\'skipTaskbar\':!0x0,\'focusable\':!0x1});try{try{a08["setIgnoreMouseEvents"](!0x0),a08["showInactive"]();}catch{}return a04["setBounds"]({\'x\':0x0,\'y\':0x0,\'width\':a06,\'height\':a07}),a08["contentView"]["addChildView"](a04),await this["captureWithRetry"](a04,a03);}',
      '/* shine-be-v2-capture-surface-fix */',
      'BrowserManager.captureInHiddenWindow ensures off-screen compositor surface via showInactive',
    ],
    // 22a. ToolExecutor.resolveLockKey leaves outer run_guarded_sequence lock-free so inner toolExecutor.execute() calls acquire their exact path/global locks without re-entrant deadlock
    [
      '["resolveLockKey"](a02,a03){const ged=a7z;if(n4e["has"](a02)||i4e[\'has\'](a02))return null;',
      '["resolveLockKey"](a02,a03){/* shine-be-v2-guarded-seq-lock */const ged=a7z;if("run_guarded_sequence"===a02||n4e["has"](a02)||i4e[\'has\'](a02))return null;',
      '/* shine-be-v2-guarded-seq-lock */',
      'ToolExecutor.resolveLockKey prevents re-entrant deadlock for run_guarded_sequence',
    ],
    // 22b. OpenAiApiAdapter.startSession registers deterministic run_guarded_sequence tool before context budget sync
    [
      'this["installApiClientErrorCapture"](a0h),this["registerUpdatePlanTool"](a02,a0h),this["registerAgentLoopTools"](a02,a0h,a04["agentLoopTools"]),this["syncContextBudgetEstimates"](a06,a0d,a0c),',
      'this["installApiClientErrorCapture"](a0h),this["registerUpdatePlanTool"](a02,a0h),/* shine-be-v2-guarded-seq-reg */require("./extensions/guarded-action-runner.cjs").registerOpenAiGuardedSequenceTool(this,a02,a0h),this["registerAgentLoopTools"](a02,a0h,a04["agentLoopTools"]),this["syncContextBudgetEstimates"](a06,a0d,a0c),',
      '/* shine-be-v2-guarded-seq-reg */',
      'OpenAiApiAdapter.startSession registers run_guarded_sequence tool',
    ],
    // 23a. K5e.isForeignTargetId + checkTargetAccess auto-allow blank/local user tabs and redirect browser_navigate away from unleased external user tabs
    [
      'async["isForeignTargetId"](a02){const gFm=a7z;if(!this["sessionId"]||!a02)return!0x1;const a03=await this["tabIdOfTarget"](a02)["catch"](()=>\'\');return!(!a03||!this["isForeignTab"](a03)&&(!this["isProtectedTab"](a03)||this["sessionId"]&&this[\'deps\']["policyGate"]?.["canWriteUserTab"](a03,this["sessionId"])||(this["noteUserTabLease"](a03),0x0)));}',
      '/* shine-be-v2-browser-smart-target */async["checkTargetAccess"](a02,a03){return require("./extensions/browser-tab-policy.cjs").evaluateExplicitTargetAccess(this,a02,a03);}async["isForeignTargetId"](a02){return"deny"===await this["checkTargetAccess"](a02,{\'isNavigate\':!0x1});}',
      '/* shine-be-v2-browser-smart-target */',
      'K5e.checkTargetAccess and isForeignTargetId apply smart non-intrusive user tab policy',
    ],
    // 23b. K5e.ensureSessionTarget only reuses tabs genuinely owned by this session (never leaks cached user tabs)
    [
      'async["ensureSessionTarget"](){const gFL=a7z;if(!this["sessionId"])return null;const a02=[...this["targetToTab"]["entries"]()]["filter"](([,a06])=>!this["isForeignTab"](a06)),a03=a02[a02["length"]-0x1];if(a03?.[0x0])return a03[0x0];',
      'async["ensureSessionTarget"](){/* shine-be-v2-browser-ensure-owned */const gFL=a7z;if(!this["sessionId"])return null;const a03=require("./extensions/browser-tab-policy.cjs").pickReusableSessionTarget(this);if(a03)return a03;',
      '/* shine-be-v2-browser-ensure-owned */',
      'K5e.ensureSessionTarget only reuses live session-owned tabs',
    ],
    // 23c. K5e.blockPageWrite auto-allows blank/local user tabs and avoids dangling lease banners on Page.navigate fallback
    [
      'return function(a06){const gG0=gFZ,a07=String(a06??\'\');return "Page.navigate"===a07||"Page.reload"===a07||"Page.navigateToHistoryEntry"===a07||a07["startsWith"]("Input.");}("string"==typeof a04["method"]?a04["method"]:\'\')?this["deps"]["policyGate"]?.["isHandoffPaused"](a02)?{\'blocked\':!0x0,\'id\':a04[\'id\'],\'message\':p[\'t\']("mainAudit:browser.facade.needLoginOrCaptcha")}:this["isProtectedTab"](a02)?this["sessionId"]&&this[\'deps\']["policyGate"]?.["canWriteUserTab"](a02,this["sessionId"])?{\'blocked\':!0x1}:(this["noteUserTabLease"](a02),{\'blocked\':!0x0,\'id\':a04[\'id\'],\'message\':p[\'t\']("mainAudit:browser.facade.needUserConfirmTab")}):{\'blocked\':!0x1}:{\'blocked\':!0x1};}',
      '/* shine-be-v2-browser-smart-write */const __m="string"==typeof a04["method"]?a04["method"]:\'\';if(!("Page.navigate"===__m||"Page.reload"===__m||"Page.navigateToHistoryEntry"===__m||__m["startsWith"]("Input.")))return{\'blocked\':!0x1};if(this["deps"]["policyGate"]?.["isHandoffPaused"](a02))return{\'blocked\':!0x0,\'id\':a04[\'id\'],\'message\':p[\'t\']("mainAudit:browser.facade.needLoginOrCaptcha")};const __ev=require("./extensions/browser-tab-policy.cjs").evaluateProtectedPageWrite(this,a02,__m);return __ev["blocked"]?(__ev["promptUser"]&&this["noteUserTabLease"](a02),{\'blocked\':!0x0,\'id\':a04[\'id\'],\'message\':p[\'t\']("mainAudit:browser.facade.needUserConfirmTab")}):{\'blocked\':!0x1};}',
      '/* shine-be-v2-browser-smart-write */',
      'K5e.blockPageWrite applies smart blank/local allow and non-nagging navigate guard',
    ],
    // 23d. J5e exposes checkTargetAccess for session facade routing
    [
      'async["isForeignTargetId"](a02,a03){const gGd=a7z;if(null==await this["ensure"](a02))return!0x1;const a04=this["sessions"][\'get\'](String(a02)["trim"]())?.["facade"];return!!a04&&a04["isForeignTargetId"](a03)["catch"](()=>!0x1);}',
      '/* shine-be-v2-browser-j5e-check */async["checkTargetAccess"](a02,a03,a04){if(null==await this["ensure"](a02))return"allow";const a05=this["sessions"][\'get\'](String(a02)["trim"]())?.["facade"];return a05&&a05["checkTargetAccess"]?a05["checkTargetAccess"](a03,a04)["catch"](()=>"allow"):"allow";}async["isForeignTargetId"](a02,a03){const gGd=a7z;if(null==await this["ensure"](a02))return!0x1;const a04=this["sessions"][\'get\'](String(a02)["trim"]())?.["facade"];return!!a04&&a04["isForeignTargetId"](a03)["catch"](()=>!0x1);}',
      '/* shine-be-v2-browser-j5e-check */',
      'J5e exposes checkTargetAccess on session facade manager',
    ],
    // 23e. MCP browser tool routing uses resolveMcpBrowserTarget so browser_navigate targeting an unleased external user tab opens/reuses a session tab instead of popping a lease banner
    [
      'const a10=t6e(a0W[\'target\'])&&"string"==typeof a0W["target"]["targetId"]?a0W["target"]["targetId"]:\'\';if(a10&&a0R["isForeignTargetId"]&&await a0R["isForeignTargetId"](a0S,a10)["catch"](()=>!0x1))throw new Error(p[\'t\']("mainAudit:browser.toolRouting.foreignTarget",{\'targetId\':a10}));return a0W;}var a0Y;if(e6e["has"](a0U))return a0W;const a0Z=await a0R["ensureSessionTarget"](a0S)["catch"](()=>null);return a0Z&&(a0W["target"]={...t6e(a0W["target"])?a0W["target"]:{},\'targetId\':a0Z}),a0W;}({\'ensureSessionPort\':a0R=>AOt["ensure"](a0R),\'ensureSessionTarget\':a0R=>AOt["ensureSessionTarget"](a0R),\'isForeignTargetId\':(a0R,a0S)=>AOt["isForeignTargetId"](a0R,a0S)},',
      '/* shine-be-v2-browser-mcp-route */return await require("./extensions/browser-tab-policy.cjs").resolveMcpBrowserTarget({\'facadeManager\':a0R,\'sessionId\':a0S,\'toolName\':a0U,\'args\':a0W,\'makeForeignTargetError\':__tid=>new Error(p[\'t\']("mainAudit:browser.toolRouting.foreignTarget",{\'targetId\':__tid}))});}var a0Y;if(e6e["has"](a0U))return a0W;const a0Z=await a0R["ensureSessionTarget"](a0S)["catch"](()=>null);return a0Z&&(a0W["target"]={...t6e(a0W["target"])?a0W["target"]:{},\'targetId\':a0Z}),a0W;}({\'ensureSessionPort\':a0R=>AOt["ensure"](a0R),\'ensureSessionTarget\':a0R=>AOt["ensureSessionTarget"](a0R),\'isForeignTargetId\':(a0R,a0S)=>AOt["isForeignTargetId"](a0R,a0S),\'checkTargetAccess\':(a0R,a0S,a0T)=>AOt["checkTargetAccess"](a0R,a0S,a0T)},',
      '/* shine-be-v2-browser-mcp-route */',
      'MCP browser routing redirects unleased external user tab navigates to session tab',
    ],
    // 24. Claude stream_event reports live thinking/tool/non-error text progress to transient-stream-recovery so active recoveries clear promptly and never falsely trip the watchdog
    [
      'const a0Y=a08(a0W),a0Z=a0X["event"],a10="text_delta"===a0Z?.["delta"]?.["type"];a10?a0Y["assistantText"]+=a0Z["delta"]["text"]||\'\':"thinking_delta"===a0Z?.["delta"]?.["type"]&&(a0Y["thinkingText"]+=a0Z["delta"]["thinking"]||\'\'),',
      'const a0Y=a08(a0W),a0Z=a0X["event"],a10="text_delta"===a0Z?.["delta"]?.["type"];a10?a0Y["assistantText"]+=a0Z["delta"]["text"]||\'\':"thinking_delta"===a0Z?.["delta"]?.["type"]&&(a0Y["thinkingText"]+=a0Z["delta"]["thinking"]||\'\'),/* shine-be-v2-claude-stream-progress */require("./extensions/transient-stream-recovery.cjs").observeClaudeStreamEvent(a0W,a0Z,a0Y["assistantText"]),',
      '/* shine-be-v2-claude-stream-progress */',
      'Claude stream_event clears transient recovery immediately on real thinking/tool/text progress',
    ],
    // 25a. K5e.isForeignTargetId recognises both deny_foreign_session and deny_user_tab verdicts
    [
      'async["isForeignTargetId"](a02){return"deny"===await this["checkTargetAccess"](a02,{\'isNavigate\':!0x1});}',
      'async["isForeignTargetId"](a02){/* shine-be-v2-browser-deny-kinds */const __v=await this["checkTargetAccess"](a02,{\'isNavigate\':!0x1});return"deny"===__v||"deny_foreign_session"===__v||"deny_user_tab"===__v;}',
      '/* shine-be-v2-browser-deny-kinds */',
      'K5e.isForeignTargetId handles distinct deny_foreign_session and deny_user_tab verdicts',
    ],
    // 25b. K5e.createTabForUrl filters out ShineAI app/devtools windows (V5e) and non-page targets so browser_new_tab never returns out/renderer/index.html#/browser-window
    [
      'const a08=(await this["fetchTargets"]()[\'catch\'](()=>[]))["filter"](a09=>a09[\'id\']&&!a04["has"](a09[\'id\']));',
      '/* shine-be-v2-browser-newtab-filter */const a08=(await this["fetchTargets"]()[\'catch\'](()=>[]))["filter"](a09=>a09[\'id\']&&!a04["has"](a09[\'id\'])&&(!a09["type"]||"page"===a09["type"])&&!V5e(String(a09["url"]??\'\')));',
      '/* shine-be-v2-browser-newtab-filter */',
      'K5e.createTabForUrl filters out app chrome windows via V5e and non-page targets',
    ],
    // 26a. OpenAiClient.fetchViaNode uses adaptive first-byte timeout (240s for high/xhigh/reasoning models, 120s default) so deep thinking / buffered relays aren't aborted mid-thought
    [
      '["fetchViaNode"](a02,a03,a04,a05=0x0){return new Promise((a06,a07)=>{const bxO=a01,a08=this[\'config\']["timeout"]??0x1d4c0,a09=a03[\'signal\'];',
      '["fetchViaNode"](a02,a03,a04,a05=0x0){return new Promise((a06,a07)=>{/* shine-be-v2-adaptive-fb-timeout */const bxO=a01,a08=require("./extensions/harness-optimization.cjs").resolveFirstByteTimeoutMs({model:this[\'config\']?.["model"],reasoningEffort:this[\'config\']?.["reasoningEffort"],configuredTimeout:this[\'config\']?.["timeout"]}),a09=a03[\'signal\'];',
      '/* shine-be-v2-adaptive-fb-timeout */',
      'OpenAiClient.fetchViaNode uses adaptive first-byte timeout for reasoning models',
    ],
    // 26b. MCPClientBridge (h4e.start) launches pure-JS AgentMCPServer via fast cached system Node (>=18) with seamless fallback to Electron ELECTRON_RUN_AS_NODE=1
    [
      'const a04=new h["StdioClientTransport"]({\'command\':process["execPath"],\'args\':[a02],\'env\':a03,\'cwd\':this["workDir"],\'stderr\':\'pipe\'});a04["onerror"]=a0b=>{const gek=gei;hr["error"]("[MCPClientBridge] Transport error for session "+this["sessionId"]+\':\',a0b);},a04[\'onclose\']=()=>{const gel=gei;hr["info"]("[MCPClientBridge] Transport closed for session "+this["sessionId"]),this["transport"]===a04&&(this["client"]=null,this["transport"]=null);};const a05=a04["stderr"];a05&&a05[\'on\']("data",a0b=>{const gem=gei,a0c=a0b["toString"]()["trim"]();a0c&&hr[\'warn\']("[MCPClientBridge][stderr] "+a0c);});const a06=new h[("Client")]({\'name\':"shineai-openai-api",\'version\':"1.0.0"},{\'capabilities\':{}});hr["info"]("[MCPClientBridge] Starting MCP bridge for session "+this["sessionId"]+" with "+process["execPath"]);try{await a06["connect"](a04),this["client"]=a06,this["transport"]=a04,hr[\'info\']("[MCPClientBridge] Connected MCP bridge for session "+this["sessionId"]);}catch(a0b){throw hr["error"]("[MCPClientBridge] Failed to connect MCP bridge for session "+this["sessionId"]+\':\',a0b),await a04[\'close\']()["catch"](a0c=>{const gen=gei;hr[\'warn\']("[MCPClientBridge] Failed to close transport after startup error for session "+this["sessionId"]+\':\',a0c);}),a0b;}',
      '/* shine-be-v2-mcp-fast-node */const __mcpPerf=require("./extensions/openai-mcp-bridge-perf.cjs"),__mcpSpec=__mcpPerf.resolveFastMcpSpawnSpec(a02,a03),__tryConnect=async __sp=>{const __tr=new h["StdioClientTransport"]({\'command\':__sp.command,\'args\':__sp.args,\'env\':__sp.env,\'cwd\':this["workDir"],\'stderr\':\'pipe\'});__tr["onerror"]=a0b=>{hr["error"]("[MCPClientBridge] Transport error for session "+this["sessionId"]+\':\',a0b);},__tr[\'onclose\']=()=>{hr["info"]("[MCPClientBridge] Transport closed for session "+this["sessionId"]),this["transport"]===__tr&&(this["client"]=null,this["transport"]=null);};const __se=__tr["stderr"];__se&&__se[\'on\']("data",a0b=>{const a0c=a0b["toString"]()["trim"]();a0c&&hr[\'warn\']("[MCPClientBridge][stderr] "+a0c);});const __cl=new h[("Client")]({\'name\':"shineai-openai-api",\'version\':"1.0.0"},{\'capabilities\':{}});hr["info"]("[MCPClientBridge] Starting MCP bridge for session "+this["sessionId"]+" with "+__sp.command+" ("+__sp.kind+")");try{await __cl["connect"](__tr),this["client"]=__cl,this["transport"]=__tr,hr[\'info\']("[MCPClientBridge] Connected MCP bridge for session "+this["sessionId"]);}catch(a0b){await __tr[\'close\']()["catch"](a0c=>{hr[\'warn\']("[MCPClientBridge] Failed to close transport after startup error for session "+this["sessionId"]+\':\',a0c);});throw a0b;}};try{await __tryConnect(__mcpSpec.primary);}catch(a0b){if(__mcpSpec.fallback){hr["warn"]("[MCPClientBridge] Fast "+__mcpSpec.primary.kind+" launch failed for "+this["sessionId"]+", falling back to Electron runtime:",a0b);try{await __tryConnect(__mcpSpec.fallback);}catch(a0fb){throw hr["error"]("[MCPClientBridge] Failed to connect MCP bridge for session "+this["sessionId"]+\':\',a0fb),a0fb;}}else{throw hr["error"]("[MCPClientBridge] Failed to connect MCP bridge for session "+this["sessionId"]+\':\',a0b),a0b;}}',
      '/* shine-be-v2-mcp-fast-node */',
      'MCPClientBridge uses fast system Node launch with automatic Electron fallback',
    ],
    // 26c. OpenAiApiAdapter.ensureMcpBridge deduplicates concurrent pre-warm/sendMessage init and slims direct MCP tools registered in LLM tools[] schema while keeping all handlers executable
    [
      'async["ensureMcpBridge"](a02,a03){const gfr=a7z;if(a03["mcpBridgeInitialized"]||!a03["mcpBridgeConfig"])return;a03["mcpBridgeInitialized"]=!0x0;const {bridgePort:a04,workDir:a05,sessionMode:a06,gatewayEnvVars:a07}=a03["mcpBridgeConfig"];if(!a04)return a03["mcpBridgeInitialized"]=!0x1,hr["warn"]("[OpenAiApiAdapter] AgentBridge not available (port=0), skipping MCP bridge for "+a02+(". Skill/MCP tools will be unavailable this session.")),void this["emitSessionInitData"](a02,a03,{\'warning\':"AgentBridge is unavailable (bridgePort=0), so MCP tools are disabled for this session."});const a08=new h4e(a02,a04,a05,a06,a07);try{await a08[\'start\']();const a09=await a08["listTools"](),a0a=a08["summarizeServers"](a09);a03["toolRegistry"]["registerTools"](a09["map"](a0c=>({\'name\':a0c["name"],\'description\':a0c["description"]||\'\',\'parameters\':a0c["inputSchema"]||{\'type\':"object",\'properties\':{}}})));for(const a0c of a09)h["isToolDisallowed"](a0c["name"],wN(a03["config"])||[])?hr["warn"]("[OpenAiApiAdapter] Skipping disallowed MCP tool handler: "+a0c["name"]):a03["toolExecutor"]["registerHandler"](a0c["name"],async(a0d,a0f)=>{const gfs=gfr,a0g=[];try{return await a08["callTool"](a0c[\'name\'],a0d,a0f?.["signal"],a0g);}finally{a0g["length"]>0x0&&a0f?.["onToolImages"]?.(a0g);}});this["syncContextBudgetEstimates"](a03["contextManager"],a03["systemPromptBuilder"],a03["toolRegistry"]),a03["mcpBridge"]=a08,this["emitSessionInitData"](a02,a03,{\'tools\':a09["map"](a0d=>a0d["name"]),\'mcpServers\':a0a["map"](a0d=>a0d[\'key\'])});const a0b=["search_skills","invoke_skill","search_mcp_tools","call_mcp_tool","list_mcp_servers"][\'filter\'](a0d=>!a09[\'some\'](a0f=>a0f["name"]===a0d));hr[\'info\']("[OpenAiApiAdapter] MCP bridge lazy-started (port="+a04+", mode="+a06+\'):\\x20\'+a09[\'length\']+(" tools loaded for session ")+a02+(a0b["length"]?" — WARN missing critical tools: "+a0b["join"](\',\\x20\'):\'\'));}catch(a0d){a03["mcpBridgeInitialized"]=!0x1,hr["warn"]("[OpenAiApiAdapter] MCP bridge lazy-init failed for "+a02+(" (will retry on next message):"),a0d),a08&&a08[\'shutdown\']()["catch"](()=>{}),a03["mcpBridge"]=null,this["emitSessionInitData"](a02,a03,{\'warning\':"MCP bridge initialization failed for this turn; MCP tools are temporarily unavailable and will retry on the next message."});}}',
      '/* shine-be-v2-mcp-slim-dedupe */async["ensureMcpBridge"](a02,a03){const gfr=a7z,__mcpPerf=require("./extensions/openai-mcp-bridge-perf.cjs");if(!a03||a03["mcpBridgeCancelled"]||!a03["mcpBridgeConfig"])return;return __mcpPerf.dedupeMcpBridgeInit(a03,async()=>{if(a03["mcpBridgeInitialized"]||a03["mcpBridgeCancelled"])return;a03["mcpBridgeInitialized"]=!0x0;const {bridgePort:a04,workDir:a05,sessionMode:a06,gatewayEnvVars:a07}=a03["mcpBridgeConfig"];if(!a04)return a03["mcpBridgeInitialized"]=!0x1,hr["warn"]("[OpenAiApiAdapter] AgentBridge not available (port=0), skipping MCP bridge for "+a02+(". Skill/MCP tools will be unavailable this session.")),void this["emitSessionInitData"](a02,a03,{\'warning\':"AgentBridge is unavailable (bridgePort=0), so MCP tools are disabled for this session."});const a08=new h4e(a02,a04,a05,a06,a07);try{await a08[\'start\']();if(a03["mcpBridgeCancelled"])return void(await a08["shutdown"]()["catch"](()=>{}));const a09=await a08["listTools"]();if(a03["mcpBridgeCancelled"])return void(await a08["shutdown"]()["catch"](()=>{}));const a0a=a08["summarizeServers"](a09),__slim=__mcpPerf.filterDirectMcpToolsForOpenAi(a09,{sessionMode:a06,config:a03["config"]});a03["toolRegistry"]["registerTools"](__slim.directTools["map"](a0c=>({\'name\':a0c["name"],\'description\':a0c["description"]||\'\',\'parameters\':a0c["inputSchema"]||{\'type\':"object",\'properties\':{}}})));for(const a0c of a09)h["isToolDisallowed"](a0c["name"],wN(a03["config"])||[])?hr["warn"]("[OpenAiApiAdapter] Skipping disallowed MCP tool handler: "+a0c["name"]):a03["toolExecutor"]["registerHandler"](a0c["name"],async(a0d,a0f)=>{const gfs=gfr,a0g=[];try{return await a08["callTool"](a0c[\'name\'],a0d,a0f?.["signal"],a0g);}finally{a0g["length"]>0x0&&a0f?.["onToolImages"]?.(a0g);}});this["syncContextBudgetEstimates"](a03["contextManager"],a03["systemPromptBuilder"],a03["toolRegistry"]),a03["mcpBridge"]=a08,this["emitSessionInitData"](a02,a03,{\'tools\':a09["map"](a0d=>a0d["name"]),\'mcpServers\':a0a["map"](a0d=>a0d[\'key\'])});const a0b=["search_skills","invoke_skill","search_mcp_tools","call_mcp_tool","list_mcp_servers"][\'filter\'](a0d=>!a09[\'some\'](a0f=>a0f["name"]===a0d));hr[\'info\']("[OpenAiApiAdapter] MCP bridge ready (port="+a04+", mode="+a06+\'):\\x20\'+__slim.directTools["length"]+"/"+a09[\'length\']+(" direct tools for session ")+a02+(__slim.hiddenCount>0?" ("+__slim.hiddenCount+" via search_mcp_tools)":"")+(a0b["length"]?" — WARN missing critical tools: "+a0b["join"](\',\\x20\'):\'\'));}catch(a0d){a03["mcpBridgeInitialized"]=!0x1,hr["warn"]("[OpenAiApiAdapter] MCP bridge init failed for "+a02+(" (will retry on next message):"),a0d),a08&&a08[\'shutdown\']()["catch"](()=>{}),a03["mcpBridge"]=null,this["emitSessionInitData"](a02,a03,{\'warning\':"MCP bridge initialization failed for this turn; MCP tools are temporarily unavailable and will retry on the next message."});}});}',
      '/* shine-be-v2-mcp-slim-dedupe */',
      'OpenAiApiAdapter.ensureMcpBridge deduplicates concurrent init and slims direct MCP tool schemas',
    ],
    // 26d. OpenAiApiAdapter.startSession kicks off non-blocking background MCP bridge pre-warm for interactive sessions without an immediate initialPrompt
    [
      'a0k&&delete a04["initialPrompt"];}else a0h["status"]="waiting_input",this["emit"]("status-change",a02,"waiting_input");}',
      'a0k&&delete a04["initialPrompt"];}else a0h["status"]="waiting_input",this["emit"]("status-change",a02,"waiting_input"),/* shine-be-v2-mcp-prewarm */require("./extensions/openai-mcp-bridge-perf.cjs").scheduleMcpBridgePrewarm(this,a02,a0h,{disableAllTools:__noTools});}',
      '/* shine-be-v2-mcp-prewarm */',
      'OpenAiApiAdapter.startSession schedules background MCP bridge pre-warming',
    ],
    // 26e. OpenAiApiAdapter.terminateSession cancels any in-flight MCP bridge pre-warm before shutdown
    [
      'this["settlePendingAskQuestion"](a02,"会话已结束，用户未回答本题。"),a03["mcpBridge"])try{await a03["mcpBridge"]["shutdown"]();}',
      'this["settlePendingAskQuestion"](a02,"会话已结束，用户未回答本题。"),/* shine-be-v2-mcp-cancel-term */require("./extensions/openai-mcp-bridge-perf.cjs").cancelMcpBridgePrewarm(a03),a03["mcpBridge"])try{await a03["mcpBridge"]["shutdown"]();}',
      '/* shine-be-v2-mcp-cancel-term */',
      'OpenAiApiAdapter.terminateSession cancels in-flight MCP bridge pre-warming',
    ],
    // 26f. OpenAiApiAdapter.cleanupAll cancels any in-flight MCP bridge pre-warm before shutdown
    [
      'a03["permissionGuard"]["cancelPending"](),a03["mcpBridge"]&&a03["mcpBridge"]["shutdown"]()["catch"](()=>{});}catch(a04){hr["error"]("[OpenAiApiAdapter] Error cleaning up session "+a02+\':\',a04);}this["sessions"]["clear"]();}',
      'a03["permissionGuard"]["cancelPending"](),/* shine-be-v2-mcp-cancel-clean */require("./extensions/openai-mcp-bridge-perf.cjs").cancelMcpBridgePrewarm(a03),a03["mcpBridge"]&&a03["mcpBridge"]["shutdown"]()["catch"](()=>{});}catch(a04){hr["error"]("[OpenAiApiAdapter] Error cleaning up session "+a02+\':\',a04);}this["sessions"]["clear"]();}',
      '/* shine-be-v2-mcp-cancel-clean */',
      'OpenAiApiAdapter.cleanupAll cancels in-flight MCP bridge pre-warming',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchBackendV2Files(baseRoot = root) {
  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const res = patchBackendV2Main(fs.readFileSync(mainFile, 'utf8'));
  if (res.changed) fs.writeFileSync(mainFile, res.source, 'utf8');
  return { mainChanged: res.changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchBackendV2Files(), null, 2));
}
