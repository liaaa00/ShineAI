import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Foreground shell commands were capped at 120s (default and maximum). Long renders and
// npm installs legitimately take longer, so raise both the default and the cap to 300s in
// every place the limit is written: code default, code cap, schema maximum, tool text.
const MARKER = '/* shine-bash-timeout-limit */';

const EDITS = [
  { label: 'code default', from: `if(void 0x0===a0h)return 0x1d4c0;`, to: `if(void 0x0===a0h)return 0x493e0;${MARKER}` },
  { label: 'code cap', from: `return Math['min'](Math["floor"](a0h),0x1d4c0);`, to: `return Math['min'](Math["floor"](a0h),0x493e0);` },
  { label: 'schema maximum', from: `'minimum':0x1,'maximum':0x1d4c0`, to: `'minimum':0x1,'maximum':0x493e0` },
  { label: 'tool description', from: `Foreground commands time out after 120 seconds by default;`, to: `Foreground commands time out after 300 seconds by default;` },
  { label: 'schema description', from: `Foreground default 120000 and maximum 120000;`, to: `Foreground default 300000 and maximum 300000;` }
];

export function patchBashTimeoutLimit() {
  const mainFile = new URL('../src/main/index.js', import.meta.url);
  let source = fs.readFileSync(mainFile, 'utf8');
  if (source.includes(MARKER)) return false;
  for (const edit of EDITS) {
    if (source.indexOf(edit.from) === -1 || source.indexOf(edit.from) !== source.lastIndexOf(edit.from)) {
      throw new Error('Bash timeout limit anchor changed: ' + edit.label);
    }
  }
  for (const edit of EDITS) source = source.replace(edit.from, () => edit.to);
  fs.writeFileSync(mainFile, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchBashTimeoutLimit() ? 'patched bash timeout limit' : 'already patched');
}
