import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Wire agent-recovery-bridge.cjs into AgentManagerV2 so child subagents surface
// upstream transient retries and immediately report exhausted retries (e.g. HTTP 503)
// to the parent session instead of silently stalling in waiting_input.

const MARKER_INIT = '/* shine-agent-recovery-bridge */';
const MARKER_LABEL = '/* shine-agent-provider-error-label */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  if (source.indexOf(from) === -1 || source.indexOf(from) !== source.lastIndexOf(from)) {
    throw new Error(`Agent recovery bridge anchor changed: ${label}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchAgentRecoveryBridgeMain(source) {
  let next = source;
  let changed = false;

  const initFrom = `this["sessionManager"]['on']("activity",this["onSessionActivity"]);}`;
  const initTo = `this["sessionManager"]['on']("activity",this["onSessionActivity"]);${MARKER_INIT}require("./extensions/agent-recovery-bridge.cjs").installAgentRecoveryBridge(this,require("./extensions/transient-stream-recovery.cjs"));}`;
  const r1 = replaceUnique(next, initFrom, initTo, MARKER_INIT, 'AgentManagerV2 constructor activity subscription');
  next = r1.source;
  changed = changed || r1.changed;

  const labelFrom = `"AGENT_STALLED"===a03["tag"]?"子 Agent 进展停滞："+a04:"子 Agent 需要处理："+a04;`;
  const labelTo = `"provider_api_error"===a03["reasonCode"]?${MARKER_LABEL}"子 Agent 上游请求失败："+a04:"AGENT_STALLED"===a03["tag"]?"子 Agent 进展停滞："+a04:"子 Agent 需要处理："+a04;`;
  const r2 = replaceUnique(next, labelFrom, labelTo, MARKER_LABEL, 'buildParentLifecycleDisplayText provider_api_error label');
  next = r2.source;
  changed = changed || r2.changed;

  return { source: next, changed };
}

export function patchAgentRecoveryBridge() {
  const mainFile = new URL('../src/main/index.js', import.meta.url);
  const res = patchAgentRecoveryBridgeMain(fs.readFileSync(mainFile, 'utf8'));
  if (res.changed) fs.writeFileSync(mainFile, res.source);
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchAgentRecoveryBridge() ? 'patched agent recovery bridge' : 'already patched');
}
