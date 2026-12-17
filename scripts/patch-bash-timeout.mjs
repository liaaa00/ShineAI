import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A foreground shell command that hits its timeout is killed through taskkill /T plus an
// environment-marker scan. The result used to be returned before that cleanup finished, so the
// next command could race with the still-dying child (e.g. ffmpeg holding an .mp4 open ->
// "Device or resource busy" on rm). Wait for cleanup, widen the scan budget, and tell the model
// when a requested timeout was capped.

const MARKER = '/* shine-bash-timeout-cleanup */';

const EDITS = [
  {
    label: 'taskkill promise',
    from: `oO("taskkill",["/PID",String(a05),'/T','/F'],0x1388)['then'](async a06=>{const aMk=aMi;if(!a06['ok'])try{a02?.["kill"]();}catch{}a04&&await dO(a04,a05);});`,
    to: `return oO("taskkill",["/PID",String(a05),'/T','/F'],0x1388)['then'](async a06=>{const aMk=aMi;if(!a06['ok'])try{a02?.["kill"]();}catch{}a04&&await dO(a04,a05);});`
  },
  {
    label: 'env scan budget',
    from: `a07=await oO("powershell.exe",["-NoLogo","-NoProfile","-NonInteractive","-ExecutionPolicy",'Bypass','-Command',uO(a06)],0x2710);`,
    to: `a07=await oO("powershell.exe",["-NoLogo","-NoProfile","-NonInteractive","-ExecutionPolicy",'Bypass','-Command',uO(a06)],0x7530);`
  },
  {
    label: 'await cleanup before timeout result',
    from: `a0I=a0N=>{a0N&&(a0C=!0x0),function(a0O,a0P){const gb3=a01;cO(a0O,a0O["pid"]??null,a0P);}(a0u,a0t),a0x&&clearTimeout(a0x),a0x=setTimeout(()=>{const gb4=a01;a0G({'stdout':a0A,'stderr':a0B,'exitCode':null,'signal':"SIGKILL",'timedOut':!!a0N||a0C});},0x5dc),a0x['unref']?.();}`,
    to: `a0I=a0N=>{a0N&&(a0C=!0x0);${MARKER}const __killP=function(a0O,a0P){return cO(a0O,a0O["pid"]??null,a0P);}(a0u,a0t);a0x&&clearTimeout(a0x);let __finished=!1;const __finish=()=>{if(__finished)return;__finished=!0;a0x=setTimeout(()=>{a0G({'stdout':a0A,'stderr':a0B,'exitCode':null,'signal':"SIGKILL",'timedOut':!!a0N||a0C});},0x5dc),a0x['unref']?.();};const __cap=setTimeout(__finish,0x1f40);__cap['unref']?.();Promise.resolve(__killP).then(()=>{clearTimeout(__cap);__finish();},()=>{clearTimeout(__cap);__finish();});}`
  },
  {
    label: 'pass requested timeout',
    from: `}(a04,a05,a0a["shellName"],a0f,a09),0x7530);`,
    to: `}(a04,a05,a0a["shellName"],a0f,a09,a02["timeout"]),0x7530);`
  },
  {
    label: 'formatter signature',
    from: `const a0g=s2e(function(a0i,a0j,a0k,a0l,a0m){`,
    to: `const a0g=s2e(function(a0i,a0j,a0k,a0l,a0m,a0q){`
  },
  {
    label: 'capped timeout note',
    from: `a0l["timedOut"]?a0n["push"]("Error: command timed out after "+a0m+'ms')`,
    to: `a0l["timedOut"]?(a0n["push"]("Error: command timed out after "+a0m+'ms'),!a0l["backgroundJob"]&&"number"==typeof a0q&&a0q>a0m&&a0n["push"]("Note: the requested timeout "+a0q+"ms exceeds the foreground limit; it was capped to "+a0m+"ms. Use run_in_background: true for commands that need longer."))`
  }
];

export function patchBashTimeout() {
  const mainFile = new URL('../src/main/index.js', import.meta.url);
  let source = fs.readFileSync(mainFile, 'utf8');
  if (source.includes(MARKER)) return false;
  for (const edit of EDITS) {
    if (source.indexOf(edit.from) === -1 || source.indexOf(edit.from) !== source.lastIndexOf(edit.from)) {
      throw new Error('Bash timeout anchor changed: ' + edit.label);
    }
  }
  for (const edit of EDITS) source = source.replace(edit.from, () => edit.to);
  fs.writeFileSync(mainFile, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchBashTimeout() ? 'patched bash timeout cleanup' : 'already patched');
}
