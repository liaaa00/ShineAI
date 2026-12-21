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
function findUniqueReplacementMatch(content, oldString, newString) {
  if (typeof content !== 'string' || typeof oldString !== 'string' || oldString.length === 0) {
    return { ok: false, reason: 'not_found', indices: [] };
  }

  const fileEol = detectLineEnding(content);

  // Stage 1: Exact verbatim match
  const exactHits = [];
  let pos = 0;
  while (pos <= content.length) {
    const idx = content.indexOf(oldString, pos);
    if (idx === -1) break;
    exactHits.push({ index: idx, length: oldString.length });
    pos = idx + oldString.length;
  }
  if (exactHits.length === 1) {
    return { ok: true, stage: 'exact', index: exactHits[0].index, length: exactHits[0].length, replacement: newString };
  }
  if (exactHits.length > 1) {
    return { ok: false, reason: 'multiple', stage: 'exact', indices: exactHits.map((h) => h.index) };
  }

  // Stage 2: Line-ending normalized match (CRLF <-> LF)
  const oldLines = oldString.replace(/\r\n/g, '\n').split('\n');
  const lineInfos = splitLinesWithOffsets(content);
  const N = oldLines.length;

  if (N > 0 && lineInfos.length >= N) {
    if (/\r?\n/.test(oldString)) {
      const eolHits = [];
      for (let i = 0; i <= lineInfos.length - N; i += 1) {
        let match = true;
        for (let j = 0; j < N; j += 1) {
          if (lineInfos[i + j].text !== oldLines[j]) {
            match = false;
            break;
          }
        }
        if (match) eolHits.push(sliceSpan(lineInfos, i, N));
      }
      if (eolHits.length === 1) {
        return {
          ok: true,
          stage: 'line_ending',
          index: eolHits[0].index,
          length: eolHits[0].length,
          replacement: normalizeEol(newString, fileEol),
        };
      }
      if (eolHits.length > 1) {
        return { ok: false, reason: 'multiple', stage: 'line_ending', indices: eolHits.map((h) => h.index) };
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
      if (match) trimEndHits.push({ startIdx: i, ...sliceSpan(lineInfos, i, N) });
    }
    if (trimEndHits.length === 1) {
      return {
        ok: true,
        stage: 'trim_trailing',
        index: trimEndHits[0].index,
        length: trimEndHits[0].length,
        replacement: normalizeEol(newString, fileEol),
      };
    }
    if (trimEndHits.length > 1) {
      return { ok: false, reason: 'multiple', stage: 'trim_trailing', indices: trimEndHits.map((h) => h.index) };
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
        if (match) indentHits.push({ startIdx: i, windowTexts, ...sliceSpan(lineInfos, i, N) });
      }
      if (indentHits.length === 1) {
        const hit = indentHits[0];
        return {
          ok: true,
          stage: 'indent_normalized',
          index: hit.index,
          length: hit.length,
          replacement: reindentReplacement(newString, oldLines, hit.windowTexts, fileEol),
        };
      }
      if (indentHits.length > 1) {
        return { ok: false, reason: 'multiple', stage: 'indent_normalized', indices: indentHits.map((h) => h.index) };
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
        if (match) trimmedHits.push({ startIdx: i, windowTexts, ...sliceSpan(lineInfos, i, N) });
      }
      if (trimmedHits.length === 1) {
        const hit = trimmedHits[0];
        return {
          ok: true,
          stage: 'line_trimmed',
          index: hit.index,
          length: hit.length,
          replacement: reindentReplacement(newString, oldLines, hit.windowTexts, fileEol),
        };
      }
      if (trimmedHits.length > 1) {
        return { ok: false, reason: 'multiple', stage: 'line_trimmed', indices: trimmedHits.map((h) => h.index) };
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
        if (match) normHits.push({ startIdx: i, windowTexts, ...sliceSpan(lineInfos, i, N) });
      }
      if (normHits.length === 1) {
        const hit = normHits[0];
        return {
          ok: true,
          stage: 'whitespace_normalized',
          index: hit.index,
          length: hit.length,
          replacement: reindentReplacement(newString, oldLines, hit.windowTexts, fileEol),
        };
      }
      if (normHits.length > 1) {
        return { ok: false, reason: 'multiple', stage: 'whitespace_normalized', indices: normHits.map((h) => h.index) };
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
          anchorCandidates.push({ startIdx: i, windowTexts, sim, ...sliceSpan(lineInfos, i, N) });
        }
      }
      if (anchorCandidates.length === 1) {
        const hit = anchorCandidates[0];
        return {
          ok: true,
          stage: 'block_anchor',
          index: hit.index,
          length: hit.length,
          replacement: reindentReplacement(newString, oldLines, hit.windowTexts, fileEol),
        };
      }
      if (anchorCandidates.length > 1) {
        return { ok: false, reason: 'multiple', stage: 'block_anchor', indices: anchorCandidates.map((h) => h.index) };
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
    'Prefer `apply_patch` when editing multiple files or multiple sections of a file in one turn.',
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

function matchHunkWithScope(current, oldBlock, newBlock, header, lastAppliedEndOffset) {
  // 1. Try full-file match first.
  const fullMatch = findUniqueReplacementMatch(current, oldBlock, newBlock);
  if (fullMatch.ok) return fullMatch;

  // 2. If ambiguous (multiple locations), try scoping by explicit `@@ <anchor>` header first.
  if (fullMatch.reason === 'multiple' && header && header.trim()) {
    const anchor = header.trim();
    const lineInfos = splitLinesWithOffsets(current);
    const headerHits = lineInfos.filter((li) => li.text.includes(anchor));
    if (headerHits.length === 1) {
      const sliceStart = headerHits[0].start;
      const scoped = findUniqueReplacementMatch(current.slice(sliceStart), oldBlock, newBlock);
      if (scoped.ok) {
        return { ...scoped, index: sliceStart + scoped.index, stage: `${scoped.stage}_anchored` };
      }
    }
  }

  // 3. If still ambiguous and a previous hunk already applied earlier in this same file,
  //    Codex patches are ordered top-to-bottom: a previous hunk can even introduce lines
  //    identical to a later hunk's target (e.g. swapping winding order across two functions).
  //    If searching strictly AFTER `lastAppliedEndOffset` finds a UNIQUE match, apply it safely.
  if (fullMatch.reason === 'multiple' && lastAppliedEndOffset > 0 && lastAppliedEndOffset < current.length) {
    let tailStart = lastAppliedEndOffset;
    if (current[tailStart] === '\r' && current[tailStart + 1] === '\n') tailStart += 2;
    else if (current[tailStart] === '\n') tailStart += 1;
    if (tailStart < current.length) {
      const tailMatch = findUniqueReplacementMatch(current.slice(tailStart), oldBlock, newBlock);
      if (tailMatch.ok) {
        return {
          ...tailMatch,
          index: tailStart + tailMatch.index,
          stage: `${tailMatch.stage}_sequential`,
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

  for (let hIdx = 0; hIdx < hunks.length; hIdx += 1) {
    const hunk = hunks[hIdx];
    const oldLines = [];
    const newLines = [];
    for (const item of hunk.lines) {
      if (item.tag === ' ') {
        oldLines.push(item.text);
        newLines.push(item.text);
      } else if (item.tag === '-') {
        oldLines.push(item.text);
      } else if (item.tag === '+') {
        newLines.push(item.text);
      }
    }
    if (oldLines.length === 0) {
      // Pure insertion at end of file
      const eol = detectLineEnding(current);
      const addition = newLines.join(eol);
      current = current.length === 0 ? addition : (current.endsWith('\n') ? current + addition : current + eol + addition);
      lastAppliedEndOffset = current.length;
      stagesUsed.push('append');
      continue;
    }
    const oldBlock = oldLines.join('\n');
    const newBlock = newLines.join('\n');
    const match = matchHunkWithScope(current, oldBlock, newBlock, hunk.header, lastAppliedEndOffset);
    if (!match.ok) {
      throw new Error(formatPatchHunkFailure(filePath, hIdx, current, oldLines, hunk, match));
    }
    current = current.slice(0, match.index) + match.replacement + current.slice(match.index + match.length);
    lastAppliedEndOffset = match.index + match.replacement.length;
    stagesUsed.push(match.stage);
  }

  return { content: current, stagesUsed };
}

async function executeApplyPatch(pathGuard, input) {
  const patchText = input?.patch ?? input?.input ?? input?.diff;
  const ops = parseCodexPatch(patchText);

  // Phase 1: Validate ALL paths and compute ALL mutations in memory (atomic pre-check).
  const plan = [];
  for (const op of ops) {
    const resolvedPath = await pathGuard.assertPathAllowed(op.filePath, 'file_path');

    if (op.type === 'add') {
      plan.push({ type: 'add', resolvedPath, content: op.content });
      continue;
    }

    if (op.type === 'delete') {
      let stat;
      try {
        stat = await fs.promises.stat(resolvedPath);
      } catch (err) {
        throw new Error(`Cannot delete missing file: ${resolvedPath}`);
      }
      if (stat.isDirectory()) {
        throw new Error(`Cannot delete directory via apply_patch: ${resolvedPath}`);
      }
      plan.push({ type: 'delete', resolvedPath });
      continue;
    }

    if (op.type === 'update') {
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
      const originalText = rawBuf.toString('utf8');
      const { content: nextContent, stagesUsed } = applyHunksToContent(resolvedPath, originalText, op.hunks);
      const targetPath = op.moveTo
        ? await pathGuard.assertPathAllowed(op.moveTo, 'move_to')
        : resolvedPath;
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
        const fuzzy = step.stagesUsed.filter((s) => s !== 'exact' && s !== 'line_ending');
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
  findUniqueReplacementMatch,
  parseCodexPatch,
  applyHunksToContent,
  executeApplyPatch,
  createClaudeTolerantEditHook,
};
