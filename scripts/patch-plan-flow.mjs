import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The task-plan card belongs to the conversation flow: render it after the current turn's
// last message so it scrolls with the content, stays horizontally centred and shrinks to its
// content. It replaces the previous bottom-dock mount above the composer.
const MARKER = '/* shine-plan-flow */';
const ANCHOR = `] }),\n                  waitingPlaceholder,`;

const FLOW = `/* shine-plan-flow */ (() => {
                    const flowTurn = agentView.last;
                    if (!flowTurn || !flowTurn.steps.length) return null;
                    const flowFoldable = flowTurn.state !== "live" && !!settings3.collapseProcessMessages;
                    if (flowFoldable && !(turnOpenOverrides.get(flowTurn.id) ?? flowTurn.defaultOpen)) return null;
                    return jsxRuntimeExports.jsx("div", { className: "shine-plan-flow", children: jsxRuntimeExports.jsx(AgentUI.Plan, { turn: flowTurn, zh: liveFooterState.zh2 }) });
                  })(),`;

export function patchPlanFlow() {
  const target = new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url);
  let source = fs.readFileSync(target, 'utf8');
  if (source.includes(MARKER)) return false;
  const dockStart = source.indexOf('/* shine-plan-dock */');
  const strip = source.indexOf('/* shine-task-progress: strip */');
  if (dockStart >= 0 && dockStart < strip) source = source.slice(0, dockStart) + source.slice(strip);
  if (source.indexOf(ANCHOR) === -1 || source.indexOf(ANCHOR) !== source.lastIndexOf(ANCHOR)) {
    throw new Error('Plan flow anchor changed');
  }
  source = source.replace(ANCHOR, () => `] }),\n                  ${FLOW}\n                  waitingPlaceholder,`);
  fs.writeFileSync(target, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchPlanFlow() ? 'patched plan flow' : 'already patched');
}
