import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Harden OpenAI-compatible tool-call JSON handling and Claude loop-guard diagnostics in `src/main/index.js`:
// 1. `DV()` SSE tool_call accumulator: when a buggy relay reuses the same `index` for a new `id`,
//    archive the prior call at a deterministic numeric sub-index (`index - 1/(seq+1)`) instead of
//    concatenating two JSON objects into one unparseable string.
// 2. `AgentLoop` main parse, early tool execution parse, and readLedger parse: use unified
//    `tool-json-repair.cjs` (`parseToolArgumentsJson`) instead of raw `JSON.parse`, and attach
//    an actionable split-Write / backslash hint when arguments are genuinely truncated.
// 3. `AIRouter` tool argument parse: use `parseToolArgumentsJson`.
// 4. `ClaudeToolLoopGuard` tripped assistant notice: accurately mention both concatenated tool JSON
//    and oversized truncated `Write` payloads.

const MARKER_DV = '/* shine-openai-tool-index-split */';
const MARKER_AGENT_LOOP_MAIN = '/* shine-agent-loop-json-repair-v2 */';
const MARKER_AGENT_LOOP_EARLY = '/* shine-agent-loop-early-json-repair */';
const MARKER_AGENT_LOOP_LEDGER = '/* shine-agent-loop-ledger-json-repair */';
const MARKER_AI_ROUTER = '/* shine-ai-router-json-repair */';
const MARKER_LOOP_GUARD_MSG = '/* shine-claude-loop-guard-msg */';

function replaceUnique(source, fromList, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const candidates = Array.isArray(fromList) ? fromList : [fromList];
  for (const from of candidates) {
    const idx = source.indexOf(from);
    if (idx !== -1 && idx === source.lastIndexOf(from)) {
      return { source: source.replace(from, () => to), changed: true };
    }
  }
  throw new Error(`Tool JSON resilience anchor changed: ${label}`);
}

export function patchToolJsonResilienceSource(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      `function DV(a02,a03,a04){const bw4=a7z,a05=a02["get"](a03["index"]);if(a05)`,
      `function DV(a02,a03,a04){${MARKER_DV}const bw4=a7z;let a05=a02["get"](a03["index"]);if(a05&&a03["id"]&&a05["id"]&&a03["id"]!==a05["id"]&&(a05["arguments"]||a05["name"])){let aSeq=1;while(a02["has"](a03["index"]-1/(aSeq+1)))aSeq+=1;a02["set"](a03["index"]-1/(aSeq+1),a05);a02["delete"](a03["index"]);a05=void 0x0;}if(a05)`,
      MARKER_DV,
      'DV() OpenAI SSE reused tool_call index split',
    ],
    [
      [
        `let a0H,a0I;try{a0H=shineNormalizeGatewayInput(a0E,JSON["parse"](a0F||'{}'));}catch(a0M){const a0N=a0F["length"]>0xc8?a0F["slice"](0x0,0xc8)+'…':a0F,a0O=a0M instanceof Error?a0M['message']:String(a0M);return hr["warn"]("[AgentLoop] Failed to parse tool arguments for "+a0E+':',a0N),this["emit"]("tool_use_start",{'toolName':a0E,'toolInput':{'_rawArguments':a0N},'toolUseId':a0C['id']}),a0G("Failed to parse tool arguments as JSON: "+a0O+("\\nRaw arguments preview: ")+a0N,!0x0),void(a0k=!0x0);}`,
        `let a0H,a0I;try{/* shine-agent-loop-json-repair */a0H=shineNormalizeGatewayInput(a0E,require("./extensions/tool-json-repair.cjs").parseToolArgumentsJson(a0F));}catch(a0M){const a0N=a0F["length"]>0xc8?a0F["slice"](0x0,0xc8)+'…':a0F,a0O=a0M instanceof Error?a0M['message']:String(a0M),a0Hint=require("./extensions/tool-json-repair.cjs").formatToolJsonErrorHint(a0E,a0F,a0M);return hr["warn"]("[AgentLoop] Failed to parse tool arguments for "+a0E+':',a0N),this["emit"]("tool_use_start",{'toolName':a0E,'toolInput':{'_rawArguments':a0N},'toolUseId':a0C['id']}),a0G("Failed to parse tool arguments as JSON: "+a0O+("\\nRaw arguments preview: ")+a0N+a0Hint,!0x0),void(a0k=!0x0);}`,
      ],
      `let a0H,a0I;try{a0H=shineNormalizeGatewayInput(a0E,JSON["parse"](a0F||'{}'));if("string"==typeof a0H)a0H=shineNormalizeGatewayInput(a0E,require("./extensions/tool-json-repair.cjs").parseToolArgumentsJson(a0H));}catch(a0M){${MARKER_AGENT_LOOP_MAIN}let a0Repaired=!0x1;try{a0H=shineNormalizeGatewayInput(a0E,require("./extensions/tool-json-repair.cjs").parseToolArgumentsJson(a0F));a0Repaired=!0x0;}catch{}if(!a0Repaired){const a0N=a0F["length"]>0xc8?a0F["slice"](0x0,0xc8)+'…':a0F,a0O=a0M instanceof Error?a0M['message']:String(a0M),a0Hint=require("./extensions/tool-json-repair.cjs").formatToolJsonErrorHint(a0E,a0F,a0M);return hr["warn"]("[AgentLoop] Failed to parse tool arguments for "+a0E+':',a0N),this["emit"]("tool_use_start",{'toolName':a0E,'toolInput':{'_rawArguments':a0N},'toolUseId':a0C['id']}),a0G("Failed to parse tool arguments as JSON: "+a0O+("\\nRaw arguments preview: ")+a0N+a0Hint,!0x0),void(a0k=!0x0);}}`,
      MARKER_AGENT_LOOP_MAIN,
      'AgentLoop main tool argument JSON repair',
    ],
    [
      `let a03;try{a03=JSON["parse"](a02["arguments"]||'{}');}catch{return;}const a04=new AbortController();this["earlyToolAbortControllers"]["set"](a02['id'],a04);`,
      `let a03;try{${MARKER_AGENT_LOOP_EARLY}a03=require("./extensions/tool-json-repair.cjs").parseToolArgumentsJson(a02["arguments"]);}catch{return;}const a04=new AbortController();this["earlyToolAbortControllers"]["set"](a02['id'],a04);`,
      MARKER_AGENT_LOOP_EARLY,
      'AgentLoop early tool argument JSON repair',
    ],
    [
      `let a03;try{const a04=JSON["parse"](a02['toolCall']["function"]["arguments"]||'{}');a03=this["readLedger"]['apply'](a02["toolName"],a04,a02["toolCall"]['id'],`,
      `let a03;try{${MARKER_AGENT_LOOP_LEDGER}const a04=require("./extensions/tool-json-repair.cjs").parseToolArgumentsJson(a02['toolCall']["function"]["arguments"]);a03=this["readLedger"]['apply'](a02["toolName"],a04,a02["toolCall"]['id'],`,
      MARKER_AGENT_LOOP_LEDGER,
      'AgentLoop readLedger JSON repair',
    ],
    [
      `try{a0q=JSON["parse"](a0n["function"]["arguments"]);}catch(a0r){console["error"]("[AIRouter] 工具 "+a0n["function"]['name']+" 参数解析失败:",a0r['message'],`,
      `try{${MARKER_AI_ROUTER}a0q=require("./extensions/tool-json-repair.cjs").parseToolArgumentsJson(a0n["function"]["arguments"]);}catch(a0r){console["error"]("[AIRouter] 工具 "+a0n["function"]['name']+" 参数解析失败:",a0r['message'],`,
      MARKER_AI_ROUTER,
      'AIRouter tool argument JSON repair',
    ],
    [
      `"工具调用参数 JSON 连续 "+__lg["count"]+" 次解析失败（常见于模型或中转端将多个调用拼成一个 JSON），已自动熔断停止重试，避免死循环。请重试或更换支持并发工具调用的模型。"`,
      `${MARKER_LOOP_GUARD_MSG}"工具调用参数 JSON 连续 "+__lg["count"]+" 次解析失败（常见于中转端拼接多个工具 JSON，或单次 Write 文件过大被截断），已自动熔断停止重试。建议重试并要求模型将大文件拆分为小骨架写入 + 分段 Edit，或切换稳定的模型/中转。"`,
      MARKER_LOOP_GUARD_MSG,
      'ClaudeToolLoopGuard clearer truncation + concatenation notice',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchToolJsonResilience() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainPath = path.join(root, 'src/main/index.js');
  const res = patchToolJsonResilienceSource(fs.readFileSync(mainPath, 'utf8'));
  if (res.changed) fs.writeFileSync(mainPath, res.source);
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchToolJsonResilience() ? 'patched tool JSON resilience' : 'already patched');
}
