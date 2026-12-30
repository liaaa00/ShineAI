import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Wires Track C streaming smoothness into `src/renderer/assets/index-0LVJEr5c.js`
// while keeping `patchRendererPerf`, `patchSessionFeedbackRenderer`,
// `patchCodexErrorGuardRenderer`, and `dual-session-fluency.test.mjs` 100% green:
// 1. Frame-aligned (`requestAnimationFrame`) delta flushing via `dev-stream-smooth.mjs`.
// 2. Top-level Markdown block memoization (`MemoMarkdownChunk` + `splitMarkdownBlocks`)
//    so completed prefix blocks stay frozen during streaming and only the active tail re-parses.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const M_IMPORT = '/* shine-stream-smooth-import */';
const M_FLUSH_STATE = '/* shine-stream-smooth-state */';
const M_FLUSH_CLEAR1 = '/* shine-stream-smooth-clear1 */';
const M_FLUSH_CLEAR2 = '/* shine-stream-smooth-clear2 */';
const M_FLUSH_SCHED = '/* shine-stream-smooth-sched */';
const M_MD_MEMO = '/* shine-stream-smooth-md-memo */';
const M_MD_BODY = '/* shine-stream-smooth-md-body */';
const M_MD_NO_MID_HLJS = '/* shine-stream-smooth-md-no-mid-hljs */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Stream smooth renderer anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchStreamSmoothRenderer(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Import smooth streaming helpers
    [
      'import { shouldAcceptSessionEvent, resolveAdaptiveDeltaFlushDelay } from "./dev-stream-isolation.mjs";',
      `import { shouldAcceptSessionEvent, resolveAdaptiveDeltaFlushDelay } from "./dev-stream-isolation.mjs";\n${M_IMPORT}import { scheduleSmoothDeltaFlush, clearSmoothDeltaFlush, splitMarkdownBlocks } from "./dev-stream-smooth.mjs";`,
      M_IMPORT,
      'import dev-stream-smooth.mjs',
    ],
    // 2. Track last delta flush timestamp alongside _deltaFlushTimer
    [
      'let _deltaFlushTimer = null;',
      `let _deltaFlushTimer = null;\n${M_FLUSH_STATE}let _lastDeltaFlushAt = 0;`,
      M_FLUSH_STATE,
      '_lastDeltaFlushAt state',
    ],
    // 3. Cancel rAF/timer handle in single-session flush
    [
      `    if (_pendingConversationDeltas.size === 0 && _deltaFlushTimer) {\n      clearTimeout(_deltaFlushTimer);\n      _deltaFlushTimer = null;\n    }`,
      `    if (_pendingConversationDeltas.size === 0 && _deltaFlushTimer) {\n      ${M_FLUSH_CLEAR1}clearSmoothDeltaFlush(_deltaFlushTimer);\n      _deltaFlushTimer = null;\n    }`,
      M_FLUSH_CLEAR1,
      'clearSmoothDeltaFlush in single-session flush',
    ],
    // 4. Cancel rAF/timer handle and record timestamp in batch flush
    [
      `  const flushPendingConversationDeltas = () => {\n    if (_deltaFlushTimer) {\n      clearTimeout(_deltaFlushTimer);\n      _deltaFlushTimer = null;\n    }`,
      `  const flushPendingConversationDeltas = () => {\n    if (_deltaFlushTimer) {\n      ${M_FLUSH_CLEAR2}clearSmoothDeltaFlush(_deltaFlushTimer);\n      _deltaFlushTimer = null;\n    }\n    _lastDeltaFlushAt = Date.now();`,
      M_FLUSH_CLEAR2,
      'clearSmoothDeltaFlush in flushPendingConversationDeltas',
    ],
    // 5. Schedule delta flush with rAF alignment when visible (preserves resolveAdaptiveDeltaFlushDelay)
    [
      `    if (!_deltaFlushTimer) {\n      const delayMs = resolveAdaptiveDeltaFlushDelay({\n        activeStreamCount: get2().streamingSessions.size,\n        isHidden: typeof document !== "undefined" && document.hidden\n      });\n      _deltaFlushTimer = setTimeout(() => {\n        flushPendingConversationDeltas();\n      }, delayMs);\n    }`,
      `    if (!_deltaFlushTimer) {\n      const __streamCount = get2().streamingSessions.size;\n      const __isHidden = typeof document !== "undefined" && document.hidden;\n      const delayMs = resolveAdaptiveDeltaFlushDelay({\n        activeStreamCount: __streamCount,\n        isHidden: __isHidden\n      });\n      ${M_FLUSH_SCHED}_deltaFlushTimer = scheduleSmoothDeltaFlush(() => {\n        flushPendingConversationDeltas();\n      }, {\n        activeStreamCount: __streamCount,\n        isHidden: __isHidden,\n        fallbackDelayMs: delayMs,\n        lastFlushAt: _lastDeltaFlushAt\n      });\n    }`,
      M_FLUSH_SCHED,
      'scheduleSmoothDeltaFlush in queueConversationDelta',
    ],
    // 6. Define React.memo Markdown chunk helper right above MarkdownRenderer
    [
      'const EMPTY_REHYPE_PLUGINS = [];',
      `${M_MD_MEMO}const MemoMarkdownChunk = React$1.memo(function MemoMarkdownChunk({ content: blockContent, remarkPlugins: rp, rehypePlugins: rhp, components: comps, urlTransform: ut }) {\n  return jsxRuntimeExports.jsx(Markdown, {\n    urlTransform: ut,\n    remarkPlugins: rp,\n    rehypePlugins: rhp,\n    components: comps,\n    children: blockContent\n  });\n});\nconst EMPTY_REHYPE_PLUGINS = [];`,
      M_MD_MEMO,
      'MemoMarkdownChunk component definition',
    ],
    // 7. Split long Markdown into memoized stable prefix chunks + active tail chunk
    [
      `  const markdownBody = reactExports.useMemo(() => jsxRuntimeExports.jsx(Markdown, {\n    urlTransform: chatImageUrlTransform,\n    remarkPlugins: remarkPlugins$2,\n    rehypePlugins: activeRehypePlugins,\n    components: markdownComponents2,\n    children: normalizedContent\n  }), [markdownComponents2, normalizedContent, activeRehypePlugins]);`,
      `  ${M_MD_BODY}const markdownBlocks = reactExports.useMemo(() => splitMarkdownBlocks(normalizedContent), [normalizedContent]);\n  const markdownBody = reactExports.useMemo(() => {\n    const lastIdx = markdownBlocks.length - 1;\n    return jsxRuntimeExports.jsx(jsxRuntimeExports.Fragment, {\n      children: markdownBlocks.map((blockText, idx) => jsxRuntimeExports.jsx(MemoMarkdownChunk, {\n        content: blockText,\n        remarkPlugins: remarkPlugins$2,\n        rehypePlugins: idx === lastIdx ? activeRehypePlugins : rehypePlugins$1,\n        components: markdownComponents2,\n        urlTransform: chatImageUrlTransform\n      }, idx))\n    });\n  }, [markdownBlocks, markdownComponents2, activeRehypePlugins]);`,
      M_MD_BODY,
      'MarkdownRenderer block-level memoization',
    ],
    // 8. Never run synchronous rehype-highlight on sealed prefix chunks while streaming long content
    [
      '        rehypePlugins: idx === lastIdx ? activeRehypePlugins : rehypePlugins$1,',
      `        ${M_MD_NO_MID_HLJS}rehypePlugins: activeRehypePlugins,`,
      M_MD_NO_MID_HLJS,
      'Keep activeRehypePlugins across all chunks during streaming to avoid mid-stream highlight.js jank',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchStreamSmoothFiles(baseRoot = root) {
  const rendPath = path.join(baseRoot, 'src/renderer/assets/index-0LVJEr5c.js');
  const res = patchStreamSmoothRenderer(fs.readFileSync(rendPath, 'utf8'));
  if (res.changed) fs.writeFileSync(rendPath, res.source, 'utf8');
  return res.changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(patchStreamSmoothFiles() ? 'patched stream smooth renderer' : 'already patched');
}
