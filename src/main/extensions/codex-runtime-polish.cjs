'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Codex CLI runtime polish:
// 1. Version-aware `[agents].enabled = false` (Codex >= 0.150.0) vs legacy
//    `[features].multi_agent = false` (Codex < 0.150.0) so modern Codex stops
//    emitting deprecation warnings while older Codex never crashes on startup.
// 2. Skip redundant eager `[mcp_servers.relay-image]` / `[mcp_servers.relay-video]`
//    injection in CODEX_HOME/config.toml when `[mcp_servers.shineai-agent]` already
//    exposes those servers lazily on-demand via `CLAUDEOPS_GATEWAY_SERVERS`.
// 3. Quiet benign Codex 0.151–0.172 informational notifications so they do not
//    flood main.log with `Unhandled notification` warnings or pointless IPC events.
// 4. Non-blocking async CODEX_HOME cleanup with backoff retries for Windows SQLite
//    locks (`EPERM goals_1.sqlite`), eliminating main-process EventLoop stalls.

const versionCache = new Map();

const BENIGN_NOTIFICATION_METHODS = new Set([
  'remoteControl/status/changed',
  'thread/readState/changed',
  'thread/goal/cleared',
  'thread/settings/updated',
  'turn/moderationMetadata',
]);

const BENIGN_WARNING_PATTERNS = [
  /Model metadata for `[^`]+` not found\. Defaulting to fallback metadata/i,
  /`\[features\]\.multi_agent` is deprecated/i,
];

const RETRYABLE_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);
const DEFAULT_CLEANUP_RETRY_DELAYS_MS = [1500, 4000, 10000, 20000];

function parseCodexVersion(raw) {
  const match = String(raw || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: `${match[1]}.${match[2]}.${match[3]}`,
  };
}

function compareVersions(a, b) {
  if (!a || !b) return 0;
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function supportsAgentsEnabledConfig(versionInfo) {
  const parsed = typeof versionInfo === 'string' ? parseCodexVersion(versionInfo) : versionInfo;
  if (!parsed) return false;
  return compareVersions(parsed, { major: 0, minor: 150, patch: 0 }) >= 0;
}

function detectCodexCliVersion(command, options = {}) {
  const cmd = String(command || '').trim();
  if (!cmd) return null;
  const cacheKey = process.platform === 'win32' ? cmd.toLowerCase() : cmd;
  if (!options.bypassCache && versionCache.has(cacheKey)) {
    return versionCache.get(cacheKey);
  }
  const runner = options.execFileSync || execFileSync;
  const isWinCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(cmd);
  let parsed = null;
  try {
    const out = isWinCmd
      ? runner(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmd}" --version`], {
          encoding: 'utf8',
          timeout: options.timeoutMs ?? 2500,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : runner(cmd, ['--version'], {
          encoding: 'utf8',
          timeout: options.timeoutMs ?? 2500,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
    parsed = parseCodexVersion(out);
  } catch {
    parsed = null;
  }
  if (!options.bypassCache) {
    versionCache.set(cacheKey, parsed);
  }
  return parsed;
}

function clearCodexVersionCache() {
  versionCache.clear();
}

function upgradeCodexSingleTrackConfig(toml, options = {}) {
  if (typeof toml !== 'string' || !toml) return toml;
  const versionInfo = options.codexVersion !== undefined
    ? (typeof options.codexVersion === 'string' ? parseCodexVersion(options.codexVersion) : options.codexVersion)
    : (options.detectVersion ? options.detectVersion(options.codexCommand) : detectCodexCliVersion(options.codexCommand));

  if (!supportsAgentsEnabledConfig(versionInfo)) {
    return toml;
  }

  // Already upgraded to `[agents] ... enabled = false`
  const hasAgentsEnabledFalse = /(?:^|\n)\[agents\]\s*(?:\r?\n(?:(?!\[)[^\r\n]*))*\r?\n\s*enabled\s*=\s*false\b/.test(toml);

  let next = toml;
  // Remove ShineAI's legacy `[features]\nmulti_agent = false` section cleanly if empty after removal,
  // or strip only `multi_agent = false` if other keys exist under `[features]`.
  next = next.replace(
    /(?:^|\r?\n)(?:#[^\r\n]*multi_agent[^\r\n]*\r?\n)?\[features\]\r?\n((?:(?!\[)[^\r\n]*\r?\n?)*)/g,
    (full, body) => {
      if (!/^\s*multi_agent\s*=\s*false\b/m.test(body)) return full;
      const remaining = body
        .split(/\r?\n/)
        .filter((line) => !/^\s*multi_agent\s*=\s*false\b/.test(line))
        .filter((line, idx, arr) => !(line.trim() === '' && (idx === 0 || idx === arr.length - 1)));
      if (remaining.length === 0) return '\n';
      return `\n[features]\n${remaining.join('\n')}\n`;
    }
  );

  if (!hasAgentsEnabledFalse) {
    if (/(?:^|\r?\n)\[agents\]\s*(?:\r?\n|$)/.test(next)) {
      next = next.replace(
        /((?:^|\r?\n)\[agents\]\s*(?:\r?\n|$))/,
        '$1enabled = false\n'
      );
    } else {
      next = next.trimEnd() + '\n\n# ShineAI 单轨子智能体隔离：禁用 Codex 原生子代理\n[agents]\nenabled = false\n';
    }
  }

  return next.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function readTomlLiteralOrQuoted(toml, key) {
  const tripleRe = new RegExp(`^\\s*${key}\\s*=\\s*'''([\\s\\S]*?)'''`, 'm');
  const tripleMatch = toml.match(tripleRe);
  if (tripleMatch) return tripleMatch[1];
  const quotedRe = new RegExp(`^\\s*${key}\\s*=\\s*"((?:\\\\.|[^"\\r\\n])*)"`, 'm');
  const quotedMatch = toml.match(quotedRe);
  if (!quotedMatch) return '';
  try {
    return JSON.parse(`"${quotedMatch[1]}"`);
  } catch {
    return quotedMatch[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"');
  }
}

function gatewayPayloadContainsServer(rawJson, serverId) {
  if (!rawJson || !serverId) return false;
  try {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed)) {
      return parsed.some((entry) => entry && (entry.id === serverId || entry.serverId === serverId));
    }
    if (parsed && typeof parsed === 'object') {
      return Object.prototype.hasOwnProperty.call(parsed, serverId);
    }
  } catch {}
  return false;
}

function hasGatewayServerInCodexToml(toml, serverId, options = {}) {
  if (typeof toml !== 'string' || !serverId) return false;
  if (!/^\s*\[mcp_servers\.shineai-agent\]/m.test(toml)) return false;

  const inlineServers = readTomlLiteralOrQuoted(toml, 'CLAUDEOPS_GATEWAY_SERVERS');
  if (inlineServers && gatewayPayloadContainsServer(inlineServers, serverId)) {
    return true;
  }

  const serversFile = readTomlLiteralOrQuoted(toml, 'CLAUDEOPS_GATEWAY_SERVERS_FILE').trim();
  if (serversFile) {
    const readFile = options.readFileSync || fs.readFileSync;
    try {
      const content = readFile(serversFile, 'utf8');
      if (gatewayPayloadContainsServer(content, serverId)) return true;
    } catch {}
  }

  return false;
}

function isBenignCodexNotification(method, params) {
  const name = String(method || '').trim();
  if (!name) return false;
  if (BENIGN_NOTIFICATION_METHODS.has(name)) return true;
  if (name === 'warning') {
    const msg = String(params?.message || params?.summary || '').trim();
    if (msg && BENIGN_WARNING_PATTERNS.some((re) => re.test(msg))) return true;
  }
  return false;
}

function isPathInsideDir(targetPath, parentDir) {
  try {
    const resolvedTarget = path.resolve(targetPath);
    const resolvedParent = path.resolve(parentDir);
    const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const rel = path.relative(norm(resolvedParent), norm(resolvedTarget));
    return rel === '' || (Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

function isTempCodexHome(dirPath, options = {}) {
  const prefix = options.tempPrefix || 'codex-home-';
  const tmpRoot = options.tmpRoot || os.tmpdir();
  try {
    const resolved = path.resolve(dirPath);
    return path.basename(resolved).startsWith(prefix) && isPathInsideDir(resolved, tmpRoot);
  } catch {
    return false;
  }
}

async function removeTargetAsync(targetPath, fsPromises) {
  await fsPromises.rm(targetPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}

function scheduleAsyncCodexHomeCleanup(dirPath, options = {}) {
  const targetDir = String(dirPath || '').trim();
  if (!targetDir) return Promise.resolve({ removed: false, skipped: true });

  const fsp = options.fsPromises || fs.promises;
  const retryDelays = Array.isArray(options.retryDelaysMs)
    ? options.retryDelaysMs
    : DEFAULT_CLEANUP_RETRY_DELAYS_MS;
  const setTimer = options.setTimeout || setTimeout;
  const unrefTimers = options.unrefTimers !== false;
  const logger = options.logger || console;
  const fullRemove = options.fullRemove ?? isTempCodexHome(targetDir, options);

  const attempt = async (retryIdx) => {
    try {
      let entries;
      try {
        entries = await fsp.readdir(targetDir);
      } catch (err) {
        if (err && err.code === 'ENOENT') return { removed: true, attempts: retryIdx + 1 };
        throw err;
      }

      if (fullRemove) {
        await removeTargetAsync(targetDir, fsp);
        return { removed: true, attempts: retryIdx + 1 };
      }

      let lastErr = null;
      for (const name of entries) {
        if (name === 'generated_images') continue;
        try {
          await removeTargetAsync(path.join(targetDir, name), fsp);
        } catch (err) {
          lastErr = err;
        }
      }
      if (lastErr) throw lastErr;
      return { removed: true, attempts: retryIdx + 1 };
    } catch (err) {
      const code = err && err.code;
      const canRetry = retryIdx < retryDelays.length && (!code || RETRYABLE_FS_CODES.has(code));
      if (canRetry) {
        const delayMs = retryDelays[retryIdx];
        return new Promise((resolve) => {
          const timer = setTimer(() => {
            resolve(attempt(retryIdx + 1));
          }, delayMs);
          if (unrefTimers && timer && typeof timer.unref === 'function') timer.unref();
        });
      }
      if (code && RETRYABLE_FS_CODES.has(code)) {
        logger.debug?.(`[MCPConfig] Deferred CODEX_HOME cleanup (file busy: ${code}): ${targetDir}`);
      } else {
        logger.warn?.(`[MCPConfig] Failed to cleanup Codex CODEX_HOME ${targetDir}:`, err?.message || err);
      }
      return { removed: false, errorCode: code || 'UNKNOWN', attempts: retryIdx + 1 };
    }
  };

  return attempt(0);
}

async function cleanupOrphanCodexHomesAsync(options = {}) {
  const fsp = options.fsPromises || fs.promises;
  const maxAgeMs = options.maxAgeMs ?? 3600000;
  const now = options.now ?? Date.now();
  const maxRemovals = options.maxRemovals ?? 200;
  const activeSessionIds = new Set(options.activeSessionIds || []);
  const activeHomes = new Set([...(options.activeHomes || [])].map((p) => path.resolve(p)));
  const tempPrefix = options.tempPrefix || 'codex-home-';
  const ephemeralPrefixes = options.ephemeralPrefixes || ['session-', 'subagent-', 'eval-', 'oneshot-'];
  const tmpRoot = options.tmpRoot ?? os.tmpdir();
  const imagesRoot = options.imagesRoot ?? '';
  const logger = options.logger || console;

  const removed = [];
  const skipped = [];

  const isEligible = async (fullPath, sessionKey) => {
    const resolved = path.resolve(fullPath);
    if (activeHomes.has(resolved) || activeSessionIds.has(sessionKey)) {
      skipped.push(resolved);
      return false;
    }
    try {
      const st = await fsp.stat(resolved);
      if (!st.isDirectory()) return false;
      const mtime = st.mtimeMs || st.ctimeMs || 0;
      if (now - mtime < maxAgeMs) {
        skipped.push(resolved);
        return false;
      }
      return true;
    } catch {
      skipped.push(resolved);
      return false;
    }
  };

  const tryRemove = async (fullPath) => {
    if (removed.length >= maxRemovals) return;
    try {
      await removeTargetAsync(fullPath, fsp);
      removed.push(fullPath);
    } catch (err) {
      skipped.push(fullPath);
      const code = err && err.code;
      if (!code || !RETRYABLE_FS_CODES.has(code)) {
        logger.warn?.(`[MCPConfig] Failed to remove orphan CODEX_HOME ${fullPath}:`, err?.message || err);
      }
    }
  };

  if (tmpRoot) {
    try {
      const entries = await fsp.readdir(tmpRoot);
      for (const name of entries) {
        if (removed.length >= maxRemovals) break;
        if (!name.startsWith(tempPrefix)) continue;
        const fullPath = path.join(tmpRoot, name);
        const sid = name.slice(tempPrefix.length);
        if (sid && await isEligible(fullPath, sid)) {
          await tryRemove(fullPath);
        }
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        logger.warn?.('[MCPConfig] Failed scanning tmp codex-home-*:', err?.message || err);
      }
    }
  }

  if (imagesRoot) {
    try {
      const entries = await fsp.readdir(imagesRoot);
      for (const name of entries) {
        if (removed.length >= maxRemovals) break;
        if (!ephemeralPrefixes.some((p) => name.startsWith(p))) continue;
        const fullPath = path.join(imagesRoot, name);
        if (await isEligible(fullPath, name)) {
          await tryRemove(fullPath);
        }
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        logger.warn?.('[MCPConfig] Failed scanning codex-images ephemeral dirs:', err?.message || err);
      }
    }
  }

  return { removed, skipped };
}

// Per-session Codex event-stream bridge feeding TrajectoryObserver & TurnEditAccumulator
// so Codex `commandExecution` and `fileChange` events share Instinct learning & semantic checks.
const codexSessionObservers = new Map(); // sessionId -> { observer, accumulator, workspaceRoot, updatedAt }
const MAX_CODEX_OBSERVERS = 64;

function getOrCreateCodexObserver(sessionId, workspaceRoot, userDataDir) {
  const sid = String(sessionId || '').trim();
  const ws = String(workspaceRoot || '').trim();
  if (!sid || !ws) return null;
  let entry = codexSessionObservers.get(sid);
  if (!entry || entry.workspaceRoot !== ws) {
    const { TrajectoryObserver } = require('./trajectory-instincts.cjs');
    const { TurnEditAccumulator } = require('./semantic-diagnostics.cjs');
    entry = {
      workspaceRoot: ws,
      observer: new TrajectoryObserver({ workspaceRoot: ws, userDataDir }),
      accumulator: new TurnEditAccumulator(ws),
      updatedAt: Date.now(),
    };
    if (codexSessionObservers.size >= MAX_CODEX_OBSERVERS) {
      const oldestKey = codexSessionObservers.keys().next().value;
      if (oldestKey) codexSessionObservers.delete(oldestKey);
    }
    codexSessionObservers.set(sid, entry);
  }
  entry.updatedAt = Date.now();
  return entry;
}

function observeCodexRuntimeEvent(method, params, { sessionId = '', workspaceRoot = '', userDataDir = '' } = {}) {
  const entry = getOrCreateCodexObserver(sessionId, workspaceRoot, userDataDir);
  if (!entry || !params || typeof params !== 'object') return { observed: false, learned: [] };

  const item = params.item && typeof params.item === 'object' ? params.item : params;
  const kind = String(item.type || params.type || '').toLowerCase();
  const name = String(method || '').toLowerCase();

  // Command execution completion (Codex item/completed or codex/event/exec_command_end)
  if (
    (name.includes('item/completed') && (kind === 'commandexecution' || kind === 'command_execution')) ||
    name.includes('exec_command_end')
  ) {
    const command = String(item.command || item.parsedCmd || params.command || '').trim();
    if (!command) return { observed: false, learned: [] };
    const exitCode = item.exitCode ?? item.exit_code ?? params.exitCode ?? params.exit_code ?? 0;
    const isError = Boolean(item.status === 'failed' || (Number.isFinite(Number(exitCode)) && Number(exitCode) !== 0));
    const output = String(item.aggregatedOutput || item.stderr || item.stdout || params.stderr || params.stdout || '');
    const learned = entry.observer.observeBatch([
      { toolName: 'bash', isError, toolInput: { command }, toolResult: output },
    ]);
    return { observed: true, kind: 'command', isError, learned };
  }

  // File change completion (Codex fileChange item)
  if (name.includes('item/completed') && (kind === 'filechange' || kind === 'file_change')) {
    const changes = Array.isArray(item.changes) ? item.changes : Array.isArray(params.changes) ? params.changes : [];
    const batch = [];
    for (const ch of changes) {
      const fp = typeof ch === 'string' ? ch : (ch?.path || ch?.filePath || ch?.file_path || '');
      if (!fp) continue;
      entry.accumulator.recordFile(fp);
      batch.push({ toolName: 'edit_file', isError: false, toolInput: { file_path: fp }, toolResult: 'ok' });
    }
    if (batch.length > 0) {
      entry.observer.observeBatch(batch);
      return { observed: true, kind: 'file_change', files: batch.length, learned: [] };
    }
  }

  return { observed: false, learned: [] };
}

function getCodexSessionSemanticState(sessionId) {
  const entry = codexSessionObservers.get(String(sessionId || '').trim());
  if (!entry) return { dirtyFiles: [], workspaceRoot: '' };
  return {
    dirtyFiles: entry.accumulator.getDirtyFiles(),
    workspaceRoot: entry.workspaceRoot,
  };
}

function clearCodexSessionObserver(sessionId) {
  codexSessionObservers.delete(String(sessionId || '').trim());
}

module.exports = {
  BENIGN_NOTIFICATION_METHODS,
  DEFAULT_CLEANUP_RETRY_DELAYS_MS,
  parseCodexVersion,
  supportsAgentsEnabledConfig,
  detectCodexCliVersion,
  clearCodexVersionCache,
  upgradeCodexSingleTrackConfig,
  hasGatewayServerInCodexToml,
  isBenignCodexNotification,
  scheduleAsyncCodexHomeCleanup,
  cleanupOrphanCodexHomesAsync,
  observeCodexRuntimeEvent,
  getCodexSessionSemanticState,
  clearCodexSessionObserver,
};
