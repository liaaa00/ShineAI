'use strict';

// Multi-stage tolerant matcher for `edit_file` (OpenCode / Aider cascade) AND
// multi-file atomic `apply_patch` tool (OpenAI Codex protocol).
//
// Guarantees:
// - Strict-to-tolerant cascade: exact -> line-ending -> trailing-whitespace ->
//   indentation-normalized (with automatic re-indentation of newString) ->
//   trimmed multi-line -> unique block-anchor similarity (>= 0.65).
// - NEVER applies an ambiguous match (if >1 candidates match at a stage, fails
//   immediately with `reason: 'multiple'` so wrong code is never silently edited).
// - Preserves original file line endings (CRLF vs LF).
// - `apply_patch` validates every path via `pathGuard.assertPathAllowed` and computes
//   all hunks in memory before touching disk so partial failures never leave half-edits.

const fs = require('node:fs');
const path = require('node:path');
const { runPostEditDiagnostics } = require('./post-edit-diagnostics.cjs');

function detectLineEnding(text) {
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/(?<!\r)\n/g) || []).length;
  return crlf > lf ? '\r\n' : '\n';
}

function normalizeEol(text, eol) {
  return String(text).replace(/\r\n/g, '\n').replace(/\n/g, eol);
}

function splitLinesWithOffsets(content) {
  const lines = [];
  let start = 0;
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === '\n') {
      const hasCr = i > start && content[i - 1] === '\r';
      const textEnd = hasCr ? i - 1 : i;
      lines.push({
        text: content.slice(start, textEnd),
        start,
        end: i + 1,
        textEnd,
      });
      start = i + 1;
    }
  }
  if (start <= content.length) {
    lines.push({
      text: content.slice(start),
      start,
      end: content.length,
      textEnd: content.length,
    });
  }
  return lines;
}

function getCommonIndent(lines) {
  let minIndent = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = line.match(/^[ \t]*/);
    const indent = m ? m[0] : '';
    if (minIndent === null || indent.length < minIndent.length) {
      minIndent = indent;
    }
  }
  return minIndent || '';
}

function stripIndentPrefix(line, indentLen) {
  if (!line.trim()) return '';
  let cut = 0;
  while (cut < indentLen && cut < line.length && (line[cut] === ' ' || line[cut] === '\t')) {
    cut += 1;
  }
  return line.slice(cut);
}

function reindentReplacement(newString, oldLines, matchedFileLines, eol) {
  const oldBase = getCommonIndent(oldLines);
  const fileBase = getCommonIndent(matchedFileLines);
  const rawNewLines = String(newString).replace(/\r\n/g, '\n').split('\n');
  if (oldBase === fileBase) {
    return rawNewLines.join(eol);
  }
  const adjusted = rawNewLines.map((line) => {
    if (!line.trim()) return '';
    const stripped = stripIndentPrefix(line, oldBase.length);
    return fileBase + stripped;
  });
  return adjusted.join(eol);
}

function diceSimilarity(a, b) {
  const s1 = a.trim().replace(/\s+/g, ' ');
  const s2 = b.trim().replace(/\s+/g, ' ');
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return 0;
  const bigrams = new Map();
  for (let i = 0; i < s1.length - 1; i += 1) {
    const bg = s1.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < s2.length - 1; i += 1) {
    const bg = s2.slice(i, i + 2);
    const count = bigrams.get(bg) || 0;
    if (count > 0) {
      bigrams.set(bg, count - 1);
      overlap += 1;
    }
  }
  return (2 * overlap) / (s1.length - 1 + (s2.length - 1));
}

function sliceSpan(lineInfos, startLineIdx, lineCount) {
  const first = lineInfos[startLineIdx];
  const last = lineInfos[startLineIdx + lineCount - 1];
  return {
    index: first.start,
    length: last.textEnd - first.start,
  };
}

/**
 * Finds a single unambiguous match for `oldString` inside `content` using a
 * strict-to-tolerant cascade and returns the exact byte/char span + replacement text.
 */
const READ_FILE_PREFIX_RE = /^\s*(?:L?\d+#[23456789abcdefghjkmnpqrstuvwxyz]{2}|\d+)\s*\|\s?/i;

/**
 * Detect when a model accidentally copied `read_file` line-number / Hashline prefixes
 * (e.g. `42#k9 | const x = 1;` or `42 | const x = 1;`) into `old_string` / `new_string`.
 * Only strips when EVERY non-empty line carries the prefix, so Markdown pipe tables or
 * bitwise `|` expressions are never corrupted.
 */
function stripReadFileLinePrefixes(text) {
  if (typeof text !== 'string' || !text.includes('|')) return null;
  const eol = detectLineEnding(text);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let nonEmpty = 0;
  let matched = 0;
  const stripped = lines.map((line) => {
    if (!line.trim()) return line;
    nonEmpty += 1;
    if (READ_FILE_PREFIX_RE.test(line)) {
      matched += 1;
      return line.replace(READ_FILE_PREFIX_RE, '');
    }
    return line;
  });
  if (nonEmpty === 0 || matched !== nonEmpty) return null;
  return stripped.join(eol);
}

function findUniqueReplacementMatch(content, oldString, newString, options = {}) {
  if (typeof content !== 'string' || typeof oldString !== 'string' || oldString.length === 0) {
    return { ok: false, reason: 'not_found', indices: [] };
  }

  const fileEol = detectLineEnding(content);
  const wholeLines = options?.wholeLines === true;
  const oldLines = oldString.replace(/\r\n/g, '\n').split('\n');
  const lineInfos = splitLinesWithOffsets(content);
  const N = oldLines.length;

  // Stage 1: Exact verbatim match.
  // When `wholeLines` is true (used by `apply_patch`), only complete full-line matches
  // count as exact so an unindented line like `requestAnimationFrame(frame);` never
  // collides mid-line with an indented `  requestAnimationFrame(frame);`.
  if (wholeLines) {
    if (N > 0 && lineInfos.length >= N) {
      const exactLineHits = [];
      for (let i = 0; i <= lineInfos.length - N; i += 1) {
        let match = true;
        for (let j = 0; j < N; j += 1) {
          if (lineInfos[i + j].text !== oldLines[j]) {
            match = false;
            break;
          }
        }
        if (match) exactLineHits.push({ ...sliceSpan(lineInfos, i, N), replacement: normalizeEol(newString, fileEol) });
      }
      if (exactLineHits.length === 1) {
        return {
          ok: true,
          stage: 'exact',
          index: exactLineHits[0].index,
          length: exactLineHits[0].length,
          replacement: exactLineHits[0].replacement,
        };
      }
      if (exactLineHits.length > 1) {
        return {
          ok: false,
          reason: 'multiple',
          stage: 'exact',
          indices: exactLineHits.map((h) => h.index),
          spans: exactLineHits,
        };
      }
    }
  } else {
    const exactHits = [];
    let pos = 0;
    while (pos <= content.length) {
      const idx = content.indexOf(oldString, pos);
      if (idx === -1) break;
      exactHits.push({ index: idx, length: oldString.length, replacement: newString });
      pos = idx + oldString.length;
    }
    if (exactHits.length === 1) {
      return { ok: true, stage: 'exact', index: exactHits[0].index, length: exactHits[0].length, replacement: newString };
    }
    if (exactHits.length > 1) {
      return { ok: false, reason: 'multiple', stage: 'exact', indices: exactHits.map((h) => h.index), spans: exactHits };
    }
  }

  // Stage 2: Line-ending normalized match (CRLF <-> LF)
  if (N > 0 && lineInfos.length >= N) {
    if (!wholeLines && /\r?\n/.test(oldString)) {
      const eolHits = [];
      for (let i = 0; i <= lineInfos.length - N; i += 1) {
        let match = true;
        for (let j = 0; j < N; j += 1) {
          if (lineInfos[i + j].text !== oldLines[j]) {
            match = false;
            break;
          }
        }
        if (match) eolHits.push({ ...sliceSpan(lineInfos, i, N), replacement: normalizeEol(newString, fileEol) });
      }
      if (eolHits.length === 1) {
        return {
          ok: true,
          stage: 'line_ending',
          index: eolHits[0].index,
          length: eolHits[0].length,
          replacement: eolHits[0].replacement,
        };
      }
      if (eolHits.length > 1) {
        return { ok: false, reason: 'multiple', stage: 'line_ending', indices: eolHits.map((h) => h.index), spans: eolHits };
      }
    }

    // Stage 3: Trailing whitespace ignored per line
    const oldTrimEnd = oldLines.map((l) => l.replace(/[ \t]+$/, ''));
    const trimEndHits = [];
    for (let i = 0; i <= lineInfos.length - N; i += 1) {
      let match = true;
      for (let j = 0; j < N; j += 1) {
        if (lineInfos[i + j].text.replace(/[ \t]+$/, '') !== oldTrimEnd[j]) {
          match = false;
          break;
        }
      }
      if (match) trimEndHits.push({ startIdx: i, ...sliceSpan(lineInfos, i, N), replacement: normalizeEol(newString, fileEol) });
    }
    if (trimEndHits.length === 1) {
      return {
        ok: true,
        stage: 'trim_trailing',
        index: trimEndHits[0].index,
        length: trimEndHits[0].length,
        replacement: trimEndHits[0].replacement,
      };
    }
    if (trimEndHits.length > 1) {
      return { ok: false, reason: 'multiple', stage: 'trim_trailing', indices: trimEndHits.map((h) => h.index), spans: trimEndHits };
    }

    // Stage 4: Indentation-normalized block match (dedented exact match + re-indent replacement)
    const nonEmptyCount = oldLines.filter((l) => l.trim().length > 0).length;
    if (nonEmptyCount >= 1) {
      const oldBaseLen = getCommonIndent(oldLines).length;
      const oldDedented = oldLines.map((l) => stripIndentPrefix(l, oldBaseLen).replace(/[ \t]+$/, ''));
      const indentHits = [];
      for (let i = 0; i <= lineInfos.length - N; i += 1) {
        const windowTexts = [];
        for (let j = 0; j < N; j += 1) windowTexts.push(lineInfos[i + j].text);
        const winBaseLen = getCommonIndent(windowTexts).length;
        let match = true;
        for (let j = 0; j < N; j += 1) {
          const d = stripIndentPrefix(windowTexts[j], winBaseLen).replace(/[ \t]+$/, '');
          if (d !== oldDedented[j]) {
            match = false;
            break;
          }
        }
        if (match) indentHits.push({ startIdx: i, windowTexts, ...sliceSpan(lineInfos, i, N), replacement: reindentReplacement(newString, oldLines, windowTexts, fileEol) });
      }
      if (indentHits.length === 1) {
        const hit = indentHits[0];
        return {
          ok: true,
          stage: 'indent_normalized',
          index: hit.index,
          length: hit.length,
          replacement: hit.replacement,
        };
      }
      if (indentHits.length > 1) {
        return { ok: false, reason: 'multiple', stage: 'indent_normalized', indices: indentHits.map((h) => h.index), spans: indentHits };
      }
    }

    // Stage 5: Full per-line trimmed match for multi-line blocks (>= 2 non-empty lines)
    if (nonEmptyCount >= 2) {
      const oldTrimmed = oldLines.map((l) => l.trim());
      const trimmedHits = [];
      for (let i = 0; i <= lineInfos.length - N; i += 1) {
        let match = true;
        const windowTexts = [];
        for (let j = 0; j < N; j += 1) {
          const txt = lineInfos[i + j].text;
          windowTexts.push(txt);
          if (txt.trim() !== oldTrimmed[j]) {
            match = false;
            break;
          }
        }
        if (match) trimmedHits.push({ startIdx: i, windowTexts, ...sliceSpan(lineInfos, i, N), replacement: reindentReplacement(newString, oldLines, windowTexts, fileEol) });
      }
      if (trimmedHits.length === 1) {
        const hit = trimmedHits[0];
        return {
          ok: true,
          stage: 'line_trimmed',
          index: hit.index,
          length: hit.length,
          replacement: hit.replacement,
        };
      }
      if (trimmedHits.length > 1) {
        return { ok: false, reason: 'multiple', stage: 'line_trimmed', indices: trimmedHits.map((h) => h.index), spans: trimmedHits };
      }
    }

    // Stage 5b: Internal whitespace normalized match for multi-line blocks (>= 2 non-empty lines).
    // Forgives single missing/extra spaces inside a line (e.g. `#include<...>` vs `#include <...>`)
    // ONLY when the match is strictly unique across the file.
    if (nonEmptyCount >= 2) {
      const normLine = (s) => s.trim().replace(/[ \t]+/g, ' ').replace(/\s*([<>(),;:=+\-*/{}[\]])\s*/g, '$1');
      const oldNorm = oldLines.map(normLine);
      const normHits = [];
      for (let i = 0; i <= lineInfos.length - N; i += 1) {
        let match = true;
        const windowTexts = [];
        for (let j = 0; j < N; j += 1) {
          const txt = lineInfos[i + j].text;
          windowTexts.push(txt);
          if (normLine(txt) !== oldNorm[j]) {
            match = false;
            break;
          }
        }
        if (match) normHits.push({ startIdx: i, windowTexts, ...sliceSpan(lineInfos, i, N), replacement: reindentReplacement(newString, oldLines, windowTexts, fileEol) });
      }
      if (normHits.length === 1) {
        const hit = normHits[0];
        return {
          ok: true,
          stage: 'whitespace_normalized',
          index: hit.index,
          length: hit.length,
          replacement: hit.replacement,
        };
      }
      if (normHits.length > 1) {
        return { ok: false, reason: 'multiple', stage: 'whitespace_normalized', indices: normHits.map((h) => h.index), spans: normHits };
      }
    }

    // Stage 6: Block-anchor match (>= 3 lines: exact trimmed first & last line + >= 0.72 middle similarity)
    if (N >= 3 && oldLines[0].trim() && oldLines[N - 1].trim()) {
      const firstAnchor = oldLines[0].trim();
      const lastAnchor = oldLines[N - 1].trim();
      const oldMid = oldLines.slice(1, N - 1).join('\n');
      const anchorCandidates = [];
      for (let i = 0; i <= lineInfos.length - N; i += 1) {
        if (lineInfos[i].text.trim() !== firstAnchor) continue;
        if (lineInfos[i + N - 1].text.trim() !== lastAnchor) continue;
        const windowTexts = [];
        for (let j = 0; j < N; j += 1) windowTexts.push(lineInfos[i + j].text);
        const winMid = windowTexts.slice(1, N - 1).join('\n');
        const sim = diceSimilarity(oldMid, winMid);
        if (sim >= 0.72) {
          anchorCandidates.push({ startIdx: i, windowTexts, sim, ...sliceSpan(lineInfos, i, N), replacement: reindentReplacement(newString, oldLines, windowTexts, fileEol) });
        }
      }
      if (anchorCandidates.length === 1) {
        const hit = anchorCandidates[0];
        return {
          ok: true,
          stage: 'block_anchor',
          index: hit.index,
          length: hit.length,
          replacement: hit.replacement,
        };
      }
      if (anchorCandidates.length > 1) {
        return { ok: false, reason: 'multiple', stage: 'block_anchor', indices: anchorCandidates.map((h) => h.index), spans: anchorCandidates };
      }
    }
  }

  // Stage 7: Fallback when model accidentally copied `read_file` Hashline (`42#k9 | `)
  // or line-number (`42 | `) prefixes into `old_string` (and optionally `new_string`).
  if (!options._strippedHashlinePrefix) {
    const strippedOld = stripReadFileLinePrefixes(oldString);
    if (strippedOld !== null && strippedOld !== oldString && strippedOld.length > 0) {
      const strippedNew = stripReadFileLinePrefixes(newString);
      const retry = findUniqueReplacementMatch(
        content,
        strippedOld,
        strippedNew !== null ? strippedNew : newString,
        { ...options, _strippedHashlinePrefix: true }
      );
      if (retry.ok) {
        return { ...retry, stage: 'hashline_prefix_strip' };
      }
      if (retry.reason === 'multiple') {
        return { ...retry, stage: 'hashline_prefix_strip' };
      }
    }
  }

  return { ok: false, reason: 'not_found', indices: [] };
}

// ============================================================================
// Multi-file atomic `apply_patch` (OpenAI Codex patch format)
// ============================================================================

const APPLY_PATCH_TOOL_DEF = {
  name: 'apply_patch',
  description:
    'Apply one or more file additions, updates, moves, or deletions atomically in a single call using the Codex patch format. ' +
    'Wrap operations in `*** Begin Patch` and `*** End Patch`. Supported directives: ' +
    '`*** Add File: <path>` (lines prefixed with `+`), `*** Delete File: <path>`, and ' +
    '`*** Update File: <path>` (optional `*** Move to: <newPath>`, followed by `@@` hunks with space context, `-` removals, `+` additions). ' +
    'Prefer `apply_patch` when editing multiple files or multiple sections of a file in one turn. ' +
    'Include 2-3 unique surrounding context lines or an `@@ <anchor>` header whenever similar code appears multiple times in the same file.',
  parameters: {
    type: 'object',
    properties: {
      patch: {
        type: 'string',
        description: 'Full patch text starting with `*** Begin Patch` and ending with `*** End Patch`.',
      },
    },
    required: ['patch'],
    additionalProperties: false,
  },
};

function parseCodexPatch(patchText) {
  if (typeof patchText !== 'string' || !patchText.trim()) {
    throw new Error('patch must be a non-empty string');
  }
  const lines = patchText.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i += 1;
  if (i >= lines.length || lines[i].trim() !== '*** Begin Patch') {
    throw new Error('Invalid patch: must start with "*** Begin Patch"');
  }
  i += 1;

  const ops = [];
  let sawEnd = false;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '*** End Patch') {
      sawEnd = true;
      break;
    }
    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (line.startsWith('*** Add File: ')) {
      const filePath = line.slice('*** Add File: '.length).trim();
      if (!filePath) throw new Error('Invalid Add File directive: missing path');
      i += 1;
      const addedLines = [];
      while (i < lines.length && !lines[i].startsWith('*** ')) {
        const l = lines[i];
        if (!l.startsWith('+')) {
          throw new Error(`Invalid Add File line in ${filePath}: expected "+" prefix, got "${l.slice(0, 40)}"`);
        }
        addedLines.push(l.slice(1));
        i += 1;
      }
      ops.push({ type: 'add', filePath, content: addedLines.join('\n') });
      continue;
    }

    if (line.startsWith('*** Delete File: ')) {
      const filePath = line.slice('*** Delete File: '.length).trim();
      if (!filePath) throw new Error('Invalid Delete File directive: missing path');
      ops.push({ type: 'delete', filePath });
      i += 1;
      continue;
    }

    if (line.startsWith('*** Update File: ')) {
      const filePath = line.slice('*** Update File: '.length).trim();
      if (!filePath) throw new Error('Invalid Update File directive: missing path');
      i += 1;
      let moveTo = null;
      if (i < lines.length && lines[i].startsWith('*** Move to: ')) {
        moveTo = lines[i].slice('*** Move to: '.length).trim();
        i += 1;
      }
      const hunks = [];
      let currentHunk = null;
      while (i < lines.length && !lines[i].startsWith('*** ')) {
        const l = lines[i];
        if (l.startsWith('@@')) {
          currentHunk = { header: l.slice(2).trim(), lines: [] };
          hunks.push(currentHunk);
          i += 1;
          continue;
        }
        if (l === '\\ No newline at end of file') {
          i += 1;
          continue;
        }
        if (!currentHunk) {
          if (!l.trim()) {
            i += 1;
            continue;
          }
          currentHunk = { header: '', lines: [] };
          hunks.push(currentHunk);
        }
        const tag = l[0];
        if (tag === ' ' || tag === '-' || tag === '+') {
          currentHunk.lines.push({ tag, text: l.slice(1) });
        } else if (l === '') {
          // Treat empty blank lines inside hunks as blank context lines.
          currentHunk.lines.push({ tag: ' ', text: '' });
        } else {
          throw new Error(`Invalid hunk line in ${filePath}: "${l.slice(0, 40)}"`);
        }
        i += 1;
      }
      if (hunks.length === 0 && !moveTo) {
        throw new Error(`Update File ${filePath} has no hunks or Move to target`);
      }
      ops.push({ type: 'update', filePath, moveTo, hunks });
      continue;
    }

    throw new Error(`Unexpected patch directive: "${line.slice(0, 60)}"`);
  }

  if (!sawEnd) {
    throw new Error('Invalid patch: missing "*** End Patch"');
  }
  if (ops.length === 0) {
    throw new Error('Invalid patch: contains no file operations');
  }
  return ops;
}

function findLineIndexAtOffset(lineInfos, offset) {
  let lo = 0;
  let hi = lineInfos.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offset < lineInfos[mid].start) hi = mid - 1;
    else if (offset >= lineInfos[mid].end && mid < lineInfos.length - 1) lo = mid + 1;
    else return mid;
  }
  return Math.max(0, Math.min(lineInfos.length - 1, lo));
}

function formatLineContextWindow(lineInfos, startLineIdx, spanLines = 1, radius = 3) {
  const from = Math.max(0, startLineIdx - radius);
  const to = Math.min(lineInfos.length - 1, startLineIdx + Math.max(1, spanLines) - 1 + radius);
  const out = [];
  for (let i = from; i <= to; i += 1) {
    out.push(`${String(i + 1).padStart(4, ' ')} | ${lineInfos[i].text}`);
  }
  return out.join('\n');
}

function findClosestHunkCandidates(content, oldLines, maxCandidates = 2) {
  const lineInfos = splitLinesWithOffsets(content);
  const nonEmpty = oldLines.map((l) => l.trim()).filter(Boolean);
  if (!lineInfos.length || !nonEmpty.length) return [];

  const targetBlock = nonEmpty.join('\n');
  const winLen = Math.max(1, Math.min(oldLines.length, lineInfos.length));
  const anchorToken = nonEmpty.reduce((best, cur) => (cur.length > best.length ? cur : best), '');
  const scored = [];

  for (let i = 0; i <= lineInfos.length - winLen; i += 1) {
    const winSlice = [];
    let bestSingle = 0;
    for (let j = 0; j < winLen; j += 1) {
      const t = lineInfos[i + j].text.trim();
      if (t) {
        winSlice.push(t);
        if (anchorToken.length >= 6) {
          const s = diceSimilarity(anchorToken, t);
          if (s > bestSingle) bestSingle = s;
        }
      }
    }
    if (!winSlice.length) continue;
    const blockSim = diceSimilarity(targetBlock, winSlice.join('\n'));
    const score = Math.max(blockSim, bestSingle * 0.88);
    if (score >= 0.42) {
      scored.push({ startLineIdx: i, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const cand of scored) {
    if (picked.some((p) => Math.abs(p.startLineIdx - cand.startLineIdx) <= winLen + 4)) continue;
    picked.push(cand);
    if (picked.length >= maxCandidates) break;
  }
  return picked.map((p) => ({
    lineNumber: p.startLineIdx + 1,
    score: p.score,
    snippet: formatLineContextWindow(lineInfos, p.startLineIdx, winLen, 2),
  }));
}

function formatPatchHunkFailure(filePath, hIdx, current, oldLines, hunk, match) {
  const lineInfos = splitLinesWithOffsets(current);
  if (match.reason === 'multiple' && Array.isArray(match.indices) && match.indices.length > 0) {
    const parts = [
      `Patch hunk #${hIdx + 1} failed for ${filePath}: matched ${match.indices.length} locations (add 2-3 surrounding context lines or an "@@ <anchor>" header to disambiguate).`,
      'Match contexts:',
    ];
    for (let k = 0; k < Math.min(4, match.indices.length); k += 1) {
      const lineIdx = findLineIndexAtOffset(lineInfos, match.indices[k]);
      parts.push(`Occurrence ${k + 1} (around line ${lineIdx + 1}):`);
      parts.push(formatLineContextWindow(lineInfos, lineIdx, oldLines.length, 3));
    }
    return parts.join('\n');
  }

  const parts = [
    `Patch hunk #${hIdx + 1} failed for ${filePath}: context/removed lines were not found in the file.`,
  ];
  // Detect accidental duplicate '-' line that matches the following '+' line (common patch typo)
  const suspectLines = [];
  for (let i = 0; i < hunk.lines.length - 1; i += 1) {
    if (hunk.lines[i].tag === '-' && hunk.lines[i + 1].tag === '+' && hunk.lines[i].text.trim() && hunk.lines[i].text.trim() === hunk.lines[i + 1].text.trim()) {
      suspectLines.push(hunk.lines[i].text.trim().slice(0, 80));
    }
  }
  if (suspectLines.length > 0) {
    parts.push(`Hint: hunk has identical "-" and "+" line ("${suspectLines[0]}") — check whether a removed "-" line was mistyped.`);
  }
  const closest = findClosestHunkCandidates(current, oldLines, 2);
  if (closest.length > 0) {
    parts.push('Closest actual file content (copy exact context lines from here):');
    for (const c of closest) {
      parts.push(`Around line ${c.lineNumber}:`);
      parts.push(c.snippet);
    }
  }
  return parts.join('\n');
}

function extractHunkOldBlock(hunk) {
  const oldLines = [];
  for (const item of hunk?.lines || []) {
    if (item.tag === ' ' || item.tag === '-') oldLines.push(item.text);
  }
  return oldLines.join('\n');
}

function stripUnifiedDiffHeader(header) {
  const raw = String(header || '').trim();
  if (!raw) return '';
  // Support both Codex `@@ export function foo() {` and unified diff `@@ -10,5 +10,6 @@ export function foo() {`
  const stripped = raw.replace(/^-\d+(?:,\d+)?(?:\s+\+\d+(?:,\d+)?)?\s*@@\s*/, '').trim();
  if (stripped === raw && /^-\d+(?:,\d+)?(?:\s+\+\d+(?:,\d+)?)?$/.test(raw)) return '';
  return stripped;
}

function advancePastNewline(text, offset) {
  let pos = offset;
  if (text[pos] === '\r' && text[pos + 1] === '\n') pos += 2;
  else if (text[pos] === '\n') pos += 1;
  return pos;
}

function findHeaderAnchorLine(current, header, minStart = 0, allowFirstAfterAnchor = false) {
  const anchor = stripUnifiedDiffHeader(header);
  if (!anchor) return null;
  const lineInfos = splitLinesWithOffsets(current);
  const allHits = lineInfos.filter((li) => li.text.includes(anchor));
  if (allHits.length === 1) return allHits[0];
  if (allHits.length > 1 && minStart > 0) {
    const afterHits = allHits.filter((li) => li.start >= minStart);
    if (afterHits.length === 1) return afterHits[0];
    if (afterHits.length > 1 && allowFirstAfterAnchor) return afterHits[0];
  }
  return null;
}

function matchAnchoredSlice(current, sliceStart, oldBlock, newBlock, stageSuffix) {
  if (sliceStart < 0 || sliceStart >= current.length) return null;
  const scoped = findUniqueReplacementMatch(current.slice(sliceStart), oldBlock, newBlock, { wholeLines: true });
  if (scoped.ok) {
    return { ...scoped, index: sliceStart + scoped.index, stage: `${scoped.stage}_${stageSuffix}` };
  }
  if (scoped.reason === 'multiple' && Array.isArray(scoped.spans) && scoped.spans.length > 0) {
    return {
      ok: true,
      stage: `${scoped.stage}_${stageSuffix}_first`,
      index: sliceStart + scoped.spans[0].index,
      length: scoped.spans[0].length,
      replacement: scoped.spans[0].replacement,
    };
  }
  return null;
}

function matchHunkWithScope(
  current,
  oldBlock,
  newBlock,
  header,
  lastAppliedEndOffset,
  remainingHunks = [],
  explicitAnchorOffset = 0,
  explicitAnchorStartOffset = 0,
) {
  let minStart = 0;
  if (lastAppliedEndOffset > 0 && lastAppliedEndOffset < current.length) {
    minStart = advancePastNewline(current, lastAppliedEndOffset);
  }

  // 1. If the model supplied an explicit `@@ <anchor>` header, resolve the anchor first
  //    and pick the first matching block at/after that anchor (matches Codex apply_patch
  //    seek semantics while avoiding false hits earlier in the file).
  const anchorLine = findHeaderAnchorLine(current, header, minStart, explicitAnchorOffset > 0);
  if (anchorLine) {
    const anchored = matchAnchoredSlice(current, anchorLine.start, oldBlock, newBlock, 'anchored');
    if (anchored) return anchored;
  }

  // 2. If immediately preceded by a pure context-only anchor hunk (0 `-` and 0 `+` lines,
  //    used by Codex/DeepSeek/GLM to point into a specific function/call before editing a
  //    repeated tail like `return tex;\n}`), select the first match after that anchor.
  if (explicitAnchorOffset > 0 && explicitAnchorOffset < current.length) {
    const anchorStart = advancePastNewline(current, explicitAnchorOffset);
    const contextAnchored = matchAnchoredSlice(current, anchorStart, oldBlock, newBlock, 'context_anchored');
    if (contextAnchored) return contextAnchored;
    if (explicitAnchorStartOffset >= 0 && explicitAnchorStartOffset < anchorStart) {
      const overlapAnchored = matchAnchoredSlice(current, explicitAnchorStartOffset, oldBlock, newBlock, 'context_anchored');
      if (overlapAnchored) return overlapAnchored;
    }
  }

  // 3. Try whole-line full-file match (prevents bare top-level lines from
  //    colliding mid-line with indented copies inside inner functions).
  const fullMatch = findUniqueReplacementMatch(current, oldBlock, newBlock, { wholeLines: true });
  if (fullMatch.ok) return fullMatch;

  // 4. If still ambiguous and a previous hunk already applied earlier in this same file,
  //    Codex patches are ordered top-to-bottom: search strictly AFTER `lastAppliedEndOffset`
  //    (still requires a UNIQUE match in the tail — never guesses on unanchored ambiguity).
  if (fullMatch.reason === 'multiple' && minStart > 0 && minStart < current.length) {
    const tailMatch = findUniqueReplacementMatch(current.slice(minStart), oldBlock, newBlock, { wholeLines: true });
    if (tailMatch.ok) {
      return {
        ...tailMatch,
        index: minStart + tailMatch.index,
        stage: `${tailMatch.stage}_sequential`,
      };
    }
  }

  // 5. Monotonic lookahead disambiguation: in a multi-hunk patch ordered top-to-bottom,
  //    if a later hunk constrains the maximum offset where this hunk can end and leaves
  //    EXACTLY ONE valid candidate span, apply that sole mathematically unambiguous match.
  if (fullMatch.reason === 'multiple' && Array.isArray(fullMatch.spans) && fullMatch.spans.length > 1 && Array.isArray(remainingHunks) && remainingHunks.length > 0) {
    let upperBound = Infinity;
    for (const laterHunk of remainingHunks) {
      const laterOld = extractHunkOldBlock(laterHunk);
      if (!laterOld) continue;
      const laterMatch = findUniqueReplacementMatch(current, laterOld, laterOld, { wholeLines: true });
      if (laterMatch.ok) {
        upperBound = Math.min(upperBound, laterMatch.index);
      } else if (laterMatch.reason === 'multiple' && Array.isArray(laterMatch.indices) && laterMatch.indices.length > 0) {
        upperBound = Math.min(upperBound, laterMatch.indices[laterMatch.indices.length - 1]);
      }
    }
    if (Number.isFinite(upperBound)) {
      const valid = fullMatch.spans.filter((s) => s.index >= minStart && (s.index + s.length) <= upperBound);
      if (valid.length === 1) {
        return {
          ok: true,
          stage: `${fullMatch.stage}_lookahead`,
          index: valid[0].index,
          length: valid[0].length,
          replacement: valid[0].replacement,
        };
      }
    }
  }

  return fullMatch;
}

function applyHunksToContent(filePath, content, hunks) {
  let current = content;
  const stagesUsed = [];
  let lastAppliedEndOffset = 0;
  let explicitAnchorOffset = 0;
  let explicitAnchorStartOffset = 0;

  for (let hIdx = 0; hIdx < hunks.length; hIdx += 1) {
    const hunk = hunks[hIdx];
    const oldLines = [];
    const newLines = [];
    let hasChanges = false;
    for (const item of hunk.lines) {
      if (item.tag === ' ') {
        oldLines.push(item.text);
        newLines.push(item.text);
      } else if (item.tag === '-') {
        oldLines.push(item.text);
        hasChanges = true;
      } else if (item.tag === '+') {
        newLines.push(item.text);
        hasChanges = true;
      }
    }
    if (oldLines.length === 0 && newLines.length === 0) {
      // Standalone header-only anchor hunk (e.g. `@@ export function foo() {` before next `@@`)
      const minStart = lastAppliedEndOffset > 0 && lastAppliedEndOffset < current.length
        ? advancePastNewline(current, lastAppliedEndOffset)
        : 0;
      const anchorLine = findHeaderAnchorLine(current, hunk.header, minStart, explicitAnchorOffset > 0);
      if (anchorLine) {
        lastAppliedEndOffset = anchorLine.textEnd;
        explicitAnchorStartOffset = anchorLine.start;
        explicitAnchorOffset = anchorLine.textEnd;
        stagesUsed.push('context_anchor');
      }
      continue;
    }
    if (oldLines.length === 0) {
      // Pure insertion at end of file
      const eol = detectLineEnding(current);
      const addition = newLines.join(eol);
      current = current.length === 0 ? addition : (current.endsWith('\n') ? current + addition : current + eol + addition);
      lastAppliedEndOffset = current.length;
      explicitAnchorOffset = 0;
      explicitAnchorStartOffset = 0;
      stagesUsed.push('append');
      continue;
    }
    const oldBlock = oldLines.join('\n');
    const newBlock = newLines.join('\n');
    const match = matchHunkWithScope(
      current,
      oldBlock,
      newBlock,
      hunk.header,
      lastAppliedEndOffset,
      hunks.slice(hIdx + 1),
      explicitAnchorOffset,
      explicitAnchorStartOffset,
    );
    if (!match.ok) {
      throw new Error(formatPatchHunkFailure(filePath, hIdx, current, oldLines, hunk, match));
    }
    if (!hasChanges) {
      // Pure context-only anchor hunk (0 `-`, 0 `+`): advance cursor without mutating file
      // and mark an explicit anchor so the immediately following hunk resolves its first
      // occurrence inside this anchored scope.
      lastAppliedEndOffset = match.index + match.length;
      explicitAnchorStartOffset = match.index;
      explicitAnchorOffset = match.index + match.length;
      stagesUsed.push('context_anchor');
      continue;
    }
    current = current.slice(0, match.index) + match.replacement + current.slice(match.index + match.length);
    lastAppliedEndOffset = match.index + match.replacement.length;
    explicitAnchorOffset = 0;
    explicitAnchorStartOffset = 0;
    stagesUsed.push(match.stage);
  }

  return { content: current, stagesUsed };
}

async function executeApplyPatch(pathGuard, input) {
  const patchText = input?.patch ?? input?.input ?? input?.diff;
  const ops = parseCodexPatch(patchText);

  // Phase 1: Validate ALL paths and compute ALL mutations in memory (atomic pre-check).
  // Maintain an in-memory virtual file overlay so multiple `*** Update File` / `Add File`
  // blocks targeting the SAME path in one patch compose cleanly instead of overwriting each other.
  const pathKeyOf = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const virtualFiles = new Map(); // pathKey -> { exists: boolean, content: string }
  const plan = [];
  for (const op of ops) {
    const resolvedPath = await pathGuard.assertPathAllowed(op.filePath, 'file_path');
    const key = pathKeyOf(resolvedPath);

    if (op.type === 'add') {
      virtualFiles.set(key, { exists: true, content: op.content });
      plan.push({ type: 'add', resolvedPath, content: op.content });
      continue;
    }

    if (op.type === 'delete') {
      const overlay = virtualFiles.get(key);
      if (overlay) {
        if (!overlay.exists) throw new Error(`Cannot delete missing file: ${resolvedPath}`);
      } else {
        let stat;
        try {
          stat = await fs.promises.stat(resolvedPath);
        } catch (err) {
          throw new Error(`Cannot delete missing file: ${resolvedPath}`);
        }
        if (stat.isDirectory()) {
          throw new Error(`Cannot delete directory via apply_patch: ${resolvedPath}`);
        }
      }
      virtualFiles.set(key, { exists: false, content: '' });
      plan.push({ type: 'delete', resolvedPath });
      continue;
    }

    if (op.type === 'update') {
      let originalText;
      const overlay = virtualFiles.get(key);
      if (overlay) {
        if (!overlay.exists) {
          throw new Error(`File not found for patch update: ${resolvedPath}`);
        }
        originalText = overlay.content;
      } else {
        let rawBuf;
        try {
          rawBuf = await fs.promises.readFile(resolvedPath);
        } catch (err) {
          throw new Error(`File not found for patch update: ${resolvedPath}`);
        }
        const probeLen = Math.min(rawBuf.length, 1024);
        for (let b = 0; b < probeLen; b += 1) {
          if (rawBuf[b] === 0) throw new Error(`Cannot patch binary file: ${resolvedPath}`);
        }
        originalText = rawBuf.toString('utf8');
      }
      const { content: nextContent, stagesUsed } = applyHunksToContent(resolvedPath, originalText, op.hunks);
      const targetPath = op.moveTo
        ? await pathGuard.assertPathAllowed(op.moveTo, 'move_to')
        : resolvedPath;
      const targetKey = pathKeyOf(targetPath);
      if (targetKey !== key) {
        virtualFiles.set(key, { exists: false, content: '' });
      }
      virtualFiles.set(targetKey, { exists: true, content: nextContent });
      plan.push({ type: 'update', resolvedPath, targetPath, content: nextContent, stagesUsed });
    }
  }

  // Phase 2: Commit validated operations to disk.
  const summary = [];
  const writtenPaths = [];
  for (const step of plan) {
    if (step.type === 'add') {
      await fs.promises.mkdir(path.dirname(step.resolvedPath), { recursive: true });
      await fs.promises.writeFile(step.resolvedPath, step.content, 'utf8');
      summary.push(`A ${step.resolvedPath}`);
      writtenPaths.push(step.resolvedPath);
    } else if (step.type === 'delete') {
      await fs.promises.unlink(step.resolvedPath);
      summary.push(`D ${step.resolvedPath}`);
    } else if (step.type === 'update') {
      await fs.promises.mkdir(path.dirname(step.targetPath), { recursive: true });
      await fs.promises.writeFile(step.targetPath, step.content, 'utf8');
      writtenPaths.push(step.targetPath);
      if (step.targetPath !== step.resolvedPath) {
        await fs.promises.unlink(step.resolvedPath);
        summary.push(`R ${step.resolvedPath} -> ${step.targetPath}`);
      } else {
        const fuzzy = step.stagesUsed.filter((s) => !s.startsWith('exact') && s !== 'line_ending' && s !== 'context_anchor' && s !== 'append');
        summary.push(`M ${step.targetPath}${fuzzy.length ? ` (fuzzy: ${[...new Set(fuzzy)].join(',')})` : ''}`);
      }
    }
  }

  const workspaceRoot = typeof pathGuard?.getAllowedRoots === 'function' ? pathGuard.getAllowedRoots()[0] : undefined;
  const diagnostics = await runPostEditDiagnostics(writtenPaths, { workspaceRoot });
  return `Patch applied successfully (${summary.length} file operation${summary.length === 1 ? '' : 's'}):\n${summary.join('\n')}${diagnostics}`;
}

// ============================================================================
// Claude Code SDK PreToolUse tolerant Edit normalizer
// ============================================================================
// Claude CLI's built-in `Edit` tool only performs strict literal matching.
// When placed after `permissionHook` in `PreToolUse`, this hook transparently
// resolves CRLF / trailing-space / indentation / whitespace / block-anchor
// mismatches via `findUniqueReplacementMatch` and supplies closest real lines
// via `additionalContext` when a hunk is genuinely absent.

const MAX_HOOK_EDIT_FILE_BYTES = 5 * 1024 * 1024;

function createClaudeTolerantEditHook() {
  return {
    matcher: 'Edit',
    hooks: [
      async (input) => {
        try {
          if (!input || input.tool_name !== 'Edit') return { continue: true };
          const ti = input.tool_input;
          if (!ti || typeof ti !== 'object' || ti.replace_all === true) return { continue: true };
          const filePath = typeof ti.file_path === 'string' ? ti.file_path.trim() : '';
          const oldStr = typeof ti.old_string === 'string' ? ti.old_string : '';
          const newStr = typeof ti.new_string === 'string' ? ti.new_string : '';
          if (!filePath || !oldStr || oldStr === newStr) return { continue: true };

          let stat;
          try {
            stat = await fs.promises.stat(filePath);
          } catch {
            return { continue: true };
          }
          if (!stat.isFile() || stat.size === 0 || stat.size > MAX_HOOK_EDIT_FILE_BYTES) {
            return { continue: true };
          }

          const rawBuf = await fs.promises.readFile(filePath);
          const probeLen = Math.min(rawBuf.length, 512);
          for (let b = 0; b < probeLen; b += 1) {
            if (rawBuf[b] === 0) return { continue: true };
          }
          const content = rawBuf.toString('utf8');

          // Exact literal match already exists -> pass straight through to Claude CLI.
          if (content.includes(oldStr)) return { continue: true };

          const match = findUniqueReplacementMatch(content, oldStr, newStr);
          if (match.ok) {
            const exactOld = content.slice(match.index, match.index + match.length);
            return {
              continue: true,
              hookSpecificOutput: {
                hookEventName: 'PreToolUse',
                updatedInput: {
                  ...ti,
                  old_string: exactOld,
                  new_string: match.replacement,
                },
              },
            };
          }

          if (match.reason === 'not_found') {
            const oldLines = oldStr.replace(/\r\n/g, '\n').split('\n');
            const closest = findClosestHunkCandidates(content, oldLines, 1);
            if (closest.length > 0) {
              const snippet = closest[0].snippet.slice(0, 750);
              return {
                continue: true,
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  additionalContext: `Closest actual lines in ${path.basename(filePath)} around line ${closest[0].lineNumber} (copy exact lines if Edit fails):\n${snippet}`,
                },
              };
            }
          }
        } catch {
          // Never block or crash native Edit on hook errors.
        }
        return { continue: true };
      },
    ],
  };
}

module.exports = {
  APPLY_PATCH_TOOL_DEF,
  stripReadFileLinePrefixes,
  findUniqueReplacementMatch,
  parseCodexPatch,
  applyHunksToContent,
  executeApplyPatch,
  createClaudeTolerantEditHook,
};
