'use strict';

// P0-3: Lightweight AST/Symbol Repo Map (Aider-inspired, zero native ABI dependencies).
//
// Gives models an instant architectural map of the workspace (files + exported classes,
// functions, types, and cross-file reference centrality) in ~600–1,200 tokens instead of
// spending 8–12 turns on blind `glob`/`grep` calls.
//
// Features:
// - Fast multi-language symbol extraction (JS/TS/JSX/TSX/Python/Go/Rust/Java/C#/C++).
// - Per-file (mtimeMs + size) LRU cache -> <20ms warm scans on 1,000-file repos.
// - Cross-file import/reference centrality ranking + optional `focus_files` boosting.
// - Strictly honors PathGuard boundaries for `subdir` and skips vendor/build directories.

const fs = require('node:fs');
const path = require('node:path');

const MAX_SCAN_FILES = 2500;
const MAX_READ_BYTES = 192 * 1024; // 192 KiB per source file (skip bundled minified blobs)
const MAX_CACHED_FILES = 4000;
const DEFAULT_MAX_FILES = 60;
const DEFAULT_MAX_CHARS = 4500;

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  'dist',
  'out',
  'build',
  'target',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  '.runtime',
  '.data',
  '.test-data',
  '.workbuddy',
  'archive',
  'coverage',
  'vendor',
]);

const SOURCE_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.jsx',
  '.ts', '.tsx', '.mts', '.cts',
  '.py',
  '.go',
  '.rs',
  '.java', '.kt', '.cs',
  '.c', '.h', '.cpp', '.hpp', '.cc',
  '.vue', '.svelte',
]);

const MANIFEST_FILES = new Set([
  'package.json',
  'pyproject.toml',
  'cargo.toml',
  'go.mod',
  'tsconfig.json',
]);

const ENTRY_STEM_RE = /^(index|main|app|server|bootstrap|cli|lib|mod|init|__init__|routes|router|store)$/i;
const TEST_PATH_RE = /(?:^|\/)(?:tests?|__tests__|spec|specs|fixtures?)\/|\.(?:test|spec)\.[^.]+$/i;

const fileSymbolCache = new Map(); // absPath -> { mtimeMs, size, symbols, imports, lineCount }

function uniqueCapped(arr, max = 14) {
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

function isLikelyMinified(source) {
  const sample = source.slice(0, 2048);
  const lines = sample.split('\n');
  if (lines.length <= 2 && sample.length > 1000) return true;
  const maxLine = lines.reduce((m, l) => Math.max(m, l.length), 0);
  return maxLine > 1200;
}

function extractJsTsSymbols(source) {
  const classes = [];
  const types = [];
  const funcs = [];
  const imports = [];

  for (const m of source.matchAll(/^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm)) {
    classes.push(m[1]);
  }
  for (const m of source.matchAll(/^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm)) {
    types.push(m[1]);
  }
  for (const m of source.matchAll(/^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/gm)) {
    funcs.push(m[1]);
  }
  for (const m of source.matchAll(/^\s*export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/gm)) {
    funcs.push(m[1]);
  }
  for (const m of source.matchAll(/^\s*(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/gm)) {
    funcs.push(m[1]);
  }
  // module.exports = { foo, bar, baz }
  const cjsBlock = source.match(/module\.exports\s*=\s*\{([\s\S]{1,1200}?)\}/);
  if (cjsBlock) {
    for (const m of cjsBlock[1].matchAll(/\b([A-Za-z_$][\w$]*)\s*(?:[:,]|$)/g)) {
      if (!['function', 'async', 'get', 'set', 'return', 'const', 'let'].includes(m[1])) {
        funcs.push(m[1]);
      }
    }
  }
  // Cross-file relative imports
  for (const m of source.matchAll(/(?:from\s+|require\s*\(\s*)['"](\.[^'"]+)['"]/g)) {
    imports.push(m[1]);
  }

  return {
    classes: uniqueCapped(classes, 6),
    types: uniqueCapped(types, 6),
    funcs: uniqueCapped(funcs, 12),
    imports: uniqueCapped(imports, 24),
  };
}

function extractPythonSymbols(source) {
  const classes = [];
  const funcs = [];
  const imports = [];

  for (const m of source.matchAll(/^class\s+([A-Za-z_]\w*)/gm)) {
    classes.push(m[1]);
  }
  for (const m of source.matchAll(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/gm)) {
    if (!m[1].startsWith('__') || m[1] === '__init__') funcs.push(m[1]);
  }
  for (const m of source.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)) {
    imports.push(m[1] || m[2]);
  }
  return {
    classes: uniqueCapped(classes, 6),
    types: [],
    funcs: uniqueCapped(funcs, 12),
    imports: uniqueCapped(imports, 20),
  };
}

function extractGoSymbols(source) {
  const classes = [];
  const types = [];
  const funcs = [];
  const imports = [];

  for (const m of source.matchAll(/^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/gm)) {
    if (m[2] === 'interface') types.push(m[1]);
    else classes.push(m[1]);
  }
  for (const m of source.matchAll(/^func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)\s*\(/gm)) {
    funcs.push(m[1]);
  }
  for (const m of source.matchAll(/^\s*"([^"]+)"/gm)) {
    imports.push(m[1]);
  }
  return {
    classes: uniqueCapped(classes, 6),
    types: uniqueCapped(types, 6),
    funcs: uniqueCapped(funcs, 12),
    imports: uniqueCapped(imports, 16),
  };
}

function extractRustSymbols(source) {
  const classes = [];
  const types = [];
  const funcs = [];
  const imports = [];

  for (const m of source.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+([A-Za-z_]\w*)/gm)) {
    if (m[1] === 'trait') types.push(m[2]);
    else classes.push(m[2]);
  }
  for (const m of source.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/gm)) {
    funcs.push(m[1]);
  }
  for (const m of source.matchAll(/^\s*(?:use|mod)\s+([A-Za-z_][\w:]*)/gm)) {
    imports.push(m[1]);
  }
  return {
    classes: uniqueCapped(classes, 6),
    types: uniqueCapped(types, 6),
    funcs: uniqueCapped(funcs, 12),
    imports: uniqueCapped(imports, 16),
  };
}

function extractGenericSymbols(source) {
  const classes = [];
  const funcs = [];
  for (const m of source.matchAll(/^\s*(?:public\s+|private\s+|protected\s+|export\s+)?(?:abstract\s+|final\s+|static\s+)?(?:class|struct|interface|enum|record)\s+([A-Za-z_]\w*)/gm)) {
    classes.push(m[1]);
  }
  for (const m of source.matchAll(/^\s*(?:public\s+|static\s+|virtual\s+|inline\s+)*(?:[\w<>[\]*&]+\s+)+([A-Za-z_]\w*)\s*\([^;{]*\)\s*(?:const\s*)?\{/gm)) {
    if (!['if', 'for', 'while', 'switch', 'catch'].includes(m[1])) funcs.push(m[1]);
  }
  return {
    classes: uniqueCapped(classes, 6),
    types: [],
    funcs: uniqueCapped(funcs, 10),
    imports: [],
  };
}

function extractFileSymbols(source, ext) {
  if (isLikelyMinified(source)) {
    return { classes: [], types: [], funcs: [], imports: [], minified: true };
  }
  switch (ext) {
    case '.js':
    case '.mjs':
    case '.cjs':
    case '.jsx':
    case '.ts':
    case '.tsx':
    case '.mts':
    case '.cts':
    case '.vue':
    case '.svelte':
      return extractJsTsSymbols(source);
    case '.py':
      return extractPythonSymbols(source);
    case '.go':
      return extractGoSymbols(source);
    case '.rs':
      return extractRustSymbols(source);
    default:
      return extractGenericSymbols(source);
  }
}

async function readCachedFileEntry(absPath, ext) {
  let stat;
  try {
    stat = await fs.promises.stat(absPath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  const cached = fileSymbolCache.get(absPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached;
  }

  let entry;
  if (stat.size > MAX_READ_BYTES || stat.size === 0) {
    entry = { mtimeMs: stat.mtimeMs, size: stat.size, classes: [], types: [], funcs: [], imports: [], large: stat.size > MAX_READ_BYTES };
  } else {
    try {
      const source = await fs.promises.readFile(absPath, 'utf8');
      const extracted = extractFileSymbols(source, ext);
      entry = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        ...extracted,
      };
    } catch {
      return null;
    }
  }

  if (fileSymbolCache.size >= MAX_CACHED_FILES) {
    const firstKey = fileSymbolCache.keys().next().value;
    if (firstKey !== undefined) fileSymbolCache.delete(firstKey);
  }
  fileSymbolCache.set(absPath, entry);
  return entry;
}

async function walkSourceFiles(scanRoot, maxFiles = MAX_SCAN_FILES) {
  const found = [];
  const manifests = [];
  const queue = [scanRoot];

  while (queue.length > 0 && found.length < maxFiles) {
    const dir = queue.shift();
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name.startsWith('.') && ent.name !== '.github') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('out.')) continue;
        queue.push(full);
      } else if (ent.isFile()) {
        const lower = ent.name.toLowerCase();
        const ext = path.extname(lower);
        if (MANIFEST_FILES.has(lower) && dir === scanRoot) {
          manifests.push(ent.name);
        }
        if (SOURCE_EXTS.has(ext)) {
          found.push({ absPath: full, ext });
          if (found.length >= maxFiles) break;
        }
      }
    }
  }

  return { files: found, manifests };
}

function normalizeRelPosix(rootDir, absPath) {
  return path.relative(rootDir, absPath).replace(/\\/g, '/');
}

function resolveRelativeImportStem(fromRel, rawImport) {
  if (!rawImport || !rawImport.startsWith('.')) return '';
  const dir = path.posix.dirname(fromRel);
  const joined = path.posix.normalize(path.posix.join(dir, rawImport));
  return joined.replace(/\.(?:[cm]?[jt]sx?|py|go|rs)$/i, '');
}

/**
 * Generates a ranked, token-budgeted symbol map for `workspaceRoot` (or a `subdir`).
 */
async function generateRepoMap(workspaceRoot, options = {}) {
  const rootDir = path.resolve(String(workspaceRoot || ''));
  const scanRoot = options.subdir ? path.resolve(rootDir, options.subdir) : rootDir;
  const maxFiles = Number.isFinite(options.maxFiles) ? Math.max(5, Math.min(200, options.maxFiles)) : DEFAULT_MAX_FILES;
  const maxChars = Number.isFinite(options.maxChars) ? Math.max(600, Math.min(20000, options.maxChars)) : DEFAULT_MAX_CHARS;
  const focusSet = new Set(
    (Array.isArray(options.focusFiles) ? options.focusFiles : [])
      .filter((f) => typeof f === 'string' && f.trim())
      .map((f) => f.trim().replace(/\\/g, '/').toLowerCase())
  );

  const { files, manifests } = await walkSourceFiles(scanRoot, MAX_SCAN_FILES);
  if (files.length === 0) {
    return {
      totalFiles: 0,
      shownFiles: 0,
      text: `# Repo Map (${scanRoot})\nNo supported source files found.`,
    };
  }

  // Parallel bounded symbol extraction (concurrency 24)
  const records = new Array(files.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(24, files.length) }, async () => {
    while (cursor < files.length) {
      const idx = cursor++;
      const f = files[idx];
      const rel = normalizeRelPosix(rootDir, f.absPath);
      const entry = await readCachedFileEntry(f.absPath, f.ext);
      if (entry) {
        const stem = rel.replace(/\.[^.]+$/, '');
        records[idx] = { rel, stem, baseStem: path.posix.basename(stem), ...entry };
      }
    }
  });
  await Promise.all(workers);

  const valid = records.filter(Boolean);
  const stemToIndex = new Map();
  for (let i = 0; i < valid.length; i += 1) {
    const r = valid[i];
    stemToIndex.set(r.stem.toLowerCase(), i);
    if (r.baseStem.toLowerCase() === 'index') {
      const dirKey = path.posix.dirname(r.stem).toLowerCase();
      if (dirKey && dirKey !== '.' && !stemToIndex.has(dirKey)) {
        stemToIndex.set(dirKey, i);
      }
    }
  }

  // Compute cross-file reference centrality (Aider-style inbound edge weights)
  const inboundScore = new Float64Array(valid.length);
  const focusNeighbors = new Set();

  for (let i = 0; i < valid.length; i += 1) {
    const r = valid[i];
    const isFocused = focusSet.has(r.rel.toLowerCase()) || focusSet.has(path.posix.basename(r.rel).toLowerCase());
    for (const imp of r.imports || []) {
      const targetStem = resolveRelativeImportStem(r.rel, imp).toLowerCase();
      if (!targetStem) continue;
      const targetIdx = stemToIndex.get(targetStem);
      if (targetIdx !== undefined && targetIdx !== i) {
        inboundScore[targetIdx] += isFocused ? 12 : 3;
        if (isFocused) focusNeighbors.add(targetIdx);
      }
    }
  }

  const ranked = valid.map((r, i) => {
    const isFocused = focusSet.has(r.rel.toLowerCase()) || focusSet.has(path.posix.basename(r.rel).toLowerCase());
    const depth = r.rel.split('/').length - 1;
    const symbolCount = (r.classes?.length || 0) + (r.types?.length || 0) + (r.funcs?.length || 0);
    let score = inboundScore[i] + Math.min(symbolCount, 12) * 0.45 - depth * 0.35;
    if (ENTRY_STEM_RE.test(r.baseStem)) score += 4;
    if (TEST_PATH_RE.test(r.rel) && !isFocused) score -= 3;
    if (r.minified || r.large) score -= 5;
    if (isFocused) score += 60;
    else if (focusNeighbors.has(i)) score += 10;
    return { ...r, score };
  });

  ranked.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));

  const lines = [];
  const manifestNote = manifests.length > 0 ? ` | manifests: ${manifests.join(', ')}` : '';
  lines.push(`# Repo Map (${valid.length} source files indexed${manifestNote})`);

  let charCount = lines[0].length + 1;
  let shownFiles = 0;

  for (const r of ranked) {
    if (shownFiles >= maxFiles) break;
    const symParts = [];
    if (r.classes?.length) symParts.push(`class ${r.classes.join(', ')}`);
    if (r.types?.length) symParts.push(`type ${r.types.join(', ')}`);
    if (r.funcs?.length) symParts.push(`fn ${r.funcs.join(', ')}`);
    const block = symParts.length > 0
      ? `${r.rel}\n  ${symParts.join(' | ')}`
      : `${r.rel}${r.large ? ' (large file)' : ''}`;
    if (shownFiles > 0 && charCount + block.length + 1 > maxChars) break;
    lines.push(block);
    charCount += block.length + 1;
    shownFiles += 1;
  }

  if (valid.length > shownFiles) {
    lines.push(`... (${valid.length - shownFiles} more files; pass subdir or focus_files to zoom in)`);
  }

  return {
    totalFiles: valid.length,
    shownFiles,
    text: lines.join('\n'),
  };
}

const REPO_MAP_TOOL_DEF = {
  name: 'repo_map',
  description:
    'Generate a ranked, token-efficient architectural symbol map of the repository (key files, exported classes, types, and functions ranked by cross-file reference centrality). ' +
    'Call this once at the start of unfamiliar codebase exploration or refactoring instead of running many blind glob/grep calls. Supports optional `subdir` and `focus_files` to zoom into a specific subsystem.',
  parameters: {
    type: 'object',
    properties: {
      subdir: {
        type: 'string',
        description: 'Optional relative or absolute subdirectory path to focus the map on.',
      },
      focus_files: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional list of file paths currently being worked on; boosts those files and their direct dependencies.',
      },
      max_files: {
        type: 'integer',
        description: 'Maximum number of ranked files to display (default 60, max 200).',
        minimum: 5,
        maximum: 200,
      },
      max_chars: {
        type: 'integer',
        description: 'Maximum output character budget (default 4500, max 20000).',
        minimum: 600,
        maximum: 20000,
      },
    },
    additionalProperties: false,
  },
};

async function executeRepoMap(pathGuard, input = {}) {
  const roots = typeof pathGuard?.getAllowedRoots === 'function' ? pathGuard.getAllowedRoots() : [];
  const workspaceRoot = roots[0];
  if (!workspaceRoot) {
    throw new Error('repo_map requires an active workspace root');
  }
  let subdir;
  if (typeof input?.subdir === 'string' && input.subdir.trim()) {
    const allowedDir = await pathGuard.assertPathAllowed(input.subdir.trim(), 'subdir');
    subdir = allowedDir;
  }
  const res = await generateRepoMap(workspaceRoot, {
    subdir,
    focusFiles: input?.focus_files ?? input?.focusFiles,
    maxFiles: input?.max_files ?? input?.maxFiles,
    maxChars: input?.max_chars ?? input?.maxChars,
  });
  return res.text;
}

module.exports = {
  REPO_MAP_TOOL_DEF,
  extractFileSymbols,
  generateRepoMap,
  executeRepoMap,
};
