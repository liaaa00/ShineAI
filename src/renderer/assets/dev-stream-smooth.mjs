/**
 * Smooth streaming utilities for the renderer:
 * 1. Frame-aligned delta flush scheduling (`scheduleSmoothDeltaFlush` / `clearSmoothDeltaFlush`):
 *    aligns visible streaming store updates with `requestAnimationFrame` on a smooth
 *    ~30fps cadence (or throttled rAF when multiple streams run concurrently), while
 *    keeping background/hidden tabs on low-overhead `setTimeout`.
 * 2. Conservative top-level Markdown block splitter (`splitMarkdownBlocks`):
 *    partitions long Markdown responses at safe top-level blank-line boundaries
 *    (never inside open code fences, math blocks, indented continuations, or contiguous
 *    lists, and bailing out safely if cross-block link/footnote definitions exist) so
 *    React.memo can freeze completed prefix blocks during streaming and only re-parse
 *    the active trailing block.
 */

const SINGLE_STREAM_MIN_INTERVAL_MS = 50;
const MULTI_STREAM_MIN_INTERVAL_MS = 100;
const BLOCK_SPLIT_MIN_LENGTH = 600;
const TARGET_CHUNK_MIN_CHARS = 360;

/**
 * Schedule a pending conversation delta flush aligned to display refresh frames
 * when visible, falling back to `setTimeout` when hidden or in non-browser tests.
 *
 * @param {() => void} flushFn
 * @param {object} [options]
 * @param {number} [options.activeStreamCount=1]
 * @param {boolean} [options.isHidden=false]
 * @param {number} [options.fallbackDelayMs=60]
 * @param {number} [options.lastFlushAt=0]
 * @param {() => number} [options.now]
 * @param {(cb: () => void, ms: number) => any} [options.setTimeoutFn]
 * @param {(id: any) => void} [options.clearTimeoutFn]
 * @param {(cb: () => void) => any} [options.requestAnimationFrameFn]
 * @param {(id: any) => void} [options.cancelAnimationFrameFn]
 * @returns {{ timerId: any, rafId: any, cancelled: boolean, cancel: () => void }}
 */
export function scheduleSmoothDeltaFlush(flushFn, options = {}) {
  const {
    activeStreamCount = 1,
    isHidden = false,
    fallbackDelayMs = 60,
    lastFlushAt = 0,
    now = () => Date.now(),
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    requestAnimationFrameFn = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null,
    cancelAnimationFrameFn = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null,
  } = options;

  const handle = {
    timerId: null,
    rafId: null,
    cancelled: false,
    cancel() {
      if (handle.cancelled) return;
      handle.cancelled = true;
      if (handle.timerId !== null) {
        clearTimeoutFn(handle.timerId);
        handle.timerId = null;
      }
      if (handle.rafId !== null && cancelAnimationFrameFn) {
        cancelAnimationFrameFn(handle.rafId);
        handle.rafId = null;
      }
    },
  };

  const runFlush = () => {
    if (handle.cancelled) return;
    handle.timerId = null;
    handle.rafId = null;
    flushFn();
  };

  // Background tabs or headless test environments without rAF: keep plain timer.
  if (isHidden || !requestAnimationFrameFn) {
    handle.timerId = setTimeoutFn(runFlush, Math.max(0, Number(fallbackDelayMs) || 0));
    return handle;
  }

  const targetInterval = activeStreamCount >= 2
    ? MULTI_STREAM_MIN_INTERVAL_MS
    : SINGLE_STREAM_MIN_INTERVAL_MS;
  const elapsed = lastFlushAt > 0 ? Math.max(0, now() - lastFlushAt) : targetInterval;
  const waitMs = Math.max(0, targetInterval - elapsed);

  const enqueueRaf = () => {
    if (handle.cancelled) return;
    handle.timerId = null;
    handle.rafId = requestAnimationFrameFn(runFlush);
  };

  if (waitMs <= 8) {
    handle.rafId = requestAnimationFrameFn(runFlush);
  } else {
    handle.timerId = setTimeoutFn(enqueueRaf, waitMs);
  }
  return handle;
}

/**
 * Cancel a handle returned by `scheduleSmoothDeltaFlush` (also safe for legacy numeric timeout IDs).
 *
 * @param {any} handle
 * @param {(id: any) => void} [clearTimeoutFn]
 */
export function clearSmoothDeltaFlush(handle, clearTimeoutFn = clearTimeout) {
  if (!handle) return;
  if (typeof handle === 'object' && typeof handle.cancel === 'function') {
    handle.cancel();
    return;
  }
  clearTimeoutFn(handle);
}

const REF_LINK_OR_FOOTNOTE_RE = /^\s{0,3}\[[^\]]+\]:\s*\S/;
const HTML_BLOCK_OPEN_RE = /^\s{0,3}<(?:details|table|div|section|article|aside|figure|svg)\b/i;
const LIST_ITEM_RE = /^\s{0,3}(?:[-*+]|\d+[.)])\s+/;
const INDENTED_CONTINUATION_RE = /^(?: {2,}|\t)\S/;
const FENCE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})/;

function hasUnsafeCrossBlockConstructs(lines) {
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!inFence) {
      const openMatch = line.match(FENCE_OPEN_RE);
      if (openMatch) {
        inFence = true;
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        continue;
      }
      if (REF_LINK_OR_FOOTNOTE_RE.test(line) || HTML_BLOCK_OPEN_RE.test(line)) {
        return true;
      }
    } else {
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }
  return false;
}

/**
 * Conservatively split long Markdown content into coarse, stable top-level blocks
 * so already-closed prefix blocks stay memoized while trailing tokens stream in.
 *
 * Guarantees:
 * - Always returns a non-empty array of strings whose concatenation (`\n\n`) preserves
 *   identical top-level Markdown structure.
 * - Never splits inside an open fenced code block or `$$` display math block.
 * - Never splits contiguous list items or indented list continuations.
 * - Bails out to `[text]` for short text or when cross-block link/footnote/HTML blocks exist.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {number} [options.minTotalLength=600]
 * @param {number} [options.minChunkChars=360]
 * @returns {string[]}
 */
export function splitMarkdownBlocks(text, options = {}) {
  if (typeof text !== 'string' || !text) return [''];
  const minTotal = options.minTotalLength ?? BLOCK_SPLIT_MIN_LENGTH;
  const minChunk = options.minChunkChars ?? TARGET_CHUNK_MIN_CHARS;
  if (text.length < minTotal) return [text];

  const lines = text.split('\n');
  if (lines.length < 4 || hasUnsafeCrossBlockConstructs(lines)) {
    return [text];
  }

  const chunks = [];
  let currentLines = [];
  let currentChars = 0;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inMath = false;
  let lastNonEmptyLine = '';
  let chunkClosedFence = false;

  const findNextNonEmpty = (startIdx) => {
    for (let j = startIdx; j < lines.length; j += 1) {
      if (lines[j].trim() !== '') return lines[j];
    }
    return '';
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!inFence) {
      const openMatch = line.match(FENCE_OPEN_RE);
      if (openMatch) {
        inFence = true;
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        currentLines.push(line);
        currentChars += line.length + 1;
        lastNonEmptyLine = line;
        continue;
      }

      if (/^\s{0,3}\$\$\s*$/.test(line)) {
        inMath = !inMath;
        currentLines.push(line);
        currentChars += line.length + 1;
        lastNonEmptyLine = line;
        continue;
      }

      // Check safe top-level blank-line boundary
      if (trimmed === '' && !inMath && currentLines.length > 0) {
        const nextLine = findNextNonEmpty(i + 1);
        const continuingList = (LIST_ITEM_RE.test(lastNonEmptyLine) || INDENTED_CONTINUATION_RE.test(lastNonEmptyLine))
          && LIST_ITEM_RE.test(nextLine);
        const indentedContinuation = INDENTED_CONTINUATION_RE.test(nextLine);
        const continuingQuote = /^\s{0,3}>/.test(lastNonEmptyLine) && /^\s{0,3}>/.test(nextLine);
        const continuingTable = lastNonEmptyLine.includes('|') && nextLine.includes('|');

        const canSplit = Boolean(nextLine)
          && !continuingList
          && !indentedContinuation
          && !continuingQuote
          && !continuingTable
          && (currentChars >= minChunk || chunkClosedFence);

        if (canSplit) {
          const sealed = currentLines.join('\n').trimEnd();
          if (sealed) {
            chunks.push(sealed);
            currentLines = [];
            currentChars = 0;
            chunkClosedFence = false;
            lastNonEmptyLine = '';
            // Skip any extra consecutive blank lines before the next block
            while (i + 1 < lines.length && lines[i + 1].trim() === '') i += 1;
            continue;
          }
        }
      }

      currentLines.push(line);
      currentChars += line.length + 1;
      if (trimmed !== '') lastNonEmptyLine = line;
    } else {
      currentLines.push(line);
      currentChars += line.length + 1;
      if (trimmed !== '') lastNonEmptyLine = line;
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        chunkClosedFence = true;
      }
    }
  }

  const tail = currentLines.join('\n').trimStart();
  if (tail) {
    chunks.push(tail);
  }
  return chunks.length > 0 ? chunks : [text];
}
