'use strict';

// P0-2: Shadow Git Checkpoints & 1-Click Workspace Rollback (Cline + Gemini CLI + Kilo Code pattern).
//
// Maintains a hidden, completely isolated shadow Git repository per workspace under
// `<userData>/checkpoints/<workspaceHash>/repo.git`.
// - Works on BOTH Git and non-Git folders without touching or polluting the project's `.git`.
// - Automatically snapshots before the first mutating tool in each agent turn.
// - Skips heavy build/vendor dirs and >10 MiB binary files so snapshots stay fast.
// - Creates an automatic pre-restore safety backup before rolling back so even rollbacks are undoable.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const MAX_CHECKPOINTS_PER_WORKSPACE = 40;
const MAX_TRACKED_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
const GIT_TIMEOUT_MS = 15000;
const CHECKPOINT_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

const MUTATING_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'bash',
  'shineai_write_file',
  'shineai_edit_file',
  'shineai_create_file',
  'shineai_delete_file',
  'Write',
  'Edit',
  'Bash',
  'fileChange',
]);

const SHADOW_EXCLUDE_RULES = [
  '.git/',
  '.git',
  'node_modules/',
  '.venv/',
  'venv/',
  '__pycache__/',
  '.pytest_cache/',
  '.mypy_cache/',
  'dist/',
  'out/',
  'out.*/',
  '.next/',
  '.nuxt/',
  'build/',
  'target/',
  '.cache/',
  '.turbo/',
  '.runtime/',
  '.data/',
  '.test-data/',
  '.workbuddy/',
  '*.mp4',
  '*.mov',
  '*.avi',
  '*.mkv',
  '*.zip',
  '*.tar',
  '*.tar.gz',
  '*.tgz',
  '*.7z',
  '*.rar',
  '*.exe',
  '*.dll',
  '*.so',
  '*.dylib',
  '*.asar',
  '*.dmg',
  '*.iso',
  '*.gguf',
  '*.bin',
  '*.pt',
  '*.safetensors',
  '*.sqlite-wal',
  '*.sqlite-shm',
];

const workspaceLocks = new Map(); // workspaceKey -> Promise chain
const capturedTurnKeys = new Set(); // bounded turn dedupe cache
let configuredUserDataDir = '';
let broadcastHook = null;
let gitAvailableCache = undefined;

function getCheckpointsRoot(userDataDir) {
  const envOverride = typeof process.env.SHINEAI_CHECKPOINTS_DIR === 'string'
    ? process.env.SHINEAI_CHECKPOINTS_DIR.trim()
    : '';
  if (envOverride) return path.resolve(envOverride);
  const base = (typeof userDataDir === 'string' && userDataDir.trim())
    || configuredUserDataDir
    || path.join(os.tmpdir(), 'shineai-dev-checkpoints');
  return path.resolve(base, 'checkpoints');
}

function normalizeWorkspaceRoot(workspaceRoot) {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) return '';
  const resolved = path.resolve(workspaceRoot.trim());
  // Refuse filesystem roots or the user's entire home directory to prevent massive accidental indexing.
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) return '';
  try {
    const home = path.resolve(os.homedir());
    const cmpA = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const cmpB = process.platform === 'win32' ? home.toLowerCase() : home;
    if (cmpA === cmpB) return '';
  } catch {}
  return resolved;
}

function workspaceHash(workspaceRoot) {
  const norm = process.platform === 'win32' ? workspaceRoot.toLowerCase() : workspaceRoot;
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

function getShadowPaths(workspaceRoot, userDataDir) {
  const hash = workspaceHash(workspaceRoot);
  const containerDir = path.join(getCheckpointsRoot(userDataDir), hash);
  return {
    hash,
    containerDir,
    gitDir: path.join(containerDir, 'repo.git'),
    manifestPath: path.join(containerDir, 'manifest.json'),
  };
}

function withWorkspaceLock(key, fn) {
  const prev = workspaceLocks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.finally(() => {
    if (workspaceLocks.get(key) === tail) workspaceLocks.delete(key);
  });
  workspaceLocks.set(key, tail);
  return next;
}

function execGit(args, options = {}) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
    };
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    delete env.GIT_INDEX_FILE;
    execFile(
      'git',
      args,
      {
        windowsHide: true,
        timeout: options.timeout || GIT_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        env,
        cwd: options.cwd,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err?.code ?? 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? (String(stderr || '').trim() || err.message) : '',
        });
      }
    );
  });
}

async function isGitAvailable() {
  if (gitAvailableCache !== undefined) return gitAvailableCache;
  const res = await execGit(['--version'], { timeout: 3000 });
  gitAvailableCache = res.ok;
  return gitAvailableCache;
}

function shadowGitArgs(gitDir, workspaceRoot, extraArgs) {
  return ['--git-dir', gitDir, '--work-tree', workspaceRoot, ...extraArgs];
}

async function ensureShadowRepo(workspaceRoot, userDataDir) {
  const paths = getShadowPaths(workspaceRoot, userDataDir);
  fs.mkdirSync(paths.containerDir, { recursive: true });
  const headFile = path.join(paths.gitDir, 'HEAD');
  if (!fs.existsSync(headFile)) {
    const init = await execGit(['init', '--bare', paths.gitDir]);
    if (!init.ok) {
      throw new Error(`Failed to initialize shadow checkpoint repo: ${init.error}`);
    }
    // Write shadow repo config directly in one I/O op instead of 8 sequential git.exe spawns.
    const configPath = path.join(paths.gitDir, 'config');
    let baseCfg = '';
    try { baseCfg = fs.readFileSync(configPath, 'utf8'); } catch {}
    const sanitized = baseCfg.replace(/\bbare\s*=\s*true\b/gi, 'bare = false');
    const extraCfg = [
      sanitized.trimEnd(),
      '[core]',
      '\tbare = false',
      '\tautocrlf = false',
      '\tsafecrlf = false',
      '\tlongpaths = true',
      '\tquotePath = false',
      '[user]',
      '\tname = ShineAI Checkpoint',
      '\temail = checkpoint@shineai.local',
      '[gc]',
      '\tauto = 0',
      '',
    ].join('\n');
    fs.writeFileSync(configPath, extraCfg, 'utf8');
  }

  // Always ensure baseline exclude rules exist (preserving any dynamically appended oversized entries).
  const excludeFile = path.join(paths.gitDir, 'info', 'exclude');
  fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
  let existing = '';
  try { existing = fs.readFileSync(excludeFile, 'utf8'); } catch {}
  if (!existing.includes('# shineai-shadow-excludes-v1')) {
    const content = `# shineai-shadow-excludes-v1\n${SHADOW_EXCLUDE_RULES.join('\n')}\n${existing}`;
    fs.writeFileSync(excludeFile, content, 'utf8');
  }

  return paths;
}

function readManifest(manifestPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (parsed && Array.isArray(parsed.checkpoints)) return parsed;
  } catch {}
  return { version: 1, checkpoints: [] };
}

function writeManifest(manifestPath, manifest) {
  const trimmed = {
    version: 1,
    workspaceRoot: manifest.workspaceRoot || '',
    updatedAt: new Date().toISOString(),
    checkpoints: Array.isArray(manifest.checkpoints)
      ? manifest.checkpoints.slice(-MAX_CHECKPOINTS_PER_WORKSPACE)
      : [],
  };
  const tmp = `${manifestPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, manifestPath);
}

const SKIP_SCAN_DIRS = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'out',
  '.next', '.nuxt', 'build', 'target', '.cache', '.turbo', '.runtime', '.data', '.test-data',
]);

async function excludeOversizedUntracked(gitDir, workspaceRoot) {
  // Fast in-process scan (avoids spawning an extra git.exe on every checkpoint)
  const oversized = [];
  const queue = [''];
  let visited = 0;
  while (queue.length > 0 && visited < 4000) {
    const relDir = queue.shift();
    const absDir = relDir ? path.join(workspaceRoot, relDir) : workspaceRoot;
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      visited += 1;
      if (ent.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(ent.name) || ent.name.startsWith('out.')) continue;
        queue.push(relDir ? `${relDir}/${ent.name}` : ent.name);
      } else if (ent.isFile()) {
        const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
        try {
          const st = fs.statSync(path.join(absDir, ent.name));
          if (st.size > MAX_TRACKED_FILE_BYTES) oversized.push(rel);
        } catch {}
      }
    }
  }
  if (oversized.length > 0) {
    const excludeFile = path.join(gitDir, 'info', 'exclude');
    let cur = '';
    try { cur = fs.readFileSync(excludeFile, 'utf8'); } catch {}
    const additions = oversized.filter((p) => !cur.includes(`\n/${p}\n`));
    if (additions.length > 0) {
      fs.appendFileSync(excludeFile, `\n${additions.map((p) => `/${p}`).join('\n')}\n`, 'utf8');
    }
  }
}

function readHeadHashFast(gitDir) {
  try {
    const headRaw = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (!headRaw) return '';
    if (!headRaw.startsWith('ref:')) {
      return /^[0-9a-f]{40}$/i.test(headRaw) ? headRaw : '';
    }
    const refRel = headRaw.slice(4).trim();
    const refFile = path.join(gitDir, ...refRel.split('/'));
    if (fs.existsSync(refFile)) {
      const h = fs.readFileSync(refFile, 'utf8').trim();
      if (/^[0-9a-f]{40}$/i.test(h)) return h;
    }
    const packedPath = path.join(gitDir, 'packed-refs');
    if (fs.existsSync(packedPath)) {
      for (const line of fs.readFileSync(packedPath, 'utf8').split(/\r?\n/)) {
        if (!line || line.startsWith('#') || line.startsWith('^')) continue;
        const [hash, name] = line.trim().split(/\s+/);
        if (name === refRel && /^[0-9a-f]{40}$/i.test(hash)) return hash;
      }
    }
  } catch {}
  return '';
}

async function hasHeadCommit(gitDir) {
  const fast = readHeadHashFast(gitDir);
  if (fast) return fast;
  const res = await execGit(['--git-dir', gitDir, 'rev-parse', '--verify', 'HEAD']);
  return res.ok ? res.stdout.trim() : '';
}

/**
 * Captures a snapshot of `workspaceRoot` into the isolated shadow Git repo.
 */
async function createCheckpoint({
  sessionId = '',
  workspaceRoot,
  label = '',
  turnIndex = 0,
  toolName = '',
  messageId = '',
  isSafetyBackup = false,
  userDataDir,
} = {}) {
  const normRoot = normalizeWorkspaceRoot(workspaceRoot);
  if (!normRoot || !fs.existsSync(normRoot)) {
    return { ok: false, error: '无效或受保护的工作目录，无法创建检查点。' };
  }
  if (!(await isGitAvailable())) {
    return { ok: false, error: '系统未检测到 git，无法创建影子检查点。' };
  }

  return withWorkspaceLock(workspaceHash(normRoot), async () => {
    const { gitDir, manifestPath } = await ensureShadowRepo(normRoot, userDataDir);
    await excludeOversizedUntracked(gitDir, normRoot);

    const addRes = await execGit(shadowGitArgs(gitDir, normRoot, ['add', '-A']));
    if (!addRes.ok) {
      return { ok: false, error: `影子暂存失败: ${addRes.error}` };
    }

    const headHash = readHeadHashFast(gitDir);
    let commitHash = headHash;
    let changedCount = 0;

    if (!headHash) {
      const commitRes = await execGit(
        shadowGitArgs(gitDir, normRoot, [
          'commit',
          '--allow-empty',
          '--no-gpg-sign',
          '-m',
          label || 'Initial checkpoint',
        ])
      );
      if (!commitRes.ok) {
        return { ok: false, error: `影子快照提交失败: ${commitRes.error}` };
      }
      commitHash = await hasHeadCommit(gitDir);
    } else {
      const commitRes = await execGit(
        shadowGitArgs(gitDir, normRoot, [
          'commit',
          '--no-gpg-sign',
          '-m',
          label || 'Workspace checkpoint',
        ])
      );
      if (commitRes.ok) {
        commitHash = await hasHeadCommit(gitDir);
        const m = commitRes.stdout.match(/(\d+)\s+files?\s+changed/i);
        changedCount = m ? Number(m[1]) : 1;
      } else {
        const out = `${commitRes.stdout}\n${commitRes.stderr}`.toLowerCase();
        if (!out.includes('nothing to commit') && !out.includes('nothing added to commit')) {
          return { ok: false, error: `影子快照提交失败: ${commitRes.error}` };
        }
        commitHash = headHash;
        changedCount = 0;
      }
    }

    const id = `cp-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const entry = {
      id,
      sessionId: String(sessionId || ''),
      commitHash,
      createdAt: new Date().toISOString(),
      label: String(label || (toolName ? `${toolName} 修改前` : '工作区快照')).slice(0, 120),
      turnIndex: Number.isFinite(turnIndex) ? turnIndex : 0,
      toolName: String(toolName || ''),
      messageId: String(messageId || ''),
      isSafetyBackup: Boolean(isSafetyBackup),
      changedCount,
    };

    const manifest = readManifest(manifestPath);
    manifest.workspaceRoot = normRoot;
    manifest.checkpoints.push(entry);
    writeManifest(manifestPath, manifest);

    if (typeof broadcastHook === 'function') {
      try { broadcastHook({ sessionId: entry.sessionId, workspaceRoot: normRoot, latest: entry }); } catch {}
    }

    return { ok: true, checkpoint: entry };
  });
}

async function listCheckpoints({ sessionId = '', workspaceRoot, userDataDir } = {}) {
  const normRoot = normalizeWorkspaceRoot(workspaceRoot);
  if (!normRoot) return { ok: true, checkpoints: [] };
  const { manifestPath } = getShadowPaths(normRoot, userDataDir);
  const manifest = readManifest(manifestPath);
  const all = manifest.checkpoints || [];
  const filtered = sessionId
    ? all.filter((cp) => !cp.sessionId || cp.sessionId === sessionId)
    : all;
  return { ok: true, checkpoints: [...filtered].reverse() };
}

async function diffCheckpoint({ workspaceRoot, checkpointId, userDataDir } = {}) {
  const normRoot = normalizeWorkspaceRoot(workspaceRoot);
  if (!normRoot || !fs.existsSync(normRoot)) {
    return { ok: false, error: '工作目录不存在。' };
  }
  if (!CHECKPOINT_ID_RE.test(String(checkpointId || ''))) {
    return { ok: false, error: '无效的检查点 ID。' };
  }
  if (!(await isGitAvailable())) {
    return { ok: false, error: '系统未检测到 git。' };
  }

  return withWorkspaceLock(workspaceHash(normRoot), async () => {
    const { gitDir, manifestPath } = getShadowPaths(normRoot, userDataDir);
    const manifest = readManifest(manifestPath);
    const cp = (manifest.checkpoints || []).find((c) => c.id === checkpointId);
    if (!cp || !cp.commitHash) {
      return { ok: false, error: '未找到指定检查点。' };
    }

    const diffRes = await execGit(
      shadowGitArgs(gitDir, normRoot, ['diff', '--name-status', cp.commitHash])
    );
    const untrackedRes = await execGit(
      shadowGitArgs(gitDir, normRoot, ['ls-files', '--others', '--exclude-standard'])
    );

    const modified = [];
    const added = [];
    const deleted = [];

    if (diffRes.ok) {
      for (const line of diffRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split('\t');
        const status = (parts[0] || '').trim();
        const file = parts[parts.length - 1];
        if (!file) continue;
        if (status.startsWith('D')) deleted.push(file);
        else if (status.startsWith('A')) added.push(file);
        else modified.push(file);
      }
    }

    if (untrackedRes.ok) {
      const seen = new Set([...added, ...modified]);
      for (const file of untrackedRes.stdout.split(/\r?\n/).filter(Boolean)) {
        if (!seen.has(file)) added.push(file);
      }
    }

    return {
      ok: true,
      checkpoint: cp,
      modified,
      added,
      deleted,
      totalChanged: modified.length + added.length + deleted.length,
    };
  });
}

function pruneEmptyParentDirs(filePath, stopRoot) {
  let dir = path.dirname(filePath);
  const normStop = process.platform === 'win32' ? stopRoot.toLowerCase() : stopRoot;
  while (dir && dir !== stopRoot) {
    const normDir = process.platform === 'win32' ? dir.toLowerCase() : dir;
    if (normDir === normStop || !normDir.startsWith(normStop)) break;
    try {
      const entries = fs.readdirSync(dir);
      if (entries.length > 0) break;
      fs.rmdirSync(dir);
      dir = path.dirname(dir);
    } catch {
      break;
    }
  }
}

/**
 * Restores workspace files back to the exact state stored in `checkpointId`.
 * Takes an automatic safety backup first so the restore itself can be undone.
 */
async function restoreCheckpoint({
  sessionId = '',
  workspaceRoot,
  checkpointId,
  createSafetyBackup = true,
  userDataDir,
} = {}) {
  const normRoot = normalizeWorkspaceRoot(workspaceRoot);
  if (!normRoot || !fs.existsSync(normRoot)) {
    return { ok: false, error: '工作目录不存在。' };
  }
  if (!CHECKPOINT_ID_RE.test(String(checkpointId || ''))) {
    return { ok: false, error: '无效的检查点 ID。' };
  }
  if (!(await isGitAvailable())) {
    return { ok: false, error: '系统未检测到 git。' };
  }

  let safetyCheckpointId = null;
  if (createSafetyBackup) {
    const backup = await createCheckpoint({
      sessionId,
      workspaceRoot: normRoot,
      label: '回滚前自动安全备份',
      isSafetyBackup: true,
      userDataDir,
    });
    if (backup.ok && backup.checkpoint) {
      safetyCheckpointId = backup.checkpoint.id;
    }
  }

  return withWorkspaceLock(workspaceHash(normRoot), async () => {
    const { gitDir, manifestPath } = getShadowPaths(normRoot, userDataDir);
    const manifest = readManifest(manifestPath);
    const cp = (manifest.checkpoints || []).find((c) => c.id === checkpointId);
    if (!cp || !cp.commitHash) {
      return { ok: false, error: '未找到指定检查点。' };
    }

    // Collect files that existed at target checkpoint
    const targetTreeRes = await execGit(['--git-dir', gitDir, 'ls-tree', '-r', '--name-only', '-z', cp.commitHash]);
    if (!targetTreeRes.ok) {
      return { ok: false, error: `无法读取检查点快照树: ${targetTreeRes.error}` };
    }
    const targetFiles = new Set(targetTreeRes.stdout.split('\0').filter(Boolean));

    // Collect files currently tracked in shadow HEAD + non-ignored untracked files
    const currentTrackedRes = await execGit(shadowGitArgs(gitDir, normRoot, ['ls-files', '-z']));
    const currentUntrackedRes = await execGit(shadowGitArgs(gitDir, normRoot, ['ls-files', '--others', '--exclude-standard', '-z']));
    const currentFiles = new Set([
      ...(currentTrackedRes.ok ? currentTrackedRes.stdout.split('\0').filter(Boolean) : []),
      ...(currentUntrackedRes.ok ? currentUntrackedRes.stdout.split('\0').filter(Boolean) : []),
    ]);

    // Remove files created after the target checkpoint (never touching ignored dirs like .git/node_modules)
    const removedFiles = [];
    for (const rel of currentFiles) {
      if (targetFiles.has(rel)) continue;
      if (rel === '.git' || rel.startsWith('.git/') || rel.startsWith('.git\\')) continue;
      const abs = path.resolve(normRoot, rel);
      const relCheck = path.relative(normRoot, abs);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) continue;
      try {
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          fs.unlinkSync(abs);
          removedFiles.push(rel);
          pruneEmptyParentDirs(abs, normRoot);
        }
      } catch {}
    }

    // Restore all files from the target checkpoint commit
    const restoredFiles = [];
    if (targetFiles.size > 0) {
      const checkoutRes = await execGit(
        shadowGitArgs(gitDir, normRoot, ['checkout', cp.commitHash, '--', '.'])
      );
      if (!checkoutRes.ok) {
        return { ok: false, error: `恢复文件失败: ${checkoutRes.error}` };
      }
      for (const f of targetFiles) restoredFiles.push(f);
    }

    // Sync shadow index with restored working tree
    await execGit(shadowGitArgs(gitDir, normRoot, ['reset', '--mixed', cp.commitHash]));

    if (typeof broadcastHook === 'function') {
      try { broadcastHook({ sessionId, workspaceRoot: normRoot, restored: cp }); } catch {}
    }

    return {
      ok: true,
      checkpoint: cp,
      restoredCount: restoredFiles.length,
      removedFiles,
      safetyCheckpointId,
    };
  });
}

function isMutatingToolName(name) {
  return MUTATING_TOOLS.has(String(name || '').trim());
}

/**
 * Called automatically by AgentLoop right before executing a batch containing any mutating tool.
 * Captures at most ONE checkpoint per `(sessionId, turnKey)` so multi-round batches stay fast.
 */
async function captureBeforeMutation({ sessionId, workspaceRoot, turnKey, toolNames = [] } = {}) {
  if (!workspaceRoot) return null;
  const mutating = (Array.isArray(toolNames) ? toolNames : []).filter(isMutatingToolName);
  if (mutating.length === 0) return null;

  const dedupeKey = `${sessionId || 'anon'}::${turnKey || '0'}`;
  if (capturedTurnKeys.has(dedupeKey)) return null;
  capturedTurnKeys.add(dedupeKey);
  if (capturedTurnKeys.size > 512) {
    const first = capturedTurnKeys.values().next().value;
    if (first !== undefined) capturedTurnKeys.delete(first);
  }

  try {
    return await createCheckpoint({
      sessionId,
      workspaceRoot,
      toolName: mutating[0],
      label: `自动快照 (${mutating[0]} 修改前)`,
    });
  } catch {
    return null;
  }
}

function registerShadowCheckpoints({ ipcMain, BrowserWindow, config, enforceTrustedSender } = {}) {
  if (config?.userData) configuredUserDataDir = config.userData;
  broadcastHook = (payload) => {
    try {
      const wins = BrowserWindow?.getAllWindows?.() || [];
      for (const w of wins) {
        if (!w.isDestroyed()) w.webContents.send('dev:checkpoint:updated', payload);
      }
    } catch {}
  };

  const guard = (event) => {
    if (typeof enforceTrustedSender === 'function' && !enforceTrustedSender(event)) {
      throw new Error('Untrusted IPC sender rejected for checkpoint operation');
    }
  };

  ipcMain.handle('dev:checkpoint:list', async (event, params = {}) => {
    guard(event);
    return listCheckpoints({
      sessionId: params?.sessionId,
      workspaceRoot: params?.workspaceRoot,
      userDataDir: configuredUserDataDir,
    });
  });

  ipcMain.handle('dev:checkpoint:create', async (event, params = {}) => {
    guard(event);
    return createCheckpoint({
      sessionId: params?.sessionId,
      workspaceRoot: params?.workspaceRoot,
      label: params?.label || '手动快照',
      userDataDir: configuredUserDataDir,
    });
  });

  ipcMain.handle('dev:checkpoint:diff', async (event, params = {}) => {
    guard(event);
    return diffCheckpoint({
      workspaceRoot: params?.workspaceRoot,
      checkpointId: params?.checkpointId,
      userDataDir: configuredUserDataDir,
    });
  });

  ipcMain.handle('dev:checkpoint:restore', async (event, params = {}) => {
    guard(event);
    return restoreCheckpoint({
      sessionId: params?.sessionId,
      workspaceRoot: params?.workspaceRoot,
      checkpointId: params?.checkpointId,
      createSafetyBackup: params?.createSafetyBackup !== false,
      userDataDir: configuredUserDataDir,
    });
  });
}

module.exports = {
  MUTATING_TOOLS,
  getCheckpointsRoot,
  normalizeWorkspaceRoot,
  isMutatingToolName,
  createCheckpoint,
  listCheckpoints,
  diffCheckpoint,
  restoreCheckpoint,
  captureBeforeMutation,
  registerShadowCheckpoints,
};
