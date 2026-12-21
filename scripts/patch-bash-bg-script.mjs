import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// On Windows git-bash, a command is written to a temporary .sh file. When a background
// command is promoted via stillRunning after block_until (e.g. 500ms-3000ms), resolving
// a0G must not unlink that .sh file while bash.exe may still be launching or reading it;
// the child's error/exit/close handlers already call J1e(a0p) when the process finishes.
const MARKER = '/* shine-bash-bg-script */';
const FROM = 'a0G=a0N=>{const gb1=gaZ;if(!a0D){if(a0D=!0x0,a0E(),a0F(),J1e(a0p),!a0l){';
const TO = `a0G=a0N=>{const gb1=gaZ;if(!a0D){if(a0D=!0x0,a0E(),a0F(),a0N?.stillRunning||J1e(a0p),!a0l){${MARKER}`;

export function patchBashBgScript() {
  const mainFile = new URL('../src/main/index.js', import.meta.url);
  let source = fs.readFileSync(mainFile, 'utf8');
  if (source.includes(MARKER)) return false;
  if (source.indexOf(FROM) === -1 || source.indexOf(FROM) !== source.lastIndexOf(FROM)) {
    throw new Error('Bash background temp-script anchor changed');
  }
  source = source.replace(FROM, () => TO);
  fs.writeFileSync(mainFile, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchBashBgScript() ? 'patched bash background temp-script cleanup' : 'already patched');
}
