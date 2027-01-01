'use strict';

// Performance upgrades for OpenAiApiAdapter's MCP Bridge:
//
// 1. Slim direct MCP tool definitions (`filterDirectMcpToolsForOpenAi`):
//    AgentMCPServer exposes ~47 tools (~8.4K tokens) in `awareness` mode, pushing
//    OpenAiApiAdapter's per-request `tools[]` schema to ~59 tools (~12K tokens) on
//    every turn even for simple coding/writing tasks. We keep core skill/gateway/
//    memory-recall tools directly exposed (plus orchestration tools only when
//    sub-agents/team/prototype/workflow modes are enabled), while STILL registering
//    every tool handler on `toolExecutor` so `call_mcp_tool` and direct calls always work.
//
// 2. Fast pure-JS Node launch + background pre-warming (`resolveFastMcpSpawnSpec`,
//    `dedupeMcpBridgeInit`, `scheduleMcpBridgePrewarm`, `cancelMcpBridgePrewarm`):
//    - Uses cached system `node` (>= 18) for unpacked pure-JS `AgentMCPServer.js`
//      (~5x faster cold spawn on Windows than spawning the ~150MB Electron binary),
//      with automatic fallback to `process.execPath` (`ELECTRON_RUN_AS_NODE=1`).
//    - Starts MCP bridge initialization in the background right after `startSession`
//      (for interactive non-one-shot sessions), deduplicating with `sendMessage` via
//      `session.mcpBridgePromise` and cancelling cleanly on session termination.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CORE_DIRECT_MCP_TOOLS = new Set([
  'search_skills',
  'invoke_skill',
  'search_mcp_tools',
  'call_mcp_tool',
  'list_mcp_servers',
  'shineai_capabilities',
  'memory_recall',
  'memory_save',
  'list_sessions',
  'get_session_messages',
  'search_sessions',
  'web_search',
  'fetch_url',
  'ask_user_question',
]);

const SUBAGENT_DIRECT_MCP_TOOLS = new Set([
  'spawn_agent',
  'wait_agent_idle',
  'get_agent_output',
  'get_agent_status',
  'list_agents',
  'send_to_agent',
  'terminate_agent',
  'list_providers',
]);

const TEAM_DIRECT_MCP_TOOLS = new Set([
  'create_team_definition',
  'start_team',
  'get_team_status',
  'list_teams',
  'stop_team',
  'send_team_message',
]);

const PROTOTYPE_TOOL_RE = /^(?:prototype_|canvas_|list_canvas_|update_canvas_)/i;
const WORKFLOW_TOOL_RE = /^(?:workflow_|add_workflow_|update_workflow_)/i;

let cachedSystemNode = undefined; // undefined = unprobed, null = unavailable, string = executable path

function parseNodeMajor(versionOutput) {
  const m = String(versionOutput || '').trim().match(/^v?(\d+)\./);
  return m ? Number(m[1]) : 0;
}

function resetSystemNodeCacheForTests() {
  cachedSystemNode = undefined;
}

/**
 * Probes system `node` (>= 18) once and caches the result.
 * Pure JS MCP bridge servers have zero native Electron/ABI-149 dependencies, so
 * launching them via system `node` avoids Windows Defender / Electron binary cold
 * start overhead (~96ms vs ~500-2700ms).
 */
function findFastSystemNode(options = {}) {
  const env = options.env || process.env;
  if (String(env.SHINEAI_MCP_USE_ELECTRON || '').trim() === '1') return null;
  if (options.useCache !== false && cachedSystemNode !== undefined) return cachedSystemNode;

  const platform = options.platform || process.platform;
  const runProbe = options.spawnSync || spawnSync;
  const exists = options.existsSync || fs.existsSync;

  const candidates = [];
  if (typeof env.SHINEAI_MCP_NODE_PATH === 'string' && env.SHINEAI_MCP_NODE_PATH.trim()) {
    candidates.push(env.SHINEAI_MCP_NODE_PATH.trim());
  }
  candidates.push(platform === 'win32' ? 'node.exe' : 'node');
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    candidates.push(path.join(pf, 'nodejs', 'node.exe'));
  } else {
    candidates.push('/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node');
  }

  let resolved = null;
  const seen = new Set();
  for (const bin of candidates) {
    const key = platform === 'win32' ? bin.toLowerCase() : bin;
    if (seen.has(key)) continue;
    seen.add(key);
    if (path.isAbsolute(bin) && !exists(bin)) continue;
    try {
      const res = runProbe(bin, ['-v'], {
        encoding: 'utf8',
        timeout: 1500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (!res.error && res.status === 0 && parseNodeMajor(res.stdout) >= 18) {
        resolved = bin;
        break;
      }
    } catch {
      // Try next candidate.
    }
  }

  if (options.useCache !== false) cachedSystemNode = resolved;
  return resolved;
}

function isInsideAsarArchive(filePath) {
  const p = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  if (!p.includes('.asar/')) return false;
  return !p.includes('.asar.unpacked/');
}

/**
 * Resolves the primary (fast) and fallback (Electron ELECTRON_RUN_AS_NODE=1)
 * spawn configurations for `AgentMCPServer.js`.
 */
function resolveFastMcpSpawnSpec(serverScriptPath, baseEnv = {}, options = {}) {
  const electronPath = options.electronPath || process.execPath;
  const fallbackEnv = { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' };
  const fallback = {
    command: electronPath,
    args: [serverScriptPath],
    env: fallbackEnv,
    kind: 'electron',
  };

  if (!serverScriptPath || isInsideAsarArchive(serverScriptPath)) {
    return { primary: fallback, fallback: null };
  }

  const fastNode = findFastSystemNode(options);
  if (!fastNode) {
    return { primary: fallback, fallback: null };
  }

  const nodeEnv = { ...baseEnv };
  delete nodeEnv.ELECTRON_RUN_AS_NODE;
  return {
    primary: {
      command: fastNode,
      args: [serverScriptPath],
      env: nodeEnv,
      kind: 'node',
    },
    fallback,
  };
}

/**
 * Filters MCP tool definitions registered into OpenAiApiAdapter's LLM `tools[]`
 * schema list while preserving 100% of tool handlers on `toolExecutor` and full
 * discoverability via `search_mcp_tools` / `call_mcp_tool`.
 */
function filterDirectMcpToolsForOpenAi(mcpTools, options = {}) {
  const list = Array.isArray(mcpTools) ? mcpTools : [];
  if (list.length === 0) {
    return { directTools: [], hiddenCount: 0, totalCount: 0, slimmed: false };
  }

  const env = options.env || process.env;
  if (String(env.SHINEAI_FULL_MCP_TOOLS || '').trim() === '1') {
    return { directTools: list, hiddenCount: 0, totalCount: list.length, slimmed: false };
  }

  const mode = String(options.sessionMode || options.config?.sessionMode || 'awareness').trim().toLowerCase();
  const cfg = options.config || {};
  const allowSubagents =
    mode === 'supervisor' ||
    mode === 'mission' ||
    Boolean(cfg.supervisorMode || cfg.missionMode || cfg.enableAgent);
  const allowTeam = mode === 'mission' || Boolean(cfg.missionMode);
  const allowPrototype = mode === 'prototype';
  const allowWorkflow = mode === 'workflow-builder' || mode === 'workflow';

  const hasGatewayDiscovery = list.some(
    (t) => t && (t.name === 'search_mcp_tools' || t.name === 'call_mcp_tool'),
  );
  // If the bridge did not expose discovery tools (e.g., custom test stub), never hide tools.
  if (!hasGatewayDiscovery) {
    return { directTools: list, hiddenCount: 0, totalCount: list.length, slimmed: false };
  }

  const directTools = [];
  for (const tool of list) {
    const name = String(tool?.name || '').trim();
    if (!name) continue;
    if (CORE_DIRECT_MCP_TOOLS.has(name)) {
      directTools.push(tool);
      continue;
    }
    if (allowSubagents && SUBAGENT_DIRECT_MCP_TOOLS.has(name)) {
      directTools.push(tool);
      continue;
    }
    if (allowTeam && TEAM_DIRECT_MCP_TOOLS.has(name)) {
      directTools.push(tool);
      continue;
    }
    if (allowPrototype && PROTOTYPE_TOOL_RE.test(name)) {
      directTools.push(tool);
      continue;
    }
    if (allowWorkflow && WORKFLOW_TOOL_RE.test(name)) {
      directTools.push(tool);
      continue;
    }
  }

  const hiddenCount = Math.max(0, list.length - directTools.length);
  return {
    directTools,
    hiddenCount,
    totalCount: list.length,
    slimmed: hiddenCount > 0,
  };
}

/**
 * Deduplicates concurrent `ensureMcpBridge` calls (e.g. background pre-warm racing
 * with the user's first `sendMessage`) and guards against late completion after a
 * session has already been terminated or rebuilt.
 */
function dedupeMcpBridgeInit(session, starter) {
  if (!session || session.mcpBridgeCancelled) return Promise.resolve();
  if (session.mcpBridgeInitialized && !session.mcpBridgePromise) return Promise.resolve();
  if (session.mcpBridgePromise) return session.mcpBridgePromise;

  const p = Promise.resolve()
    .then(() => starter())
    .finally(() => {
      if (session.mcpBridgePromise === p) {
        session.mcpBridgePromise = null;
      }
      if (session.mcpBridgeCancelled && session.mcpBridge) {
        const b = session.mcpBridge;
        session.mcpBridge = null;
        try { b.shutdown?.()?.catch?.(() => {}); } catch {}
      }
    });

  session.mcpBridgePromise = p;
  return p;
}

/**
 * Schedules a non-blocking background MCP bridge pre-warm right after `startSession`
 * so newly opened/resumed sessions have MCP ready by the time the user hits Send.
 */
function scheduleMcpBridgePrewarm(adapter, sessionId, session, options = {}) {
  if (!adapter || !session || session.mcpBridgeCancelled) return false;
  if (session.mcpBridgeInitialized || session.mcpBridgePromise) return false;
  if (!session.mcpBridgeConfig || !(session.mcpBridgeConfig.bridgePort > 0)) return false;
  if (options.disableAllTools || session.toolRegistry?.disableAllTools) return false;
  if (options.hasImmediateInitialPrompt) return false;

  const run = () => {
    if (session.mcpBridgeCancelled || session.mcpBridgeInitialized || session.mcpBridgePromise) return;
    if (adapter.sessions && adapter.sessions.get(sessionId) !== session) return;
    Promise.resolve(adapter.ensureMcpBridge(sessionId, session)).catch(() => {});
  };

  if (typeof setImmediate === 'function') {
    setImmediate(run);
  } else {
    setTimeout(run, 0);
  }
  return true;
}

function cancelMcpBridgePrewarm(session) {
  if (!session || typeof session !== 'object') return;
  session.mcpBridgeCancelled = true;
}

module.exports = {
  CORE_DIRECT_MCP_TOOLS,
  SUBAGENT_DIRECT_MCP_TOOLS,
  TEAM_DIRECT_MCP_TOOLS,
  parseNodeMajor,
  isInsideAsarArchive,
  findFastSystemNode,
  resetSystemNodeCacheForTests,
  resolveFastMcpSpawnSpec,
  filterDirectMcpToolsForOpenAi,
  dedupeMcpBridgeInit,
  scheduleMcpBridgePrewarm,
  cancelMcpBridgePrewarm,
};
