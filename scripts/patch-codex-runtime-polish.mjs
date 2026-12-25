import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Wires Track B (Codex runtime polish + Butler memory-eval pre-filter + no-tool one-shot)
// cleanly and idempotently into `src/main/index.js`:
// 1. Version-aware `[agents].enabled = false` (Codex >= 0.150.0) and skip duplicate eager
//    `relay-image` / `relay-video` Codex MCP child processes when `shineai-agent` gateway
//    already serves them lazily on demand.
// 2. Quiet benign Codex 0.151–0.172 informational notifications.
// 3. Non-blocking async CODEX_HOME cleanup with Windows SQLite lock backoff retries
//    (eliminates both `EPERM goals_1.sqlite` warnings and EventLoop `rmSync` stalls).
// 4. Butler `user_input` automatic memory-evaluation pre-filter + zero-tool schema for
//    internal `memory-eval-*` one-shot calls (~2,894 tokens saved per call).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const M_CODEX_TOML = '/* shine-codex-polish-toml */';
const M_CODEX_NOTIFY = '/* shine-codex-polish-notify */';
const M_CODEX_CLEANUP = '/* shine-codex-polish-async-cleanup */';
const M_CODEX_GC = '/* shine-codex-polish-async-gc */';
const M_MEM_PREFILTER = '/* shine-mem-eval-prefilter */';
const M_OAI_NOTOOLS_CTOR = '/* shine-oai-oneshot-notools-ctor */';
const M_OAI_NOTOOLS_GET = '/* shine-oai-oneshot-notools-get */';
const M_OAI_NOTOOLS_START = '/* shine-oai-oneshot-notools-start */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Codex runtime polish anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchCodexRuntimePolishMain(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Codex config.toml: version-aware [agents].enabled=false + lazy gateway dedupe for relay-image / relay-video
    [
      'const a11=ve["readFileSync"](a0P,\'utf-8\');let a12=$N(a11,a0O);if(a0Q){',
      `${M_CODEX_TOML}const __polish=require("./extensions/codex-runtime-polish.cjs");const a11=ve["readFileSync"](a0P,'utf-8');let a12=__polish.upgradeCodexSingleTrackConfig($N(a11,a0O),{codexCommand:a06});const __skipRelayImg=Boolean(a0Q)&&__polish.hasGatewayServerInCodexToml(a12,a0O);if(a0Q&&!__skipRelayImg){`,
      M_CODEX_TOML,
      'Codex config.toml single-track upgrade and lazy relay-image dedupe',
    ],
    [
      'const a13="relay-video",a14=this["resolveRelayVideoConfig"](a03);if(a12=$N(a12,a13),a14){',
      'const a13="relay-video",a14=this["resolveRelayVideoConfig"](a03);const __skipRelayVid=Boolean(a14)&&__polish.hasGatewayServerInCodexToml(a12,a13);if(a12=$N(a12,a13),a14&&!__skipRelayVid){',
      'const __skipRelayVid=Boolean(a14)&&__polish.hasGatewayServerInCodexToml(a12,a13);',
      'Codex config.toml lazy relay-video dedupe',
    ],
    [
      'a12!==a11&&(ve["writeFileSync"](a0P,a12,"utf-8"),console["warn"]("[CodexAdapter] relay-image MCP "+(a0Q?"injected ("+a0Q["source"]+\')\':"removed")+(" for session ")+a02));',
      'a12!==a11&&(ve["writeFileSync"](a0P,a12,"utf-8"),(a0Q&&!__skipRelayImg)&&console["warn"]("[CodexAdapter] relay-image MCP injected ("+a0Q["source"]+\') for session \'+a02));',
      '(a0Q&&!__skipRelayImg)&&console["warn"]("[CodexAdapter] relay-image MCP injected',
      'CodexAdapter only logs relay-image injection when actually injected',
    ],
    // 2. Quiet benign Codex 0.151-0.172 informational notifications
    // Keep `const a08=this["notificationHandlers"][a03];a08?a08(a02,a05,a07,a04)` intact for patch-transient-recovery idempotency.
    [
      'const a08=this["notificationHandlers"][a03];a08?a08(a02,a05,a07,a04):(console["warn"]("[CodexAdapter]["+a02+("] Unhandled notification: ")+a03,JSON["stringify"](a04)[\'slice\'](0x0,0x12c)),this["emitGenericActivity"](a02,a05,a07,a03,a04));',
      `const a08=this["notificationHandlers"][a03];a08?a08(a02,a05,a07,a04):${M_CODEX_NOTIFY}require("./extensions/codex-runtime-polish.cjs").isBenignCodexNotification(a03,a04)?void 0x0:(console["warn"]("[CodexAdapter]["+a02+("] Unhandled notification: ")+a03,JSON["stringify"](a04)['slice'](0x0,0x12c)),this["emitGenericActivity"](a02,a05,a07,a03,a04));`,
      M_CODEX_NOTIFY,
      'CodexAdapter quiet benign informational notifications',
    ],
    // 3a. Non-blocking async CODEX_HOME cleanup with backoff retries
    [
      'static["cleanupCodexHomeDir"](a02){const a03=a04=>{',
      `static["cleanupCodexHomeDir"](a02){${M_CODEX_CLEANUP}void require("./extensions/codex-runtime-polish.cjs").scheduleAsyncCodexHomeCleanup(a02,{tempPrefix:GM,tmpRoot:ye["tmpdir"]()});return;const a03=a04=>{`,
      M_CODEX_CLEANUP,
      'MCPConfigGenerator async cleanupCodexHomeDir',
    ],
    // 3b. Non-blocking periodic Codex HOME orphan GC (prevents EventLoopWatchdog stalls)
    [
      'cP["cleanupOrphanCodexHomes"]({\'activeSessionIds\':a18}),console["warn"]("[init] Codex HOME orphan GC: took="+(Date["now"]()-a17)+("ms, liveSessions=")+a18[\'size\']);',
      `${M_CODEX_GC}void require("./extensions/codex-runtime-polish.cjs").cleanupOrphanCodexHomesAsync({activeSessionIds:a18,activeHomes:[...zM.values()],tempPrefix:GM,tmpRoot:ye["tmpdir"](),imagesRoot:FM()}).then(r=>{if(r.removed.length>0)console["info"]("[init] Codex HOME orphan GC: removed="+r.removed.length+", took="+(Date["now"]()-a17)+"ms, liveSessions="+a18['size']);}).catch(e=>console["warn"]("[init] Codex HOME orphan GC failed:",e));`,
      M_CODEX_GC,
      'Non-blocking async Codex HOME orphan GC',
    ],
    // 4. Butler automatic user_input memory evaluation pre-filter
    [
      '(a0b?a0a["length"]>0x0&&a0a["length"]<0x7d0:a0a["length"]>0xa&&a0a["length"]<0x7d0)&&(a0b||this["extractPreferenceSignals"]([{\'role\':"user",\'content\':a0a}])[\'length\']>0x0)&&this["triggerMemoryEvaluation"](',
      `${M_MEM_PREFILTER}(a0b?a0a["length"]>0x0&&a0a["length"]<0x7d0:a0a["length"]>0xa&&a0a["length"]<0x7d0)&&(a0b||this["extractPreferenceSignals"]([{'role':"user",'content':a0a}])['length']>0x0)&&require("./extensions/memory-eval-filter.cjs").shouldRunAutoUserInputMemoryEval(a0a,{explicitRemember:a0b})&&this["triggerMemoryEvaluation"](`,
      M_MEM_PREFILTER,
      'Butler user_input auto memory evaluation pre-filter',
    ],
    // 5a. OpenAiApiAdapter T2e: support disableAllTools for internal no-tool one-shot calls
    [
      'this["isAskUserQuestionEnabled"]=a03["isAskUserQuestionEnabled"];}',
      `this["isAskUserQuestionEnabled"]=a03["isAskUserQuestionEnabled"];${M_OAI_NOTOOLS_CTOR}this["disableAllTools"]=Boolean(a03["disableAllTools"]);}`,
      M_OAI_NOTOOLS_CTOR,
      'T2e constructor supports disableAllTools',
    ],
    [
      '["getToolDefinitions"](){const gcR=a7z,',
      `["getToolDefinitions"](){${M_OAI_NOTOOLS_GET}if(this["disableAllTools"])return[];const gcR=a7z,`,
      M_OAI_NOTOOLS_GET,
      'T2e getToolDefinitions returns empty array when disableAllTools is true',
    ],
    [
      'a0b=this["resolveWebSearchConfig"](a04),a0c=new T2e(a0a,{\'webSearch\':a0b,\'disallowedTools\':a07,\'isAskUserQuestionEnabled\':()=>this["isAskUserQuestionEnabled"]()}),',
      `${M_OAI_NOTOOLS_START}__noTools=require("./extensions/memory-eval-filter.cjs").shouldDisableToolsForOneShot(a02,a04),a0b=__noTools?null:this["resolveWebSearchConfig"](a04),a0c=new T2e(a0a,{'webSearch':a0b,'disallowedTools':a07,'disableAllTools':__noTools,'isAskUserQuestionEnabled':()=>this["isAskUserQuestionEnabled"]()}),`,
      M_OAI_NOTOOLS_START,
      'OpenAiApiAdapter disables workspace tools for internal memory-eval one-shot calls',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchCodexRuntimePolishFiles(baseRoot = root) {
  const mainPath = path.join(baseRoot, 'src/main/index.js');
  const res = patchCodexRuntimePolishMain(fs.readFileSync(mainPath, 'utf8'));
  if (res.changed) fs.writeFileSync(mainPath, res.source, 'utf8');
  return res.changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(patchCodexRuntimePolishFiles() ? 'patched codex runtime polish' : 'already patched');
}
