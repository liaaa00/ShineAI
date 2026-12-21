import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Fixes discovered during full live QA walkthrough and multi-model stress testing:
// 1. `switchProvider`: persist provider/model switches for historical (not-in-RAM) and inactive
//    (`completed`/`terminated`/`error`) sessions instead of failing with "会话不存在".
// 2. `eK` provider health status: never paint a successful connection (`success === true`) red
//    merely because latency exceeded 2000ms (reasoning models routinely take 3-10s).
// 3. `buildAllowedTools`: include Windows native `PowerShell` alongside `Bash` (still gated by
//    PreToolUse `permissionHook` in manual/balanced modes).

const MARKER_SWITCH = '/* shine-switch-provider-inactive */';
const MARKER_HEALTH = '/* shine-provider-health-threshold */';
const MARKER_POWERSHELL = '/* shine-allowed-powershell */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const idx = source.indexOf(from);
  if (idx === -1 || idx !== source.lastIndexOf(from)) {
    throw new Error(`QA fixes anchor changed: ${label}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchQaFixesMainSource(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      `if(!a07)return{'success':!0x1,'switchType':"same_adapter",'error':"会话不存在"};if(a07["switchLock"])return{'success':!0x1,'switchType':"same_adapter",'error':"切换正在进行中，请稍后再试"};if(a07["switchLock"]=!0x0,"waiting_input"!==a07['status']&&"idle"!==a07["status"])return a07["switchLock"]=!0x1,{'success':!0x1,'switchType':"same_adapter",'error':"当前状态无法切换（"+a07["status"]+("），请在对话空闲时尝试")};`,
      `${MARKER_SWITCH}if(!a07)return require("./extensions/session-provider-switch.cjs").switchInactiveSessionProvider(this["host"],a02,a03,a04,null);if(a07["switchLock"])return{'success':!0x1,'switchType':"same_adapter",'error':"切换正在进行中，请稍后再试"};if(a07["switchLock"]=!0x0,"waiting_input"!==a07['status']&&"idle"!==a07["status"]){const aSw=require("./extensions/session-provider-switch.cjs");if(aSw.INACTIVE_SWITCHABLE_STATUSES.has(a07["status"])){try{return aSw.switchInactiveSessionProvider(this["host"],a02,a03,a04,a07);}finally{a07["switchLock"]=!0x1;}}return a07["switchLock"]=!0x1,{'success':!0x1,'switchType':"same_adapter",'error':"当前状态无法切换（"+a07["status"]+("），请在对话空闲时尝试")};}`,
      MARKER_SWITCH,
      'switchProvider historical & inactive session support',
    ],
    [
      `function eK(a02,a03){const bzx=a7z;return a02?a03<0x1f4?"green":a03<0x7d0?"yellow":"red":"red";}`,
      `function eK(a02,a03){${MARKER_HEALTH}const bzx=a7z;return require("./extensions/session-provider-switch.cjs").classifyProviderHealth(a02,a03);}`,
      MARKER_HEALTH,
      'provider health latency threshold',
    ],
    [
      `a04(["Read","Write","Edit","Bash","Glob","Grep",'LS',"WebSearch",'WebFetch',"NotebookEdit","LSP","Skill",'mcp__*'])`,
      `a04([${MARKER_POWERSHELL}"Read","Write","Edit","Bash","PowerShell","Glob","Grep",'LS',"WebSearch",'WebFetch',"NotebookEdit","LSP","Skill",'mcp__*'])`,
      MARKER_POWERSHELL,
      'buildAllowedTools Windows PowerShell parity',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchQaFixes() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainPath = path.join(root, 'src/main/index.js');
  const res = patchQaFixesMainSource(fs.readFileSync(mainPath, 'utf8'));
  if (res.changed) fs.writeFileSync(mainPath, res.source);
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchQaFixes() ? 'patched live QA fixes' : 'already patched');
}
