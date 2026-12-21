import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Batch 1 Security & Stability bundle patches (idempotent):
// 1. AgentBridge WebSocketServer requires per-launch capability token + rejects non-empty Origin.
// 2. All internal AgentMCPServer spawn points (Provider, Codex, OpenCode/DevEco, Gemini, OpenAiApi)
//    pass `CLAUDEOPS_BRIDGE_TOKEN`, and `AgentMCPServer.js` sends `x-shineai-bridge-token`.
// 3. OpenAiApiAdapter `ToolExecutor.execute` fails closed when `preToolUse` throws or returns
//    `ask` without an `onAsk` handler (matching Claude/Web-LLM fail-closed security semantics).

const M_BRIDGE_WS = '/* shine-bridge-ws-auth-v1 */';
const M_BRIDGE_ENV_1 = '/* shine-bridge-token-env-1 */';
const M_BRIDGE_ENV_2 = '/* shine-bridge-token-env-2 */';
const M_BRIDGE_ENV_3 = '/* shine-bridge-token-env-3 */';
const M_BRIDGE_ENV_4 = '/* shine-bridge-token-env-4 */';
const M_BRIDGE_ENV_5 = '/* shine-bridge-token-env-5 */';
const M_FAIL_CLOSED = '/* shine-tool-executor-fail-closed-v1 */';
const M_MCP_WS_HDR = '/* shine-mcp-ws-token-v1 */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  if (source.indexOf(from) === -1 || source.indexOf(from) !== source.lastIndexOf(from)) {
    throw new Error(`Security & stability anchor changed: ${label}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchSecurityStabilityMain(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      'a05=new h["WebSocketServer"]({\'host\':"127.0.0.1",\'port\':0x0})',
      `a05=new h["WebSocketServer"]({'host':"127.0.0.1",'port':0x0,'verifyClient':${M_BRIDGE_WS}require("./extensions/bridge-auth.cjs").verifyBridgeClient})`,
      M_BRIDGE_WS,
      'AgentBridge WebSocketServer verifyClient auth',
    ],
    [
      "return{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),",
      `return{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),${M_BRIDGE_ENV_1}'CLAUDEOPS_BRIDGE_TOKEN':require("./extensions/bridge-auth.cjs").getBridgeToken(),`,
      M_BRIDGE_ENV_1,
      'Provider MCP bridge token env',
    ],
    [
      '"CLAUDEOPS_BRIDGE_PORT = \\""+a03+\'\\x22\',',
      `"CLAUDEOPS_BRIDGE_PORT = \\""+a03+'\\x22',${M_BRIDGE_ENV_2}"CLAUDEOPS_BRIDGE_TOKEN = \\""+require("./extensions/bridge-auth.cjs").getBridgeToken()+'\\x22',`,
      M_BRIDGE_ENV_2,
      'Codex config.toml bridge token env',
    ],
    [
      "environment:{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),",
      `environment:{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),${M_BRIDGE_ENV_3}'CLAUDEOPS_BRIDGE_TOKEN':require("./extensions/bridge-auth.cjs").getBridgeToken(),`,
      M_BRIDGE_ENV_3,
      'OpenCode/DevEco bridge token env',
    ],
    [
      "env:{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),",
      `env:{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),${M_BRIDGE_ENV_4}'CLAUDEOPS_BRIDGE_TOKEN':require("./extensions/bridge-auth.cjs").getBridgeToken(),`,
      M_BRIDGE_ENV_4,
      'Gemini bridge token env',
    ],
    [
      'a03["CLAUDEOPS_BRIDGE_PORT"]=String(this["bridgePort"]),',
      `a03["CLAUDEOPS_BRIDGE_PORT"]=String(this["bridgePort"]),${M_BRIDGE_ENV_5}a03["CLAUDEOPS_BRIDGE_TOKEN"]=require("./extensions/bridge-auth.cjs").getBridgeToken(),`,
      M_BRIDGE_ENV_5,
      'OpenAiApiAdapter MCP bridge token env',
    ],
    [
      'try{a09=await a06(a02,a03);}catch(a0a){console["warn"]("[ToolExecutor] pre_tool_use hook failed, allowing tool:",a0a);}if("deny"===a09?.["decision"])a08(a09["reason"]);else{if(\'ask\'===a09?.["decision"]){if(this["options"]["onAsk"]){const a0b=await this["options"]["onAsk"](a02,a03);a0b?.["allowed"]||a08(a0b?.["denyReason"]||"denied by user");}else console["warn"]("[ToolExecutor] pre_tool_use ask without onAsk, allowing tool:",a02);}}',
      `${M_FAIL_CLOSED}try{a09=await a06(a02,a03);}catch(a0a){console["warn"]("[ToolExecutor] pre_tool_use hook failed, blocking tool:",a0a);a08("pre_tool_use hook failed: "+(a0a?.["message"]||String(a0a)));}if("deny"===a09?.["decision"])a08(a09["reason"]);else{if('ask'===a09?.["decision"]){if(this["options"]["onAsk"]){const a0b=await this["options"]["onAsk"](a02,a03);a0b?.["allowed"]||a08(a0b?.["denyReason"]||"denied by user");}else{console["warn"]("[ToolExecutor] pre_tool_use ask without onAsk, blocking tool:",a02);a08(a09["reason"]||"requires user confirmation");}}}`,
      M_FAIL_CLOSED,
      'OpenAiApiAdapter ToolExecutor fail-closed preToolUse',
    ],
  ];

  // Handle quoted keys (`'environment':` / `'env':`) in minified main bundle cleanly.
  const quotedFix = (s) => {
    if (s.includes("'environment':{'ELECTRON_RUN_AS_NODE':'1'")) {
      patches[3][0] = "'environment':{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),";
      patches[3][1] = `'environment':{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),${M_BRIDGE_ENV_3}'CLAUDEOPS_BRIDGE_TOKEN':require("./extensions/bridge-auth.cjs").getBridgeToken(),`;
    }
    if (s.includes("'env':{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),")) {
      patches[4][0] = "'env':{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),";
      patches[4][1] = `'env':{'ELECTRON_RUN_AS_NODE':'1','CLAUDEOPS_SESSION_ID':a02,'CLAUDEOPS_BRIDGE_PORT':String(a03),${M_BRIDGE_ENV_4}'CLAUDEOPS_BRIDGE_TOKEN':require("./extensions/bridge-auth.cjs").getBridgeToken(),`;
    }
  };
  quotedFix(next);

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchSecurityStabilityAgent(source) {
  const from = "Z=new r[(_0x2d4847(0xa2c))+'t'](_0x2d4847(0x14fc)+'.0.0.1:'+y),";
  const to = `Z=new r[(_0x2d4847(0xa2c))+'t'](_0x2d4847(0x14fc)+'.0.0.1:'+y,${M_MCP_WS_HDR}process.env.CLAUDEOPS_BRIDGE_TOKEN?{headers:{'x-shineai-bridge-token':process.env.CLAUDEOPS_BRIDGE_TOKEN}}:void 0),`;
  return replaceUnique(source, from, to, M_MCP_WS_HDR, 'AgentMCPServer WS bridge token header');
}

export function patchSecurityStabilityFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainPath = path.join(root, 'src/main/index.js');
  const mainRes = patchSecurityStabilityMain(fs.readFileSync(mainPath, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainPath, mainRes.source);

  const agentPath = path.join(root, 'src/main/agent/AgentMCPServer.js');
  const agentRes = patchSecurityStabilityAgent(fs.readFileSync(agentPath, 'utf8'));
  if (agentRes.changed) fs.writeFileSync(agentPath, agentRes.source);

  return mainRes.changed || agentRes.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchSecurityStabilityFiles() ? 'patched security & stability' : 'already patched');
}
