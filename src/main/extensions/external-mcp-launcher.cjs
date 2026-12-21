'use strict';

// Standalone stdio MCP launcher for external IDE/CLI clients (e.g. VS Code Codex).
// Discovers the running ShineAI instance's internal AgentBridge port and launches
// AgentMCPServer.js in supervisor mode so external clients call ShineAI's internal
// session/capability APIs directly without desktop GUI automation.

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DISCOVERY_FILENAME = 'external-mcp-bridge.json';

function parseArgs(argv) {
  let userDataDir = process.env.SHINEAI_USER_DATA || '';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--user-data' && argv[i + 1]) {
      userDataDir = argv[i + 1];
      i += 1;
    } else if (argv[i].startsWith('--user-data=')) {
      userDataDir = argv[i].slice('--user-data='.length);
    }
  }
  return { userDataDir };
}

function getCandidateDiscoveryPaths(explicitUserDataDir) {
  if (explicitUserDataDir) {
    return [path.join(explicitUserDataDir, DISCOVERY_FILENAME)];
  }
  const candidates = [];
  const appData = process.env.APPDATA || (
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.config')
  );
  const relativeCandidates = [
    path.join('ShineAI', 'Desktop'),
    'ShineAI',
    'ShineAI-Dev',
    'ClaudeOps',
    'claudeops-dev',
  ];
  for (const rel of relativeCandidates) {
    const p = path.join(appData, rel, DISCOVERY_FILENAME);
    if (!candidates.includes(p)) candidates.push(p);
  }
  // Dev workspace fallback (<repo>/.data/external-mcp-bridge.json)
  const devData = path.resolve(__dirname, '..', '..', '..', '.data', DISCOVERY_FILENAME);
  if (!candidates.includes(devData)) candidates.push(devData);
  return candidates;
}

function probePort(port, timeoutMs = 400) {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port <= 0 || port >= 65536) {
      resolve(false);
      return;
    }
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch {}
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function discoverLiveBridge({ userDataDir } = {}) {
  const envPort = Number(process.env.CLAUDEOPS_BRIDGE_PORT || process.env.SHINEAI_BRIDGE_PORT || 0);
  if (Number.isInteger(envPort) && envPort > 0 && await probePort(envPort)) {
    return {
      bridgePort: envPort,
      bridgeToken: process.env.CLAUDEOPS_BRIDGE_TOKEN || process.env.SHINEAI_BRIDGE_TOKEN || '',
      agentMcpServerPath: path.join(__dirname, '..', 'agent', 'AgentMCPServer.js'),
      source: 'env',
    };
  }
  const candidates = getCandidateDiscoveryPaths(userDataDir);
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const port = Number(data?.bridgePort || 0);
      if (await probePort(port)) {
        return {
          bridgePort: port,
          bridgeToken: typeof data?.bridgeToken === 'string' ? data.bridgeToken : '',
          agentMcpServerPath: data.agentMcpServerPath || path.join(__dirname, '..', 'agent', 'AgentMCPServer.js'),
          execPath: data.execPath,
          source: filePath,
        };
      }
    } catch {}
  }
  return null;
}

async function main() {
  const { userDataDir } = parseArgs(process.argv.slice(2));
  const discovered = await discoverLiveBridge({ userDataDir });
  if (!discovered) {
    process.stderr.write('[shineai-internal-mcp] ShineAI is not running or internal AgentBridge port is unavailable.\n');
    process.exit(1);
  }
  const serverPath = fs.existsSync(discovered.agentMcpServerPath)
    ? discovered.agentMcpServerPath
    : path.join(__dirname, '..', 'agent', 'AgentMCPServer.js');
  const child = spawn(process.execPath, [serverPath], {
    stdio: ['inherit', 'inherit', 'inherit'],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      CLAUDEOPS_BRIDGE_PORT: String(discovered.bridgePort),
      ...(discovered.bridgeToken ? { CLAUDEOPS_BRIDGE_TOKEN: discovered.bridgeToken } : {}),
      CLAUDEOPS_SESSION_ID: process.env.CLAUDEOPS_SESSION_ID || 'external-mcp-client',
      CLAUDEOPS_SESSION_MODE: process.env.CLAUDEOPS_SESSION_MODE || 'supervisor',
      CLAUDEOPS_WORK_DIR: process.env.CLAUDEOPS_WORK_DIR || process.cwd(),
    },
    windowsHide: true,
  });
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? 0);
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      try { child.kill(sig); } catch {}
    });
  }
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`[shineai-internal-mcp] ${err?.message || err}\n`);
    process.exit(1);
  });
}

module.exports = {
  parseArgs,
  getCandidateDiscoveryPaths,
  probePort,
  discoverLiveBridge,
};
