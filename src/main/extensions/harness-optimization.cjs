'use strict';

// Agent Harness efficiency & reliability upgrades for ShineAI's OpenAI-compatible
// AgentLoop, ContextManager, and ApiClient:
//
// 1. Cache-preserving age-tiered tool-result compaction + superseded read_file pruning:
//    Prevents O(N^2) token explosions (10M-18M tokens on 30-turn coding/animation tasks)
//    by compacting stale tool results outside the recent 3-round working window at turn
//    boundaries or step-checkpoints (32KB stale pressure), preserving 85-95% KV-cache hits.
// 2. Shell output noise sanitization:
//    Strips ANSI escape sequences and carriage-return progress-bar spam from bash outputs
//    before storing them in context (leaving read_file / edit_file / code outputs untouched).
// 3. Conflict-free parallel tool wave scheduling:
//    Runs read-only calls and writes to distinct files concurrently, while placing ordering
//    barriers around same-file edits and shell/side-effecting calls (`write_file` -> `bash`).
// 4. Smart prompt cache_control enablement:
//    Enables ephemeral prompt caching for Anthropic/OpenRouter/Claude endpoints without
//    triggering 400 fallback roundtrips on strict OpenAI/DeepSeek/MiniMax/Gemini endpoints.

const path = require('node:path');
const { parseToolArgumentsJson } = require('./tool-json-repair.cjs');
const { offloadOversizedOutput, isAlreadyOffloaded } = require('./tool-output-offload.cjs');

const SINGLE_RESULT_HARD_LIMIT = 10000;
const SINGLE_RESULT_KEEP_HEAD = 4500;
const SINGLE_RESULT_KEEP_TAIL = 1800;

const KEEP_RECENT_TOOL_ROUNDS = 3;
const STALE_TOOL_THRESHOLD = 1500;
const STALE_TOOL_KEEP_HEAD = 500;
const STALE_TOOL_KEEP_TAIL = 350;
const STALE_PRESSURE_CHARS = 32000;

const COMPACTED_STUB_MARKERS = [
  'earlier tool output compacted:',
  'superseded by a later read/edit/write',
  'characters truncated; kept head',
];

const SHELL_TOOL_NAMES = new Set(['bash', 'shell', 'localShellCall', 'run_command']);

const READ_ONLY_BATCH_TOOLS = new Set([
  'read_file',
  'glob',
  'grep',
  'repo_map',
  'view_image',
  'web_search',
  'search_skills',
  'search_mcp_tools',
  'list_mcp_servers',
  'list_agents',
  'get_agent_status',
  'get_agent_output',
  'list_sessions',
  'get_session_summary',
  'search_sessions',
  'list_providers',
  'memory_recall',
  'memory_list',
  'library_list',
  'library_search',
  'library_read',
]);

const FILE_WRITE_BATCH_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'create_file',
  'shineai_write_file',
  'shineai_edit_file',
  'shineai_create_file',
]);

const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

function sanitizeToolOutputForContext(toolName, content, options = null) {
  if (typeof content !== 'string' || !content) return content;
  const name = String(toolName || '').trim();
  let cleaned = content;
  if (SHELL_TOOL_NAMES.has(name)) {
    cleaned = cleaned.replace(ANSI_OSC_RE, '').replace(ANSI_CSI_RE, '');

    // Collapse carriage-return progress-bar overwrites (e.g. "10%\r50%\r100%\n")
    // while preserving standard CRLF ("\r\n") line endings.
    if (cleaned.includes('\r')) {
      cleaned = cleaned.replace(/\r\n/g, '\n');
      if (cleaned.includes('\r')) {
        cleaned = cleaned
          .split('\n')
          .map((line) => {
            if (!line.includes('\r')) return line;
            const parts = line.split('\r');
            for (let i = parts.length - 1; i >= 0; i -= 1) {
              if (parts[i].length > 0) return parts[i];
            }
            return '';
          })
          .join('\n');
      }
    }

    cleaned = cleaned.replace(/\n{4,}/g, '\n\n\n');
  }

  if (options && (options.sessionId || options.offload === true) && cleaned.length > SINGLE_RESULT_HARD_LIMIT) {
    const off = offloadOversizedOutput(cleaned, {
      toolName: name,
      sessionId: options.sessionId,
      toolCallId: options.toolCallId,
      hardLimit: SINGLE_RESULT_HARD_LIMIT,
      keepHead: SINGLE_RESULT_KEEP_HEAD,
      keepTail: SINGLE_RESULT_KEEP_TAIL,
    });
    return off.content;
  }

  return cleaned;
}

function isCompactedToolStub(content) {
  if (typeof content !== 'string' || !content) return false;
  return COMPACTED_STUB_MARKERS.some((marker) => content.includes(marker));
}

function normalizeTargetPath(rawPath, workingDirectory) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return '';
  try {
    const trimmed = rawPath.trim();
    const resolved = workingDirectory && typeof workingDirectory === 'string' && workingDirectory.trim() && !path.isAbsolute(trimmed)
      ? path.resolve(workingDirectory.trim(), trimmed)
      : path.resolve(trimmed);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  } catch {
    return rawPath.trim().toLowerCase();
  }
}

function extractCallMeta(toolCall, workingDirectory) {
  const name = String(toolCall?.function?.name || toolCall?.name || '').trim();
  const rawArgs = toolCall?.function?.arguments ?? toolCall?.arguments ?? '';
  let args = null;
  if (rawArgs && typeof rawArgs === 'object') {
    args = rawArgs;
  } else if (typeof rawArgs === 'string' && rawArgs.trim()) {
    try {
      args = parseToolArgumentsJson(rawArgs);
    } catch {
      const pathMatch = rawArgs.match(/"(?:file_path|filePath|path)"\s*:\s*"([^"]+)"/);
      if (pathMatch) args = { file_path: pathMatch[1] };
    }
  }
  let rawPath = args?.file_path ?? args?.filePath ?? args?.path ?? '';
  if (!rawPath && name === 'apply_patch') {
    const patchText = typeof args?.patch === 'string' ? args.patch : (typeof rawArgs === 'string' ? rawArgs : '');
    const patchMatch = patchText.match(/^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s*(.+)$/m);
    if (patchMatch?.[1]) rawPath = patchMatch[1].trim();
  }
  const normPath = normalizeTargetPath(rawPath, workingDirectory);
  const readRangeKey = name === 'read_file' && normPath
    ? `${normPath}\0${args?.offset ?? ''}\0${args?.limit ?? ''}`
    : '';
  return {
    id: toolCall?.id || '',
    name,
    rawPath: typeof rawPath === 'string' ? rawPath : '',
    normPath,
    readRangeKey,
  };
}

function truncateSingleOversized(text) {
  if (typeof text !== 'string' || text.length <= SINGLE_RESULT_HARD_LIMIT) return text;
  const head = text.slice(0, SINGLE_RESULT_KEEP_HEAD);
  const tail = text.slice(text.length - SINGLE_RESULT_KEEP_TAIL);
  const omitted = text.length - SINGLE_RESULT_KEEP_HEAD - SINGLE_RESULT_KEEP_TAIL;
  return `${head}\n\n... [${omitted} characters truncated; kept head ${SINGLE_RESULT_KEEP_HEAD} + tail ${SINGLE_RESULT_KEEP_TAIL} chars] ...\n\n${tail}`;
}

function compactStaleToolContent(text, meta) {
  if (typeof text !== 'string' || text.length <= STALE_TOOL_THRESHOLD) return text;
  if (isCompactedToolStub(text)) return text;
  const head = text.slice(0, STALE_TOOL_KEEP_HEAD);
  const tail = text.slice(text.length - STALE_TOOL_KEEP_TAIL);
  const omitted = text.length - STALE_TOOL_KEEP_HEAD - STALE_TOOL_KEEP_TAIL;
  const label = meta?.name ? `${meta.name}${meta.rawPath ? `(${path.basename(meta.rawPath)})` : ''}` : 'tool';
  let offloadRef = '';
  if (isAlreadyOffloaded(text)) {
    const m = text.match(/output saved to:\s*([^\s\]]+)/);
    if (m && m[1]) offloadRef = `; full output still on disk at ${m[1]}`;
  }
  return `${head}\n\n... [earlier tool output compacted: ${omitted} chars omitted from ${label}${offloadRef}; re-read or re-run if full detail is needed] ...\n\n${tail}`;
}

function buildToolRoundIndex(messages, workingDirectory) {
  const callMetaById = new Map();
  let toolRoundCount = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg?.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      const roundIdx = toolRoundCount++;
      for (const tc of msg.tool_calls) {
        const meta = extractCallMeta(tc, workingDirectory);
        if (meta.id) {
          callMetaById.set(meta.id, { ...meta, roundIdx, msgIndex: i });
        }
      }
    }
  }

  // Track the latest round that read or mutated each file so earlier reads can be marked superseded.
  const latestOpByFile = new Map();
  const latestReadByRange = new Map();
  for (const meta of callMetaById.values()) {
    if (!meta.normPath) continue;
    if (meta.name === 'edit_file' || meta.name === 'write_file' || meta.name === 'apply_patch' || meta.name === 'shineai_edit_file' || meta.name === 'shineai_write_file') {
      const prev = latestOpByFile.get(meta.normPath) ?? -1;
      if (meta.roundIdx > prev) latestOpByFile.set(meta.normPath, meta.roundIdx);
    } else if (meta.name === 'read_file' && meta.readRangeKey) {
      const prev = latestReadByRange.get(meta.readRangeKey) ?? -1;
      if (meta.roundIdx > prev) latestReadByRange.set(meta.readRangeKey, meta.roundIdx);
    }
  }

  return { callMetaById, toolRoundCount, latestOpByFile, latestReadByRange };
}

function isSupersededRead(meta, latestOpByFile, latestReadByRange) {
  if (!meta || meta.name !== 'read_file' || !meta.normPath) return false;
  const latestWriteRound = latestOpByFile.get(meta.normPath);
  if (latestWriteRound !== undefined && latestWriteRound > meta.roundIdx) return true;
  const latestSameReadRound = meta.readRangeKey ? latestReadByRange.get(meta.readRangeKey) : undefined;
  if (latestSameReadRound !== undefined && latestSameReadRound > meta.roundIdx) return true;
  return false;
}

/**
 * Cache-preserving smart tool result compaction.
 *
 * - Always protects the latest `keepRecentRounds` (default 3) tool-call rounds at full fidelity
 *   (only bounding single huge blobs > 10KB).
 * - Outside the recent window, compacts stale bulky tool outputs (> 1.5KB) and superseded
 *   file reads ONLY when:
 *     (a) `freezePrefix` is false (turn boundary / preTurnCompact), OR
 *     (b) accumulated stale tool output crosses `stalePressureChars` (default 32KB),
 *         signaling `shouldCommitCheckpoint: true` so the caller can commit the compacted
 *         prefix once and enjoy 100% KV-cache hits for the next ~8-10 rounds.
 */
function compressToolResultsSmart(messages, options = {}) {
  const list = Array.isArray(messages) ? messages : [];
  if (list.length === 0) {
    return { messages: [], changed: false, stalePrunedCount: 0, savedChars: 0, shouldCommitCheckpoint: false };
  }

  const freezePrefix = Boolean(options.freezePrefix);
  const keepRecentRounds = Number.isFinite(options.keepRecentRounds) ? options.keepRecentRounds : KEEP_RECENT_TOOL_ROUNDS;
  const stalePressureChars = Number.isFinite(options.stalePressureChars) ? options.stalePressureChars : STALE_PRESSURE_CHARS;

  const { callMetaById, toolRoundCount, latestOpByFile, latestReadByRange } = buildToolRoundIndex(list, options.workingDirectory);
  const recentCutoffRound = Math.max(0, toolRoundCount - keepRecentRounds);

  // Measure stale tool bloat outside the protected recent window.
  let staleCandidateChars = 0;
  for (const msg of list) {
    if (msg?.role !== 'tool' || typeof msg.content !== 'string') continue;
    if (isCompactedToolStub(msg.content)) continue;
    const meta = msg.tool_call_id ? callMetaById.get(msg.tool_call_id) : null;
    const isOld = meta ? meta.roundIdx < recentCutoffRound : toolRoundCount > keepRecentRounds;
    const superseded = isSupersededRead(meta, latestOpByFile, latestReadByRange);
    if (superseded && msg.content.length > 600) {
      staleCandidateChars += msg.content.length;
    } else if (isOld && msg.content.length > STALE_TOOL_THRESHOLD) {
      staleCandidateChars += msg.content.length;
    }
  }

  const allowStalePrune = !freezePrefix || staleCandidateChars >= stalePressureChars;

  let changed = false;
  let stalePrunedCount = 0;
  let savedChars = 0;
  const out = new Array(list.length);

  for (let i = 0; i < list.length; i += 1) {
    const msg = list[i];
    if (msg?.role !== 'tool' || typeof msg.content !== 'string') {
      out[i] = msg;
      continue;
    }

    const original = msg.content;
    const meta = msg.tool_call_id ? callMetaById.get(msg.tool_call_id) : null;
    const isOld = meta ? meta.roundIdx < recentCutoffRound : toolRoundCount > keepRecentRounds;
    const superseded = isSupersededRead(meta, latestOpByFile, latestReadByRange);
    let nextContent = original;

    if (allowStalePrune && superseded && original.length > 600 && !isCompactedToolStub(original)) {
      const label = meta?.rawPath ? path.basename(meta.rawPath) : 'file';
      nextContent = `[Earlier read_file(${label}) superseded by a later read/edit/write in this conversation; ${original.length} chars omitted]`;
      stalePrunedCount += 1;
    } else if (allowStalePrune && isOld && original.length > STALE_TOOL_THRESHOLD && !isCompactedToolStub(original)) {
      nextContent = compactStaleToolContent(original, meta);
      stalePrunedCount += 1;
    } else if (original.length > SINGLE_RESULT_HARD_LIMIT) {
      nextContent = truncateSingleOversized(original);
    }

    if (nextContent !== original) {
      changed = true;
      savedChars += Math.max(0, original.length - nextContent.length);
      out[i] = { ...msg, content: nextContent };
    } else {
      out[i] = msg;
    }
  }

  // Commit whenever stale pruning actually occurred (including turn-boundary Round 1)
  // so Round 2+ with freezePrefix=true sees the identical pruned prefix and keeps KV-cache hot.
  const shouldCommitCheckpoint = allowStalePrune && stalePrunedCount > 0;

  return {
    messages: out,
    changed,
    stalePrunedCount,
    savedChars,
    shouldCommitCheckpoint,
    staleCandidateChars,
  };
}

/**
 * Commits compacted tool contents onto `contextManager.messages` in place when a
 * step-checkpoint fires, so subsequent rounds keep a stable KV-cache prefix.
 */
function commitCompactedToolContents(contextManager, compactedMessages) {
  if (!contextManager || !Array.isArray(contextManager.messages) || !Array.isArray(compactedMessages)) {
    return 0;
  }
  const byId = new Map();
  for (const msg of compactedMessages) {
    if (msg?.role === 'tool' && msg.tool_call_id && typeof msg.content === 'string') {
      byId.set(msg.tool_call_id, msg.content);
    }
  }
  let updated = 0;
  for (let i = 0; i < contextManager.messages.length; i += 1) {
    const m = contextManager.messages[i];
    if (m?.role === 'tool' && m.tool_call_id && typeof m.content === 'string') {
      const next = byId.get(m.tool_call_id);
      if (typeof next === 'string' && next.length < m.content.length) {
        contextManager.messages[i] = { ...m, content: next };
        updated += 1;
      }
    }
  }
  if (updated > 0 && typeof contextManager.syncCompactArtifactMessages === 'function') {
    contextManager.syncCompactArtifactMessages();
  }
  return updated;
}

/**
 * Classifies a tool call for safe parallel wave execution:
 * - 'read': read-only tool, safe to parallelize freely with adjacent reads.
 * - 'write': file edit/write with known path, safe to parallelize with distinct files.
 * - 'serial': shell/MCP/mutating tool, forms an ordering barrier.
 */
function classifyToolCallForWave(toolCall, workingDirectory) {
  const meta = extractCallMeta(toolCall, workingDirectory);
  if (READ_ONLY_BATCH_TOOLS.has(meta.name)) {
    return { kind: 'read', pathKey: meta.normPath, name: meta.name };
  }
  if (FILE_WRITE_BATCH_TOOLS.has(meta.name) && meta.normPath) {
    return { kind: 'write', pathKey: meta.normPath, name: meta.name };
  }
  return { kind: 'serial', pathKey: '', name: meta.name };
}

function planToolExecutionWaves(toolCalls, workingDirectory) {
  const list = Array.isArray(toolCalls) ? toolCalls : [];
  const waves = [];
  let current = null;

  for (let i = 0; i < list.length; i += 1) {
    const tc = list[i];
    const cls = classifyToolCallForWave(tc, workingDirectory);
    const entry = { toolCall: tc, index: i, ...cls };

    if (cls.kind === 'read') {
      if (current && current.kind === 'read') {
        current.items.push(entry);
      } else {
        current = { kind: 'read', items: [entry] };
        waves.push(current);
      }
      continue;
    }

    if (cls.kind === 'write') {
      if (current && current.kind === 'write' && !current.paths.has(cls.pathKey)) {
        current.paths.add(cls.pathKey);
        current.items.push(entry);
      } else {
        current = { kind: 'write', paths: new Set([cls.pathKey]), items: [entry] };
        waves.push(current);
      }
      continue;
    }

    // Serial barrier (`bash`, MCP, unknown side-effect tool)
    current = null;
    waves.push({ kind: 'serial', items: [entry] });
  }

  return waves;
}

async function runToolBatchSmart(toolCalls, maxConcurrency, executeOne, isAborted, options = {}) {
  const waves = planToolExecutionWaves(toolCalls, options?.workingDirectory);
  const limit = Math.max(1, Number.isFinite(maxConcurrency) ? Math.floor(maxConcurrency) : 8);

  for (const wave of waves) {
    if (typeof isAborted === 'function' && isAborted()) return;
    if (wave.items.length === 1 || wave.kind === 'serial') {
      for (const item of wave.items) {
        if (typeof isAborted === 'function' && isAborted()) return;
        await executeOne(item.toolCall, item.index);
      }
      continue;
    }

    let cursor = 0;
    const workerCount = Math.min(limit, wave.items.length);
    const worker = async () => {
      for (;;) {
        if (typeof isAborted === 'function' && isAborted()) return;
        const pos = cursor++;
        if (pos >= wave.items.length) return;
        const item = wave.items[pos];
        await executeOne(item.toolCall, item.index);
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }
}

/**
 * Enables Anthropic-style `cache_control: { type: "ephemeral" }` only when talking to
 * endpoints/models known to support it (OpenRouter, Anthropic-compat, Claude models on
 * compatible relays). Strict OpenAI / DeepSeek / MiniMax / Gemini gateways use automatic
 * prefix caching and reject `cache_control`, so keep it disabled there to avoid 400 retries.
 */
function shouldEnableCacheControl(baseUrl, model) {
  const url = String(baseUrl || '').trim().toLowerCase();
  const mdl = String(model || '').trim().toLowerCase();
  if (!url && !mdl) return false;

  if (/(?:^https?:\/\/)?(?:[^/]*\.)?(?:openrouter\.ai|anthropic\.com)(?:\/|:|$)/i.test(url)) {
    return true;
  }
  if (/\/anthropic(?:\/|$)/i.test(url)) {
    return true;
  }

  // Known strict OpenAI-schema / auto-cache providers where `cache_control` triggers HTTP 400
  if (/(?:api\.openai\.com|api\.deepseek\.com|api\.minimaxi?\.com|generativelanguage\.googleapis\.com|dashscope\.aliyuncs\.com|ark\.cn-beijing\.volces\.com|open\.bigmodel\.cn|api\.moonshot\.cn)/i.test(url)) {
    return false;
  }

  if (/\bclaude(?:[-_.\s/]|$)/i.test(mdl)) {
    return true;
  }
  return false;
}

/**
 * Resolves known modern flagship model context windows so ContextManager does not
 * prematurely compact 200K–1M models (GPT-5, Gemini 2.5/3, MiniMax M4, Claude 4/5,
 * DeepSeek V3/Reasoner, Qwen3) at the legacy 128K fallback.
 */
function resolveModelContextWindow(model) {
  const m = String(model || '').trim().toLowerCase();
  if (!m) return null;
  if (/gemini[-_.\s/]?(?:4|3|2\.5|2\.0|1\.5)(?:[-_.\s/]|$)/.test(m)) return 1_000_000;
  if (/(?:^|[/_\-.\s])gpt[-_.]?5\b/.test(m)) return 400_000;
  if (/grok/.test(m)) return 256_000;
  if (/minimax[-_.\s/]?(?:01|m4|m2|m1)\b/.test(m)) return 200_000;
  if (/claude/.test(m) || /(?:^|[/_\-.\s])o[1-9](?:[-_.]|$)/.test(m)) return 200_000;
  if (/deepseek[-_.\s/]?v4(?:[-_.\s/]|$)/i.test(m)) return 1_000_000;
  if (/deepseek[-_.\s/]?(?:reasoner|r1|v3|chat)\b/.test(m)) return 131_072;
  if (/qwen[-_.]?(?:3|2\.5)\b/.test(m)) return 131_072;
  return null;
}

/**
 * Resolves high-budget default maxOutputTokens for modern reasoning/flagship models whose
 * provider-prefixed or dated IDs (e.g. `deepseek-v4-1-flash-1214-261214`) miss exact prefix
 * tables and would otherwise fall back to 32K, truncating tool-call JSON after long thinking.
 */
function resolveModelMaxOutputTokens(model) {
  const m = String(model || '').trim().toLowerCase();
  if (!m) return null;
  if (/deepseek[-_.\s/]?v4(?:[-_.\s/]|$)/i.test(m)) return 65_536;
  if (/deepseek[-_.\s/]?(?:reasoner|r1)\b/i.test(m)) return 65_536;
  if (/gemini[-_.\s/]?(?:4|3|2\.5)(?:[-_.\s/]|$)/i.test(m)) return 65_536;
  if (/qwen[-_.]?3(?:\.5)?(?:[-_.]|$)/i.test(m)) return 65_536;
  return null;
}

const DEFAULT_FIRST_BYTE_TIMEOUT_MS = 120_000;
const REASONING_FIRST_BYTE_TIMEOUT_MS = 240_000;
const DEEP_REASONING_EFFORTS = new Set(['high', 'xhigh', 'max']);
const DEEP_REASONING_MODEL_RE = /(?:gemini[-_.\s/]?4|reasoner|\br1\b|thinking|codex|(?:^|[/_\-.\s])o[134](?:[-_.]|$))/i;

/**
 * Computes the adaptive HTTP response-header (first-byte) timeout for OpenAI-compatible
 * requests. Deep reasoning modes (`high`/`xhigh`/`max`) and buffered reasoning relays
 * routinely think for 2-3 minutes before emitting headers on large single-shot generations;
 * bumping their default from 120s to 240s avoids premature aborts & duplicate retries.
 */
function resolveFirstByteTimeoutMs({ model, reasoningEffort, configuredTimeout, explicitTimeout } = {}) {
  const explicit = Number(explicitTimeout);
  if (Number.isFinite(explicit) && explicit > 0) return Math.round(explicit);

  const configured = Number(configuredTimeout);
  if (Number.isFinite(configured) && configured > 0 && configured !== DEFAULT_FIRST_BYTE_TIMEOUT_MS) {
    return Math.round(configured);
  }

  const eff = String(reasoningEffort || '').trim().toLowerCase();
  const mdl = String(model || '').trim();
  if (DEEP_REASONING_EFFORTS.has(eff)) return REASONING_FIRST_BYTE_TIMEOUT_MS;
  if (eff !== 'low' && eff !== 'none' && eff !== 'off' && DEEP_REASONING_MODEL_RE.test(mdl)) {
    return REASONING_FIRST_BYTE_TIMEOUT_MS;
  }
  return DEFAULT_FIRST_BYTE_TIMEOUT_MS;
}

/**
 * Parses HTTP 400 error text when an upstream gateway rejects a high `max_tokens` limit
 * (e.g. `max_tokens must be in [1, 32768]` or `cannot exceed 65536`) and returns a safe cap.
 */
function extractMaxTokensCapFromError(errMessage, currentMaxTokens) {
  const text = String(errMessage || '');
  if (!/max_(?:completion_)?tokens/i.test(text)) return null;
  const cur = Number(currentMaxTokens) || 0;
  if (cur <= 4096) return null;

  const patterns = [
    /\[\s*\d+\s*,\s*(\d{4,7})\s*\]/,
    /(?:<=|at most|cannot exceed|exceeds? (?:the )?(?:maximum|max)(?: of)?|maximum(?: allowed)?(?: is|:)?|max(?:imum)? value(?: is|:)?|less than or equal to)\s*(\d{4,7})/i,
    /between\s+\d+\s+and\s+(\d{4,7})/i,
  ];
  for (const re of patterns) {
    const match = text.match(re);
    if (match) {
      const cap = Number(match[1]);
      if (Number.isFinite(cap) && cap >= 4096 && cap < cur) {
        return cap;
      }
    }
  }
  if (/invalid|range|exceed|too large|out of range|must be/i.test(text)) {
    return Math.max(8192, Math.floor(cur / 2));
  }
  return null;
}

function isEllipsisPlaceholderText(text) {
  return /^(?:\.{2,6}|…+|。{2,6}|···)$/.test(String(text || '').trim());
}

module.exports = {
  SINGLE_RESULT_HARD_LIMIT,
  KEEP_RECENT_TOOL_ROUNDS,
  STALE_TOOL_THRESHOLD,
  STALE_PRESSURE_CHARS,
  READ_ONLY_BATCH_TOOLS,
  FILE_WRITE_BATCH_TOOLS,
  sanitizeToolOutputForContext,
  isCompactedToolStub,
  compressToolResultsSmart,
  commitCompactedToolContents,
  classifyToolCallForWave,
  planToolExecutionWaves,
  runToolBatchSmart,
  shouldEnableCacheControl,
  resolveModelContextWindow,
  resolveModelMaxOutputTokens,
  DEFAULT_FIRST_BYTE_TIMEOUT_MS,
  REASONING_FIRST_BYTE_TIMEOUT_MS,
  resolveFirstByteTimeoutMs,
  extractMaxTokensCapFromError,
  isEllipsisPlaceholderText,
};
