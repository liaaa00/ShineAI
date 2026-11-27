// Resident pages are interactive even when background automation is off.
// SHINEAI_RESIDENT=1 opts into the periodic routine/watcher timers only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundleFile = path.join(root, 'src/main/index.js');
const ANCHOR = 'const residentRuntime=require("./extensions/resident.cjs").register(residentCtx);';
const FLAG = 'const __shineaiResidentEnabled=process.env.SHINEAI_RESIDENT==="1";';
const OLD = FLAG + 'const residentRuntime=__shineaiResidentEnabled?require("./extensions/resident.cjs").register(residentCtx):null;if(!__shineaiResidentEnabled)console.log("[resident] disabled (set SHINEAI_RESIDENT=1 to enable)");';
const CURRENT = FLAG + 'const residentRuntime=require("./extensions/resident.cjs").register(residentCtx);if(!__shineaiResidentEnabled)console.log("[resident] interactive access ready; background automation disabled");';
export function countAnchors(source) { return source.split(ANCHOR).length - 1; }
export function injectResidentFlag(source) {
  const before = source;
  if (source.includes(OLD)) source = source.replace(OLD, CURRENT);
  else if (!source.includes(CURRENT)) {
    const count = countAnchors(source);
    if (count !== 1) throw new Error(`resident 锚点数量异常：期望 1，实际 ${count}（压缩产物可能已更换版本）`);
    source = source.replace(ANCHOR, CURRENT);
  }
  source = source.replace('if(residentRuntime&&residentRuntime.tick)', 'if(__shineaiResidentEnabled&&residentRuntime&&residentRuntime.tick)')
    .replace('if(residentRuntime&&residentRuntime.watcher)', 'if(__shineaiResidentEnabled&&residentRuntime&&residentRuntime.watcher)');
  return { source, changed: before !== source };
}
export function patchResidentFlag() {
  const before = fs.readFileSync(bundleFile, 'utf8');
  const { source, changed } = injectResidentFlag(before);
  if (changed) fs.writeFileSync(bundleFile, source);
  return { changed };
}
if (process.argv[1] && process.argv[1].endsWith('patch-resident-flag.mjs')) console.log(patchResidentFlag());
