import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Session lifecycle anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchSessionLifecycleMain(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Harden ConcurrencyGuard at init: local standalone edition removes SaaS session-count cap
    //    and protects against auth-state-changed/logout downgrading maxSessions to anonymous=5.
    [
      'aOt=new $be($be["getPlanConfig"](JRt["getUserPlan"]())),JRt[\'on\']("auth-state-changed",a0i=>{const hpn=hpm;aOt["applyUserPlan"](a0i["user"]?.["plan"]);});',
      '/* shine-sl-cg-init */aOt=require("./extensions/session-lifecycle-guard.cjs").hardenConcurrencyGuard(new $be($be["getPlanConfig"](JRt["getUserPlan"]()))),JRt[\'on\']("auth-state-changed",a0i=>{const hpn=hpm;aOt["applyUserPlan"](a0i["user"]?.["plan"]);});',
      '/* shine-sl-cg-init */',
      'Harden ConcurrencyGuard at init',
    ],
    // 2. Bind SessionManagerV2 into ConcurrencyGuard so active count reflects live executing sessions only
    [
      'SOt=new fH(pOt),SOt["setDatabase"](XRt);',
      '/* shine-sl-cg-bind */SOt=new fH(pOt),SOt["setDatabase"](XRt),aOt?.["bindSessionManager"]?.(SOt);',
      '/* shine-sl-cg-bind */',
      'Bind SessionManagerV2 to ConcurrencyGuard',
    ],
    // 3. Make SessionManagerV2.abortSession resilient for DB-only stale sessions & stuck `starting` sessions
    [
      'async["abortSession"](a02){const bob=a7z,a03=this[\'sessions\']["get"](a02);if(!a03)throw new Error("Session "+a02+(" not found"));if("running"!==a03["status"])return;\'active\'===this["goalRuntimeService"]?.["get"](a02)?.["status"]&&this["goalRuntimeService"]["pause"](a02),this["dropQueuedGoalRuntimeMessages"](a02,a03),this["emit"]("activity",a02,{\'id\':Ur(),\'sessionId\':a02,\'timestamp\':new Date()["toISOString"](),\'type\':"user_input",\'detail\':"User interrupted AI",\'metadata\':{\'reason\':"user_abort"}});const a04=this["resolveAdapter"](a03["provider"]);await a04["abortCurrentTurn"](a02);}',
      'async["abortSession"](a02){/* shine-sl-abort */await require("./extensions/session-lifecycle-guard.cjs").safeAbortSession(this,a02);}',
      '/* shine-sl-abort */',
      'Make SessionManagerV2.abortSession resilient',
    ],
    // 4. Make SessionManagerV2.terminateSession idempotent for detached/DB-only sessions & swallow adapter errors
    [
      'async["terminateSession"](a02,a03){const boo=a7z,a04=this["sessions"]["get"](a02);if(!a04)throw new Error("Session "+a02+(" not found"));if("completed"===a04[\'status\']||"terminated"===a04["status"])return;const a05=a03?.["reason"]??"unspecified";a04["terminalReason"]=a05,this["pendingGoalProviderSwitches"]["delete"](a02),"active"===this["goalRuntimeService"]?.["get"](a02)?.["status"]&&this["goalRuntimeService"]["pause"](a02);const a06=!0x0===a04["config"]?.["internal"],a07=a04["status"];try{await this["resolveAdapter"](a04["provider"])["terminateSession"](a02,a05);}finally{this["finalizeTerminatedSession"](a02,a04,a07,a05,a06);}}',
      'async["terminateSession"](a02,a03){/* shine-sl-terminate */const boo=a7z,a04=this["sessions"]["get"](a02);if(!a04){require("./extensions/session-lifecycle-guard.cjs").terminateDetachedSession(this,a02,a03);return;}if("completed"===a04[\'status\']||"terminated"===a04["status"])return;const a05=a03?.["reason"]??"unspecified";a04["terminalReason"]=a05,this["pendingGoalProviderSwitches"]["delete"](a02),"active"===this["goalRuntimeService"]?.["get"](a02)?.["status"]&&this["goalRuntimeService"]["pause"](a02);const a06=!0x0===a04["config"]?.["internal"],a07=a04["status"];try{await this["resolveAdapter"](a04["provider"])["terminateSession"](a02,a05);}catch(a0e){console["warn"]("[SessionManagerV2] adapter terminateSession failed for "+a02+":",a0e?.["message"]||a0e);}finally{this["finalizeTerminatedSession"](a02,a04,a07,a05,a06);}}',
      '/* shine-sl-terminate */',
      'Make SessionManagerV2.terminateSession resilient',
    ],
    // 5. Make IPC session:terminate always archive cleanly without throwing "Session not found"
    [
      'r["ipcMain"][\'handle\']("session:terminate",async(a0c,a0d)=>{const bsu=bsj;try{const a0f=a02["sessionManagerV2"];if(!a0f)return{\'success\':!0x1,\'error\':p[\'t\']("mainIpc2:session.errors.sdkNotInitialized")};const a0g=a0f["getSession"](a0d);if(a0g){a0a(a0d);try{await a0f["terminateSession"](a0d,{\'reason\':"user_termination"});}catch(a0h){if("interrupted"!==a0g["status"])throw a0h;console[\'warn\']("[IPC] SESSION_TERMINATE: interrupted 会话 adapter 终止失败，直接归档:",a0h);}a05["unregisterSession"]();}return a04["updateSession"](a0d,{\'status\':"terminated"}),a0f["invalidateSessionsCache"](),{\'success\':!0x0};}catch(a0i){return console["error"]("[IPC] SESSION_TERMINATE error:",a0i),{\'success\':!0x1,\'error\':a0i["message"]};}})',
      'r["ipcMain"][\'handle\']("session:terminate",async(a0c,a0d)=>{/* shine-sl-ipc-terminate */const bsu=bsj;try{const a0f=a02["sessionManagerV2"];if(!a0f)return{\'success\':!0x1,\'error\':p[\'t\']("mainIpc2:session.errors.sdkNotInitialized")};return await require("./extensions/session-lifecycle-guard.cjs").safeIpcTerminateSession({sessionManager:a0f,database:a04,concurrencyGuard:a05,stopTeams:a0a,sessionId:a0d,reason:"user_termination"});}catch(a0i){return console["error"]("[IPC] SESSION_TERMINATE error:",a0i),{\'success\':!0x1,\'error\':a0i["message"]};}})',
      '/* shine-sl-ipc-terminate */',
      'Harden IPC session:terminate',
    ],
    // 6. Harden IPC session:delete so zombie runtime termination errors cannot block deletion
    [
      'r["ipcMain"][\'handle\']("session:delete",async(a0c,a0d)=>{const bsv=bsj;try{const a0f=a02["sessionManagerV2"];return a0f?.["getSession"](a0d)?(a0a(a0d),await a0f["terminateSession"](a0d,{\'reason\':"user_termination"}),a05["unregisterSession"]()):a0a(a0d),a04["deleteSession"](a0d),a0f?.["removeSession"](a0d),a0f?.["invalidateSessionsCache"](),{\'success\':!0x0};}catch(a0g){return console[\'error\']("[IPC] SESSION_DELETE error:",a0g),{\'success\':!0x1,\'error\':a0g["message"]};}})',
      'r["ipcMain"][\'handle\']("session:delete",async(a0c,a0d)=>{/* shine-sl-ipc-delete */const bsv=bsj;try{const a0f=a02["sessionManagerV2"];a0a(a0d);if(a0f?.["getSession"](a0d)){try{await a0f["terminateSession"](a0d,{\'reason\':"user_termination"});}catch(a0h){console["warn"]("[IPC] SESSION_DELETE: terminateSession failed, continuing delete:",a0h?.["message"]||a0h);}a05["unregisterSession"](a0d);}return a04["deleteSession"](a0d),a0f?.["removeSession"](a0d),a0f?.["invalidateSessionsCache"](),{\'success\':!0x0};}catch(a0g){return console[\'error\']("[IPC] SESSION_DELETE error:",a0g),{\'success\':!0x1,\'error\':a0g["message"]};}})',
      '/* shine-sl-ipc-delete */',
      'Harden IPC session:delete',
    ],
    // 7. Harden IPC session:batch-delete runtime termination
    [
      'if(a0q?(a0a(a0p),await a0g["terminateSession"](a0p,{\'reason\':"user_termination"}),a05["unregisterSession"]()):a0a(a0p),a0h&&a0j)',
      'if(/* shine-sl-ipc-batch-delete */a0q?(a0a(a0p),await a0g["terminateSession"](a0p,{\'reason\':"user_termination"})["catch"](a0z=>console["warn"]("[IPC] SESSION_BATCH_DELETE: terminateSession failed:",a0z?.["message"]||a0z)),a05["unregisterSession"](a0p)):a0a(a0p),a0h&&a0j)',
      '/* shine-sl-ipc-batch-delete */',
      'Harden IPC session:batch-delete',
    ],
    // 8. Harden IPC session:abort to pass database + concurrencyGuard for stale DB reconciliation
    [
      'r["ipcMain"]["handle"]("session:abort",async(a0c,a0d)=>{const bsQ=bsj;try{const a0f=a02["sessionManagerV2"];return a0f?(await a0f["abortSession"](a0d),{\'success\':!0x0}):{\'success\':!0x1,\'error\':p[\'t\']("mainIpc2:session.errors.sdkNotInitialized")};}catch(a0g){return console["error"]("[IPC] SESSION_ABORT error:",a0g),{\'success\':!0x1,\'error\':a0g["message"]};}})',
      'r["ipcMain"]["handle"]("session:abort",async(a0c,a0d)=>{/* shine-sl-ipc-abort */const bsQ=bsj;try{const a0f=a02["sessionManagerV2"];return a0f?(await require("./extensions/session-lifecycle-guard.cjs").safeAbortSession(a0f,a0d,{database:a04,concurrencyGuard:a05}),{\'success\':!0x0}):{\'success\':!0x1,\'error\':p[\'t\']("mainIpc2:session.errors.sdkNotInitialized")};}catch(a0g){return console["error"]("[IPC] SESSION_ABORT error:",a0g),{\'success\':!0x1,\'error\':a0g["message"]};}})',
      '/* shine-sl-ipc-abort */',
      'Harden IPC session:abort',
    ],
    // 9a. Reconcile resumed session status (non-resumeArg branch) & clean up failed resume instead of leaving ghost `starting`
    [
      'return a15["ready"]&&"error"!==a15["status"]&&"interrupted"!==a15[\'status\']?(a04["updateSession"](a0d,{\'status\':"running",\'config\':a0W,\'name\':a0T}),console["warn"]("[IPC] "+a0i[\'name\']+(" does not support native resume; recreated runtime for existing session ")+a0d),{\'success\':!0x0,\'sessionId\':a0d,\'recreated\':!0x0}):{\'success\':!0x1,\'error\':a15["error"]||p[\'t\']("mainIpc2:session.errors.resumeNotReady"),\'diagnostics\':a15["diagnostics"]||{\'sessionId\':a0d,\'providerId\':a0i[\'id\'],\'status\':a15[\'status\']}};',
      '/* shine-sl-resume-recreate */{const aSl=require("./extensions/session-lifecycle-guard.cjs");if(a15["ready"]&&"error"!==a15["status"]&&"interrupted"!==a15[\'status\']){const aSt=aSl.resolvePersistedResumedStatus(a0f,a0d,a15);return a04["updateSession"](a0d,{\'status\':aSt,\'config\':a0W,\'name\':a0T}),console["warn"]("[IPC] "+a0i[\'name\']+(" does not support native resume; recreated runtime for existing session ")+a0d),{\'success\':!0x0,\'sessionId\':a0d,\'recreated\':!0x0};}await aSl.cleanupFailedResume({sessionManager:a0f,database:a04,concurrencyGuard:a05,sessionId:a0d});return{\'success\':!0x1,\'error\':a15["error"]||p[\'t\']("mainIpc2:session.errors.resumeNotReady"),\'diagnostics\':a15["diagnostics"]||{\'sessionId\':a0d,\'providerId\':a0i[\'id\'],\'status\':a15[\'status\']}};}',
      '/* shine-sl-resume-recreate */',
      'Reconcile resumed status and cleanup failed resume (non-resumeArg branch)',
    ],
    // 9b. Reconcile resumed session status (native resume branch) & clean up failed resume
    [
      'return a0L["ready"]&&"error"!==a0L["status"]&&"interrupted"!==a0L["status"]?(a04["updateSession"](a0d,{\'status\':"running",\'config\':a0D,\'name\':a0C}),{\'success\':!0x0,\'sessionId\':a0d}):{\'success\':!0x1,\'error\':a0L["error"]||p[\'t\']("mainIpc2:session.errors.resumeNotReady"),\'diagnostics\':a0L["diagnostics"]||{\'sessionId\':a0d,\'providerId\':a0i[\'id\'],\'status\':a0L["status"]}};',
      '/* shine-sl-resume-native */{const aSl=require("./extensions/session-lifecycle-guard.cjs");if(a0L["ready"]&&"error"!==a0L["status"]&&"interrupted"!==a0L["status"]){const aSt=aSl.resolvePersistedResumedStatus(a0f,a0d,a0L);return a04["updateSession"](a0d,{\'status\':aSt,\'config\':a0D,\'name\':a0C}),{\'success\':!0x0,\'sessionId\':a0d};}await aSl.cleanupFailedResume({sessionManager:a0f,database:a04,concurrencyGuard:a05,sessionId:a0d});return{\'success\':!0x1,\'error\':a0L["error"]||p[\'t\']("mainIpc2:session.errors.resumeNotReady"),\'diagnostics\':a0L["diagnostics"]||{\'sessionId\':a0d,\'providerId\':a0i[\'id\'],\'status\':a0L["status"]}};}',
      '/* shine-sl-resume-native */',
      'Reconcile resumed status and cleanup failed resume (native resume branch)',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const mainPath = path.join(root, 'src', 'main', 'index.js');
  const original = fs.readFileSync(mainPath, 'utf8');
  const { source, changed } = patchSessionLifecycleMain(original);
  if (changed) {
    fs.writeFileSync(mainPath, source, 'utf8');
    console.log('Patched src/main/index.js with session lifecycle guards.');
  } else {
    console.log('src/main/index.js already has session lifecycle guards.');
  }
}
