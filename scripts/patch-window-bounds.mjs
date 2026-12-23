import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MARKER = '/* shine-default-window-bounds */';
const TARGET =
  'const hLG=a7z,a02=(function(){const hLF=a01;try{const a0b=a["join"](r["app"]["getPath"]("userData"),"window-state.json");if(n["existsSync"](a0b)){const a0c=JSON[\'parse\'](n["readFileSync"](a0b,"utf-8"));if(a0c["width"]>=0x320&&a0c["height"]>=0x1f4)return a0c;}}catch{}return{\'width\':0x578,\'height\':0x384};}()),';
const REPLACEMENT =
  'const hLG=a7z,a02=/* shine-default-window-bounds */require("./extensions/window-bounds.cjs").resolveInitialWindowBounds({userDataDir:r["app"]["getPath"]("userData"),screen:r["screen"]}),';

export function patchWindowBoundsMain(source) {
  if (source.includes(MARKER)) return { source, changed: false };
  const first = source.indexOf(TARGET);
  if (first === -1 || first !== source.lastIndexOf(TARGET)) {
    throw new Error(`Main window-bounds anchor changed: occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(TARGET, () => REPLACEMENT), changed: true };
}

export function patchWindowBoundsFiles(baseRoot = root) {
  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const res = patchWindowBoundsMain(fs.readFileSync(mainFile, 'utf8'));
  if (res.changed) fs.writeFileSync(mainFile, res.source, 'utf8');
  return { mainChanged: res.changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchWindowBoundsFiles(), null, 2));
}
