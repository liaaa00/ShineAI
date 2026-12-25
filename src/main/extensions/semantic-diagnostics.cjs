'use strict';

// Incremental Project Semantic Diagnostics & Edited-File Accumulator.
// Inspired by:
// - charmbracelet/crush (`internal/lsp/`) & oh-my-openagent (`lsp-daemon`): catches real
//   cross-file type, import, and undefined-symbol errors beyond single-file syntax parse.
// - affaan-m/ECC (`post-edit-accumulator.js`, `post-edit-typecheck.js`, `stop-format-typecheck.js`):
//   accumulates edited files during a turn and runs bounded project verification filtered
//   STRICTLY to the files modified in this turn (zero legacy noise from untouched files).
// - Aider (`--auto-lint`): feeds actionable errors back to the model for bounded self-repair.

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { parseToolArgumentsJson } = require('./tool-json-repair.cjs');

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_ERRORS = 8;
const MAX_SUMMARY_CHARS = 1600;
const IGNORED_PATH_RE = /(?:^|[\\/])(node_modules|\.git|\.venv|venv|__pycache__|dist|out|build|target)(?:[\\/]|$)/i;

const EDIT_TOOL_NAMES = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'create_file',
  'shineai_write_file',
  'shineai_edit_file',
  'shineai_create_file',
]);

function normPathKey(filePath) {
  const resolved = path.resolve(String(filePath || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function execFileBounded(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        windowsHide: true,
        timeout: options.timeoutMs || DEFAULT_TIMEOUT_MS,
        maxBuffer: 512 * 1024,
        cwd: options.cwd,
        env: options.env || process.env,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          timedOut: Boolean(err && err.killed),
          code: err?.code ?? 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      }
    );
  });
}

function extractPathsFromPatchText(patchText, workspaceRoot = '') {
  const out = [];
  if (typeof patchText !== 'string' || !patchText) return out;
  const re = /^\*\*\*\s+(?:Update|Add)\s+File:\s*(.+)$/gm;
  let m;
  while ((m = re.exec(patchText)) !== null) {
    const raw = m[1].trim();
    if (!raw) continue;
    out.push(path.isAbsolute(raw) ? path.resolve(raw) : (workspaceRoot ? path.resolve(workspaceRoot, raw) : path.resolve(raw)));
  }
  return out;
}

class TurnEditAccumulator {
  constructor(workspaceRoot = '') {
    this.workspaceRoot = workspaceRoot ? path.resolve(workspaceRoot) : '';
    this.allEditedFiles = new Map(); // normKey -> absPath
    this.dirtyFiles = new Map();     // normKey -> absPath (since last clean check)
  }

  recordFile(filePath) {
    if (typeof filePath !== 'string' || !filePath.trim()) return;
    const abs = path.isAbsolute(filePath.trim())
      ? path.resolve(filePath.trim())
      : (this.workspaceRoot ? path.resolve(this.workspaceRoot, filePath.trim()) : path.resolve(filePath.trim()));
    if (IGNORED_PATH_RE.test(abs)) return;
    const key = normPathKey(abs);
    this.allEditedFiles.set(key, abs);
    this.dirtyFiles.set(key, abs);
  }

  observeBatch(results) {
    if (!Array.isArray(results)) return;
    for (const item of results) {
      if (!item || item.isError) continue;
      const base = String(item.toolName || '').trim().split('__').pop().toLowerCase();
      if (!EDIT_TOOL_NAMES.has(base)) continue;
      const rawArgs = item.toolCall?.function?.arguments ?? item.toolInput;
      let parsed = rawArgs;
      if (typeof rawArgs === 'string') {
        try { parsed = parseToolArgumentsJson(rawArgs); } catch { parsed = null; }
      }
      if (!parsed || typeof parsed !== 'object') continue;
      if (base === 'apply_patch') {
        const patchStr = parsed.patch ?? parsed.input ?? parsed.diff ?? '';
        for (const p of extractPathsFromPatchText(patchStr, this.workspaceRoot)) {
          this.recordFile(p);
        }
        continue;
      }
      const fp = parsed.file_path ?? parsed.filePath ?? parsed.path;
      if (typeof fp === 'string' && fp.trim()) {
        this.recordFile(fp);
      }
    }
  }

  getDirtyFiles() {
    return [...this.dirtyFiles.values()];
  }

  markCheckedClean() {
    this.dirtyFiles.clear();
  }
}

function findNearestFileUp(startDir, fileName, stopDir = '') {
  let cur = path.resolve(startDir);
  const stopKey = stopDir ? normPathKey(stopDir) : '';
  for (let depth = 0; depth < 12; depth += 1) {
    const candidate = path.join(cur, fileName);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
    if (stopKey && normPathKey(cur) === stopKey) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function resolveTscScript(tsconfigDir, workspaceRoot) {
  const candidates = [
    path.join(tsconfigDir, 'node_modules', 'typescript', 'bin', 'tsc'),
    workspaceRoot ? path.join(workspaceRoot, 'node_modules', 'typescript', 'bin', 'tsc') : '',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function parseTscDiagnosticsForFiles(output, tsconfigDir, editedKeySet) {
  const errors = [];
  const seen = new Set();
  const lines = String(output || '').split(/\r?\n/);
  // Standard tsc --pretty false format: path/to/file.ts(line,col): error TS2304: Cannot find name 'x'.
  const lineRe = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.+)$/;
  for (const line of lines) {
    const m = line.match(lineRe);
    if (!m) continue;
    const rawFile = m[1].trim();
    const absFile = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(tsconfigDir, rawFile);
    if (!editedKeySet.has(normPathKey(absFile))) continue;
    const rel = path.relative(tsconfigDir, absFile).replace(/\\/g, '/');
    const formatted = `${rel}:${m[2]}:${m[3]} ${m[4]}: ${m[5].trim()}`;
    if (!seen.has(formatted)) {
      seen.add(formatted);
      errors.push(formatted);
      if (errors.length >= MAX_ERRORS) break;
    }
  }
  return errors;
}

async function runTypeScriptSemanticCheck(tsFiles, workspaceRoot, timeoutMs) {
  if (tsFiles.length === 0) return { checked: false, tool: 'tsc', errors: [] };
  const byConfig = new Map();
  for (const f of tsFiles) {
    if (!fs.existsSync(f)) continue;
    const cfg = findNearestFileUp(path.dirname(f), 'tsconfig.json', workspaceRoot);
    if (!cfg) continue;
    if (!byConfig.has(cfg)) byConfig.set(cfg, []);
    byConfig.get(cfg).push(f);
  }
  if (byConfig.size === 0) return { checked: false, tool: 'tsc', errors: [] };

  const allErrors = [];
  let checkedAny = false;
  for (const [cfgPath, files] of byConfig.entries()) {
    const cfgDir = path.dirname(cfgPath);
    const tscScript = resolveTscScript(cfgDir, workspaceRoot);
    if (!tscScript) continue;
    checkedAny = true;
    const res = await execFileBounded(
      process.execPath,
      [tscScript, '--noEmit', '--pretty', 'false', '-p', cfgPath],
      {
        cwd: cfgDir,
        timeoutMs,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      }
    );
    if (res.timedOut) continue;
    const keySet = new Set(files.map(normPathKey));
    const parsed = parseTscDiagnosticsForFiles(`${res.stdout}\n${res.stderr}`, cfgDir, keySet);
    for (const e of parsed) {
      if (allErrors.length < MAX_ERRORS) allErrors.push(e);
    }
  }
  return { checked: checkedAny, tool: 'tsc', errors: allErrors };
}

async function runPythonSemanticCheck(pyFiles, workspaceRoot, timeoutMs) {
  const existing = pyFiles.filter((f) => fs.existsSync(f));
  if (existing.length === 0) return { checked: false, tool: 'ruff', errors: [] };
  // High-signal runtime bug rules only (undefined names F821, syntax E9, invalid expressions F63/F7).
  const res = await execFileBounded(
    'ruff',
    ['check', '--output-format', 'concise', '--select', 'E9,F63,F7,F82', ...existing],
    { cwd: workspaceRoot || path.dirname(existing[0]), timeoutMs }
  );
  if (res.code === 'ENOENT' || res.timedOut) {
    return { checked: false, tool: 'ruff', errors: [] };
  }
  if (res.ok) return { checked: true, tool: 'ruff', errors: [] };
  const errors = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^Found\s+\d+\s+error/i.test(trimmed) || trimmed.startsWith('[*]')) continue;
    errors.push(trimmed);
    if (errors.length >= MAX_ERRORS) break;
  }
  return { checked: true, tool: 'ruff', errors };
}

async function runGoSemanticCheck(goFiles, workspaceRoot, timeoutMs) {
  const existing = goFiles.filter((f) => fs.existsSync(f));
  if (existing.length === 0) return { checked: false, tool: 'go-vet', errors: [] };
  const goMod = findNearestFileUp(path.dirname(existing[0]), 'go.mod', workspaceRoot);
  if (!goMod) return { checked: false, tool: 'go-vet', errors: [] };
  const modDir = path.dirname(goMod);
  const pkgDirs = [...new Set(existing.map((f) => './' + path.relative(modDir, path.dirname(f)).replace(/\\/g, '/')))];
  const res = await execFileBounded('go', ['vet', ...pkgDirs], { cwd: modDir, timeoutMs });
  if (res.code === 'ENOENT' || res.timedOut) return { checked: false, tool: 'go-vet', errors: [] };
  if (res.ok) return { checked: true, tool: 'go-vet', errors: [] };
  const editedBases = new Set(existing.map((f) => path.basename(f).toLowerCase()));
  const errors = [];
  for (const line of `${res.stdout}\n${res.stderr}`.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([^:\s]+\.go):(\d+):/);
    if (match && editedBases.has(path.basename(match[1]).toLowerCase())) {
      errors.push(trimmed);
      if (errors.length >= MAX_ERRORS) break;
    }
  }
  return { checked: true, tool: 'go-vet', errors };
}

/**
 * Run bounded incremental semantic verification across the files edited in this turn.
 * Clean checks return `{ ok: true, summary: '' }` (zero token overhead).
 */
async function runIncrementalSemanticCheck({ editedFiles = [], workspaceRoot = '', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const unique = [...new Set((editedFiles || []).filter((f) => typeof f === 'string' && f.trim()).map((f) => path.resolve(f)))];
  if (unique.length === 0) {
    return { ok: true, checked: false, tools: [], errors: [], summary: '' };
  }

  const tsFiles = unique.filter((f) => /\.(?:ts|tsx|mts|cts)$/i.test(f));
  const pyFiles = unique.filter((f) => /\.py$/i.test(f));
  const goFiles = unique.filter((f) => /\.go$/i.test(f));

  const results = await Promise.all([
    runTypeScriptSemanticCheck(tsFiles, workspaceRoot, timeoutMs),
    runPythonSemanticCheck(pyFiles, workspaceRoot, timeoutMs),
    runGoSemanticCheck(goFiles, workspaceRoot, timeoutMs),
  ]);

  const tools = results.filter((r) => r.checked).map((r) => r.tool);
  const errors = [];
  for (const r of results) {
    for (const e of r.errors) {
      if (errors.length < MAX_ERRORS) errors.push(`[${r.tool}] ${e}`);
    }
  }

  if (errors.length === 0) {
    return { ok: true, checked: tools.length > 0, tools, errors: [], summary: '' };
  }

  let summary = errors.map((e) => `- ${e}`).join('\n');
  if (summary.length > MAX_SUMMARY_CHARS) {
    summary = summary.slice(0, MAX_SUMMARY_CHARS) + '\n- ... (more errors omitted)';
  }
  return { ok: false, checked: true, tools, errors, summary };
}

module.exports = {
  TurnEditAccumulator,
  parseTscDiagnosticsForFiles,
  runIncrementalSemanticCheck,
};
