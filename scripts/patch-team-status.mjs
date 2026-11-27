import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function once(source, before, after) {
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw Error('Team status anchor changed: ' + before.slice(0, 90));
  return source.replace(before, after);
}
export function patchTeamStatus(source) {
  source = once(source,
    'const runningCount = activeInstance?.members.filter((member) => member.status === "running" || member.status === "idle").length ?? 0;',
    'const runningCount = activeInstance?.members.filter((member) => member.status === "running").length ?? 0;');
  if (!source.includes('import { createTeamPhaseSummary }')) source = 'import { createTeamPhaseSummary } from "./dev-team-phases.mjs";\n' + source;
  source = once(source, 'function TeamsLayout() {', 'const TeamPhaseSummary = createTeamPhaseSummary({ React: reactExports, jsx: jsxRuntimeExports });\nfunction TeamsLayout() {');
  const anchor = 'return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { "data-appearance-surface": "shell", ref: rootRef, className: "relative flex h-full flex-col bg-bg-primary", children: [';
  source = once(source, anchor, anchor + '\n    jsxRuntimeExports.jsx(TeamPhaseSummary, { instanceId: activeInstanceId, zh: instance.language.startsWith("zh") }),');
  return source;
}
export function patchTeamStatusFile() {
  const renderer = new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url);
  const source = fs.readFileSync(renderer, 'utf8');
  const next = patchTeamStatus(source);
  if (next !== source) fs.writeFileSync(renderer, next);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchTeamStatusFile();
