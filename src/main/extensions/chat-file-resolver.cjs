'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveMoved } = require('./moved-path.cjs');

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '.shineai-worktrees']);
const DEFERRED_DIRS = new Set(['out', 'dist', 'build', '.next', '.nuxt', '.turbo', '.cache', '__pycache__', '.venv', 'venv', 'target', 'coverage', 'tmp', 'temp', 'logs']);
const MAX_SCAN_FILES = 20000;
const MAX_SCAN_DEPTH = 10;
const SCAN_TTL_MS = 20000;
const scanCache = new Map();

function normKey(value) {
  return String(value || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function cleanRawInput(raw) {
  let s = String(raw || '').trim();
  if (!s || s.includes('\0')) return '';
  s = s.replace(/&#92;/g, '\\').replace(/&amp;/g, '&');
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) || (s.startsWith('<') && s.endsWith('>'))) {
    s = s.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      let p = decodeURIComponent(u.pathname || '');
      if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
      s = u.hostname && u.hostname !== 'localhost' && !/^[A-Za-z]$/.test(u.hostname) ? `//${u.hostname}${p}` : p;
    } catch {}
  } else {
    try {
      if (/%[0-9A-Fa-f]{2}/.test(s)) s = decodeURIComponent(s);
    } catch {}
  }
  s = s.split(/[?#]/, 1)[0];
  const loc = /^(.*?):(\d+)(?::(\d+))?$/.exec(s);
  if (loc && loc[1] && !/^[A-Za-z]$/.test(loc[1])) s = loc[1];
  return s.trim();
}

function expandPlatformSpecialPath(raw, platform = process.platform, homedir = os.homedir()) {
  const s = cleanRawInput(raw);
  if (!s) return '';
  if (s === '~') return homedir;
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    return path.join(homedir, s.slice(2));
  }
  if (platform === 'win32') {
    if (/^\/[A-Za-z]:[\\/]/.test(s)) return path.normalize(s.slice(1));
    const msys = /^\/([A-Za-z])\/(.+)$/.exec(s);
    if (msys) {
      const candidate = `${msys[1].toUpperCase()}:\\${msys[2].replace(/\//g, '\\')}`;
      if (fs.existsSync(`${msys[1].toUpperCase()}:\\`)) return path.normalize(candidate);
    }
  }
  return s;
}

function isExplicitAbsoluteRaw(raw, platform = process.platform) {
  const s = cleanRawInput(raw);
  if (!s) return false;
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) return true;
  if (platform === 'win32') {
    if (/^\/?[A-Za-z]:[\\/]/.test(s) || s.startsWith('\\\\')) return true;
    const msys = /^\/([A-Za-z])\/.+$/.exec(s);
    if (msys && fs.existsSync(`${msys[1].toUpperCase()}:\\`)) return true;
    return false;
  }
  return s.startsWith('/');
}

function existsSafe(targetPath) {
  try {
    return Boolean(targetPath && fs.existsSync(targetPath));
  } catch {
    return false;
  }
}

function kindOfPath(targetPath) {
  try {
    return fs.statSync(targetPath).isDirectory() ? 'directory' : 'file';
  } catch {
    return 'file';
  }
}

function collectSessionRoots(guard, context) {
  const roots = [];
  const seen = new Set();
  const add = (dir) => {
    if (typeof dir !== 'string' || !dir.trim()) return;
    const abs = expandPlatformSpecialPath(dir);
    if (!path.isAbsolute(abs)) return;
    const normalized = path.normalize(abs);
    const k = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(k)) return;
    seen.add(k);
    roots.push(normalized);
  };

  let session = null;
  if (context?.sessionId && typeof guard?.readSession === 'function') {
    session = guard.readSession(context.sessionId);
  }
  const cfg = session?.config || {};
  add(cfg.worktreePath);
  add(session?.worktreePath);
  add(cfg.workingDirectory);
  add(session?.workingDirectory);
  add(context?.workingDirectory);
  add(cfg.worktreeSourceRepo);

  const wsId = cfg.workspaceId || context?.workspaceId;
  if (wsId && typeof guard?.readWorkspaceRoots === 'function') {
    for (const r of guard.readWorkspaceRoots(wsId) || []) add(r);
  }
  for (const extra of cfg.additionalDirectories || []) add(extra);
  for (const extra of context?.additionalDirectories || []) add(extra);

  return roots;
}

function extractPathsFromText(text, sink) {
  if (typeof text !== 'string' || !text) return;
  const winRe = /[A-Za-z]:[\\/][^\s"'`<>|?*#，。；：！？、）】》』」\r\n]+/g;
  let m;
  while ((m = winRe.exec(text)) !== null) {
    const cleaned = cleanRawInput(m[0].replace(/[.,;:!?)}\]]+$/, ''));
    if (cleaned && path.isAbsolute(cleaned)) sink(path.normalize(cleaned));
  }
  if (process.platform !== 'win32') {
    const posixRe = /(?:^|[\s"'`(])(\/(?:Users|home|tmp|var|opt|private|mnt|Volumes|workspaces?)[^\s"'`<>|?*#\r\n]+)/g;
    while ((m = posixRe.exec(text)) !== null) {
      const cleaned = cleanRawInput(m[1].replace(/[.,;:!?)}\]]+$/, ''));
      if (cleaned && path.isAbsolute(cleaned)) sink(path.normalize(cleaned));
    }
  }
}

function collectSessionRecordedPaths(guard, context, roots) {
  const ordered = [];
  const seen = new Set();
  const pushCandidate = (rawPath) => {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return;
    const expanded = expandPlatformSpecialPath(rawPath);
    const candidates = path.isAbsolute(expanded)
      ? [path.normalize(expanded)]
      : roots.map((root) => path.resolve(root, expanded));
    for (const c of candidates) {
      const moved = resolveMoved(c);
      const finalPath = existsSafe(moved) ? moved : (existsSafe(c) ? c : null);
      if (!finalPath) continue;
      if (guard?.checkBlacklist?.(finalPath)) continue;
      const k = normKey(finalPath);
      if (seen.has(k)) continue;
      seen.add(k);
      ordered.push(finalPath);
    }
  };

  if (Array.isArray(context?.sessionHints)) {
    for (const h of context.sessionHints) pushCandidate(h);
  }

  const sessionId = context?.sessionId;
  const db = guard?.deps?.database?.getDb?.();
  if (sessionId && db?.prepare) {
    try {
      const rows = db.prepare(
        'SELECT file_change, tool_input, content FROM conversation_messages WHERE session_id = ? ORDER BY rowid DESC LIMIT 240'
      ).all(sessionId);
      for (const row of rows) {
        if (row.file_change) {
          try {
            const fc = JSON.parse(row.file_change);
            if (fc?.filePath) pushCandidate(fc.filePath);
            if (fc?.path) pushCandidate(fc.path);
          } catch {}
        }
        if (row.tool_input) {
          try {
            const ti = JSON.parse(row.tool_input);
            for (const field of ['file_path', 'path', 'target_file', 'filePath', 'notebook_path', 'cwd', 'directory']) {
              if (typeof ti?.[field] === 'string') pushCandidate(ti[field]);
            }
            if (typeof ti?.command === 'string') extractPathsFromText(ti.command, pushCandidate);
          } catch {}
        }
        if (row.content) extractPathsFromText(row.content, pushCandidate);
      }
    } catch {}
  }

  return ordered;
}

function scanRootIndex(rootDir) {
  const cacheKey = normKey(rootDir);
  const now = Date.now();
  const hit = scanCache.get(cacheKey);
  if (hit && now - hit.at < SCAN_TTL_MS) return hit.data;

  const files = [];
  const dirs = [];
  const deferredQueue = [];
  let visited = 0;

  const walk = (dir, depth, allowDeferred) => {
    if (depth > MAX_SCAN_DEPTH || visited >= MAX_SCAN_FILES) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (visited >= MAX_SCAN_FILES) return;
      const name = entry.name;
      if (SKIP_DIRS.has(name)) continue;
      const full = path.join(dir, name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (!allowDeferred && DEFERRED_DIRS.has(name)) {
          deferredQueue.push({ full, depth: depth + 1, rel });
          continue;
        }
        dirs.push({ path: full, rel, key: rel.toLowerCase(), nameLower: name.toLowerCase() });
        walk(full, depth + 1, allowDeferred);
      } else if (entry.isFile()) {
        visited += 1;
        files.push({ path: full, rel, key: rel.toLowerCase(), nameLower: name.toLowerCase() });
      }
    }
  };

  walk(rootDir, 0, false);
  for (const item of deferredQueue) {
    if (visited >= MAX_SCAN_FILES) break;
    dirs.push({ path: item.full, rel: item.rel, key: item.rel.toLowerCase(), nameLower: path.basename(item.full).toLowerCase() });
    walk(item.full, item.depth, true);
  }

  const data = { files, dirs };
  scanCache.set(cacheKey, { at: now, data });
  if (scanCache.size > 24) {
    const oldest = scanCache.keys().next().value;
    if (oldest) scanCache.delete(oldest);
  }
  return data;
}

function normalizeRelativeSpec(rawSpec, roots) {
  let s = cleanRawInput(rawSpec).replace(/\\/g, '/');
  if (!s) return { rel: '', hadEllipsis: false, trailingSlash: false };
  const trailingSlash = /\/$/.test(s) && s.length > 1;
  s = s.replace(/\/+/g, '/').replace(/\/+$/, '');

  let hadEllipsis = false;
  while (/^(?:\.\.\.|…)\//.test(s)) {
    hadEllipsis = true;
    s = s.replace(/^(?:\.\.\.|…)\/+/, '');
  }
  while (s.startsWith('./')) s = s.slice(2);

  for (const root of roots) {
    const rk = normKey(root);
    const sk = s.toLowerCase();
    if (rk && sk === rk) return { rel: '', hadEllipsis, trailingSlash: true, matchedRoot: root };
    if (rk && sk.startsWith(rk + '/')) {
      s = s.slice(rk.length + 1);
      break;
    }
  }
  if (process.platform === 'win32' && s.startsWith('/')) {
    s = s.replace(/^\/+/, '');
  }
  return { rel: s, hadEllipsis, trailingSlash };
}

function withinRoot(rootDir, candidatePath) {
  const rel = path.relative(rootDir, candidatePath);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

function matchRecordedPath(recordedPaths, relLower, isBareName) {
  for (const candidate of recordedPaths) {
    const ck = normKey(candidate);
    if (isBareName) {
      const base = ck.split('/').pop();
      if (base === relLower) return candidate;
    } else if (ck === relLower || ck.endsWith('/' + relLower)) {
      return candidate;
    }
  }
  return null;
}

function collectMatchesInRootTree(rootDir, relLower, isBareName, preferDir, guard) {
  const { files, dirs } = scanRootIndex(rootDir);
  const sortEntries = (list) =>
    list.sort((a, b) => a.key.length - b.key.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  const matchedDirs = [];
  for (const d of dirs) {
    const matched = isBareName ? d.nameLower === relLower : (d.key === relLower || d.key.endsWith('/' + relLower));
    if (matched && !guard?.checkBlacklist?.(d.path)) {
      matchedDirs.push({ path: d.path, rel: d.rel, key: d.key, kind: 'directory' });
    }
  }
  sortEntries(matchedDirs);

  if (preferDir && matchedDirs.length > 0) return matchedDirs;

  const matchedFiles = [];
  for (const f of files) {
    const matched = isBareName ? f.nameLower === relLower : (f.key === relLower || f.key.endsWith('/' + relLower));
    if (matched && !guard?.checkBlacklist?.(f.path)) {
      matchedFiles.push({ path: f.path, rel: f.rel, key: f.key, kind: 'file' });
    }
  }
  sortEntries(matchedFiles);
  if (matchedFiles.length > 0) return matchedFiles;
  return matchedDirs;
}

function resolveChatTarget({ input, rawPath, context, guard } = {}) {
  const primaryRaw = typeof rawPath === 'string' && rawPath.trim() ? rawPath : input;
  const expandedInput = expandPlatformSpecialPath(input);
  const expandedRaw = expandPlatformSpecialPath(primaryRaw);
  const roots = collectSessionRoots(guard, context);

  // 1. Explicit absolute paths stay exact (plus worktree moved-path recovery and Windows root-slash repo paths).
  const explicitAbs = isExplicitAbsoluteRaw(primaryRaw);
  if (explicitAbs) {
    const baseCandidate = path.isAbsolute(expandedRaw) ? path.normalize(expandedRaw) : path.normalize(expandedInput);
    const moved = resolveMoved(baseCandidate);
    if (existsSafe(moved)) return { path: moved, kind: kindOfPath(moved), mapped: moved !== input };
    return { path: baseCandidate, kind: 'file', mapped: baseCandidate !== input };
  }

  // If the caller only passed an already-joined absolute input without a relative rawPath, check direct existence first.
  const hasRelativeRaw = typeof rawPath === 'string' && Boolean(rawPath.trim()) && !isExplicitAbsoluteRaw(rawPath);
  if (!hasRelativeRaw && path.isAbsolute(expandedInput)) {
    const moved = resolveMoved(path.normalize(expandedInput));
    if (existsSafe(moved)) return { path: moved, kind: kindOfPath(moved), mapped: moved !== input };
  }

  // 2. Relative path, bare filename, leading-slash project path ("/src/..."), or ellipsis path (".../foo/bar.ts").
  const spec = normalizeRelativeSpec(primaryRaw, roots);
  if (spec.matchedRoot && existsSafe(spec.matchedRoot)) {
    return { path: spec.matchedRoot, kind: 'directory', mapped: true };
  }
  const rel = spec.rel;
  if (!rel) {
    const fallback = path.isAbsolute(expandedInput) ? path.normalize(expandedInput) : expandedInput;
    return { path: fallback, kind: 'file', mapped: false };
  }

  // 2a. Direct join against session roots (handles newly created files, >4000-file repos, .github/out/dist, and "../").
  if (!spec.hadEllipsis) {
    for (const root of roots) {
      const joined = path.resolve(root, rel);
      const moved = resolveMoved(joined);
      if (existsSafe(moved) && !guard?.checkBlacklist?.(moved)) {
        return { path: moved, kind: kindOfPath(moved), mapped: true };
      }
    }

    // 2b. Strip leading workspace folder name ("ShineAI/src/..." inside D:\AI\ShineAI) or git-diff prefix ("a/...", "b/...").
    const slashIdx = rel.indexOf('/');
    if (slashIdx > 0) {
      const head = rel.slice(0, slashIdx).toLowerCase();
      const tail = rel.slice(slashIdx + 1);
      if (tail) {
        for (const root of roots) {
          const rootName = path.basename(root).toLowerCase();
          if (head === rootName || head === 'a' || head === 'b') {
            const stripped = path.resolve(root, tail);
            const moved = resolveMoved(stripped);
            if (existsSafe(moved) && withinRoot(root, moved) && !guard?.checkBlacklist?.(moved)) {
              return { path: moved, kind: kindOfPath(moved), mapped: true };
            }
          }
        }
      }
    }
  }

  const cleanRel = rel.replace(/^\.\//, '');
  const relLower = cleanRel.toLowerCase();
  const isBareName = !cleanRel.includes('/') && !cleanRel.startsWith('..');

  // Cannot safely fuzzy-search parent traversal paths that did not exist at their exact relative target.
  if (cleanRel.startsWith('../') || cleanRel === '..' || cleanRel.includes('/../')) {
    const fallback = roots[0] ? path.resolve(roots[0], cleanRel) : (path.isAbsolute(expandedInput) ? path.normalize(expandedInput) : cleanRel);
    return { path: fallback, kind: spec.trailingSlash ? 'directory' : 'file', mapped: false };
  }

  // 2c. Match against files actually touched/referenced in this session's tool calls & file changes.
  const recorded = collectSessionRecordedPaths(guard, context, roots);
  const fromSession = matchRecordedPath(recorded, relLower, isBareName);
  if (fromSession && existsSafe(fromSession)) {
    return { path: fromSession, kind: kindOfPath(fromSession), mapped: true };
  }

  // 2d. Controlled scan across session roots (bare name -> shortest path; subpath -> exact "/<rel>" suffix only).
  //     When multiple distinct files match without session history disambiguation, expose `ambiguous` + `candidates`
  //     so the UI can let the user pick instead of silently opening the wrong duplicate.
  const allMatches = [];
  const seenMatchKeys = new Set();
  for (const root of roots) {
    const hits = collectMatchesInRootTree(root, relLower, isBareName, spec.trailingSlash, guard);
    for (const h of hits) {
      const mk = normKey(h.path);
      if (seenMatchKeys.has(mk)) continue;
      seenMatchKeys.add(mk);
      allMatches.push({
        path: h.path,
        rel: roots.length > 1 ? `${path.basename(root)}/${h.rel}` : h.rel,
        kind: h.kind,
      });
    }
  }
  if (allMatches.length > 0) {
    const best = allMatches[0];
    if (allMatches.length > 1) {
      return {
        path: best.path,
        kind: best.kind,
        mapped: true,
        ambiguous: true,
        candidates: allMatches.slice(0, 12),
      };
    }
    return { path: best.path, kind: best.kind, mapped: true };
  }

  // 3. Unresolved: preserve deterministic joined path under primary session root so the file tab reports a clear error.
  const fallback = path.isAbsolute(expandedInput)
    ? path.normalize(expandedInput)
    : (roots[0] ? path.resolve(roots[0], cleanRel) : expandedInput);
  return { path: fallback, kind: spec.trailingSlash ? 'directory' : 'file', mapped: false };
}

function resolveReadInputPath(rawInput, context, guard) {
  if (typeof rawInput !== 'string' || !rawInput.trim()) return rawInput;
  const expanded = expandPlatformSpecialPath(rawInput);
  if (path.isAbsolute(expanded) && existsSafe(expanded)) return path.normalize(expanded);
  if (isExplicitAbsoluteRaw(rawInput)) {
    const moved = resolveMoved(path.normalize(expanded));
    return existsSafe(moved) ? moved : path.normalize(expanded);
  }
  const resolved = resolveChatTarget({ input: expanded, rawPath: rawInput, context, guard });
  return resolved?.path || rawInput;
}

function clearResolverCache() {
  scanCache.clear();
}

module.exports = {
  cleanRawInput,
  expandPlatformSpecialPath,
  isExplicitAbsoluteRaw,
  collectSessionRoots,
  resolveChatTarget,
  resolveReadInputPath,
  clearResolverCache,
};
