import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Models keep trying read_file on a .jpg and get a bare "Cannot read binary file as text".
// Point them at view_image (and at shell tools for other binaries) in the error itself.
const MARKER = '/* shine-read-file-image-hint */';

const FROM = `throw new Error("Cannot read binary file as text: "+a03);`;
const TO = `${MARKER}throw new Error("Cannot read binary file as text: "+a03+". For images use view_image; for other binary files inspect them with shell tools.");`;

export function patchReadFileImageHint() {
  const mainFile = new URL('../src/main/index.js', import.meta.url);
  let source = fs.readFileSync(mainFile, 'utf8');
  if (source.includes(MARKER)) return false;
  if (source.indexOf(FROM) === -1 || source.indexOf(FROM) !== source.lastIndexOf(FROM)) {
    throw new Error('read_file binary hint anchor changed');
  }
  source = source.replace(FROM, () => TO);
  fs.writeFileSync(mainFile, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchReadFileImageHint() ? 'patched read_file image hint' : 'already patched');
}
