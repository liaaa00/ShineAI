'use strict';

// Disk offload for oversized tool outputs (Manus / Claude Code / OpenCode pattern).
//
// Instead of silently discarding the middle of a >10KB bash log, test trace, or grep
// dump (forcing the model to re-run expensive commands when the root error sits in the
// middle), persist the full output to a session-scoped temp log file and return a
// head + tail preview with the exact path for targeted `read_file(offset, limit)` / `grep`.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const OFFLOAD_MARKER = 'FULL ';
const OFFLOAD_SUB_MARKER = 'output saved to:';
const DEFAULT_HARD_LIMIT = 10000;
const DEFAULT_KEEP_HEAD = 4500;
const DEFAULT_KEEP_TAIL = 1800;
const MAX_OFFLOAD_AGE_MS = 24 * 60 * 60 * 1000;
const SKIP_OFFLOAD_TOOLS = new Set(['read_file', 'view_image']);

let lastPruneAt = 0;

function getOffloadRoot() {
  const override = typeof process.env.SHINEAI_TOOL_OFFLOAD_DIR === 'string'
    ? process.env.SHINEAI_TOOL_OFFLOAD_DIR.trim()
    : '';
  return path.resolve(override || path.join(os.tmpdir(), 'shineai-tool-outputs'));
}

function sanitizeSegment(raw, fallback = 'default') {
  const cleaned = String(raw || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 64);
  return cleaned || fallback;
}

function isInsideOffloadRoot(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  try {
    const root = getOffloadRoot();
    const resolvedRoot = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root);
    const resolvedTarget = path.resolve(targetPath.trim());
    const realTarget = fs.existsSync(resolvedTarget) ? fs.realpathSync(resolvedTarget) : resolvedTarget;

    const normRoot = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot;
    const normTarget = process.platform === 'win32' ? realTarget.toLowerCase() : realTarget;
    const rel = path.relative(normRoot, normTarget);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function isAlreadyOffloaded(text) {
  return typeof text === 'string' && text.includes(OFFLOAD_MARKER) && text.includes(OFFLOAD_SUB_MARKER);
}

function pruneStaleOffloadDirs(now = Date.now()) {
  // Run at most once every 30 minutes to keep temp disk tidy with zero hot-path cost.
  if (now - lastPruneAt < 30 * 60 * 1000) return;
  lastPruneAt = now;
  try {
    const root = getOffloadRoot();
    if (!fs.existsSync(root)) return;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(root, entry.name);
      try {
        const stat = fs.statSync(full);
        if (now - stat.mtimeMs > MAX_OFFLOAD_AGE_MS) {
          fs.rmSync(full, { recursive: true, force: true });
        }
      } catch {}
    }
  } catch {}
}

/**
 * Offloads oversized tool output to disk and returns a head+tail preview pointing at the file.
 * Falls back gracefully to plain truncation if the filesystem write fails.
 */
function offloadOversizedOutput(text, options = {}) {
  if (typeof text !== 'string' || !text) {
    return { content: text, offloaded: false, filePath: null };
  }
  const hardLimit = Number.isFinite(options.hardLimit) ? options.hardLimit : DEFAULT_HARD_LIMIT;
  if (text.length <= hardLimit) {
    return { content: text, offloaded: false, filePath: null };
  }
  const toolName = String(options.toolName || '').trim();
  if (SKIP_OFFLOAD_TOOLS.has(toolName) || isAlreadyOffloaded(text)) {
    return { content: text, offloaded: false, filePath: null };
  }

  const keepHead = Number.isFinite(options.keepHead) ? options.keepHead : DEFAULT_KEEP_HEAD;
  const keepTail = Number.isFinite(options.keepTail) ? options.keepTail : DEFAULT_KEEP_TAIL;
  const head = text.slice(0, keepHead);
  const tail = text.slice(text.length - keepTail);
  const omitted = text.length - keepHead - keepTail;
  const lineCount = text.split('\n').length;

  const sessionSeg = sanitizeSegment(options.sessionId, 'session');
  const toolSeg = sanitizeSegment(toolName || 'tool', 'tool');
  const callSeg = sanitizeSegment(options.toolCallId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, 'call');
  const fileName = `${toolSeg}-${callSeg}.log`;

  try {
    const dir = path.join(getOffloadRoot(), sessionSeg);
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, fileName);
    fs.writeFileSync(filePath, text, 'utf8');
    pruneStaleOffloadDirs();

    const preview =
      `${head}\n\n` +
      `... [${omitted} chars omitted (${lineCount} total lines); FULL ${text.length}-char output saved to: ${filePath} ` +
      `— use read_file(file_path, offset, limit) or grep to inspect specific lines instead of re-running the command] ...\n\n` +
      `${tail}`;

    return { content: preview, offloaded: true, filePath };
  } catch {
    const fallback = `${head}\n\n... [${omitted} characters truncated; kept head ${keepHead} + tail ${keepTail} chars] ...\n\n${tail}`;
    return { content: fallback, offloaded: false, filePath: null };
  }
}

module.exports = {
  DEFAULT_HARD_LIMIT,
  DEFAULT_KEEP_HEAD,
  DEFAULT_KEEP_TAIL,
  getOffloadRoot,
  isInsideOffloadRoot,
  isAlreadyOffloaded,
  offloadOversizedOutput,
};
