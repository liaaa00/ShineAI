'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const gitBashCache = new Map();
const pwshCache = new Map();
const MAX_SHELL_ENV_CACHE = 16;

function envPathValue(env) {
  const pathKeys = Object.keys(env).filter(k => k.toLowerCase() === 'path');
  return pathKeys.map(k => env[k]).find(v => typeof v === 'string' && v.length > 0) || '';
}

function setBoundedCache(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_SHELL_ENV_CACHE) map.delete(map.keys().next().value);
}

function isUsableBashPath(candidate, existsSync) {
  if (typeof candidate !== 'string' || !candidate.trim()) return false;
  const trimmed = candidate.trim().replace(/^["']|["']$/g, '');
  if (/[\\/]windows[\\/]system32[\\/]bash\.exe$/i.test(trimmed)) return false;
  return existsSync(trimmed);
}

function isWindowsAppsDir(dir) {
  if (typeof dir !== 'string' || !dir.trim()) return false;
  const norm = dir.trim().replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '');
  return /[\\/]microsoft[\\/]windowsapps$/i.test(norm);
}

function findRealWindowsPwshDir(options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return null;
  const env = options.env ?? process.env;
  const existsSync = options.existsSync ?? fs.existsSync;
  const useCache = !options.existsSync && options.platform === undefined;
  const existingRaw = envPathValue(env);
  const cacheKey = useCache
    ? `${env.ProgramFiles || ''}\0${env.ProgramW6432 || ''}\0${env['ProgramFiles(x86)'] || ''}\0${existingRaw}`
    : '';
  if (useCache && pwshCache.has(cacheKey)) return pwshCache.get(cacheKey);

  const roots = [
    env.ProgramFiles,
    env.ProgramW6432,
    env['ProgramFiles(x86)'],
    'C:\\Program Files',
    'C:\\Program Files (x86)',
  ].filter(v => typeof v === 'string' && v.trim());

  const dirs = [];
  const seen = new Set();
  const pushDir = dir => {
    const clean = String(dir || '').trim().replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '');
    if (!clean || isWindowsAppsDir(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(clean);
  };

  for (const root of roots) {
    pushDir(path.win32.join(root, 'PowerShell', '7'));
    pushDir(path.win32.join(root, 'PowerShell', '7-preview'));
  }

  for (const seg of existingRaw.split(';')) pushDir(seg);

  for (const dir of dirs) {
    if (existsSync(path.win32.join(dir, 'pwsh.exe'))) {
      if (useCache) setBoundedCache(pwshCache, cacheKey, dir);
      return dir;
    }
  }
  if (useCache) setBoundedCache(pwshCache, cacheKey, null);
  return null;
}

function findWindowsGitBashDir(options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return null;
  const env = options.env ?? process.env;
  const existsSync = options.existsSync ?? fs.existsSync;
  const useCache = !options.existsSync && !options.whereGit && options.platform === undefined;
  const cacheKey = useCache
    ? `${env.CLAUDE_CODE_GIT_BASH_PATH || ''}\0${env.LOCALAPPDATA || ''}\0${env.USERPROFILE || env.HOME || ''}\0${envPathValue(env)}`
    : '';
  if (useCache && gitBashCache.has(cacheKey)) return gitBashCache.get(cacheKey);

  const candidates = [];
  if (env.CLAUDE_CODE_GIT_BASH_PATH) candidates.push(env.CLAUDE_CODE_GIT_BASH_PATH);
  const localAppData = env.LOCALAPPDATA || '';
  const userProfile = env.USERPROFILE || env.HOME || '';
  if (localAppData) candidates.push(path.win32.join(localAppData, 'Programs', 'Git', 'bin', 'bash.exe'));
  if (userProfile) {
    candidates.push(path.win32.join(userProfile, 'AppData', 'Local', 'Programs', 'Git', 'bin', 'bash.exe'));
    candidates.push(path.win32.join(userProfile, 'scoop', 'apps', 'git', 'current', 'bin', 'bash.exe'));
    candidates.push(path.win32.join(userProfile, 'Git', 'bin', 'bash.exe'));
  }
  candidates.push(
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    'D:\\Program Files\\Git\\bin\\bash.exe',
    'D:\\Git\\bin\\bash.exe',
    'C:\\Git\\bin\\bash.exe',
    'C:\\tools\\Git\\bin\\bash.exe'
  );

  for (const candidate of candidates) {
    if (isUsableBashPath(candidate, existsSync)) {
      const dir = path.win32.dirname(candidate.trim().replace(/^["']|["']$/g, ''));
      if (useCache) setBoundedCache(gitBashCache, cacheKey, dir);
      return dir;
    }
  }

  let gitLines = [];
  try {
    if (typeof options.whereGit === 'function') {
      gitLines = options.whereGit() || [];
    } else {
      const raw = execFileSync('where.exe', ['git'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
      gitLines = String(raw || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    }
  } catch {}

  for (const gitExe of gitLines) {
    const gitRoot = path.win32.resolve(path.win32.dirname(gitExe), '..');
    const bashExe = path.win32.join(gitRoot, 'bin', 'bash.exe');
    if (isUsableBashPath(bashExe, existsSync)) {
      const dir = path.win32.dirname(bashExe);
      if (useCache) setBoundedCache(gitBashCache, cacheKey, dir);
      return dir;
    }
  }

  if (useCache) setBoundedCache(gitBashCache, cacheKey, null);
  return null;
}

/**
 * Prepare Windows PATH for Codex CLI:
 * 1. Prepend Git Bash's bin directory ahead of System32 so `bash` calls never hit the
 *    broken WSL stub `C:\Windows\System32\bash.exe`.
 * 2. Avoid MSIX App Execution Alias `...\Microsoft\WindowsApps\pwsh.exe`, which fails
 *    with `CreateProcessW ... failed: Access is denied (os error 5)` inside Codex's
 *    non-interactive unified_exec child process:
 *    - If a real standalone `pwsh.exe` exists (e.g. `C:\Program Files\PowerShell\7`),
 *      prepend it ahead of `WindowsApps`.
 *    - Otherwise, if `WindowsApps\pwsh.exe` exists, drop `WindowsApps` from Codex's PATH
 *      and ensure native `WindowsPowerShell\v1.0` is available so Codex uses native
 *      `powershell.exe` cleanly.
 */
function prependGitBashToEnv(env, options = {}) {
  if (!env || typeof env !== 'object') return env;
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return env;
  const existsSync = options.existsSync ?? fs.existsSync;

  const gitBashDir = options.gitBashDir !== undefined ? options.gitBashDir : findWindowsGitBashDir({ ...options, env });
  const realPwshDir = options.realPwshDir !== undefined ? options.realPwshDir : findRealWindowsPwshDir({ ...options, env });

  const pathKeys = Object.keys(env).filter(k => k.toLowerCase() === 'path');
  const existingRaw = pathKeys.map(k => env[k]).find(v => typeof v === 'string' && v.length > 0) || '';
  let parts = existingRaw.split(';').map(p => p.trim()).filter(Boolean);
  let changed = false;

  const prefixDirs = [];
  if (gitBashDir) {
    prefixDirs.push(gitBashDir);
    changed = true;
  }

  if (realPwshDir) {
    prefixDirs.push(realPwshDir);
    changed = true;
  } else {
    const filteredParts = [];
    let strippedWindowsApps = false;
    for (const seg of parts) {
      const clean = seg.replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '');
      if (isWindowsAppsDir(clean) && existsSync(path.win32.join(clean, 'pwsh.exe'))) {
        strippedWindowsApps = true;
        continue;
      }
      filteredParts.push(seg);
    }
    if (strippedWindowsApps) {
      parts = filteredParts;
      changed = true;
      const sysRoot = env.SystemRoot || env.windir || 'C:\\Windows';
      const winPsDir = path.win32.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0');
      const hasWinPs = parts.some(p => p.replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '').toLowerCase() === winPsDir.toLowerCase());
      if (!hasWinPs && existsSync(path.win32.join(winPsDir, 'powershell.exe'))) {
        parts.push(winPsDir);
      }
    }
  }

  if (!changed) return env;

  const prefixNorms = new Set(prefixDirs.map(d => d.replace(/[\\/]+$/, '').toLowerCase()));
  const dedupedPrefixes = [];
  const seenPrefix = new Set();
  for (const d of prefixDirs) {
    const key = d.replace(/[\\/]+$/, '').toLowerCase();
    if (!seenPrefix.has(key)) {
      seenPrefix.add(key);
      dedupedPrefixes.push(d);
    }
  }
  const rest = parts.filter(p => !prefixNorms.has(p.replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '').toLowerCase()));
  const nextPath = [...dedupedPrefixes, ...rest].join(';');

  for (const key of pathKeys) delete env[key];
  env.PATH = nextPath;
  return env;
}

const REAL_SHELL_ERROR_RE = /(?:\berror\s*:|\bexception\b|\bfailed\b|\bos error\s+\d+|\bfatal\s*:|\bpermission denied\b|\baccess is denied\b|\bnot found\b|\bis not recognized\b|\busage\s*:|找不到|无法|拒绝访问|目录名称无效|不是内部或外部命令|wsl\b.*error)/i;

/**
 * Ripgrep (`rg`) exits with code 1 when 0 files or lines match (exit code 2+ is a real error).
 * Avoid flagging clean empty-result `rg` searches as red tool failures in the conversation UI.
 */
function isCodexShellCommandError(command, exitCode, output = '') {
  const code = Number(exitCode);
  if (!Number.isFinite(code) || code === 0) return false;
  if (code !== 1) return true;
  const cmd = String(command || '').trim();
  if (!/\brg(?:\.exe)?(?:\s|$)/i.test(cmd)) return true;
  // Require `rg` to be the last command statement (or piped only to harmless inspection/exit)
  // so a failed earlier/later command isn't masked.
  const text = String(output || '').trim();
  if (text && text !== '(no output)' && REAL_SHELL_ERROR_RE.test(text)) return true;
  // Strip outer pwsh/cmd/bash wrapper quotes to inspect the final statement.
  const unwrapped = cmd
    .replace(/^["']?[^"'\s]*(?:pwsh|powershell|cmd|bash)(?:\.exe)?["']?\s+(?:-Command|-NoProfile|-lc|-c|\/c)\s+/i, '')
    .replace(/^["']|["']$/g, '')
    .trim();
  const statements = unwrapped.split(/[;\r\n]+|&&|\|\|/).map(s => s.trim()).filter(Boolean);
  const lastStmt = statements.at(-1) || unwrapped;
  if (!/^(?:&\s*)?["']?rg(?:\.exe)?["']?(?:\s|$)/i.test(lastStmt)) return true;
  return false;
}

module.exports = {
  findWindowsGitBashDir,
  findRealWindowsPwshDir,
  isWindowsAppsDir,
  prependGitBashToEnv,
  prepareCodexShellEnv: prependGitBashToEnv,
  isCodexShellCommandError,
};
