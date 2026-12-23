import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Resilience v8 fixes for 6 user-reported runtime issues:
// 1. Memory injection hygiene: never dump `<memory-tools>` into `initialPrompt`
//    (visible user bubble), skip `<memory-tools>` on `web-llm` and internal
//    one-shot sessions, and deduplicate if already present.
// 2. Butler `resolveEvalProviderId`: never inherit `web-llm` for background
//    memory evaluation so background tasks cannot hijack active browser tabs.
// 3. ClaudeSdkAdapter watchdog recovery race:
//    - Stale `consumeStream` exits/catches must not kill the replacement stream's
//      watchdog/heartbeat/startup timers.
//    - Re-arm the watchdog immediately after `attemptStreamRecovery` /
//      `rebuildFreshPipelineAndSend` enqueues the recovery nudge so stalled
//      recovery attempts escalate cleanly (1/3 -> 2/3 -> 3/3 -> abandon) instead
//      of hanging indefinitely.
// 4. Windows shell encoding & Python Store stub diagnostics:
//    - Prepend UTF-8 output encoding in PowerShell `-EncodedCommand` (`K1e`).
//    - Decode built-in `bash` (`X1e`) stdout/stderr via `shell-encoding.cjs`
//      (UTF-8 with GBK fallback on Windows) so PowerShell Chinese errors never
//      turn into replacement-char mojibake.
//    - Normalize Windows PATH (`WindowsApps` deprioritized, `PYTHONUTF8=1`) in
//      both built-in `bash` (`a2e`) and `ClaudeSdkAdapter.ensureWindowsShellEnv`.
//    - Append clear diagnostic hints for `Exit code 49` / `9009` Windows Store
//      Python stub failures and `cmd.exe` `mkdir -p` syntax errors.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Resilience v8 anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchResilienceV8Main(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Memory injection: never pollute initialPrompt; skip web-llm & internal sessions; dedup.
    [
      'try{if(this["butlerMemoryProvider"]){const a0F=this["butlerMemoryProvider"]["getMemoryContext"](a0d["name"]||\'\',a03["initialPrompt"],a03["workingDirectory"],a0d[\'id\']);if(a0F){if(void 0x0!==a0y["systemPrompt"]){if(a0z=a0F,"string"==typeof a0y["systemPrompt"])a0y["systemPrompt"]=a0F+\'\\x0a\\x0a\'+a0y["systemPrompt"];else{const a0G=a0y["systemPrompt"];a0y["systemPrompt"]={...a0G,\'append\':a0F+\'\\x0a\\x0a\'+(a0G["append"]||\'\')};}}else a0y["initialPrompt"]=a0F+"\\n\\n---\\n\\n"+(a0y["initialPrompt"]||\'\');}}}catch(a0H)',
      'try{if(this["butlerMemoryProvider"]&&"web-llm"!==a09?.["adapterType"]&&"web-llm"!==a09?.[\'id\']&&!a03?.["internal"]){/* shine-v8-memory-no-user-pollute */const a0F=this["butlerMemoryProvider"]["getMemoryContext"](a0d["name"]||\'\',a03["initialPrompt"],a03["workingDirectory"],a0d[\'id\']);if(a0F){a0z=a0F;if(void 0x0!==a0y["systemPrompt"]){if("string"==typeof a0y["systemPrompt"])a0y["systemPrompt"]["includes"]("<memory-tools>")||(a0y["systemPrompt"]=a0F+\'\\x0a\\x0a\'+a0y["systemPrompt"]);else{const a0G=a0y["systemPrompt"],__prevApp=a0G["append"]||\'\';a0y["systemPrompt"]=__prevApp["includes"]("<memory-tools>")?a0G:{...a0G,\'append\':a0F+\'\\x0a\\x0a\'+__prevApp};}}else a0y["systemPrompt"]=a0F;}}}catch(a0H)',
      '/* shine-v8-memory-no-user-pollute */',
      'memory injection avoids user initialPrompt and skips web-llm/internal',
    ],

    // 2. Butler resolveEvalProviderId skips web-llm so background memory evals never hijack browser tabs.
    [
      '["resolveEvalProviderId"](a02){const b4f=a7z,a03=a07=>{const b4d=a01;if("string"==typeof a07)return a07["trim"]()||void 0x0;},a04=a03(this["memoryEvalProviderId"]);if(a04)return a04;const a05=a03(a02?.["metadata"]?.["providerId"])||a03(a02?.["providerId"]);if(a05)return a05;const a06=a03(a02?.["sessionId"])||a03(a02?.[\'metadata\']?.["sessionId"]);if(a06&&this["sessionManager"]?.["getSession"])try{const a07=this["sessionManager"]["getSession"](a06),a08=a03(a07?.["provider"]?.[\'id\'])||a03(a07?.["config"]?.["providerId"]);if(a08)return a08;}catch{}return a03(this["memoryProviderId"]);}',
      '["resolveEvalProviderId"](a02){/* shine-v8-eval-skip-web-llm */const b4f=a7z,a03=a07=>{const b4d=a01;if("string"==typeof a07){const __v=a07["trim"]();if(__v&&"web-llm"!==__v)return __v;}},a04=a03(this["memoryEvalProviderId"]);if(a04)return a04;const a05=a03(a02?.["metadata"]?.["providerId"])||a03(a02?.["providerId"]);if(a05)return a05;const a06=a03(a02?.["sessionId"])||a03(a02?.[\'metadata\']?.["sessionId"]);if(a06&&this["sessionManager"]?.["getSession"])try{const a07=this["sessionManager"]["getSession"](a06);if("web-llm"!==a07?.["provider"]?.["adapterType"]&&"web-llm"!==a07?.["config"]?.["adapterType"]){const a08=a03(a07?.["provider"]?.[\'id\'])||a03(a07?.["config"]?.["providerId"]);if(a08)return a08;}}catch{}return a03(this["memoryProviderId"]);}',
      '/* shine-v8-eval-skip-web-llm */',
      'Butler resolveEvalProviderId skips web-llm',
    ],

    // 3a. Guard consumeStream normal exit against stale streams killing active recovery watchdog.
    [
      'if(a0c(a0V),a0A(a0V),a0N(a0V),a0z(a0V),a02["softAbortSessions"]["has"](a0V))return hr["info"]("[ClaudeSdkAdapter] Soft abort detected after normal loop exit for "+a0V),void a02["handleSoftAbortCleanup"](a0V,a0X);{const a16=a02["consumeExpectedStreamClose"]?.(a0V,a0W),a17=a02["sdkQueries"][\'get\'](a0V)!==a0W,',
      '{/* shine-v8-stale-stream-guard-exit */if(a02["sdkQueries"][\'get\'](a0V)!==a0W){const __expStale=a02["consumeExpectedStreamClose"]?.(a0V,a0W);return void(a0Y||hr["info"]("[ClaudeSdkAdapter] Stale stream ended after replacement for "+a0V+" (expected="+(__expStale||"none")+"), preserving active watchdog"));}}if(a0c(a0V),a0A(a0V),a0N(a0V),a0z(a0V),a02["softAbortSessions"]["has"](a0V))return hr["info"]("[ClaudeSdkAdapter] Soft abort detected after normal loop exit for "+a0V),void a02["handleSoftAbortCleanup"](a0V,a0X);{const a16=a02["consumeExpectedStreamClose"]?.(a0V,a0W),a17=a02["sdkQueries"][\'get\'](a0V)!==a0W,',
      '/* shine-v8-stale-stream-guard-exit */',
      'consumeStream normal exit preserves new stream watchdog on stale close',
    ],

    // 3b. Guard consumeStream catch block against stale streams killing active recovery watchdog.
    [
      'catch(a1f){if(a0c(a0V),a0A(a0V),a0N(a0V),a0z(a0V),"AbortError"===a1f["name"]',
      'catch(a1f){/* shine-v8-stale-stream-guard-catch */if(a02["sdkQueries"][\'get\'](a0V)!==a0W){const __expCatch=a02["consumeExpectedStreamClose"]?.(a0V,a0W);return void hr["info"]("[ClaudeSdkAdapter] Ignoring stale stream error for "+a0V+" (expected="+(__expCatch||"none")+", err="+(a1f?.["name"]||"Error")+"), preserving active watchdog");}if(a0c(a0V),a0A(a0V),a0N(a0V),a0z(a0V),"AbortError"===a1f["name"]',
      '/* shine-v8-stale-stream-guard-catch */',
      'consumeStream catch preserves new stream watchdog on stale error',
    ],

    // 3c. Expose armRecoveryWatchdog on streamHandlers.
    [
      '\'emitEvent\':a0d,\'stopWatchdog\':a0A,\'resetWatchdogCounters\':',
      '\'emitEvent\':a0d,\'stopWatchdog\':a0A,\'armRecoveryWatchdog\':a0J,/* shine-v8-arm-watchdog */\'resetWatchdogCounters\':',
      '/* shine-v8-arm-watchdog */',
      'streamHandlers exposes armRecoveryWatchdog',
    ],

    // 3d. Re-arm watchdog immediately after attemptStreamRecovery enqueues recovery nudge.
    [
      'const a0g="（系统自动恢复）连接已重建，请从刚才中断的地方继续，无需重复已经完成的步骤。",a0h=this["inputStreams"][\'get\'](a02),a0i=a0h?.[\'enqueue\']({\'type\':"user",\'message\':{\'role\':\'user\',\'content\':[{\'type\':\'text\',\'text\':a0g}]}});return!(!0x1===a0i||!a0h)||(hr["warn"]("[ClaudeSdkAdapter] Watchdog resume recovery input delivery failed for "+a02+("; providerSessionId=")+a09+(" enqueued=")+a0i),a0d("watchdog-resume-input-stream-closed"));',
      'const a0g="（系统自动恢复）连接已重建，请从刚才中断的地方继续，无需重复已经完成的步骤。",a0h=this["inputStreams"][\'get\'](a02),a0i=a0h?.[\'enqueue\']({\'type\':"user",\'message\':{\'role\':\'user\',\'content\':[{\'type\':\'text\',\'text\':a0g}]}});if(!0x1!==a0i&&a0h)return/* shine-v8-resume-arm-watchdog */this["streamHandlers"]?.["armRecoveryWatchdog"]?.(a02),!0x0;return hr["warn"]("[ClaudeSdkAdapter] Watchdog resume recovery input delivery failed for "+a02+("; providerSessionId=")+a09+(" enqueued=")+a0i),a0d("watchdog-resume-input-stream-closed");',
      '/* shine-v8-resume-arm-watchdog */',
      'attemptStreamRecovery arms recovery watchdog after enqueue',
    ],

    // 3e. Re-arm watchdog immediately after rebuildFreshPipelineAndSend enqueues rebuild prompt.
    [
      'throw new Error("Fresh rebuild inputStream closed before recovery prompt delivery ("+a05["reason"]+\')\');this["emit"]("context-update",a02',
      'throw new Error("Fresh rebuild inputStream closed before recovery prompt delivery ("+a05["reason"]+\')\');/* shine-v8-rebuild-arm-watchdog */this["streamHandlers"]?.["armRecoveryWatchdog"]?.(a02),this["emit"]("context-update",a02',
      '/* shine-v8-rebuild-arm-watchdog */',
      'rebuildFreshPipelineAndSend arms recovery watchdog after enqueue',
    ],

    // 4a. PowerShell -EncodedCommand UTF-8 preamble.
    [
      'function K1e(a02){const gbf=a7z;return Buffer["from"](a02,"utf16le")["toString"]("base64");}',
      'function K1e(a02){/* shine-v8-ps-utf8 */const gbf=a7z;return Buffer["from"](require("./extensions/shell-encoding.cjs").prependPowerShellUtf8(a02),"utf16le")["toString"]("base64");}',
      '/* shine-v8-ps-utf8 */',
      'K1e prepends PowerShell UTF-8 output encoding',
    ],

    // 4b. Built-in bash X1e decodes stdout/stderr buffers with UTF-8 + Windows GBK fallback.
    [
      'let a0w,a0x,a0y,a0z,a0A=\'\',a0B=\'\',a0C=!0x1,a0D=!0x1;const a0E=()=>{',
      'let a0w,a0x,a0y,a0z,a0A=\'\',a0B=\'\',a0C=!0x1,a0D=!0x1;/* shine-v8-bash-gbk-bufs */const __shEnc=require("./extensions/shell-encoding.cjs"),__outBufs=[],__errBufs=[];let __outBytes=0,__errBytes=0;const a0E=()=>{',
      '/* shine-v8-bash-gbk-bufs */',
      'X1e declares raw stdout/stderr chunk buffers',
    ],
    [
      'try{a0u["unref"]();}catch{}a0r(a0N);}}',
      'try{a0u["unref"]();}catch{}/* shine-v8-bash-gbk-finalize */if(a0N&&"object"==typeof a0N){const __next={...a0N};if(__outBufs.length&&a0N.stdout===a0A)__next.stdout=__shEnc.decodeShellChunks(__outBufs);if(__errBufs.length){if(a0N.stderr===a0B)__next.stderr=__shEnc.decodeShellChunks(__errBufs);else if("string"==typeof a0N.stderr&&a0B&&a0N.stderr.startsWith(a0B))__next.stderr=__shEnc.decodeShellChunks(__errBufs)+a0N.stderr.slice(a0B.length);}a0N=__next;}a0r(a0N);}}',
      '/* shine-v8-bash-gbk-finalize */',
      'X1e decodes full stdout/stderr chunk buffers on finish',
    ],
    [
      'a0u[\'stdout\']?.[\'on\']("data",a0N=>{const gb8=gaZ,a0O=a0N[\'toString\']();a0D||(a0A+=a0O,a0n?.("stdout",a0O),a0L()),a0v&&a0m?.["registry"]["appendOutput"](a0v[\'id\'],a0O);}),a0u["stderr"]?.[\'on\']("data",a0N=>{const gb9=gaZ,a0O=a0N["toString"]();a0D||(a0B+=a0O,a0n?.("stderr",a0O),a0L()),a0v&&a0m?.["registry"]["appendOutput"](a0v[\'id\'],a0O);})',
      '/* shine-v8-bash-gbk-data */a0u[\'stdout\']?.[\'on\']("data",a0N=>{const gb8=gaZ,a0O=__shEnc.decodeShellBuffer(a0N);a0D||(Buffer.isBuffer(a0N)&&__outBytes<524288&&(__outBufs.push(a0N),__outBytes+=a0N.length),a0A+=a0O,a0n?.("stdout",a0O),a0L()),a0v&&a0m?.["registry"]["appendOutput"](a0v[\'id\'],a0O);}),a0u["stderr"]?.[\'on\']("data",a0N=>{const gb9=gaZ,a0O=__shEnc.decodeShellBuffer(a0N);a0D||(Buffer.isBuffer(a0N)&&__errBytes<524288&&(__errBufs.push(a0N),__errBytes+=a0N.length),a0B+=a0O,a0n?.("stderr",a0O),a0L()),a0v&&a0m?.["registry"]["appendOutput"](a0v[\'id\'],a0O);})',
      '/* shine-v8-bash-gbk-data */',
      'X1e stdout/stderr data handlers use UTF-8/GBK decoder',
    ],

    // 4c. Normalize Windows PATH & PYTHONUTF8 in built-in bash env (a2e) and ClaudeSdkAdapter.ensureWindowsShellEnv.
    [
      'else a04={...process.env};return a03&&(a04[nO]=a03),a04;}',
      'else a04={...process.env};return a03&&(a04[nO]=a03),/* shine-v8-a2e-win-env */require("./extensions/shell-encoding.cjs").normalizeWindowsPathEnv(a04);}',
      '/* shine-v8-a2e-win-env */',
      'a2e normalizes Windows PATH and Python UTF-8 env',
    ],
    [
      'a06(fe["join"](a03,"System32")),a06(fe["join"](a03,"System32","Wbem")),a06(fe["join"](a03,\'System32\',"WindowsPowerShell",\'v1.0\')),a06(a03);}',
      'a06(fe["join"](a03,"System32")),a06(fe["join"](a03,"System32","Wbem")),a06(fe["join"](a03,\'System32\',"WindowsPowerShell",\'v1.0\')),a06(a03),/* shine-v8-claude-win-env */require("./extensions/shell-encoding.cjs").normalizeWindowsPathEnv(a02);}',
      '/* shine-v8-claude-win-env */',
      'ClaudeSdkAdapter.ensureWindowsShellEnv normalizes Windows PATH and Python UTF-8 env',
    ],

    // 4d. Append Windows Exit code 49/9009 diagnostic hints in X1e formatter and ClaudeSdkAdapter tool_result.
    [
      'a0l["stderr"]["trim"]()["length"]>0x0&&a0n[\'push\'](\'\',"STDERR:",a0l["stderr"]["trimEnd"]()),a0n["join"](\'\\x0a\');}',
      'a0l["stderr"]["trim"]()["length"]>0x0&&a0n[\'push\'](\'\',"STDERR:",a0l["stderr"]["trimEnd"]()),/* shine-v8-x1e-err-hint */require("./extensions/shell-encoding.cjs").appendShellErrorHint(a0n["join"](\'\\x0a\'),{command:a0i,output:(a0l["stdout"]||\'\')+\'\\n\'+(a0l["stderr"]||\'\'),exitCode:a0l["exitCode"],isError:Boolean(a0l["timedOut"]||(a0l["exitCode"]!==0&&a0l["exitCode"]!==null))});}',
      '/* shine-v8-x1e-err-hint */',
      'X1e bash result appends Windows Exit code 49/9009 hint',
    ],
    [
      'a13=gJe(a12),a14=pJe(a12),a15=Boolean(a11["is_error"])&&!a14;',
      'a13=gJe(a12),a14=pJe(a12),a15=Boolean(a11["is_error"])&&!a14;/* shine-v8-claude-err-hint */a15&&(a13={...a13,toolResult:require("./extensions/shell-encoding.cjs").appendShellErrorHint(a13["toolResult"],{isError:!0x0})});',
      '/* shine-v8-claude-err-hint */',
      'ClaudeSdkAdapter tool_result appends Windows Exit code 49 hint',
    ],

    // 5. Wire abortHungRecovery into Claude stream context so a timed-out recovery
    //    attempt is genuinely aborted and never wakes up later to flip status back to running.
    [
      '\'handleStaleRecoveryOutput\':this["handleStaleRecoveryOutput"]["bind"](this),',
      '\'handleStaleRecoveryOutput\':this["handleStaleRecoveryOutput"]["bind"](this),/* shine-v8-abort-hung-recovery */\'abortHungRecovery\':id=>this["closeCurrentPipelineForFreshRebuild"](id,"transient-recovery-timeout"),',
      '/* shine-v8-abort-hung-recovery */',
      'Claude stream context exposes abortHungRecovery',
    ],

    // 6. Omit transient Codex "Reconnecting (1/5..4/5)..." & stream_error "1/..." bubbles from
    //    chat history; keep console.warn logs and still trigger finalizeReconnectFailureTurn on exhaustion (s >= o).
    [
      'const d={\'id\':Ur(),\'sessionId\':e,\'role\':"system",\'content\':"⚠️ Codex 连接中断，正在重连 ("+s+\'/\'+o+")..."+(l?\'\\x0a\'+l:\'\'),\'timestamp\':r},u=t[\'adapter\']["messages"][t["adapter"]["messages"]["length"]-0x1];return u?.["content"]?.["includes"]("正在重连")?(u["content"]=d["content"],u[\'id\']=d[\'id\'],this["emit"]("conversation-message",e,{...d,\'isDelta\':!0x1})):(t["adapter"]["messages"]["push"](d),this["emit"]("conversation-message",e,d)),void ',
      '/* shine-v8-omit-codex-reconnecting */return void ',
      '/* shine-v8-omit-codex-reconnecting */',
      'CodexAdapter omits transient Reconnecting system bubbles from chat history',
    ],
    [
      '["onCodexStreamError"](a02,a03,a04,a05){const aXZ=a7z,a06=a05["msg"]||a05,a07=a06["message"]||\'\',a08=a06["additional_details"]||\'\';if(console["warn"]("[CodexAdapter]["+a02+("] stream_error: ")+a07+\'\\x20\'+a08["slice"](0x0,0xc8)),a07["includes"](\'1/\')){const a09={\'id\':Ur(),\'sessionId\':a02,\'role\':"system",\'content\':"⚠️ "+a07+\'\\x0a\'+a08[\'slice\'](0x0,0x12c),\'timestamp\':a04};a03["adapter"]["messages"]["push"](a09),this[\'emit\']("conversation-message",a02,a09);}}',
      '["onCodexStreamError"](a02,a03,a04,a05){/* shine-v8-omit-codex-stream-error-bubble */const aXZ=a7z,a06=a05["msg"]||a05,a07=a06["message"]||\'\',a08=a06["additional_details"]||\'\';console["warn"]("[CodexAdapter]["+a02+("] stream_error: ")+a07+\'\\x20\'+a08["slice"](0x0,0xc8));}',
      '/* shine-v8-omit-codex-stream-error-bubble */',
      'CodexAdapter.onCodexStreamError logs stream_error without pushing transient 1/x bubble',
    ],

    // 7. Windows npm/npx foreground timeout floor (180s for 10s..180s) + single 60s
    //    active-output grace extension when a long foreground command just produced output.
    [
      ':function(a0h){const gaW=gaQ;if(void 0x0===a0h)return 0x493e0;/* shine-bash-timeout-limit */if("number"!=typeof a0h||!Number[\'isFinite\'](a0h)||a0h<=0x0)throw new Error("timeout must be a positive integer in milliseconds");return Math[\'min\'](Math["floor"](a0h),0x493e0);}(a02["timeout"]),a0a=',
      ':/* shine-v8-win-npm-timeout */require("./extensions/shell-encoding.cjs").adjustShellTimeoutMs(a04,function(a0h){const gaW=gaQ;if(void 0x0===a0h)return 0x493e0;/* shine-bash-timeout-limit */if("number"!=typeof a0h||!Number[\'isFinite\'](a0h)||a0h<=0x0)throw new Error("timeout must be a positive integer in milliseconds");return Math[\'min\'](Math["floor"](a0h),0x493e0);}(a02["timeout"]),!0x1),a0a=',
      '/* shine-v8-win-npm-timeout */',
      'X1e lifts short Windows npm/npx foreground timeouts to 180s floor',
    ],
    [
      'a0l?(a0w=setTimeout(()=>a0K(\'limit\'),a0j),a0w["unref"]?.()):a0w=setTimeout(()=>{a0I(!0x0);},a0j);const a0L=()=>{const gb7=gaZ;a0l&&!a0D&&(a0y&&clearTimeout(a0y),a0y=setTimeout(()=>a0K("quiet"),0x9c4),a0y["unref"]?.());};',
      '/* shine-v8-active-output-grace */let __lastOutAt=0,__graceUsed=!1;const __onFgTimeout=()=>{if(!__graceUsed&&a0j>=30000&&__lastOutAt>0&&Date.now()-__lastOutAt<=15000){__graceUsed=!0;a0w=setTimeout(__onFgTimeout,60000);a0w["unref"]?.();return;}a0I(!0x0);};a0l?(a0w=setTimeout(()=>a0K(\'limit\'),a0j),a0w["unref"]?.()):(a0w=setTimeout(__onFgTimeout,a0j),a0w["unref"]?.());const a0L=()=>{const gb7=gaZ;__lastOutAt=Date.now();a0l&&!a0D&&(a0y&&clearTimeout(a0y),a0y=setTimeout(()=>a0K("quiet"),0x9c4),a0y["unref"]?.());};',
      '/* shine-v8-active-output-grace */',
      'X1e grants one 60s active-output finishing grace when stdout/stderr arrived within 15s',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchResilienceV8Files(baseRoot = root) {
  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const res = patchResilienceV8Main(fs.readFileSync(mainFile, 'utf8'));
  if (res.changed) fs.writeFileSync(mainFile, res.source, 'utf8');
  return { mainChanged: res.changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchResilienceV8Files(), null, 2));
}
