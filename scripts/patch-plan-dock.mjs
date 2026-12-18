import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The task-plan card used to be injected where the first update_plan tool call sits in the
// turn. As the turn grows it scrolls out of view, so live progress was never visible.
// Move it to the bottom strip just above the composer (same dock as the task-status line),
// rendered for the latest turn and honouring the same expand/collapse state.
const MARKER = '/* shine-plan-dock */';

const INLINE = `if (agentOpen && agentTurn?.steps.length && agentTurn.anchor === group2) {
                        elements.push(jsxRuntimeExports.jsx("div", { className:processRowIndent, children:jsxRuntimeExports.jsx(AgentUI.Plan,{turn:agentTurn,zh:agentZh}) }, "agent-plan-"+agentTurn.id));
                      }`;

const DOCK = `${MARKER} (() => {
            const dockTurn = agentView.last;
            if (!dockTurn || !dockTurn.steps.length) return null;
            const dockFoldable = dockTurn.state !== "live" && !!settings3.collapseProcessMessages;
            if (dockFoldable && !(turnOpenOverrides.get(dockTurn.id) ?? dockTurn.defaultOpen)) return null;
            return jsxRuntimeExports.jsx("div", { className: "px-4 pb-1 w-full max-w-[1040px] mx-auto", children: jsxRuntimeExports.jsx(AgentUI.Plan, { turn: dockTurn, zh: liveFooterState.zh2 }) });
          })(),
          /* shine-task-progress: strip */`;

const ANCHOR = '/* shine-task-progress: strip */';

export function patchPlanDock() {
  const target = new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url);
  let source = fs.readFileSync(target, 'utf8');
  if (source.includes(MARKER)) return false;
  if (source.indexOf(INLINE) === -1 || source.indexOf(INLINE) !== source.lastIndexOf(INLINE)) {
    throw new Error('Plan dock inline anchor changed');
  }
  if (source.indexOf(ANCHOR) === -1 || source.indexOf(ANCHOR) !== source.lastIndexOf(ANCHOR)) {
    throw new Error('Plan dock bottom anchor changed');
  }
  source = source.replace(INLINE, () => '/* shine-plan-dock: inline removed */');
  source = source.replace(ANCHOR, () => DOCK);
  fs.writeFileSync(target, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchPlanDock() ? 'patched plan dock' : 'already patched');
}
