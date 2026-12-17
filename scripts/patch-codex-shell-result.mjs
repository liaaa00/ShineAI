import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Codex app-server reports command output as `aggregatedOutput` on the completed
// commandExecution item. The adapter only read `output`, so every Codex `shell` call ended
// up with no tool_result at all ("未返回结果"). Read the new field and always emit a result
// row once the item completes, even when the command printed nothing.
const MARKER = '/* shine-codex-shell-output */';

const FROM = `const a07=a05["output"],a08="string"==typeof a07?a07:a07?.["stdout"]||a07?.["output"]||'',a09=a05['exitCode']??a07?.["exitCode"]??0x0;if(a08){`;
const TO = `${MARKER}const a07=a05["output"]??a05["aggregatedOutput"],a08=("string"==typeof a07?a07:a07?.["stdout"]||a07?.["output"]||a07?.["aggregatedOutput"]||'')||"(no output)",a09=a05['exitCode']??a07?.["exitCode"]??0x0;if(!0x0){`;

export function patchCodexShellResult() {
  const mainFile = new URL('../src/main/index.js', import.meta.url);
  let source = fs.readFileSync(mainFile, 'utf8');
  if (source.includes(MARKER)) return false;
  if (source.indexOf(FROM) === -1 || source.indexOf(FROM) !== source.lastIndexOf(FROM)) {
    throw new Error('Codex shell result anchor changed');
  }
  source = source.replace(FROM, () => TO);
  fs.writeFileSync(mainFile, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchCodexShellResult() ? 'patched codex shell output' : 'already patched');
}
