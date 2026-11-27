import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const helper = 'require("./extensions/team-reliability.cjs")';
export function patchTeamReliabilityMain(source) {
  if (source.includes('/* shine-team-reliability */')) return source;
  const start = source.indexOf('if(!a06){const a0E=this["repository"]["getTeamTaskById"](a04["taskId"]);');
  const end = source.indexOf('const a07=/^reviewer-\\d+$/', start);
  if (start < 0 || end <= start || end - start > 2200) throw Error('Missing review recovery anchor');
  source = source.slice(0, start) + `if(!a06)return ${helper}.missingReview(this["repository"]["getTeamTaskById"](a04["taskId"]));` + source.slice(end);
  const anchor = 'this["clearAllTeamMemberQueues"](a03),this["cancelReviewerAgent"](a03),this["disposeReviewerPool"](a03),this["ctx"]["orchestrator"]["cancelLeader"](a03),';
  if (source.split(anchor).length !== 2) throw Error('Team finalize anchor changed');
  source = source.replace(anchor, `/* shine-team-reliability */${helper}.assertTeamDeliverable(this["ctx"],a03);` + anchor);
  const complete = 'this["ctx"]["repository"]["completeAllActiveTasks"](a02),';
  // Only the manual finalize body loses this mutation; other callers remain untouched.
  const a = source.indexOf('["finalizeTeamByUser"](a02){const gn9');
  const b = source.indexOf('async["continueWithLeader"]', a);
  if (a < 0 || b < a || !source.slice(a, b).includes(complete)) throw Error('Finalize completion anchor changed');
  return source.slice(0, a) + source.slice(a, b).replace(complete, '') + source.slice(b);
}
export function patchTeamReliabilityRenderer(source) {
  const before = 'notifyTeamActionFailed("finalizeFailed", error2);';
  const after = 'notifyTeamActionFailed("finalizeFailed", error2); return; /* shine-team-finalize-failed */';
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw Error('Finalize UI failure anchor changed');
  return source.replace(before, after);
}
export function patchTeamReliabilityFiles() {
  for (const [file, patch] of [['../src/main/index.js', patchTeamReliabilityMain], ['../src/renderer/assets/index-0LVJEr5c.js', patchTeamReliabilityRenderer]]) {
    const url = new URL(file, import.meta.url), source = fs.readFileSync(url, 'utf8');
    const next = patch(source); if (next !== source) fs.writeFileSync(url, next);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchTeamReliabilityFiles();
