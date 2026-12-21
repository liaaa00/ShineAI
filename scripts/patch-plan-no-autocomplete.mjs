import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Upstream SessionManagerV2.maybeCompleteSessionTodosOnAgentCompletion blindly rewrites
// every step in the parent session's latestTodos to `completed` the moment ANY single
// child agent finishes — even when the parent model never checked those steps off and
// other parallel subagents are still running. Never fabricate plan completion.
const MARKER = '/* shine-plan-no-autocomplete */';
const FROM = `["maybeCompleteSessionTodosOnAgentCompletion"](a02){const bo6=a7z,a03=this["sessions"]["get"](a02);`;
const TO = `["maybeCompleteSessionTodosOnAgentCompletion"](a02){return;${MARKER}const bo6=a7z,a03=this["sessions"]["get"](a02);`;

export function patchPlanNoAutocomplete() {
  const mainFile = new URL('../src/main/index.js', import.meta.url);
  let source = fs.readFileSync(mainFile, 'utf8');
  if (source.includes(MARKER)) return false;
  if (source.indexOf(FROM) === -1 || source.indexOf(FROM) !== source.lastIndexOf(FROM)) {
    throw new Error('Plan no-autocomplete anchor changed');
  }
  source = source.replace(FROM, () => TO);
  fs.writeFileSync(mainFile, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchPlanNoAutocomplete() ? 'disabled blind plan auto-complete on subagent completion' : 'already patched');
}
