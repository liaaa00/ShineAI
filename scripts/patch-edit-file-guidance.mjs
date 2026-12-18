import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A failed edit_file almost always comes from an old_string copied before the file changed
// (one extra/missing line makes the whole snippet miss). Say so in the tool description so
// the model re-reads the file right before editing.
const MARKER = '/* shine-edit-file-guidance */';

const FROM = `so you can retry with a more specific old_string."`;
const TO = `so you can retry with a more specific old_string. Always read the file, or copy from the snapshot the error returns, immediately before retrying: one outdated or missing line makes the whole old_string miss."`;

export function patchEditFileGuidance() {
  const mainFile = new URL('../src/main/index.js', import.meta.url);
  let source = fs.readFileSync(mainFile, 'utf8');
  if (source.includes(MARKER)) return false;
  if (source.indexOf(FROM) === -1 || source.indexOf(FROM) !== source.lastIndexOf(FROM)) {
    throw new Error('edit_file guidance anchor changed');
  }
  source = source.replace(FROM, () => `${TO}${MARKER}`);
  fs.writeFileSync(mainFile, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchEditFileGuidance() ? 'patched edit_file guidance' : 'already patched');
}
