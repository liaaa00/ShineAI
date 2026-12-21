import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Wires `src/main/extensions/harness-optimization.cjs` into `src/main/index.js`:
// 1. ApiClient: auto-enable prompt `cache_control` on OpenRouter/Anthropic/Claude endpoints.
// 2. ContextManager: cache-preserving age-tiered tool-result compaction + superseded read_file
//    pruning + ReadLedger compatibility (`hasIntactToolResult` checks `isCompactedToolStub`).
// 3. AgentLoop:
//    - Add `view_image` to early streaming read-only tool executions (`w2e`).
//    - Use conflict-free parallel wave scheduling (`runToolBatchSmart`) so parallel reads and
//      distinct-file writes run concurrently while `write_file` -> `bash` and same-file edits stay ordered.
//    - Sanitize ANSI/progress-bar noise from bash outputs before adding to context.

const M_CACHE_CTRL = '/* shine-harness-cache-control-v1 */';
const M_INTACT = '/* shine-harness-intact-check-v1 */';
const M_COMPRESS = '/* shine-harness-smart-compress-v1 */';
const M_EARLY_TOOLS = '/* shine-harness-early-tools-v1 */';
const M_WAVE_EXEC = '/* shine-harness-wave-exec-v1 */';
const M_SANITIZE_OUT = '/* shine-harness-sanitize-out-v1 */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  if (source.indexOf(from) === -1 || source.indexOf(from) !== source.lastIndexOf(from)) {
    throw new Error(`Harness optimization anchor changed: ${label}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchHarnessOptimizationMain(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      'this["config"]={\'maxTokens\':0x1000,\'temperature\':0x0,\'timeout\':0x1d4c0,\'streamIdleTimeout\':/* shine-stream-idle-default-v1 */require("./extensions/openai-stream-recovery.cjs").DEFAULT_STREAM_IDLE_TIMEOUT_MS,\'maxRetries\':0x3,...a02},',
      `this["config"]={'maxTokens':0x1000,'temperature':0x0,'timeout':0x1d4c0,'streamIdleTimeout':/* shine-stream-idle-default-v1 */require("./extensions/openai-stream-recovery.cjs").DEFAULT_STREAM_IDLE_TIMEOUT_MS,'maxRetries':0x3,...a02},${M_CACHE_CTRL}this["disableCacheControl"]=!require("./extensions/harness-optimization.cjs").shouldEnableCacheControl(this["config"]["baseUrl"],this["config"]["model"]),`,
      M_CACHE_CTRL,
      'ApiClient smart cache_control enablement',
    ],
    [
      '["hasIntactToolResult"](a02){const g9Q=a7z;return this["messages"]["some"](a03=>"tool"===a03["role"]&&a03["tool_call_id"]===a02&&"string"==typeof a03["content"]&&a03["content"]["length"]<=0x2710);}',
      `["hasIntactToolResult"](a02){${M_INTACT}const g9Q=a7z,__ho=require("./extensions/harness-optimization.cjs");return this["messages"]["some"](a03=>"tool"===a03["role"]&&a03["tool_call_id"]===a02&&"string"==typeof a03["content"]&&a03["content"]["length"]<=0x2710&&!__ho.isCompactedToolStub(a03["content"]));}`,
      M_INTACT,
      'ContextManager hasIntactToolResult respects compacted stubs',
    ],
    [
      '["getCompressedMessages"](a02){const g9X=a7z;this["_lastCompaction"]=null;let a03=LV(this["compressToolResults"](this["getMaterializedMessages"]()))[\'messages\'];',
      `["getCompressedMessages"](a02){${M_COMPRESS}const g9X=a7z;this["_lastCompaction"]=null;const __ho=require("./extensions/harness-optimization.cjs"),__mat=this["getMaterializedMessages"](),__smart=__ho.compressToolResultsSmart(__mat,{'freezePrefix':!!a02?.["freezePrefix"]});if(__smart["shouldCommitCheckpoint"]){__ho.commitCompactedToolContents(this,__smart["messages"]);}let a03=LV(__smart["changed"]?this["cloneMessages"](__smart["messages"]):this["cloneMessages"](__mat))['messages'];`,
      M_COMPRESS,
      'ContextManager cache-preserving smart tool result compaction',
    ],
    [
      'const w2e=new Set(["read_file",\'glob\',"grep","web_search"])',
      `const w2e=new Set(["read_file",'glob',"grep","web_search","view_image"])${M_EARLY_TOOLS}`,
      M_EARLY_TOOLS,
      'AgentLoop early streaming read-only tools include view_image',
    ],
    [
      'if(await this["runToolsWithConcurrency"](a0h,0x14,a0m),this["aborted"])return;',
      `${M_WAVE_EXEC}if(await require("./extensions/harness-optimization.cjs").runToolBatchSmart(a0h,0x14,a0m,()=>this["aborted"]),this["aborted"])return;`,
      M_WAVE_EXEC,
      'AgentLoop conflict-free parallel tool wave scheduling',
    ],
    [
      'for(let a0E=0x0;a0E<a0h[\'length\'];a0E++){const a0F=a0i[a0E];a0F&&this["contextManager"]["addMessage"]({\'role\':"tool",\'tool_call_id\':a0F["toolCall"][\'id\'],\'content\':this["applyReadLedger"](a0F)});}',
      `${M_SANITIZE_OUT}for(let a0E=0x0;a0E<a0h['length'];a0E++){const a0F=a0i[a0E];if(a0F){const __san=require("./extensions/harness-optimization.cjs").sanitizeToolOutputForContext(a0F["toolName"],this["applyReadLedger"](a0F));this["contextManager"]["addMessage"]({'role':"tool",'tool_call_id':a0F["toolCall"]['id'],'content':__san});}}`,
      M_SANITIZE_OUT,
      'AgentLoop sanitize bash output noise before context ingestion',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchHarnessOptimization() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainPath = path.join(root, 'src/main/index.js');
  const res = patchHarnessOptimizationMain(fs.readFileSync(mainPath, 'utf8'));
  if (res.changed) fs.writeFileSync(mainPath, res.source);
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchHarnessOptimization() ? 'patched harness optimization' : 'already patched');
}
