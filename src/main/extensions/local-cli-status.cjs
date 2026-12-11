'use strict';
// Readable implementation of the official 1.0.9 "local CLI status" feature.
// It answers, for every CLI-backed provider: is the CLI actually installed on
// this machine, where is it, and what version is it. Nothing here downloads or
// installs a CLI, and nothing here touches hosted services.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

// Adapter types that run a local command-line program. Kept in sync with the
// renderer's provider adapter list; an adapter outside this set is not probed.
const LOCAL_CLI_ADAPTER_TYPES = new Set([
  'claude-sdk', 'codex-appserver', 'copilot-sdk', 'cursor-acp', 'kimi-acp',
  'grok-acp', 'mimo-acp', 'opencode-sdk', 'deveco-code', 'iflow-acp',
  'gemini-headless', 'gemini-core',
]);
const DEFAULT_CLI_COMMANDS = { 'claude-sdk': 'claude', 'codex-appserver': 'codex' };
// Bundled platform target mapping for @openai/codex-<platform> native binaries.
const CODEX_PLATFORM_TARGETS = {
  'win32-x64': { pkg: '@openai/codex-win32-x64', target: 'x86_64-pc-windows-msvc', exe: 'codex.exe' },
  'win32-arm64': { pkg: '@openai/codex-win32-arm64', target: 'aarch64-pc-windows-msvc', exe: 'codex.exe' },
  'darwin-x64': { pkg: '@openai/codex-darwin-x64', target: 'x86_64-apple-darwin', exe: 'codex' },
  'darwin-arm64': { pkg: '@openai/codex-darwin-arm64', target: 'aarch64-apple-darwin', exe: 'codex' },
  'linux-x64': { pkg: '@openai/codex-linux-x64', target: 'x86_64-unknown-linux-musl', exe: 'codex' },
  'linux-arm64': { pkg: '@openai/codex-linux-arm64', target: 'aarch64-unknown-linux-musl', exe: 'codex' },
};

function candidateSearchRoots() {
  const roots = [];
  const add = dir => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    if (!roots.includes(resolved)) roots.push(resolved);
  };
  add(path.resolve(__dirname, '..'));
  add(path.resolve(__dirname, '../..'));
  add(path.resolve(__dirname, '../../..'));
  if (process.resourcesPath) {
    add(path.join(process.resourcesPath, 'app.asar.unpacked'));
    add(path.join(process.resourcesPath, 'app'));
    add(process.resourcesPath);
  }
  add(process.cwd());
  return roots;
}

function resolveCodexBundledCliPath() {
  const info = CODEX_PLATFORM_TARGETS[`${process.platform}-${process.arch}`];
  for (const base of candidateSearchRoots()) {
    if (info) {
      const nativeHit = existingExecutable(path.join(base, 'node_modules', ...info.pkg.split('/'), 'vendor', info.target, 'bin', info.exe));
      if (nativeHit) return nativeHit;
    }
    const jsHit = existingExecutable(path.join(base, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'));
    if (jsHit) return jsHit;
  }
  return null;
}

function resolveBundledCli(adapterType) {
  if (adapterType === 'claude-sdk') {
    try {
      const { resolveSdkBundledCliPath } = require('./claude-bundled-cli.cjs');
      const hit = typeof resolveSdkBundledCliPath === 'function' ? resolveSdkBundledCliPath({ dirname: __dirname }) : null;
      return hit ? existingExecutable(hit) : null;
    } catch { return null; }
  }
  if (adapterType === 'codex-appserver') {
    return resolveCodexBundledCliPath();
  }
  return null;
}

function decodeProcessOutput(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
  if (!buf.length) return '';
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch {}
  if (process.platform === 'win32') {
    for (const encoding of ['gbk', 'gb18030']) {
      try { return new TextDecoder(encoding, { fatal: true }).decode(buf); } catch {}
    }
  }
  return buf.toString('utf8');
}
// A status is reused for five minutes unless the provider configuration that
// affects it changes, or the renderer asks for a forced recheck.
const CACHE_TTL_MS = 5 * 60 * 1000;
const PROBE_TIMEOUT_MS = 10 * 1000;
const VERSION_TIMEOUT_MS = 6 * 1000;
const VERSION_PATTERN = /\d+\.\d+(?:\.\d+)?(?:[-+.][0-9A-Za-z.-]+)?/;
const UNSUPPORTED_VERSION_FLAG = /unknown\s+(?:option|flag|argument)|unrecognized\s+(?:option|flag|argument)|invalid\s+option|unexpected\s+argument|flag\s+provided\s+but\s+not\s+defined|\busage:/i;
const statuses = new Map();

function isLocalCliAdapter(adapterType) {
  return typeof adapterType === 'string' && LOCAL_CLI_ADAPTER_TYPES.has(adapterType);
}

function isLocalCliProvider(provider) {
  return Boolean(provider && typeof provider === 'object' && isLocalCliAdapter(provider.adapterType));
}

function cliCommand(provider) {
  const explicit = typeof provider.command === 'string' ? provider.command.trim() : '';
  return explicit || DEFAULT_CLI_COMMANDS[provider.adapterType] || '';
}

function signatureOf(provider) {
  const manual = typeof provider.executablePath === 'string' ? provider.executablePath.trim() : '';
  return [cliCommand(provider), manual, provider.nodeVersion || ''].join('|');
}

function existingExecutable(candidate) {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile() && !stat.isSymbolicLink()) return null;
    if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
    return candidate;
  } catch { return null; }
}

// Windows resolves `claude` through PATHEXT (.exe/.cmd/.bat/...); other systems
// either find the bare name or nothing. Directories on PATH are inspected
// instead of shelling out so the probe cannot execute an arbitrary program
// named by the manifest.
function searchPath(command, env = process.env) {
  if (process.platform !== 'win32') {
    const found = path.isAbsolute(command) ? existingExecutable(command) : null;
    if (found) return found;
    for (const dir of String(env.PATH || '').split(path.delimiter)) {
      if (!dir) continue;
      const hit = existingExecutable(path.join(dir, command));
      if (hit) return hit;
    }
    return null;
  }
  const extensions = String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map(item => item.trim().toLowerCase()).filter(Boolean);
  const suffixes = path.extname(command) ? [''] : extensions;
  const dirs = (String(env.PATH || '').split(path.delimiter)).map(item => item.trim().replace(/^"|"$/g, '')).filter(Boolean);
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const hit = existingExecutable(path.join(dir, command + suffix));
      if (hit) return hit;
    }
  }
  return null;
}

function firstLineSummary(text, max = 160) {
  const line = String(text || '')
    .split(/\r?\n/)
    .map(item => item.trim())
    .find(Boolean);
  return line ? line.slice(0, max) : '';
}

function probeExecutable(executable) {
  const lower = executable.toLowerCase();
  const isScript = /\.(c|m)?js$/.test(lower);
  const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/.test(lower);
  const command = isScript ? process.execPath : needsShell ? `"${executable}"` : executable;
  const args = isScript ? [executable, '--version'] : ['--version'];
  const env = isScript ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
  return new Promise(resolve => {
    execFile(command, args, { encoding: 'buffer', timeout: VERSION_TIMEOUT_MS, windowsHide: true, shell: needsShell, env }, (error, stdout, stderr) => {
      const outText = decodeProcessOutput(stdout);
      const errText = decodeProcessOutput(stderr);
      const output = outText + '\n' + errText;
      const match = output.match(VERSION_PATTERN);
      const version = match ? match[0] : null;
      const exitCode = !error ? 0 : (typeof error.code === 'number' ? error.code : null);
      const spawnErrorCode = error && typeof error.code === 'string' ? error.code : null;
      const signal = error?.signal || null;
      const timedOut = Boolean(error && error.killed && (signal === 'SIGTERM' || /timed?\s*out/i.test(String(error.message || ''))));
      const detail = firstLineSummary(errText) || firstLineSummary(outText) || (error?.message ? firstLineSummary(error.message) : '');
      const unsupportedFlag = !version && !timedOut && !spawnErrorCode && exitCode !== 0 && UNSUPPORTED_VERSION_FLAG.test(output);
      resolve({ version, exitCode, spawnErrorCode, signal, timedOut, detail, unsupportedFlag });
    });
  });
}

async function probeVersion(executable) {
  const result = await probeExecutable(executable);
  return result.version;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('CLI check timed out'), { code: 'LOCAL_CLI_TIMEOUT' })), ms);
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

async function buildStatus(provider) {
  const manual = typeof provider.executablePath === 'string' ? provider.executablePath.trim() : '';
  const base = {
    providerId: provider.id,
    source: manual ? 'manual' : 'auto',
    signature: signatureOf(provider),
    checkedAt: Date.now(),
    command: cliCommand(provider) || null,
  };
  try {
    const explicit = typeof provider.command === 'string' ? provider.command.trim() : '';
    const command = cliCommand(provider);
    const defaultCommand = DEFAULT_CLI_COMMANDS[provider.adapterType] || '';
    const useBundledFirst = !manual && (!explicit || explicit === defaultCommand);
    const bundled = useBundledFirst ? resolveBundledCli(provider.adapterType) : null;
    if (!manual && !command && !bundled) {
      // No command and no manual path: nothing can be on PATH to look for.
      return { ...base, state: 'missing', resolvedPath: null, version: null };
    }
    const candidate = manual
      ? (path.isAbsolute(manual) ? existingExecutable(manual) : searchPath(manual))
      : (bundled || (command ? searchPath(command) : null));
    const source = manual ? 'manual' : (bundled && candidate === bundled ? 'bundled' : 'auto');
    if (!candidate) {
      return {
        ...base,
        source,
        state: manual ? 'invalid' : 'missing',
        resolvedPath: manual || null,
        version: null,
      };
    }
    const statusBase = { ...base, source, bundled: source === 'bundled' };
    const probe = await probeExecutable(candidate);
    if (probe.timedOut) {
      return {
        ...statusBase,
        state: 'timeout',
        resolvedPath: candidate,
        version: null,
        versionStatus: 'unknown',
        exitCode: probe.exitCode,
        reason: 'CLI 版本探测超时',
      };
    }
    if (probe.version) {
      return {
        ...statusBase,
        state: 'available',
        resolvedPath: candidate,
        version: probe.version,
        versionStatus: 'detected',
        exitCode: probe.exitCode,
      };
    }
    if (!probe.spawnErrorCode && (probe.exitCode === 0 || probe.unsupportedFlag)) {
      return {
        ...statusBase,
        state: 'available',
        resolvedPath: candidate,
        version: null,
        versionStatus: 'unknown',
        exitCode: probe.exitCode,
      };
    }
    const codeLabel = probe.spawnErrorCode
      ? probe.spawnErrorCode
      : probe.exitCode !== null
        ? `退出码 ${probe.exitCode}`
        : probe.signal
          ? `信号 ${probe.signal}`
          : '未知错误';
    const reason = probe.detail
      ? `CLI 启动失败（${codeLabel}）：${probe.detail}`
      : `CLI 启动失败（${codeLabel}）`;
    return {
      ...statusBase,
      state: 'error',
      resolvedPath: candidate,
      version: null,
      versionStatus: 'failed',
      exitCode: probe.exitCode,
      reason,
    };
  } catch (error) {
    return {
      ...base,
      state: 'error',
      resolvedPath: manual || null,
      version: null,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

async function statusFor(provider, { force }) {
  const cached = statuses.get(provider.id);
  const fresh = cached && cached.signature === signatureOf(provider) && Date.now() - cached.checkedAt < CACHE_TTL_MS;
  if (!force && fresh) return cached;
  let status;
  try { status = await withTimeout(buildStatus(provider), PROBE_TIMEOUT_MS); }
  catch (error) {
    status = {
      providerId: provider.id,
      source: typeof provider.executablePath === 'string' && provider.executablePath.trim() ? 'manual' : 'auto',
      signature: signatureOf(provider),
      state: error?.code === 'LOCAL_CLI_TIMEOUT' ? 'timeout' : 'error',
      resolvedPath: provider.executablePath?.trim() || null,
      version: null,
      checkedAt: Date.now(),
      ...(error?.code === 'LOCAL_CLI_TIMEOUT' ? {} : { reason: error instanceof Error ? error.message : String(error) }),
    };
  }
  statuses.set(provider.id, status);
  return status;
}

function broadcastProviderChanged() {
  for (const window of require('electron').BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue;
    try { window.webContents.send('provider:changed'); } catch { /* window closing */ }
  }
}

function register({ database }) {
  const electron = require('electron');
  const listProviders = () => {
    try { return database?.getAllProviders?.() || []; } catch { return []; }
  };

  electron.ipcMain.handle('provider:local-cli-status', async (_event, payload) => {
    const requested = Array.isArray(payload?.providerIds) ? payload.providerIds.map(String) : null;
    const force = Boolean(payload?.force);
    if (force) {
      const scoped = requested ? new Set(requested) : null;
      for (const id of [...statuses.keys()]) if (!scoped || scoped.has(id)) statuses.delete(id);
    }
    const providers = listProviders().filter(isLocalCliProvider)
      .filter(provider => !requested || requested.includes(provider.id));
    return Promise.all(providers.map(provider => statusFor(provider, { force })));
  });

  electron.ipcMain.handle('provider:local-cli-select-executable', async (event, providerId) => {
    try {
      const id = String(providerId ?? '').trim();
      const provider = listProviders().find(item => item?.id === id);
      if (!provider || !isLocalCliProvider(provider)) return { success: false, error: 'unknown-provider' };
      const parent = electron.BrowserWindow.fromWebContents(event.sender);
      const filters = process.platform === 'win32'
        ? [{ name: 'CLI executable', extensions: ['exe', 'cmd', 'bat', 'js'] }, { name: 'All files', extensions: ['*'] }]
        : [{ name: 'All files', extensions: ['*'] }];
      const options = { properties: ['openFile'], title: `Select CLI executable for ${provider.name || id}`, filters };
      const result = parent ? await electron.dialog.showOpenDialog(parent, options) : await electron.dialog.showOpenDialog(options);
      if (result.canceled || !result.filePaths?.[0]) return { success: false, canceled: true };
      const selected = result.filePaths[0];
      database.updateProvider(id, { executablePath: selected });
      statuses.delete(id);
      broadcastProviderChanged();
      const status = await statusFor({ ...provider, executablePath: selected }, { force: true });
      return { success: true, executablePath: selected, status };
    } catch (error) {
      console.error('[IPC] PROVIDER_LOCAL_CLI_SELECT_EXECUTABLE error:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}

module.exports = {
  register,
  LOCAL_CLI_ADAPTER_TYPES,
  DEFAULT_CLI_COMMANDS,
  isLocalCliAdapter,
  isLocalCliProvider,
  cliCommand,
  signatureOf,
  searchPath,
  existingExecutable,
  resolveBundledCli,
  probeExecutable,
  probeVersion,
  buildStatus,
};
