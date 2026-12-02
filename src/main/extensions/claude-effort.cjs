'use strict';
const fs = require('node:fs');
const path = require('node:path');
const dirtyEffort = Symbol('pending Claude effort update');
const ownedProcesses = new WeakMap();
function trackQueryProcess(adapter, id, options) {
  let sessions = ownedProcesses.get(adapter);
  if (!sessions) { sessions = new Map(); ownedProcesses.set(adapter, sessions); }
  const customSpawn = options.spawnClaudeCodeProcess;
  options.spawnClaudeCodeProcess = spec => {
    const child = customSpawn ? customSpawn(spec) : require('node:child_process').spawn(spec.command, spec.args, {
      cwd: spec.cwd, env: spec.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    if (!customSpawn && child.stderr) child.stderr.on('data', bytes => options.stderr?.(bytes.toString()));
    let children = sessions.get(id);
    if (!children) { children = new Set(); sessions.set(id, children); }
    children.add(child);
    const remove = () => { children.delete(child); if (!children.size && sessions.get(id) === children) sessions.delete(id); };
    child.once('exit', remove);
    child.once('error', remove);
    return child;
  };
}
function stopOwnedQueryProcesses(adapter, id) {
  const children = ownedProcesses.get(adapter)?.get(id);
  if (!children) return;
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode != null) continue;
    // User stop only: bypass the SDK's Windows 2s + 5s graceful-close delay.
    // Use the actual owned ChildProcess object, never a process-name lookup.
    child.kill('SIGKILL');
  }
}
const levels = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
function normalizeEffort(value) {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string' || !levels.has(value.trim().toLowerCase())) throw new Error('Invalid Claude reasoning effort');
  return value.trim().toLowerCase();
}
function selectedEffort(adapter, id, config) {
  return normalizeEffort(adapter.sessionEfforts.has(id) ? adapter.sessionEfforts.get(id) : config.reasoningEffort);
}
function isCustomEndpoint(value) {
  if (!value) return false;
  try { return new URL(value).hostname.toLowerCase() !== 'api.anthropic.com'; }
  catch { return false; }
}
function requiresAdaptiveThinkingOverride(model) {
  if (typeof model !== 'string') return false;
  const normalized = model.trim().toLowerCase();
  // Bundled @anthropic-ai/claude-agent-sdk@0.2.112 hardcodes adaptive thinking only for
  // opus-4-6, opus-4-7 and sonnet-4-6; newer 5.x/4.8+ Claude aliases fall into the generic
  // `includes("opus"|"sonnet"|"haiku") => false` branch and emit deprecated
  // `thinking: { type: "enabled", budget_tokens }` unless normalized per request.
  const match = normalized.match(/\bclaude-(?:opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = match[2] ? Number(match[2]) : 0;
  if (major >= 5) return true;
  if (major === 4 && minor >= 8) return true;
  return false;
}
function isTruthyEnv(value) {
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}
function isJsCliPath(filePath) {
  return typeof filePath === 'string' && /\.(?:m?js|cjs)$/i.test(filePath);
}
function resolveAdaptiveShimPath() {
  let candidate = path.join(__dirname, 'claude-adaptive-shim.cjs');
  if (candidate.includes('app.asar') && !candidate.includes('app.asar.unpacked')) {
    const unpacked = candidate.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    if (fs.existsSync(unpacked)) candidate = unpacked;
  }
  return fs.existsSync(candidate) ? candidate : null;
}
function attachAdaptiveShim(options) {
  if (!isJsCliPath(options.pathToClaudeCodeExecutable)) return;
  const shimPath = resolveAdaptiveShimPath();
  if (!shimPath) return;
  const args = Array.isArray(options.executableArgs) ? [...options.executableArgs] : [];
  const alreadyAttached = args.some((arg, index) => (arg === '-r' || arg === '--require') && args[index + 1] === shimPath);
  if (!alreadyAttached) {
    args.push('-r', shimPath);
    options.executableArgs = args;
  }
}
function configureQueryOptions(adapter, id, config, options) {
  require('./claude-auth.cjs').configureAuthentication(config, options);
  trackQueryProcess(adapter, id, options);
  const env = { ...options.env };
  const settings = options.settings || {};
  const settingsEnv = { ...settings.env };
  let envChanged = false;
  let settingsChanged = false;

  const model = options.model || config.model || env.ANTHROPIC_MODEL || settingsEnv.ANTHROPIC_MODEL;
  const thinkingDisabled = isTruthyEnv(env.CLAUDE_CODE_DISABLE_THINKING)
    || isTruthyEnv(settingsEnv.CLAUDE_CODE_DISABLE_THINKING)
    || isTruthyEnv(env.CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING)
    || isTruthyEnv(settingsEnv.CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING)
    || options.thinking?.type === 'disabled'
    || settings.alwaysThinkingEnabled === false;

  if (requiresAdaptiveThinkingOverride(model) && !thinkingDisabled) {
    // Only preload the per-model fetch shim when running the bundled JS CLI;
    // external native binaries (e.g. claude.exe 2.1.286+) handle opus-5 natively
    // and would reject Node's `-r` flag.
    attachAdaptiveShim(options);
    if (!options.thinking) options.thinking = { type: 'adaptive' };
  }

  const effort = selectedEffort(adapter, id, config);
  if (!effort) {
    delete options.effort;
  } else {
    options.effort = effort;
    env.CLAUDE_CODE_EFFORT_LEVEL = effort;
    settingsEnv.CLAUDE_CODE_EFFORT_LEVEL = effort;
    envChanged = true;
    settingsChanged = true;
    // CLI model-name detection drops effort for unrecognized aliases on custom backends
    // or newer 5.x/4.8+ Claude models outside the bundled CLI allowlist.
    if (isCustomEndpoint(env.ANTHROPIC_BASE_URL || config.apiBaseUrl) || requiresAdaptiveThinkingOverride(model)) {
      env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT = '1';
      settingsEnv.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT = '1';
    }
  }

  if (envChanged) options.env = env;
  if (settingsChanged) options.settings = { ...settings, env: settingsEnv };
  return options;
}
function setSessionEffort(adapter, id, value) {
  const config = adapter.sessionConfigs.get(id);
  if (!config) throw new Error('Claude session config not found: ' + id);
  const effort = normalizeEffort(value);
  const previous = selectedEffort(adapter, id, config);
  if (effort) adapter.sessionEfforts.set(id, effort);
  else adapter.sessionEfforts.delete(id);
  config.reasoningEffort = effort;
  if (effort !== previous) config[dirtyEffort] = true;
}
async function synchronizeBeforeInput(adapter, id) {
  const config = adapter.sessionConfigs.get(id);
  if (!config?.[dirtyEffort]) return;
  if (adapter.sdkQueries.has(id)) {
    // Finish the current turn; use the existing model-switch resume path for the next input.
    if (adapter.sessions.get(id)?.status === 'running') return;
    await adapter.switchModelInPlace(id, config.model);
  }
  delete config[dirtyEffort];
}
module.exports = { trackQueryProcess, stopOwnedQueryProcesses, normalizeEffort, selectedEffort, requiresAdaptiveThinkingOverride, configureQueryOptions, setSessionEffort, synchronizeBeforeInput };
