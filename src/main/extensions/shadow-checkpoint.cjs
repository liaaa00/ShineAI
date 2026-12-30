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
const capturedTurnKeys = new Map(); // `${sessionId}::${turnKey}` -> timestampMs
const lastAutoCaptureBySession = new Map(); // sessionId -> { ts, turnKey }
const commitFilesCache = new Map(); // `${gitDir}::${headHash}` -> Map<hash, string[]>
const oversizedScanCache = new Map(); // workspaceKey -> { ts, large }
const slowWorkspaceCooldown = new Map(); // workspaceKey -> expiresAtMs
const AUTO_SAME_TURN_COOLDOWN_MS = 5 * 60 * 1000; // within the same long turn, snapshot at most once every 5 min
const AUTO_MIN_INTERVAL_MS = 15 * 1000; // prevent rapid-fire burst backups across synthetic turns
const OVERSIZED_SCAN_TTL_MS = 10 * 60 * 1000; // cache 4000-file stat walk per workspace for 10 min
const SLOW_WORKSPACE_COOLDOWN_MS = 10 * 60 * 1000; // skip blocking auto-snapshots for 10 min after a slow/timed-out repo
const AUTO_CAPTURE_BUDGET_MS = 900; // tight PreToolUse budget so Claude/OpenAI tools never stall 3.5s per turn
const AUTO_CAPTURE_GIT_TIMEOUT_MS = 3500;
const TOOL_ACTION_LABELS = {
  apply_patch: '批量改代码',
  edit_file: '编辑文件',
  Edit: '编辑文件',
  shineai_edit_file: '编辑文件',
  write_file: '写入文件',
  Write: '写入文件',
  shineai_write_file: '写入文件',
  shineai_create_file: '新建文件',
  shineai_delete_file: '删除文件',
  bash: '执行命令',
  Bash: '执行命令',
  fileChange: '修改文件',
};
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
  if (options.signal?.aborted) {
    return Promise.resolve({ ok: false, code: 'ABORT_ERR', stdout: '', stderr: '', error: 'aborted' });
  }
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
        ...(options.signal ? { signal: options.signal } : {}),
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
  if (gitAvailableCache === true) return true;
  const res = await execGit(['--version'], { timeout: 10000 });
  if (res.ok) {
    gitAvailableCache = true;
    return true;
  }
  // Never poison the cache on a transient timeout; only cache hard ENOENT.
  if (res.code === 'ENOENT') gitAvailableCache = false;
  return false;
}

function shadowGitArgs(gitDir, workspaceRoot, extraArgs) {
  return ['--git-dir', gitDir, '--work-tree', workspaceRoot, ...extraArgs];
}

/**
 * Remove orphaned lock files inside ShineAI's private shadow repo (`repo.git`).
 * Safe because callers MUST hold `withWorkspaceLock(wsKey)` so no other git process
 * legitimately operates on this shadow repo; prevents an aborted timeout from leaving
 * `index.lock` / `HEAD.lock` behind and permanently breaking future backups/restores.
 */
function clearStaleShadowLocks(gitDir) {
  if (!gitDir) return;
  const directLocks = [
    path.join(gitDir, 'index.lock'),
    path.join(gitDir, 'HEAD.lock'),
    path.join(gitDir, 'packed-refs.lock'),
  ];
  for (const lockFile of directLocks) {
    try {
      if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
    } catch {}
  }
  const refsHeadsDir = path.join(gitDir, 'refs', 'heads');
  try {
    if (fs.existsSync(refsHeadsDir)) {
      for (const name of fs.readdirSync(refsHeadsDir)) {
        if (name.endsWith('.lock')) {
          try { fs.unlinkSync(path.join(refsHeadsDir, name)); } catch {}
        }
      }
    }
  } catch {}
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

let trimPruneCounter = 0;

function writeManifest(manifestPath, manifest, gitDir = '') {
  const list = Array.isArray(manifest.checkpoints) ? manifest.checkpoints : [];
  const evicted = list.length > MAX_CHECKPOINTS_PER_WORKSPACE;
  const trimmed = {
    version: 1,
    workspaceRoot: manifest.workspaceRoot || '',
    updatedAt: new Date().toISOString(),
    checkpoints: list.slice(-MAX_CHECKPOINTS_PER_WORKSPACE),
  };
  const tmp = `${manifestPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, manifestPath);
  if (evicted && gitDir) {
    trimPruneCounter += 1;
    if (trimPruneCounter % 10 === 0) {
      execGit(['--git-dir', gitDir, 'gc', '--auto'], { timeout: 10000 }).catch(() => {});
    }
  }
}

const SKIP_SCAN_DIRS = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'out',
  '.next', '.nuxt', 'build', 'target', '.cache', '.turbo', '.runtime', '.data', '.test-data',
]);

async function excludeOversizedUntracked(gitDir, workspaceRoot, options = {}) {
  const wsKey = workspaceHash(workspaceRoot);
  const now = Date.now();
  const cached = oversizedScanCache.get(wsKey);
  if (!options.force && cached && (now - cached.ts) < OVERSIZED_SCAN_TTL_MS) {
    return { skipped: true, large: cached.large };
  }
  // Async in-process scan (avoids blocking the Electron main thread or spawning an extra git.exe).
  const fsp = fs.promises;
  const oversized = [];
  const queue = [''];
  let visited = 0;
  const scanBudgetMs = Number.isFinite(options.scanBudgetMs) ? options.scanBudgetMs : 1200;
  const deadline = now + scanBudgetMs;
  while (queue.length > 0 && visited < 4000 && Date.now() < deadline) {
    if (options.signal?.aborted) return { aborted: true, large: false };
    const relDir = queue.shift();
    const absDir = relDir ? path.join(workspaceRoot, relDir) : workspaceRoot;
    let entries;
    try { entries = await fsp.readdir(absDir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      visited += 1;
      if (ent.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(ent.name) || ent.name.startsWith('out.')) continue;
        queue.push(relDir ? `${relDir}/${ent.name}` : ent.name);
      } else if (ent.isFile()) {
        const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
        try {
          const st = await fsp.stat(path.join(absDir, ent.name));
          if (st.size > MAX_TRACKED_FILE_BYTES) oversized.push(rel);
        } catch {}
      }
      if (visited >= 4000 || Date.now() >= deadline) break;
    }
  }
  if (oversized.length > 0 && !options.signal?.aborted) {
    const excludeFile = path.join(gitDir, 'info', 'exclude');
    let cur = '';
    try { cur = await fsp.readFile(excludeFile, 'utf8'); } catch {}
    const additions = oversized.filter((p) => !cur.includes(`\n/${p}\n`));
    if (additions.length > 0) {
      await fsp.appendFile(excludeFile, `\n${additions.map((p) => `/${p}`).join('\n')}\n`, 'utf8');
    }
  }
  const large = visited >= 4000 || Date.now() >= deadline;
  if (oversizedScanCache.size > 128) {
    const first = oversizedScanCache.keys().next().value;
    if (first !== undefined) oversizedScanCache.delete(first);
  }
  oversizedScanCache.set(wsKey, { ts: Date.now(), large });
  return { skipped: false, large, visited };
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

function normalizeRelFilePath(rawPath, workspaceRoot) {
  if (typeof rawPath !== 'string') return '';
  const trimmed = rawPath.trim().replace(/^["'`]+|["'`]+$/g, '');
  if (!trimmed) return '';
  const cleaned = trimmed.replace(/\\/g, '/');
  if (workspaceRoot) {
    try {
      const abs = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspaceRoot, trimmed);
      const rel = path.relative(workspaceRoot, abs).replace(/\\/g, '/');
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
    } catch {}
  }
  return cleaned.replace(/^\.\//, '');
}

function extractTargetFilesFromToolCalls(toolCalls = [], workspaceRoot = '') {
  const seen = new Set();
  const files = [];
  const pushFile = (raw) => {
    const norm = normalizeRelFilePath(raw, workspaceRoot);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    if (files.length < 8) files.push(norm);
  };

  for (const tc of Array.isArray(toolCalls) ? toolCalls : []) {
    if (!tc) continue;
    const name = String(tc.name || tc.function?.name || '').trim();
    if (!isMutatingToolName(name)) continue;
    const rawArgs = tc.arguments ?? tc.function?.arguments ?? tc.input ?? '';
    let parsed = null;
    if (rawArgs && typeof rawArgs === 'object') {
      parsed = rawArgs;
    } else if (typeof rawArgs === 'string' && rawArgs.trim()) {
      try { parsed = JSON.parse(rawArgs); } catch {}
    }

    const patchText = typeof parsed?.patch === 'string'
      ? parsed.patch
      : (name === 'apply_patch' && typeof rawArgs === 'string' ? rawArgs : '');
    if (patchText) {
      const re = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+)$/gm;
      let m;
      while ((m = re.exec(patchText)) !== null) {
        pushFile(m[1]);
      }
      // Also support Move to:
      const moveRe = /^\*\*\*\s+Move\s+to:\s*(.+)$/gm;
      while ((m = moveRe.exec(patchText)) !== null) {
        pushFile(m[1]);
      }
    }

    if (parsed && typeof parsed === 'object') {
      for (const key of ['file_path', 'path', 'filePath', 'target_file', 'targetPath', 'filename']) {
        if (typeof parsed[key] === 'string') pushFile(parsed[key]);
      }
      if (Array.isArray(parsed.files)) {
        for (const f of parsed.files) {
          if (typeof f === 'string') pushFile(f);
          else if (f && typeof f.path === 'string') pushFile(f.path);
        }
      }
    }
  }
  return files;
}

function extractCommandPreviewFromToolCalls(toolCalls = []) {
  for (const tc of Array.isArray(toolCalls) ? toolCalls : []) {
    const name = String(tc?.name || tc?.function?.name || '').trim();
    if (name !== 'bash' && name !== 'Bash') continue;
    const rawArgs = tc?.arguments ?? tc?.function?.arguments ?? tc?.input ?? '';
    let cmd = '';
    if (rawArgs && typeof rawArgs === 'object') {
      cmd = String(rawArgs.command || rawArgs.cmd || '');
    } else if (typeof rawArgs === 'string' && rawArgs.trim()) {
      try {
        const parsed = JSON.parse(rawArgs);
        cmd = String(parsed?.command || parsed?.cmd || '');
      } catch {}
    }
    const firstLine = cmd.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#')) || '';
    if (!firstLine) continue;
    // Strip leading cd ... && prefix to surface the actual action
    const stripped = firstLine.replace(/^cd\s+[^&;]+&&\s*/i, '').trim();
    const compact = stripped.replace(/\s+/g, ' ');
    return compact.length > 30 ? `${compact.slice(0, 29)}…` : compact;
  }
  return '';
}

function buildAutoCheckpointLabel({ toolNames = [], targetFiles = [], commandPreview = '' } = {}) {
  const mutating = (Array.isArray(toolNames) ? toolNames : []).filter(isMutatingToolName);
  const primaryTool = mutating[0] || '';

  if (Array.isArray(targetFiles) && targetFiles.length > 0) {
    const basenames = [];
    const seenBase = new Set();
    for (const f of targetFiles) {
      const b = path.basename(String(f || '').replace(/\\/g, '/'));
      if (b && !seenBase.has(b)) {
        seenBase.add(b);
        basenames.push(b);
      }
    }
    const verb = (primaryTool === 'write_file' || primaryTool === 'Write' || primaryTool === 'shineai_write_file' || primaryTool === 'shineai_create_file')
      ? '写入'
      : primaryTool === 'shineai_delete_file'
        ? '删除'
        : '修改';
    if (basenames.length === 1) return `${verb} ${basenames[0]} 前`;
    if (basenames.length === 2) return `${verb} ${basenames[0]}、${basenames[1]} 前`;
    if (basenames.length > 2) return `${verb} ${basenames[0]}、${basenames[1]} 等 ${targetFiles.length} 个文件前`;
  }

  if ((primaryTool === 'bash' || primaryTool === 'Bash') && commandPreview) {
    return `执行 ${commandPreview} 前`;
  }

  const action = TOOL_ACTION_LABELS[primaryTool] || '修改工作区';
  return `${action}前`;
}

function inferCheckpointKind(cp) {
  if (!cp) return 'auto';
  if (cp.kind === 'manual' || cp.kind === 'auto' || cp.kind === 'safety') return cp.kind;
  if (cp.isSafetyBackup) return 'safety';
  if (cp.toolName) return 'auto';
  if (/^自动(备份|快照)/.test(String(cp.label || ''))) return 'auto';
  return 'manual';
}

async function listCommitChangedFiles(gitDir, commitHash, isFirstCommit = false) {
  if (!gitDir || !commitHash) return [];
  const args = isFirstCommit
    ? ['--git-dir', gitDir, 'ls-tree', '-r', '--name-only', commitHash]
    : ['--git-dir', gitDir, 'diff-tree', '--no-commit-id', '--name-only', '-r', commitHash];
  const res = await execGit(args, { timeout: 5000 });
  if (!res.ok) return [];
  return res.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 8);
}

async function loadCommitFilesMap(gitDir, limit = 80) {
  const headHash = readHeadHashFast(gitDir);
  if (!gitDir || !headHash) return new Map();
  const cacheKey = `${gitDir}::${headHash}`;
  const cached = commitFilesCache.get(cacheKey);
  if (cached) return cached;
  const map = new Map();
  const res = await execGit(['--git-dir', gitDir, 'log', '--name-only', '--format=COMMIT:%H', '-n', String(limit)], { timeout: 6000 });
  if (!res.ok) return map;
  let cur = '';
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('COMMIT:')) {
      cur = line.slice(7).trim();
      if (cur && !map.has(cur)) map.set(cur, []);
      continue;
    }
    if (cur) {
      const arr = map.get(cur);
      if (arr && arr.length < 8) arr.push(line);
    }
  }
  if (commitFilesCache.size > 32) {
    const first = commitFilesCache.keys().next().value;
    if (first !== undefined) commitFilesCache.delete(first);
  }
  commitFilesCache.set(cacheKey, map);
  return map;
}

async function createCheckpointUnlocked({
  sessionId = '',
  normRoot,
  label = '',
  turnIndex = 0,
  toolName = '',
  messageId = '',
  isSafetyBackup = false,
  kind = '',
  targetFiles = [],
  skipIfUnchanged = false,
  silent = false,
  userDataDir,
  signal,
  gitTimeoutMs,
}) {
  const gitOpts = {
    ...(gitTimeoutMs ? { timeout: gitTimeoutMs } : {}),
    ...(signal ? { signal } : {}),
  };
  const { gitDir, manifestPath } = await ensureShadowRepo(normRoot, userDataDir);
  clearStaleShadowLocks(gitDir);
  if (signal?.aborted) return { ok: false, aborted: true };
  await excludeOversizedUntracked(gitDir, normRoot, {
    signal,
    ...(kind === 'auto' ? { scanBudgetMs: 450 } : {}),
  });
  if (signal?.aborted) return { ok: false, aborted: true };

  const addRes = await execGit(shadowGitArgs(gitDir, normRoot, ['add', '-A']), gitOpts);
  if (!addRes.ok) {
    if (signal?.aborted) clearStaleShadowLocks(gitDir);
    return { ok: false, error: `影子暂存失败: ${addRes.error}` };
  }

  const headHash = readHeadHashFast(gitDir);
  let commitHash = headHash;
  let changedCount = 0;
  let isFirstCommit = false;

  if (!headHash) {
    isFirstCommit = true;
    const commitRes = await execGit(
      shadowGitArgs(gitDir, normRoot, [
        'commit',
        '--allow-empty',
        '--no-gpg-sign',
        '-m',
        label || 'Initial checkpoint',
      ]),
      gitOpts
    );
    if (!commitRes.ok) {
      if (signal?.aborted) clearStaleShadowLocks(gitDir);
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
      ]),
      gitOpts
    );
    if (commitRes.ok) {
      commitHash = await hasHeadCommit(gitDir);
      const m = commitRes.stdout.match(/(\d+)\s+files?\s+changed/i);
      changedCount = m ? Number(m[1]) : 1;
    } else {
      if (signal?.aborted) clearStaleShadowLocks(gitDir);
      const out = `${commitRes.stdout}\n${commitRes.stderr}`.toLowerCase();
      if (!out.includes('nothing to commit') && !out.includes('nothing added to commit')) {
        return { ok: false, error: `影子快照提交失败: ${commitRes.error}` };
      }
      commitHash = headHash;
      changedCount = 0;
    }
  }

  const manifest = readManifest(manifestPath);

  // Deduplicate no-op auto-checkpoints pointing to the exact same commit state.
  if (skipIfUnchanged && !isFirstCommit && changedCount === 0 && commitHash) {
    const sid = String(sessionId || '');
    for (let i = manifest.checkpoints.length - 1; i >= 0; i -= 1) {
      const prev = manifest.checkpoints[i];
      if (!prev) continue;
      if (sid && prev.sessionId && prev.sessionId !== sid) continue;
      if (prev.commitHash === commitHash) {
        return { ok: true, checkpoint: prev, deduplicated: true };
      }
      break;
    }
  }

  const cleanTargets = Array.isArray(targetFiles)
    ? targetFiles.map((f) => normalizeRelFilePath(f, normRoot)).filter(Boolean).slice(0, 8)
    : [];
  const files = (isFirstCommit || changedCount > 0)
    ? await listCommitChangedFiles(gitDir, commitHash, isFirstCommit)
    : [];
  const resolvedKind = kind || (isSafetyBackup ? 'safety' : (toolName ? 'auto' : 'manual'));

  const id = `cp-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const entry = {
    id,
    sessionId: String(sessionId || ''),
    commitHash,
    createdAt: new Date().toISOString(),
    label: String(label || (toolName ? buildAutoCheckpointLabel({ toolNames: [toolName], targetFiles: cleanTargets }) : '手动备份')).slice(0, 120),
    kind: resolvedKind,
    turnIndex: Number.isFinite(turnIndex) ? turnIndex : 0,
    toolName: String(toolName || ''),
    messageId: String(messageId || ''),
    isSafetyBackup: Boolean(isSafetyBackup),
    changedCount,
    ...(cleanTargets.length > 0 ? { targetFiles: cleanTargets } : {}),
    files,
  };

  manifest.workspaceRoot = normRoot;
  manifest.checkpoints.push(entry);
  writeManifest(manifestPath, manifest, gitDir);

  if (!silent && typeof broadcastHook === 'function') {
    try { broadcastHook({ sessionId: entry.sessionId, workspaceRoot: normRoot, latest: entry }); } catch {}
  }

  return { ok: true, checkpoint: entry };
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
  kind = '',
  targetFiles = [],
  skipIfUnchanged = false,
  userDataDir,
  signal,
  gitTimeoutMs,
} = {}) {
  const normRoot = normalizeWorkspaceRoot(workspaceRoot);
  if (!normRoot || !fs.existsSync(normRoot)) {
    return { ok: false, error: '无效或受保护的工作目录，无法创建检查点。' };
  }
  if (!(await isGitAvailable())) {
    return { ok: false, error: '系统未检测到 git，无法创建影子检查点。' };
  }

  return withWorkspaceLock(workspaceHash(normRoot), () => createCheckpointUnlocked({
    sessionId,
    normRoot,
    label,
    turnIndex,
    toolName,
    messageId,
    isSafetyBackup,
    kind,
    targetFiles,
    skipIfUnchanged,
    userDataDir,
    signal,
    gitTimeoutMs,
  }));
}

async function listCheckpoints({ sessionId = '', workspaceRoot, userDataDir, includeFileDetails = true } = {}) {
  const normRoot = normalizeWorkspaceRoot(workspaceRoot);
  if (!normRoot) return { ok: true, checkpoints: [], workspaceRoot: '', workspaceName: '' };
  const { gitDir, manifestPath } = getShadowPaths(normRoot, userDataDir);
  const manifest = readManifest(manifestPath);
  const all = manifest.checkpoints || [];
  const filtered = sessionId
    ? all.filter((cp) => !cp.sessionId || cp.sessionId === sessionId)
    : all;

  // Lazily enrich legacy entries missing changed-file summaries in one batched git log call
  // only when the popover actually needs detailed file previews (never spawn git log for closed badge counts).
  const needsEnrich = includeFileDetails !== false
    && filtered.some((cp) => !Array.isArray(cp.files) && !Array.isArray(cp.targetFiles) && cp.commitHash);
  let commitFilesMap = null;
  if (needsEnrich && (await isGitAvailable())) {
    commitFilesMap = await loadCommitFilesMap(gitDir, Math.max(60, all.length + 10));
  }

  const enriched = [...filtered].reverse().map((cp) => {
    const kind = inferCheckpointKind(cp);
    const files = Array.isArray(cp.files)
      ? cp.files
      : (commitFilesMap && cp.commitHash ? (commitFilesMap.get(cp.commitHash) || []) : []);
    return {
      ...cp,
      kind,
      ...(files.length > 0 ? { files } : {}),
    };
  });

  return {
    ok: true,
    workspaceRoot: normRoot,
    workspaceName: path.basename(normRoot),
    checkpoints: enriched,
  };
}

function countFileLinesSafe(absPath) {
  try {
    const st = fs.statSync(absPath);
    if (!st.isFile() || st.size > 256 * 1024) return null;
    const buf = fs.readFileSync(absPath);
    // Treat files containing NUL bytes as binary.
    for (let i = 0; i < Math.min(buf.length, 4096); i += 1) {
      if (buf[i] === 0) return { binary: true, lines: null };
    }
    if (buf.length === 0) return { binary: false, lines: 0 };
    let lines = 1;
    for (let i = 0; i < buf.length; i += 1) {
      if (buf[i] === 10) lines += 1;
    }
    if (buf[buf.length - 1] === 10) lines -= 1;
    return { binary: false, lines };
  } catch {
    return null;
  }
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
    clearStaleShadowLocks(gitDir);
    const manifest = readManifest(manifestPath);
    const cp = (manifest.checkpoints || []).find((c) => c.id === checkpointId);
    if (!cp || !cp.commitHash) {
      return { ok: false, error: '未找到指定检查点。' };
    }

    const [diffRes, numstatRes, untrackedRes] = await Promise.all([
      execGit(shadowGitArgs(gitDir, normRoot, ['diff', '--name-status', cp.commitHash])),
      execGit(shadowGitArgs(gitDir, normRoot, ['diff', '--numstat', cp.commitHash])),
      execGit(shadowGitArgs(gitDir, normRoot, ['ls-files', '--others', '--exclude-standard'])),
    ]);

    const numstatByFile = new Map();
    if (numstatRes.ok) {
      for (const line of numstatRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split('\t');
        if (parts.length < 3) continue;
        const file = parts[parts.length - 1];
        const isBinary = parts[0] === '-' || parts[1] === '-';
        numstatByFile.set(file, {
          additions: isBinary ? null : (Number.parseInt(parts[0], 10) || 0),
          deletions: isBinary ? null : (Number.parseInt(parts[1], 10) || 0),
          binary: isBinary,
        });
      }
    }

    const modified = [];
    const added = [];
    const deleted = [];
    const fileDetails = [];
    let totalAdditions = 0;
    let totalDeletions = 0;

    if (diffRes.ok) {
      for (const line of diffRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split('\t');
        const status = (parts[0] || '').trim();
        const file = parts[parts.length - 1];
        if (!file) continue;
        let code = 'M';
        if (status.startsWith('D')) {
          deleted.push(file);
          code = 'D';
        } else if (status.startsWith('A')) {
          added.push(file);
          code = 'A';
        } else {
          modified.push(file);
          code = 'M';
        }
        const stat = numstatByFile.get(file);
        const additions = stat ? stat.additions : null;
        const deletions = stat ? stat.deletions : null;
        if (typeof additions === 'number') totalAdditions += additions;
        if (typeof deletions === 'number') totalDeletions += deletions;
        fileDetails.push({
          path: file,
          status: code,
          additions,
          deletions,
          binary: Boolean(stat?.binary),
        });
      }
    }

    if (untrackedRes.ok) {
      const seen = new Set([...added, ...modified]);
      for (const file of untrackedRes.stdout.split(/\r?\n/).filter(Boolean)) {
        if (seen.has(file)) continue;
        added.push(file);
        const info = countFileLinesSafe(path.resolve(normRoot, file));
        const additions = info && !info.binary ? info.lines : null;
        if (typeof additions === 'number') totalAdditions += additions;
        fileDetails.push({
          path: file,
          status: 'A',
          additions,
          deletions: 0,
          binary: Boolean(info?.binary),
        });
      }
    }

    return {
      ok: true,
      checkpoint: cp,
      modified,
      added,
      deleted,
      fileDetails,
      totalAdditions,
      totalDeletions,
      totalChanged: modified.length + added.length + deleted.length,
    };
  });
}

async function deleteCheckpoint({ workspaceRoot, checkpointId, userDataDir } = {}) {
  const normRoot = normalizeWorkspaceRoot(workspaceRoot);
  if (!normRoot) {
    return { ok: false, error: '无效的工作目录。' };
  }
  if (!CHECKPOINT_ID_RE.test(String(checkpointId || ''))) {
    return { ok: false, error: '无效的检查点 ID。' };
  }

  return withWorkspaceLock(workspaceHash(normRoot), async () => {
    const { gitDir, manifestPath } = getShadowPaths(normRoot, userDataDir);
    clearStaleShadowLocks(gitDir);
    const manifest = readManifest(manifestPath);
    const before = manifest.checkpoints.length;
    const target = manifest.checkpoints.find((c) => c.id === checkpointId);
    if (!target) {
      return { ok: false, error: '未找到指定备份记录。' };
    }
    manifest.checkpoints = manifest.checkpoints.filter((c) => c.id !== checkpointId);
    writeManifest(manifestPath, manifest, gitDir);

    if (typeof broadcastHook === 'function') {
      try { broadcastHook({ sessionId: target.sessionId || '', workspaceRoot: normRoot, deletedId: checkpointId }); } catch {}
    }

    return {
      ok: true,
      deletedId: checkpointId,
      removedCount: before - manifest.checkpoints.length,
      remaining: manifest.checkpoints.length,
    };
  });
}

async function clearCheckpoints({
  sessionId = '',
  workspaceRoot,
  keepManual = true,
  keepLatest = 0,
  userDataDir,
} = {}) {
  const normRoot = normalizeWorkspaceRoot(workspaceRoot);
  if (!normRoot) {
    return { ok: false, error: '无效的工作目录。' };
  }

  return withWorkspaceLock(workspaceHash(normRoot), async () => {
    const { gitDir, manifestPath } = getShadowPaths(normRoot, userDataDir);
    clearStaleShadowLocks(gitDir);
    const manifest = readManifest(manifestPath);
    const all = Array.isArray(manifest.checkpoints) ? manifest.checkpoints : [];
    const sid = String(sessionId || '');
    const keepN = Number.isFinite(keepLatest) && keepLatest > 0 ? Math.floor(keepLatest) : 0;

    // Identify removable entries within scope (chronological order -> newest at end).
    const removableIndexes = [];
    for (let i = 0; i < all.length; i += 1) {
      const cp = all[i];
      if (!cp) continue;
      if (sid && cp.sessionId && cp.sessionId !== sid) continue;
      const kind = inferCheckpointKind(cp);
      if (keepManual !== false && kind === 'manual') continue;
      removableIndexes.push(i);
    }

    const toDropCount = Math.max(0, removableIndexes.length - keepN);
    const dropSet = new Set(removableIndexes.slice(0, toDropCount));
    if (dropSet.size === 0) {
      return { ok: true, removedCount: 0, remaining: all.length };
    }

    manifest.checkpoints = all.filter((_, idx) => !dropSet.has(idx));
    writeManifest(manifestPath, manifest, gitDir);

    if (typeof broadcastHook === 'function') {
      try { broadcastHook({ sessionId: sid, workspaceRoot: normRoot, cleared: dropSet.size }); } catch {}
    }

    return {
      ok: true,
      removedCount: dropSet.size,
      remaining: manifest.checkpoints.length,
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

  return withWorkspaceLock(workspaceHash(normRoot), async () => {
    const { gitDir, manifestPath } = getShadowPaths(normRoot, userDataDir);
    clearStaleShadowLocks(gitDir);
    const manifest = readManifest(manifestPath);
    // Resolve target checkpoint BEFORE taking safety backup so manifest trimming
    // at MAX_CHECKPOINTS_PER_WORKSPACE can never evict the target being restored.
    const cp = (manifest.checkpoints || []).find((c) => c.id === checkpointId);
    if (!cp || !cp.commitHash) {
      return { ok: false, error: '未找到指定检查点。' };
    }

    let safetyCheckpointId = null;
    if (createSafetyBackup) {
      const backup = await createCheckpointUnlocked({
        sessionId,
        normRoot,
        label: '还原前自动安全备份',
        isSafetyBackup: true,
        silent: true,
        userDataDir,
      });
      if (backup.ok && backup.checkpoint) {
        safetyCheckpointId = backup.checkpoint.id;
      }
    }

    // Collect target tree files + current workspace files in parallel to minimize git spawn latency.
    const [targetTreeRes, currentTrackedRes, currentUntrackedRes] = await Promise.all([
      execGit(['--git-dir', gitDir, 'ls-tree', '-r', '--name-only', '-z', cp.commitHash]),
      execGit(shadowGitArgs(gitDir, normRoot, ['ls-files', '-z'])),
      execGit(shadowGitArgs(gitDir, normRoot, ['ls-files', '--others', '--exclude-standard', '-z'])),
    ]);
    if (!targetTreeRes.ok) {
      return { ok: false, error: `无法读取检查点快照树: ${targetTreeRes.error}` };
    }
    const targetFiles = new Set(targetTreeRes.stdout.split('\0').filter(Boolean));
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
 * Captures at most ONE checkpoint per genuine user turn (or once every 5 minutes during a long
 * autonomous turn), skips unchanged no-op commits, and generates a clear file-aware Chinese label.
 */
async function captureBeforeMutation({
  sessionId,
  workspaceRoot,
  turnKey,
  toolNames = [],
  toolCalls = [],
  userDataDir,
  budgetMs = AUTO_CAPTURE_BUDGET_MS,
} = {}) {
  if (!workspaceRoot) return null;
  const effectiveNames = Array.isArray(toolNames) && toolNames.length > 0
    ? toolNames
    : (Array.isArray(toolCalls) ? toolCalls.map((tc) => tc?.name || tc?.function?.name || '') : []);
  const mutating = effectiveNames.filter(isMutatingToolName);
  if (mutating.length === 0) return null;

  const normRoot = normalizeWorkspaceRoot(workspaceRoot);
  if (!normRoot) return null;
  const wsKey = workspaceHash(normRoot);
  const now = Date.now();
  const slowUntil = slowWorkspaceCooldown.get(wsKey);
  if (slowUntil && now < slowUntil) {
    return { ok: false, skippedSlowWorkspace: true };
  }

  const sid = String(sessionId || 'anon');
  const normTurnKey = String(turnKey || '0');
  const dedupeKey = `${sid}::${normTurnKey}`;

  const lastForTurn = capturedTurnKeys.get(dedupeKey);
  if (lastForTurn && (now - lastForTurn) < AUTO_SAME_TURN_COOLDOWN_MS) {
    return null;
  }
  const lastForSession = lastAutoCaptureBySession.get(sid);
  if (lastForSession && lastForSession.turnKey === normTurnKey && (now - lastForSession.ts) < AUTO_SAME_TURN_COOLDOWN_MS) {
    return null;
  }
  if (lastForSession && (now - lastForSession.ts) < AUTO_MIN_INTERVAL_MS && lastForSession.turnKey !== normTurnKey) {
    // Allow immediate capture on a genuine new user turn, only guard sub-second bursts when turnKey looks numeric/synthetic.
    if (/^\d+$/.test(normTurnKey) && /^\d+$/.test(lastForSession.turnKey)) {
      return null;
    }
  }

  capturedTurnKeys.set(dedupeKey, now);
  lastAutoCaptureBySession.set(sid, { ts: now, turnKey: normTurnKey });
  if (capturedTurnKeys.size > 512) {
    const first = capturedTurnKeys.keys().next().value;
    if (first !== undefined) capturedTurnKeys.delete(first);
  }
  if (lastAutoCaptureBySession.size > 256) {
    const first = lastAutoCaptureBySession.keys().next().value;
    if (first !== undefined) lastAutoCaptureBySession.delete(first);
  }

  const targetFiles = extractTargetFilesFromToolCalls(toolCalls, normRoot);
  const commandPreview = extractCommandPreviewFromToolCalls(toolCalls);
  const label = buildAutoCheckpointLabel({ toolNames: mutating, targetFiles, commandPreview });

  const effectiveBudget = Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : AUTO_CAPTURE_BUDGET_MS;
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  try {
    let timer;
    const result = await Promise.race([
      createCheckpoint({
        sessionId,
        workspaceRoot: normRoot,
        toolName: mutating[0],
        kind: 'auto',
        label,
        targetFiles,
        skipIfUnchanged: true,
        userDataDir,
        signal: ac?.signal,
        gitTimeoutMs: AUTO_CAPTURE_GIT_TIMEOUT_MS,
      }),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          // Kill the in-flight git.exe subprocess immediately on timeout so it never keeps
          // churning disk/CPU/Windows Defender in the background after PreToolUse moves on.
          try { ac?.abort(); } catch {}
          slowWorkspaceCooldown.set(wsKey, Date.now() + SLOW_WORKSPACE_COOLDOWN_MS);
          resolve({ ok: false, timedOut: true });
        }, effectiveBudget);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
    clearTimeout(timer);
    if (oversizedScanCache.get(wsKey)?.large) {
      slowWorkspaceCooldown.set(wsKey, Date.now() + SLOW_WORKSPACE_COOLDOWN_MS);
    }
    return result;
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
      includeFileDetails: params?.includeFileDetails !== false,
      userDataDir: configuredUserDataDir,
    });
  });

  ipcMain.handle('dev:checkpoint:create', async (event, params = {}) => {
    guard(event);
    return createCheckpoint({
      sessionId: params?.sessionId,
      workspaceRoot: params?.workspaceRoot,
      label: String(params?.label || '').trim() || '手动备份',
      kind: 'manual',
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

  ipcMain.handle('dev:checkpoint:delete', async (event, params = {}) => {
    guard(event);
    return deleteCheckpoint({
      workspaceRoot: params?.workspaceRoot,
      checkpointId: params?.checkpointId,
      userDataDir: configuredUserDataDir,
    });
  });

  ipcMain.handle('dev:checkpoint:clear', async (event, params = {}) => {
    guard(event);
    return clearCheckpoints({
      sessionId: params?.sessionId,
      workspaceRoot: params?.workspaceRoot,
      keepManual: params?.keepManual !== false,
      keepLatest: params?.keepLatest,
      userDataDir: configuredUserDataDir,
    });
  });
}

module.exports = {
  MUTATING_TOOLS,
  getCheckpointsRoot,
  normalizeWorkspaceRoot,
  isMutatingToolName,
  extractTargetFilesFromToolCalls,
  buildAutoCheckpointLabel,
  createCheckpoint,
  listCheckpoints,
  diffCheckpoint,
  restoreCheckpoint,
  deleteCheckpoint,
  clearCheckpoints,
  captureBeforeMutation,
  registerShadowCheckpoints,
};
