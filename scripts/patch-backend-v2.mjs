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
