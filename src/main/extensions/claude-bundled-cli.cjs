'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function isJsCliPath(filePath) {
  return typeof filePath === 'string' && /\.(?:m?js|cjs)$/i.test(filePath);
}

function preferUnpacked(filePath, existsSync = fs.existsSync) {
  if (typeof filePath !== 'string' || !filePath) return filePath;
  if (filePath.includes('app.asar') && !filePath.includes('app.asar.unpacked')) {
    const unpacked = filePath.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    if (existsSync(unpacked)) return unpacked;
  }
  return filePath;
}

function platformPackageCandidates(platform = process.platform, arch = process.arch) {
  const binaryName = platform === 'win32' ? 'claude.exe' : 'claude';
  let pkgNames;
  if (platform === 'linux') {
    pkgNames = [
      `@anthropic-ai/claude-agent-sdk-linux-${arch}`,
      `@anthropic-ai/claude-agent-sdk-linux-${arch}-musl`,
    ];
  } else {
    pkgNames = [`@anthropic-ai/claude-agent-sdk-${platform}-${arch}`];
  }
  return pkgNames.map((pkgName) => ({ pkgName, binaryName }));
}

function resolveSdkBundledCliPath(options = {}) {
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const existsSync = options.existsSync || fs.existsSync;
  const resolveFn = options.resolve || require.resolve;
  const cwd = options.cwd || process.cwd();
  const baseDir = options.dirname || __dirname;
  const resourcesPath = options.resourcesPath ?? process.resourcesPath;

  const candidates = [];
  const pushCandidate = (candidate) => {
    if (!candidate) return;
    const resolved = path.resolve(preferUnpacked(candidate, existsSync));
    if (!candidates.includes(resolved)) candidates.push(resolved);
  };

  const platformPkgs = platformPackageCandidates(platform, arch);

  // 1. Prefer the platform native binary shipped alongside @anthropic-ai/claude-agent-sdk >= 0.3.x.
  for (const { pkgName, binaryName } of platformPkgs) {
    try {
      const pkgJson = resolveFn(`${pkgName}/package.json`);
      pushCandidate(path.join(path.dirname(pkgJson), binaryName));
    } catch {}
  }

  let sdkDir = null;
  try {
    sdkDir = path.dirname(resolveFn('@anthropic-ai/claude-agent-sdk'));
  } catch {
    try {
      sdkDir = path.dirname(resolveFn('@anthropic-ai/claude-agent-sdk/package.json'));
    } catch {}
  }

  const nodeModulesRoots = [];
  const pushRoot = (dir) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    if (!nodeModulesRoots.includes(resolved)) nodeModulesRoots.push(resolved);
  };
  if (sdkDir) pushRoot(path.resolve(sdkDir, '..', '..'));
  pushRoot(path.join(cwd, 'node_modules'));
  pushRoot(path.join(baseDir, '..', '..', 'node_modules'));
  pushRoot(path.join(baseDir, '..', '..', '..', 'node_modules'));
  pushRoot(path.join(baseDir, '..', '..', '..', '..', 'node_modules'));
  if (resourcesPath) {
    pushRoot(path.join(resourcesPath, 'app.asar.unpacked', 'node_modules'));
    pushRoot(path.join(resourcesPath, 'app', 'node_modules'));
    pushRoot(path.join(resourcesPath, 'app.asar', 'node_modules'));
  }

  for (const nmRoot of nodeModulesRoots) {
    for (const { pkgName, binaryName } of platformPkgs) {
      pushCandidate(path.join(nmRoot, ...pkgName.split('/'), binaryName));
    }
  }

  // 2. Fallback to legacy cli.js for older @anthropic-ai/claude-agent-sdk 0.2.x installs.
  if (sdkDir) pushCandidate(path.join(sdkDir, 'cli.js'));
  for (const nmRoot of nodeModulesRoots) {
    pushCandidate(path.join(nmRoot, '@anthropic-ai', 'claude-agent-sdk', 'cli.js'));
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function buildCliSpawnSpec(cliPath, cliArgs = [], options = {}) {
  const env = { ...(options.env || process.env) };
  if (isJsCliPath(cliPath)) {
    const command = options.nodeExecutable || process.execPath;
    if (options.electronAsNode) env.ELECTRON_RUN_AS_NODE = '1';
    return { command, args: [cliPath, ...cliArgs], env, isJs: true };
  }
  delete env.ELECTRON_RUN_AS_NODE;
  return { command: cliPath, args: [...cliArgs], env, isJs: false };
}

function resolveSdkModuleEntry(options = {}) {
  const existsSync = options.existsSync || fs.existsSync;
  const resolveFn = options.resolve || require.resolve;
  try {
    const pkgJson = resolveFn('@anthropic-ai/claude-agent-sdk/package.json');
    const pkgDir = path.dirname(preferUnpacked(pkgJson, existsSync));
    const sdkMjs = path.join(pkgDir, 'sdk.mjs');
    if (existsSync(sdkMjs)) return sdkMjs;
    const direct = preferUnpacked(resolveFn('@anthropic-ai/claude-agent-sdk'), existsSync);
    if (existsSync(direct)) return direct;
  } catch {}
  const baseDir = options.dirname || __dirname;
  const cwd = options.cwd || process.cwd();
  const resourcesPath = options.resourcesPath ?? process.resourcesPath;
  const fallbacks = [
    path.join(cwd, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs'),
    path.join(baseDir, '..', '..', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs'),
    path.join(baseDir, '..', '..', '..', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs'),
  ];
  if (resourcesPath) {
    fallbacks.push(
      path.join(resourcesPath, 'app.asar.unpacked', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs'),
      path.join(resourcesPath, 'app', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs')
    );
  }
  for (const candidate of fallbacks) {
    const resolved = path.resolve(preferUnpacked(candidate, existsSync));
    if (existsSync(resolved)) return resolved;
  }
  return null;
}

async function wrapSdkWithSseRepairProxy(mod, options = {}) {
  if (!mod || typeof mod.query !== 'function' || options.disableSseProxy) return mod;
  try {
    const sseProxy = require('./claude-sse-proxy.cjs');
    await sseProxy.ensureStarted();
    return {
      ...mod,
      query(params) {
        return mod.query(sseProxy.wrapQueryParams(params));
      },
    };
  } catch {
    return mod;
  }
}

async function loadBundledClaudeSdk(fallbackLoader, options = {}) {
  const entry = resolveSdkModuleEntry(options);
  if (entry) {
    try {
      const mod = await import(pathToFileURL(entry).href);
      if (mod && typeof mod.query === 'function') return wrapSdkWithSseRepairProxy(mod, options);
    } catch {}
  }
  if (typeof fallbackLoader === 'function') {
    const fallback = await fallbackLoader();
    return wrapSdkWithSseRepairProxy(fallback, options);
  }
  throw new Error('Failed to load @anthropic-ai/claude-agent-sdk');
}

module.exports = {
  isJsCliPath,
  platformPackageCandidates,
  resolveSdkBundledCliPath,
  buildCliSpawnSpec,
  resolveSdkModuleEntry,
  loadBundledClaudeSdk,
};
