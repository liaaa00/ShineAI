'use strict';

// Hashline (LINE#HASH) line-anchored editing + truncated-file omitted outline.
// Inspired by:
// - oh-my-openagent (`packages/hashline-core`): compact per-line content hashes so models
//   target exact line spans without brittle multi-line old_string copying.
// - NousResearch/hermes-agent (`agent/prompt_builder.py` `_omitted_headings`): when a file
//   read is truncated, emit a compact structural outline of omitted headings/symbols with
//   exact line numbers so the model can jump straight to the right offset.

const path = require('node:path');

// Crockford-inspired 31-char unambiguous alphabet (no 0/O/1/I/l confusion).
const HASH_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
const HASH_BASE = HASH_ALPHABET.length; // 31 (961 distinct 2-char tags)

const ANCHOR_RE = /^\s*L?(\d+)(?:#([23456789abcdefghjkmnpqrstuvwxyz]{2}))?(?:\s*\|.*)?$/i;

function computeLineHash(line) {
  const normalized = String(line ?? '').replace(/\r$/, '').replace(/[ \t]+$/, '');
  let h = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const c1 = HASH_ALPHABET[h % HASH_BASE];
  const c2 = HASH_ALPHABET[(h >>> 5) % HASH_BASE];
  return c1 + c2;
}

function formatLineTag(lineNumber, lineText) {
  return `${lineNumber}#${computeLineHash(lineText)}`;
}

function formatNumberedLine(lineNumber, lineText, maxLineLength = 2000) {
  const raw = String(lineText ?? '');
  const body = maxLineLength > 0 && raw.length > maxLineLength
    ? `${raw.slice(0, maxLineLength)} … [line truncated, ${raw.length - maxLineLength} more chars]`
    : raw;
  return `${formatLineTag(lineNumber, raw)} | ${body}`;
}

function parseAnchor(raw) {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) {
    return { line: raw, hash: null };
  }
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(ANCHOR_RE);
  if (!m) return null;
  const line = Number(m[1]);
  if (!Number.isInteger(line) || line < 1) return null;
  const hash = m[2] ? m[2].toLowerCase() : null;
  return { line, hash };
}

function detectEol(text) {
  const crlf = (String(text).match(/\r\n/g) || []).length;
  const lf = (String(text).match(/(?<!\r)\n/g) || []).length;
  return crlf > lf ? '\r\n' : '\n';
}

function splitContentLines(content) {
  const str = String(content ?? '');
  if (!str) return { lines: [], hasTrailingNewline: false, eol: '\n' };
  const eol = detectEol(str);
  const hasTrailingNewline = /\r?\n$/.test(str);
  const normalized = str.replace(/\r\n/g, '\n');
  const rawLines = normalized.split('\n');
  if (hasTrailingNewline && rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }
  return { lines: rawLines, hasTrailingNewline, eol };
}

function buildContextWindow(lines, centerStart, centerEnd, radius = 6) {
  const from = Math.max(1, centerStart - radius);
  const to = Math.min(lines.length, centerEnd + radius);
  const out = [];
  for (let ln = from; ln <= to; ln += 1) {
    out.push(formatNumberedLine(ln, lines[ln - 1], 400));
  }
  return out.join('\n');
}

function findNearbyHashMatches(lines, targetLine, expectedHash, searchRadius = 8) {
  const matches = [];
  const lo = Math.max(1, targetLine - searchRadius);
  const hi = Math.min(lines.length, targetLine + searchRadius);
  for (let ln = lo; ln <= hi; ln += 1) {
    if (ln === targetLine) continue;
    if (computeLineHash(lines[ln - 1]) === expectedHash) {
      matches.push(ln);
    }
  }
  return matches;
}

/**
 * Apply a Hashline-anchored edit to file content.
 * Supports replacing a single line (`start_anchor` only) or inclusive range
 * (`start_anchor`..`end_anchor`), with strict stale-hash verification.
 */
function applyHashlineEdit(content, options = {}) {
  const rawStart = options.start_anchor ?? options.startAnchor;
  const rawEnd = options.end_anchor ?? options.endAnchor ?? rawStart;
  const replacement = options.new_string ?? options.newString;

  if (typeof replacement !== 'string') {
    throw new Error('new_string must be a string');
  }

  const start = parseAnchor(rawStart);
  if (!start) {
    throw new Error(`Invalid start_anchor "${String(rawStart)}". Expected format like "42#k9" or "42".`);
  }
  const end = parseAnchor(rawEnd);
  if (!end) {
    throw new Error(`Invalid end_anchor "${String(rawEnd)}". Expected format like "58#m3" or "58".`);
  }
  if (end.line < start.line) {
    throw new Error(`end_anchor line (${end.line}) must be >= start_anchor line (${start.line}).`);
  }

  const { lines, hasTrailingNewline, eol } = splitContentLines(content);
  if (lines.length === 0) {
    throw new Error('Cannot apply line-anchor edit to an empty file; use write_file instead.');
  }
  if (start.line > lines.length || end.line > lines.length) {
    throw new Error(
      `Anchor line out of range (${start.line}-${end.line}, file has ${lines.length} lines).\n` +
      `Current tail lines:\n${buildContextWindow(lines, Math.max(1, lines.length - 8), lines.length, 0)}`
    );
  }

  const mismatches = [];
  if (start.hash) {
    const actualStartHash = computeLineHash(lines[start.line - 1]);
    if (actualStartHash !== start.hash) {
      const nearby = findNearbyHashMatches(lines, start.line, start.hash);
      const hint = nearby.length > 0 ? ` (hash #${start.hash} moved to line ${nearby.join(', ')})` : '';
      mismatches.push(`start_anchor ${start.line}#${start.hash} != current ${start.line}#${actualStartHash}${hint}`);
    }
  }
  if (end.hash && (end.line !== start.line || end.hash !== start.hash)) {
    const actualEndHash = computeLineHash(lines[end.line - 1]);
    if (actualEndHash !== end.hash) {
      const nearby = findNearbyHashMatches(lines, end.line, end.hash);
      const hint = nearby.length > 0 ? ` (hash #${end.hash} moved to line ${nearby.join(', ')})` : '';
      mismatches.push(`end_anchor ${end.line}#${end.hash} != current ${end.line}#${actualEndHash}${hint}`);
    }
  }

  if (mismatches.length > 0) {
    throw new Error(
      `Hashline anchor mismatch (file changed or line shifted): ${mismatches.join('; ')}.\n` +
      `Fresh anchors around lines ${start.line}-${end.line} (copy exact LINE#HASH to retry):\n` +
      buildContextWindow(lines, start.line, end.line, 6)
    );
  }

  const replacementLines = replacement === ''
    ? []
    : replacement.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');

  const nextLines = [
    ...lines.slice(0, start.line - 1),
    ...replacementLines,
    ...lines.slice(end.line),
  ];

  const nextContent = nextLines.length === 0
    ? ''
    : nextLines.join(eol) + (hasTrailingNewline ? eol : '');

  const changedStart = Math.min(start.line, Math.max(1, nextLines.length));
  const changedEnd = replacementLines.length === 0
    ? Math.max(1, start.line - 1)
    : start.line + replacementLines.length - 1;

  const winStart = Math.max(1, changedStart - 12);
  const winEnd = Math.min(nextLines.length, Math.max(changedEnd, changedStart) + 12, winStart + 70);
  const snippetLines = [];
  for (let ln = winStart; ln <= winEnd; ln += 1) {
    snippetLines.push(formatNumberedLine(ln, nextLines[ln - 1], 2000));
  }

  return {
    nextContent,
    lines: nextLines,
    changedStart,
    changedEnd,
    winStart,
    winEnd,
    snippet: snippetLines.join('\n'),
  };
}

/**
 * Extract a compact structural outline of omitted lines after a truncated `read_file`.
 * Supports Markdown headings + JS/TS/Python/Go/Rust/Java/C-family/CSS/HTML landmarks.
 */
function extractOmittedOutline(lines, shownEndIdx, filePath = '', options = {}) {
  if (!Array.isArray(lines) || shownEndIdx >= lines.length) return '';
  const maxEntries = Math.max(4, Number(options.maxEntries) || 18);
  const maxChars = Math.max(200, Number(options.maxChars) || 900);
  const ext = path.extname(String(filePath || '')).toLowerCase();

  const isMarkdown = ext === '.md' || ext === '.mdx' || ext === '.txt';
  const isPython = ext === '.py';
  const isGo = ext === '.go';
  const isRust = ext === '.rs';
  const isMarkup = ext === '.html' || ext === '.htm' || ext === '.svg' || ext === '.vue' || ext === '.svelte';
  const isStyle = ext === '.css' || ext === '.scss' || ext === '.less';

  const entries = [];
  let inFence = false;

  for (let i = shownEndIdx; i < lines.length && entries.length < maxEntries; i += 1) {
    const raw = lines[i];
    if (!raw || raw.length > 260) continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (isMarkdown) {
      if (/^```/.test(trimmed)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (/^#{1,4}\s+\S/.test(trimmed)) {
        entries.push(`- ${formatLineTag(i + 1, raw)}: ${trimmed.slice(0, 90)}`);
      }
      continue;
    }

    if (isPython) {
      if (/^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(|^class\s+[A-Za-z_]\w*/.test(raw)) {
        entries.push(`- ${formatLineTag(i + 1, raw)}: ${trimmed.slice(0, 90)}`);
      }
      continue;
    }

    if (isGo) {
      if (/^func\s+|^type\s+[A-Za-z_]\w*\s+(?:struct|interface)\b/.test(raw)) {
        entries.push(`- ${formatLineTag(i + 1, raw)}: ${trimmed.slice(0, 90)}`);
      }
      continue;
    }

    if (isRust) {
      if (/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl|mod)\s+\S/.test(raw)) {
        entries.push(`- ${formatLineTag(i + 1, raw)}: ${trimmed.slice(0, 90)}`);
      }
      continue;
    }

    if (isMarkup) {
      if (/^<(?:section|main|header|footer|nav|script|style|template)\b/i.test(trimmed) ||
          /^(?:export\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(|^(?:export\s+)?class\s+[A-Za-z_$][\w$]*/.test(trimmed)) {
        entries.push(`- ${formatLineTag(i + 1, raw)}: ${trimmed.slice(0, 90)}`);
      }
      continue;
    }

    if (isStyle) {
      if (/^@(?:media|keyframes|layer)\b|^\/\*[=*-\s]{2,}[^*]{2,}/.test(trimmed)) {
        entries.push(`- ${formatLineTag(i + 1, raw)}: ${trimmed.slice(0, 90)}`);
      }
      continue;
    }

    // Default JS/TS/Java/C#/C++ top-level or lightly indented declarations
    if (/^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|enum)\s+[A-Za-z_$][\w$]*/.test(raw) ||
        /^(?:export\s+)?(?:const|let)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(raw) ||
        /^module\.exports\b/.test(raw)) {
      entries.push(`- ${formatLineTag(i + 1, raw)}: ${trimmed.slice(0, 90)}`);
    }
  }

  if (entries.length === 0) return '';

  const kept = [];
  let charBudget = 0;
  for (const line of entries) {
    if (kept.length > 0 && charBudget + line.length + 1 > maxChars) break;
    kept.push(line);
    charBudget += line.length + 1;
  }

  return `\nOmitted outline (jump directly with offset=<line-1>):\n${kept.join('\n')}`;
}

function hasAnchorParams(args) {
  if (!args || typeof args !== 'object') return false;
  return (
    (args.start_anchor !== undefined && args.start_anchor !== null && String(args.start_anchor).trim() !== '') ||
    (args.startAnchor !== undefined && args.startAnchor !== null && String(args.startAnchor).trim() !== '')
  );
}

/**
 * Upgrade `edit_file` tool definition in-place to advertise optional Hashline anchors
 * while remaining 100% backward-compatible with `old_string` / `new_string`.
 */
function enhanceEditFileToolDef(def) {
  if (!def || typeof def !== 'object') return def;
  const props = { ...(def.parameters?.properties || {}) };
  props.old_string = {
    type: 'string',
    description: 'Exact text to replace (must match once). Optional if start_anchor is provided.',
  };
  props.start_anchor = {
    type: 'string',
    description: 'Optional Hashline start anchor from read_file (e.g. "42#k9") to replace by exact verified line range instead of copying old_string.',
  };
  props.end_anchor = {
    type: 'string',
    description: 'Optional Hashline end anchor (e.g. "58#m3") for multi-line anchored replacement; defaults to start_anchor (single line).',
  };
  return {
    ...def,
    description:
      'Replace code in a UTF-8 file using EITHER exact `old_string` OR Hashline anchors (`start_anchor` / `end_anchor` like "42#k9" from `read_file`). Hashline anchors verify file freshness and avoid long string-copy mismatches.',
    parameters: {
      ...(def.parameters || { type: 'object', additionalProperties: false }),
      properties: props,
      required: ['file_path', 'new_string'],
    },
  };
}

function enhanceReadFileToolDef(def) {
  if (!def || typeof def !== 'object') return def;
  return {
    ...def,
    description:
      'Read a UTF-8 text file from an absolute path. Returns lines tagged with Hashline anchors ("N#xx | text") that can be passed directly to edit_file start_anchor/end_anchor. Truncated reads include an omitted outline with exact line numbers for direct offset jumps.',
  };
}

module.exports = {
  HASH_ALPHABET,
  computeLineHash,
  formatLineTag,
  formatNumberedLine,
  parseAnchor,
  applyHashlineEdit,
  extractOmittedOutline,
  hasAnchorParams,
  enhanceEditFileToolDef,
  enhanceReadFileToolDef,
};
