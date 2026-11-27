import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
function once(source,before,after) {
  if (source.indexOf(before)<0 || source.indexOf(before)!==source.lastIndexOf(before)) throw Error(`Screenshot fix anchor changed: ${before.slice(0,100)}`);
  return source.replace(before,()=>after);
}
export function patchScreenshotFixes(source) {
  if (source.includes('"data-shine-team-template": true')) return source;
  const start=source.indexOf('(templatesListExpanded ? visibleTeamTemplates'),end=source.indexOf('visibleTeamTemplates.length > MAX_VISIBLE_TEMPLATES',start);
  if(start<0||end<=start) throw Error('Team template region missing');
  let cards=source.slice(start,end);
  cards=once(cards,'onContextMenu: (e3) => {','"data-shine-team-template": true, onContextMenu: (e3) => {');
  cards=once(cards,'group-hover:text-white transition-colors','transition-colors');
  cards=once(cards,'className: "text-xs font-semibold text-text-primary truncate flex-1 transition-colors", title: def.name','"data-shine-team-title": true, className: "text-xs font-semibold text-text-primary truncate flex-1 transition-colors", title: def.name');
  cards=once(cards,'className: "inline-flex items-center gap-[3px] px-1.5 py-[1px] rounded text-micro font-semibold",','"data-shine-team-role": true, className: "inline-flex items-center gap-[3px] px-1.5 py-[1px] rounded text-micro font-semibold",');
  cards=once(cards,'className: "inline-flex items-center gap-[3px] px-1.5 py-[1px] rounded text-micro font-semibold bg-accent-yellow/10 text-accent-yellow"','"data-shine-team-role": true, className: "inline-flex items-center gap-[3px] px-1.5 py-[1px] rounded text-micro font-semibold"');
  cards=once(cards,'className: "flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-all shrink-0"','"data-shine-team-actions": true, className: "flex items-center gap-1 transition-all shrink-0"');
  cards=once(cards,'title: t2("instancesPanel.template.launchTitle"),','"data-shine-team-launch": true, title: t2("instancesPanel.template.launchTitle"),');
  source=source.slice(0,start)+cards+source.slice(end);
  // Reuse the original renderer and persona, without another floating/drag loop.
  source=once(source,'className: "shine-reminder-trigger", children: [','className: "shine-reminder-trigger shine-pet-trigger", children: [');
  source=once(source,'jsxRuntimeExports.jsx(Bell, { size: 17, strokeWidth: 1.75, "aria-hidden": true }),','jsxRuntimeExports.jsx("span", { "data-shine-pet-avatar": true, "aria-hidden": true, children: jsxRuntimeExports.jsx(LayeredPetRenderer, { mood: "idle", avatarType: persona2.avatarType, species: persona2.petSpecies, stage: PET_STAGES[0], size: 46, alt: "", applyMoodMotion: false }) }),');
  return source;
}
export function patchScreenshotFixesFile() {
  const file=new URL('../src/renderer/assets/index-0LVJEr5c.js',import.meta.url);
  const before=fs.readFileSync(file,'utf8'),after=patchScreenshotFixes(before);
  if(before!==after)fs.writeFileSync(file,after);
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===path.resolve(process.argv[1]))patchScreenshotFixesFile();
