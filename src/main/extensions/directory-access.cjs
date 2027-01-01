'use strict';

// Unified 3-tier directory access policy shared across ShineAI adapters, tools,
// permission gates, and system prompt builders:
//   - 'workspace': workspaceRoot + additionalDirectories only
//   - 'extended' : workspaceRoot + additionalDirectories + os.homedir() (Desktop/Documents/etc.)
//   - 'full'     : any non-system path on disk (system roots & OS system dirs stay protected)

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VALID_MODES = new Set(['workspace', 'extended', 'full']);

const WIN_SYSTEM_ROOT_DIRS = new Set([
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'system volume information',
  '$recycle.bin',
  'recovery',
  'perflogs',
]);

const POSIX_SYSTEM_DIRS = [
  '/bin', '/sbin', '/usr', '/etc', '/var', '/sys', '/proc', '/dev', '/boot', '/lib', '/lib64',
  '/system', '/library', '/private/etc', '/private/var',
];

const SENSITIVE_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube']);
const SENSITIVE_FILES = [
  /^\.env($|\.)(?!example$|sample$|template$)/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /^\.(npmrc|netrc|pypirc|git-credentials)$/i,
  /^credentials(\.|$)/i,
  /^secrets?\.(json|ya?ml|toml)$/i,
];

function normalizeDirectoryAccessMode(mode, fallback = 'workspace') {
  if (mode === true) return 'full';
  if (typeof mode === 'string') {
    const trimmed = mode.trim().toLowerCase();
    if (VALID_MODES.has(trimmed)) return trimmed;
  }
  return VALID_MODES.has(fallback) ? fallback : 'workspace';
}

function normCase(p, platform = process.platform) {
  return platform === 'win32' ? String(p || '').toLowerCase() : String(p || '');
}

function realpathNearestSync(targetPath) {
  let cur = path.resolve(String(targetPath || ''));
  const suffix = [];
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = fs.realpathSync.native ? fs.realpathSync.native(cur) : fs.realpathSync(cur);
      return suffix.length ? path.join(real, ...suffix.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      suffix.push(path.basename(cur));
      cur = parent;
    }
  }
  return path.resolve(String(targetPath || ''));
}

function isPathInsideRoot(targetPath, rootDir, platform = process.platform) {
  if (!targetPath || !rootDir) return false;
  const pathOps = platform === 'win32' ? path.win32 : (platform === 'posix' ? path.posix : path);
  const absTarget = normCase(pathOps.resolve(targetPath), platform);
  const absRoot = normCase(pathOps.resolve(rootDir), platform);
  const rel = pathOps.relative(absRoot, absTarget);
  return rel === '' || (!rel.startsWith('..') && !pathOps.isAbsolute(rel));
}

function checkSystemPathBlacklist(targetPath, options = {}) {
  const platform = options.platform ?? process.platform;
  const pathOps = options.pathOps ?? (platform === 'win32' ? path.win32 : path.posix);
  const raw = String(targetPath || '').trim();
  if (!raw) return null;
  const resolved = pathOps.resolve(raw);
  const parsed = pathOps.parse(resolved);
  if (normCase(resolved, platform) === normCase(parsed.root, platform)) {
    return platform === 'win32'
      ? '为保护系统安全，禁止访问磁盘根目录。'
      : '为保护系统安全，禁止访问系统根目录。';
  }
  if (platform === 'win32') {
    const rest = resolved.slice(parsed.root.length);
    const firstSeg = rest.split(/[\\/]/).filter(Boolean)[0]?.toLowerCase();
    if (firstSeg && WIN_SYSTEM_ROOT_DIRS.has(firstSeg)) {
      return `为保护系统安全，禁止访问系统目录：${resolved}`;
    }
    return null;
  }
  const lower = resolved.toLowerCase();
  for (const sysDir of POSIX_SYSTEM_DIRS) {
    if (lower === sysDir || lower.startsWith(sysDir + '/')) {
      return `为保护系统安全，禁止访问系统目录：${resolved}`;
    }
  }
  return null;
}

function isSensitiveSystemOrCredentialPath(targetPath) {
  const abs = path.resolve(String(targetPath || ''));
  const parts = abs.split(/[\\/]+/).filter(Boolean);
  if (parts.slice(0, -1).some((part) => SENSITIVE_DIRS.has(part.toLowerCase()))) return true;
  const base = parts[parts.length - 1] || '';
  return SENSITIVE_FILES.some((re) => re.test(base));
}

function dedupeAbsoluteRoots(roots, platform = process.platform) {
  const seen = new Set();
  const out = [];
  for (const entry of roots || []) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    const trimmed = entry.trim();
    if (!path.isAbsolute(trimmed)) continue;
    const resolved = path.resolve(trimmed);
    const key = normCase(resolved, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

function resolveAccessRoots({
  workspaceRoot,
  additionalDirectories = [],
  directoryAccessMode = 'workspace',
  homeDir = os.homedir(),
  platform = process.platform,
} = {}) {
  const mode = normalizeDirectoryAccessMode(directoryAccessMode, 'workspace');
  const baseRoots = dedupeAbsoluteRoots([workspaceRoot, ...(Array.isArray(additionalDirectories) ? additionalDirectories : [])], platform);
  if (mode === 'extended' && homeDir) {
    return dedupeAbsoluteRoots([...baseRoots, homeDir], platform);
  }
  return baseRoots;
}

/**
 * Resolves ShineAI's own installed & bundled skills directories that read-only tools
 * may inspect even in `workspace` mode so invoked skills can read their own
 * `references/*`, `SKILL.md`, and `scripts/*` files without tripping workspace guards.
 * Writes remain strictly bound to workspace / configured access roots.
 */
function resolveShineAiSkillReadRoots(options = {}) {
  const platform = options.platform ?? process.platform;
  if (Array.isArray(options.skillReadRoots)) {
    return dedupeAbsoluteRoots(options.skillReadRoots, platform);
  }

  const env = options.env || process.env;
  const candidates = [];

  for (const envKey of ['SHINEAI_DATA_DIR', 'CLAUDEOPS_DATA_DIR']) {
    const raw = typeof env[envKey] === 'string' ? env[envKey].trim() : '';
    if (raw && path.isAbsolute(raw)) {
      candidates.push(path.join(raw, 'skills'));
    }
  }

  let electronUserData = '';
  try {
    const electron = require('electron');
    if (electron?.app && typeof electron.app.getPath === 'function') {
      electronUserData = String(electron.app.getPath('userData') || '').trim();
    }
  } catch {
    // Pure Node / unit-test environment without Electron app context.
  }

  if (electronUserData && path.isAbsolute(electronUserData)) {
    candidates.push(path.join(electronUserData, 'skills'));
    candidates.push(path.join(electronUserData, 'dev', 'skills'));
    try {
      const dataPathFile = path.join(electronUserData, 'data-path.json');
      if (fs.existsSync(dataPathFile)) {
        const parsed = JSON.parse(fs.readFileSync(dataPathFile, 'utf8'));
        const customDir = typeof parsed?.dataDir === 'string' ? parsed.dataDir.trim() : '';
        if (customDir && path.isAbsolute(customDir)) {
          candidates.push(path.join(customDir, 'skills'));
        }
      }
    } catch {}
  }

  if (typeof process.resourcesPath === 'string' && process.resourcesPath.trim()) {
    const bundled = path.join(process.resourcesPath.trim(), 'builtin-skills');
    try {
      if (fs.existsSync(bundled)) candidates.push(bundled);
    } catch {}
  }

  return dedupeAbsoluteRoots(candidates, platform);
}

function isPathInsideSkillReadRoots(targetPath, options = {}) {
  const platform = options.platform ?? process.platform;
  const pathOps = platform === 'win32' ? path.win32 : path.posix;
  const raw = String(targetPath || '').trim();
  if (!raw) return false;
  const skillRoots = resolveShineAiSkillReadRoots(options);
  if (skillRoots.length === 0) return false;

  const abs = pathOps.resolve(raw);
  const realAbs = options.skipRealpath ? abs : realpathNearestSync(abs);

  if (checkSystemPathBlacklist(abs, { platform, pathOps }) || checkSystemPathBlacklist(realAbs, { platform, pathOps })) {
    return false;
  }
  if (isSensitiveSystemOrCredentialPath(abs) || isSensitiveSystemOrCredentialPath(realAbs)) {
    return false;
  }

  const expandedRoots = options.skipRealpath
    ? skillRoots
    : dedupeAbsoluteRoots([...skillRoots, ...skillRoots.map((r) => realpathNearestSync(r))], platform);

  const inLogical = expandedRoots.some((r) => isPathInsideRoot(abs, r, platform));
  const inReal = expandedRoots.some((r) => isPathInsideRoot(realAbs, r, platform));
  return inLogical && inReal;
}

/**
 * Evaluates whether `targetPath` is allowed under `directoryAccessMode`.
 * When `options.access === 'read'`, files inside ShineAI's installed/bundled skills
 * directories are granted read-only access even in `workspace` mode (still blocking
 * symlink escapes, system directories, and sensitive credential files like `.env`).
 * Returns `{ allowed: boolean, reason: string | null, mode, resolvedPath, blacklisted: boolean }`.
 */
function checkPathAccess(targetPath, options = {}) {
  const platform = options.platform ?? process.platform;
  const pathOps = platform === 'win32' ? path.win32 : path.posix;
  const mode = normalizeDirectoryAccessMode(options.directoryAccessMode, 'workspace');
  const workspaceRoot = options.workspaceRoot ? pathOps.resolve(String(options.workspaceRoot)) : '';
  const raw = String(targetPath || '').trim();
  if (!raw) {
    return { allowed: false, reason: 'Path must be a non-empty string', mode, resolvedPath: '', blacklisted: false };
  }
  const abs = pathOps.isAbsolute(raw) ? pathOps.resolve(raw) : (workspaceRoot ? pathOps.resolve(workspaceRoot, raw) : pathOps.resolve(raw));
  const realAbs = options.skipRealpath ? abs : realpathNearestSync(abs);

  const blAbs = checkSystemPathBlacklist(abs, { platform, pathOps });
  if (blAbs) return { allowed: false, reason: blAbs, mode, resolvedPath: abs, blacklisted: true };
  const blReal = checkSystemPathBlacklist(realAbs, { platform, pathOps });
  if (blReal) return { allowed: false, reason: blReal, mode, resolvedPath: abs, blacklisted: true };

  if (mode === 'full') {
    return { allowed: true, reason: null, mode, resolvedPath: abs, blacklisted: false };
  }

  const allowedRoots = resolveAccessRoots({
    workspaceRoot,
    additionalDirectories: options.additionalDirectories,
    directoryAccessMode: mode,
    homeDir: options.homeDir ?? os.homedir(),
    platform,
  });
  const expandedRoots = options.skipRealpath
    ? allowedRoots
    : dedupeAbsoluteRoots([...allowedRoots, ...allowedRoots.map((r) => realpathNearestSync(r))], platform);

  const inLogical = expandedRoots.some((r) => isPathInsideRoot(abs, r, platform));
  const inReal = expandedRoots.some((r) => isPathInsideRoot(realAbs, r, platform));
  if (inLogical && inReal) {
    return { allowed: true, reason: null, mode, resolvedPath: abs, blacklisted: false };
  }
  if (options.access === 'read' && isPathInsideSkillReadRoots(abs, options)) {
    return { allowed: true, reason: null, mode, resolvedPath: abs, blacklisted: false, skillReadOnly: true };
  }
  return {
    allowed: false,
    reason: `Path escapes accessible roots (${mode}): ${abs}. Allowed roots: ${allowedRoots.join(', ')}`,
    mode,
    resolvedPath: abs,
    blacklisted: false,
  };
}

const USER_HOME_STANDARD_SUBDIRS = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music'];

/**
 * Resolves `additionalDirectories` passed to Claude Code SDK (`--add-dir`).
 * In `extended` or `full` mode, prefer concrete user folders (`Desktop`, `Documents`,
 * `Downloads`, etc.) instead of passing the entire `os.homedir()` root (which forces
 * Claude CLI to treat `C:\Users\<name>` / `~/.claude` as an extra project root and adds
 * startup/permission scan latency on Windows). Falls back to `homeDir` only when none
 * of the standard folders exist.
 */
function resolveClaudeAdditionalDirectories({
  workingDirectory,
  additionalDirectories = [],
  directoryAccessMode = 'workspace',
  homeDir = os.homedir(),
  skillReadRoots,
  normalizeDir = (d) => d,
  platform = process.platform,
} = {}) {
  const mode = normalizeDirectoryAccessMode(directoryAccessMode, 'workspace');
  const rawList = Array.isArray(additionalDirectories) ? additionalDirectories : [];
  const candidates = [...rawList];
  if ((mode === 'extended' || mode === 'full') && homeDir) {
    const existingSubdirs = [];
    for (const sub of USER_HOME_STANDARD_SUBDIRS) {
      const subPath = path.join(homeDir, sub);
      try {
        if (fs.existsSync(subPath)) existingSubdirs.push(subPath);
      } catch {}
    }
    if (existingSubdirs.length > 0) {
      candidates.push(...existingSubdirs);
    } else {
      candidates.push(homeDir);
    }
  }
  // Always include existing ShineAI installed/bundled skills directories so Claude Code CLI
  // can read invoked skill `references/*` documents seamlessly even in `workspace` mode.
  for (const skillRoot of resolveShineAiSkillReadRoots({ skillReadRoots, platform })) {
    try {
      if (fs.existsSync(skillRoot)) candidates.push(skillRoot);
    } catch {}
  }
  const normalizedWorkDir = workingDirectory ? normCase(path.resolve(String(normalizeDir(workingDirectory) || workingDirectory)), platform) : '';
  const seen = new Set(normalizedWorkDir ? [normalizedWorkDir] : []);
  const out = [];
  for (const entry of candidates) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    const norm = normalizeDir(entry.trim());
    if (!norm || typeof norm !== 'string' || !norm.trim()) continue;
    const key = normCase(path.resolve(norm), platform);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
  }
  return out;
}

function buildDirectoryAccessPromptLines({
  workingDirectory,
  additionalDirectories = [],
  directoryAccessMode = 'workspace',
  homeDir = os.homedir(),
} = {}) {
  const mode = normalizeDirectoryAccessMode(directoryAccessMode, 'workspace');
  const extras = dedupeAbsoluteRoots(additionalDirectories).filter(
    (r) => !workingDirectory || normCase(r) !== normCase(path.resolve(String(workingDirectory)))
  );
  const desktopDir = homeDir ? path.join(homeDir, 'Desktop') : '';
  const lines = [];
  if (mode === 'full') {
    lines.push(
      `- Directory access mode: full (FULL ACCESS granted by user — you MAY directly read, inspect, search, edit, or write files outside the workspace using absolute paths, including Desktop${desktopDir ? ` (${desktopDir})` : ''}, Documents, and other non-system directories; OS system directories and disk roots remain protected).`
    );
  } else if (mode === 'extended') {
    lines.push(
      `- Directory access mode: extended (User Home access granted — in addition to the workspace, you MAY directly access files inside ${homeDir}${desktopDir ? `, including Desktop (${desktopDir}) and Documents` : ''}, using absolute paths).`
    );
  } else {
    lines.push('- Directory access mode: workspace (restricted to the primary workspace and explicitly added roots; read-only access to installed ShineAI skill references is also allowed).');
  }
  if (extras.length > 0) {
    for (const r of extras) lines.push(`- Additional root: ${r}`);
  } else if (mode === 'workspace') {
    lines.push('- Additional roots: none');
  }
  return lines.join('\n');
}

function buildDirectoryAccessScopeRule({
  directoryAccessMode = 'workspace',
  homeDir = os.homedir(),
} = {}) {
  const mode = normalizeDirectoryAccessMode(directoryAccessMode, 'workspace');
  const desktopDir = homeDir ? path.join(homeDir, 'Desktop') : '';
  if (mode === 'full') {
    return `- **Absolute paths & full directory access**: Always pass absolute paths. The user explicitly enabled FULL ACCESS—when asked to read or edit a file on Desktop${desktopDir ? ` (${desktopDir})` : ''} or any other non-system folder outside the workspace, directly call your file/image/shell tools instead of refusing or asking the user for screenshots.`;
  }
  if (mode === 'extended') {
    return `- **Absolute paths & user-home access**: Always pass absolute paths. The user enabled User Home access (${homeDir}${desktopDir ? `, including Desktop ${desktopDir}` : ''}) in addition to the workspace—directly access files there when asked instead of refusing.`;
  }
  return '- **Absolute paths & workspace scope**: Keep file paths absolute and within the workspace or configured additional roots (read-only reading of installed ShineAI skill references is also permitted).';
}

function buildAdapterDirectoryAccessNote({
  directoryAccessMode = 'workspace',
  homeDir = os.homedir(),
} = {}) {
  const mode = normalizeDirectoryAccessMode(directoryAccessMode, 'workspace');
  const desktopDir = homeDir ? path.join(homeDir, 'Desktop') : '';
  if (mode === 'full') {
    return `# 目录访问权限（完全访问）\n用户已为当前会话授予「完全访问」权限：你可以直接使用绝对路径读取、查看图片、搜索或修改工作区之外的非系统文件（例如桌面 ${desktopDir || homeDir}、文档目录或其他磁盘上的用户文件），不要以“位于工作区之外”为由拒绝或要求用户截图（系统目录与磁盘根目录仍受保护）。`;
  }
  if (mode === 'extended') {
    return `# 目录访问权限（用户目录）\n用户已为当前会话授予「用户目录」权限：除当前工作区外，你可以直接使用绝对路径访问用户主目录（${homeDir}${desktopDir ? `，含桌面 ${desktopDir}` : ''}）内的文件。`;
  }
  return '';
}

function appendDirectoryAccessToSystemPrompt(systemPrompt, options = {}) {
  const note = buildAdapterDirectoryAccessNote(options);
  if (!note) return systemPrompt;
  const isClaudeSdk =
    String(options?.adapterType || '').trim().toLowerCase() === 'claude-sdk' ||
    String(options?.providerId || '').trim().toLowerCase() === 'claude-code';
  if (!systemPrompt) {
    if (isClaudeSdk) {
      return { type: 'preset', preset: 'claude_code', append: note };
    }
    return note;
  }
  if (typeof systemPrompt === 'string') {
    if (systemPrompt.includes('# 目录访问权限（')) return systemPrompt;
    return `${systemPrompt}\n\n${note}`;
  }
  if (typeof systemPrompt === 'object') {
    const prev = typeof systemPrompt.append === 'string' ? systemPrompt.append : '';
    if (prev.includes('# 目录访问权限（')) return systemPrompt;
    return { ...systemPrompt, append: prev ? `${prev}\n\n${note}` : note };
  }
  return systemPrompt;
}

module.exports = {
  VALID_MODES,
  normalizeDirectoryAccessMode,
  realpathNearestSync,
  isPathInsideRoot,
  checkSystemPathBlacklist,
  isSensitiveSystemOrCredentialPath,
  resolveAccessRoots,
  resolveShineAiSkillReadRoots,
  isPathInsideSkillReadRoots,
  checkPathAccess,
  resolveClaudeAdditionalDirectories,
  buildDirectoryAccessPromptLines,
  buildDirectoryAccessScopeRule,
  buildAdapterDirectoryAccessNote,
  appendDirectoryAccessToSystemPrompt,
};
