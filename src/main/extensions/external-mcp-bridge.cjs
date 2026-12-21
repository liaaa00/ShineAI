'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getBridgeToken } = require('./bridge-auth.cjs');

const DISCOVERY_FILENAME = 'external-mcp-bridge.json';

function resolveAgentMcpServerPath(baseDir = __dirname) {
  const candidates = [
    path.join(baseDir, '..', 'agent', 'AgentMCPServer.js'),
    path.join(baseDir, '..', 'AgentMCPServer.js'),
  ];
  for (const candidate of candidates) {
    const unpacked = candidate.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    if (unpacked !== candidate && fs.existsSync(unpacked)) return unpacked;
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function resolveLauncherPath(baseDir = __dirname) {
  const candidate = path.join(baseDir, 'external-mcp-launcher.cjs');
  const unpacked = candidate.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  if (unpacked !== candidate && fs.existsSync(unpacked)) return unpacked;
  return candidate;
}

function buildBridgeRecord({ userDataDir, bridgePort, bridgeToken = getBridgeToken(), execPath = process.execPath, pid = process.pid }) {
  const launcherPath = resolveLauncherPath();
  const agentMcpServerPath = resolveAgentMcpServerPath();
  return {
    version: 1,
    pid,
    bridgePort,
    bridgeToken,
    userDataDir,
    execPath,
    launcherPath,
    agentMcpServerPath,
    mcpConfigSnippet: {
      command: execPath,
      args: [launcherPath, '--user-data', userDataDir],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    },
    updatedAt: new Date().toISOString(),
  };
}

function install({ userDataDir, bridgePort, bridgeToken = getBridgeToken(), execPath = process.execPath } = {}) {
  if (!userDataDir || !Number.isInteger(bridgePort) || bridgePort <= 0) {
    return { installed: false, dispose: () => {} };
  }
  const filePath = path.join(userDataDir, DISCOVERY_FILENAME);
  const record = buildBridgeRecord({ userDataDir, bridgePort, bridgeToken, execPath });
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    console.warn('[external-mcp-bridge] Failed to write discovery file:', err?.message || err);
    return { installed: false, dispose: () => {} };
  }

  const cleanup = () => {
    try {
      const current = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (current?.pid === process.pid) fs.rmSync(filePath, { force: true });
    } catch {}
  };

  return {
    installed: true,
    filePath,
    record,
    dispose: cleanup,
  };
}

module.exports = {
  DISCOVERY_FILENAME,
  resolveAgentMcpServerPath,
  resolveLauncherPath,
  buildBridgeRecord,
  install,
};
