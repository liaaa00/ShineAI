import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
function once(source,from,to){if(source.split(from).length!==2)throw Error('Pet drag anchor changed: '+from);return source.replace(from,()=>to);}
export function patchPetDrag(source){
  if(source.includes('/* shine-pet-drag */'))return source;
  source=once(source,'function ButlerFloat() {','function ButlerFloat() {\n  /* shine-pet-drag */ const petDragRef = createPetDragRef(reactExports);');
  source=once(source,'className: "shine-reminder-dock fixed z-[9999]",','ref: petDragRef, className: "shine-reminder-dock fixed z-[9999]",');
  return 'import { createPetDragRef } from "./dev-pet-drag.mjs";\n'+source;
}
export function patchPetDragFiles(){const file=new URL('../src/renderer/assets/index-0LVJEr5c.js',import.meta.url),before=fs.readFileSync(file,'utf8'),after=patchPetDrag(before);if(after!==before)fs.writeFileSync(file,after);}
if(process.argv[1]&&fileURLToPath(import.meta.url)===path.resolve(process.argv[1]))patchPetDragFiles();
