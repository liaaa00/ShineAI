'use strict';

// Unified, conservative JSON repair for LLM tool-call arguments across:
// - Claude SDK SSE proxy / fetch shim (`claude-tool-json-shim.cjs`, `claude-sse-proxy.cjs`)
// - OpenAI-compatible AgentLoop & AIRouter (`src/main/index.js`)
// - Web LLM tool bridge (`web-llm-tools.cjs`)
//
// Repairs only unambiguous syntax mistakes without inventing missing code:
// 1. Raw ASCII control characters (0x00..0x1f, e.g. literal newline/tab) inside string values.
// 2. Invalid backslash escapes inside string values (e.g. Windows paths `C:\Users\...`, regex `\s`).
// 3. Trailing commas before `}` or `]` outside string values.
// 4. Concatenated JSON objects (`{"a":1}{"b":2}`) and spurious empty `{}` prefixes/suffixes.
// 5. Double-escaped JSON payloads (`{\"file_path\":\"a.txt\"}`) and JSON-encoded string wrappers.
// 6. Accidental markdown code-fence wrappers (```json ... ```).

const VALID_JSON_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);

function findCompleteJsonEnd(str) {
  let i = 0;
  while (i < str.length && /\s/.test(str[i])) i += 1;
  if (i >= str.length) return -1;
  const open = str[i];
  if (open !== '{' && open !== '[') return -1;
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (; i < str.length; i += 1) {
    const ch = str[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === open) {
      depth += 1;
    } else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function splitConcatenatedJsonObjects(buffer) {
  const objects = [];
  let rest = String(buffer || '');
  while (true) {
    if (objects.length > 0 && /^\s*,\s*[\[{]/.test(rest)) {
      rest = rest.replace(/^\s*,\s*/, '');
    }
    const end = findCompleteJsonEnd(rest);
    if (end === -1) break;
    const head = rest.slice(0, end).trim();
    const tail = rest.slice(end);
    if (!/\S/.test(tail)) {
      if (!objects.length) return { objects: null, remainder: '' };
      try {
        JSON.parse(head);
      } catch {
        return { objects, remainder: rest };
      }
      return { objects: [...objects, head], remainder: '' };
    }
    try {
      JSON.parse(head);
    } catch {
      return { objects: null, remainder: String(buffer || '') };
    }
    objects.push(head);
    rest = tail;
  }
  if (objects.length > 0) {
    return { objects, remainder: rest };
  }
  return { objects: null, remainder: String(buffer || '') };
}

function repairMalformedJsonString(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  let out = '';
  let inString = false;
  let modified = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (!inString) {
      if (ch === '"') {
        inString = true;
        out += ch;
        continue;
      }
      if (ch === ',') {
        let k = i + 1;
        while (k < raw.length && /\s/.test(raw[k])) k += 1;
        if (raw[k] === '}' || raw[k] === ']') {
          modified = true;
          continue;
        }
      }
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }

    if (ch === '\\') {
      const next = raw[i + 1];
      if (next === undefined) {
        out += '\\\\';
        modified = true;
        continue;
      }
      if (VALID_JSON_ESCAPES.has(next)) {
        out += '\\' + next;
        i += 1;
        continue;
      }
      if (next === 'u' && /^[0-9a-fA-F]{4}/.test(raw.slice(i + 2, i + 6))) {
        out += raw.slice(i, i + 6);
        i += 5;
        continue;
      }
      // Invalid escape (e.g. `C:\Users\...` or regex `\s`, `\d`): double the backslash.
      out += '\\\\';
      modified = true;
      continue;
    }

    const code = raw.charCodeAt(i);
    if (code < 0x20) {
      modified = true;
      if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (ch === '\b') out += '\\b';
      else if (ch === '\f') out += '\\f';
      else out += '\\u' + code.toString(16).padStart(4, '0');
      continue;
    }

    out += ch;
  }

  return modified ? out : null;
}

function isEmptyJsonObject(str) {
  return typeof str === 'string' && /^\{\s*\}$/.test(str.trim());
}

function isTrailingJsonNoise(str) {
  if (typeof str !== 'string') return false;
  const trimmed = str.trim();
  if (!trimmed) return false;
  return /^[\s}\]),;:`]+$/.test(trimmed);
}

function stripMarkdownFence(raw) {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/^(`{3,}|~{3,})[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n?\1$/);
  return match ? match[2].trim() : null;
}

function unescapeDoubleEscapedJson(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed.startsWith('{\\"') && !trimmed.startsWith('{\\n') && !trimmed.startsWith('[\\"')) {
    return null;
  }
  try {
    return JSON.parse('"' + trimmed.replace(/(^|[^\\])"/g, '$1\\"') + '"');
  } catch {
    return null;
  }
}

function isLikelyTruncatedJson(raw, errorMsg = '') {
  const text = String(raw || '').trim();
  if (!text) return false;
  if (/unterminated string|unexpected end/i.test(String(errorMsg || ''))) return true;
  if (text.length > 2000 && findCompleteJsonEnd(text) === -1) return true;
  return false;
}

function tryResolveSplit(text, reasonPrefix = '') {
  const split = splitConcatenatedJsonObjects(text);
  if (!split.objects || split.objects.length === 0) {
    return null;
  }
  const hasRemainder = /\S/.test(split.remainder);
  const droppedNoise = hasRemainder && isTrailingJsonNoise(split.remainder);
  if (hasRemainder && !droppedNoise) {
    return null;
  }
  const nonEmpty = split.objects.filter((o) => !isEmptyJsonObject(o));
  const payloads = nonEmpty.length > 0 ? nonEmpty : [split.objects[0]];
  const strippedEmpty = split.objects.length - payloads.length;
  const baseReason = payloads.length > 1
    ? 'split_concatenated'
    : droppedNoise
      ? 'stripped_trailing_noise'
      : 'stripped_empty_object';
  return {
    payloads,
    repaired: true,
    reason: reasonPrefix ? `${reasonPrefix}_${baseReason}` : baseReason,
    strippedEmpty,
    ...(droppedNoise ? { strippedNoise: split.remainder.trim() } : {}),
  };
}

function resolveToolUsePayloads(raw) {
  const source = String(raw ?? '');
  const trimmed = source.trim();
  if (!trimmed) return { payloads: null, repaired: false, reason: 'empty', likelyTruncated: false };

  // 0. Exact valid JSON (also unwrap JSON-encoded string wrapping a JSON object,
  //    or array-wrapped parallel tool call objects like `[{"file_path":"a"},{"file_path":"b"}]`).
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => item && typeof item === 'object' && !Array.isArray(item))) {
      const serialized = parsed.map((item) => JSON.stringify(item));
      const nonEmpty = serialized.filter((s) => !isEmptyJsonObject(s));
      const payloads = nonEmpty.length > 0 ? nonEmpty : [serialized[0]];
      return {
        payloads,
        repaired: true,
        reason: 'unwrapped_object_array',
        strippedEmpty: serialized.length - payloads.length,
      };
    }
    if (typeof parsed === 'string') {
      const inner = parsed.trim();
      if (inner.startsWith('{') || inner.startsWith('[')) {
        try {
          JSON.parse(inner);
          return { payloads: [inner], repaired: true, reason: 'unwrapped_json_string' };
        } catch {
          const innerRepaired = repairMalformedJsonString(inner);
          if (innerRepaired) {
            try {
              JSON.parse(innerRepaired);
              return { payloads: [innerRepaired], repaired: true, reason: 'unwrapped_and_repaired' };
            } catch {}
          }
        }
      }
    }
    return { payloads: [source], repaired: false, reason: 'valid' };
  } catch (firstErr) {
    // 1. Strip accidental markdown fence (```json ... ```)
    const unfenced = stripMarkdownFence(trimmed);
    if (unfenced) {
      try {
        JSON.parse(unfenced);
        return { payloads: [unfenced], repaired: true, reason: 'stripped_markdown_fence' };
      } catch {
        const splitFenced = tryResolveSplit(unfenced, 'unfenced');
        if (splitFenced) return splitFenced;
        const repairedFenced = repairMalformedJsonString(unfenced);
        if (repairedFenced) {
          try {
            JSON.parse(repairedFenced);
            return { payloads: [repairedFenced], repaired: true, reason: 'unfenced_and_repaired' };
          } catch {}
        }
      }
    }

    // 2. Split adjacent JSON objects (`{}{...}` or `{obj1}{obj2}`).
    const split = tryResolveSplit(source);
    if (split) return split;

    // 3. Repair raw control chars, unescaped Windows/regex backslashes, and trailing commas.
    const repairedStr = repairMalformedJsonString(source);
    if (repairedStr) {
      try {
        JSON.parse(repairedStr);
        return { payloads: [repairedStr], repaired: true, reason: 'repaired_syntax' };
      } catch {
        const splitRepaired = tryResolveSplit(repairedStr, 'repaired');
        if (splitRepaired) return splitRepaired;
      }
    }

    // 4. Recover double-escaped JSON (`{\"file_path\":\"a.txt\"}`).
    const unescaped = unescapeDoubleEscapedJson(trimmed);
    if (unescaped) {
      try {
        JSON.parse(unescaped);
        return { payloads: [unescaped], repaired: true, reason: 'unescaped_double_escaped' };
      } catch {
        const repairedUnescaped = repairMalformedJsonString(unescaped);
        if (repairedUnescaped) {
          try {
            JSON.parse(repairedUnescaped);
            return { payloads: [repairedUnescaped], repaired: true, reason: 'unescaped_and_repaired' };
          } catch {}
        }
      }
    }

    const errorMessage = firstErr instanceof Error ? firstErr.message : String(firstErr);
    return {
      payloads: null,
      repaired: false,
      reason: 'unrepairable',
      error: errorMessage,
      likelyTruncated: isLikelyTruncatedJson(trimmed, errorMessage),
    };
  }
}

function parseToolArgumentsJson(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  const text = String(raw);
  if (!text.trim()) return {};

  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === 'string' || (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => item && typeof item === 'object' && !Array.isArray(item)))) {
      const resolved = resolveToolUsePayloads(text);
      if (resolved.payloads && resolved.payloads.length > 0) {
        return JSON.parse(resolved.payloads[0]);
      }
    }
    return parsed;
  } catch (err) {
    const resolved = resolveToolUsePayloads(text);
    if (resolved.payloads && resolved.payloads.length > 0) {
      return JSON.parse(resolved.payloads[0]);
    }
    throw err;
  }
}

function formatToolJsonErrorHint(toolName, raw, err) {
  const errMsg = err instanceof Error ? err.message : String(err || '');
  const text = String(raw || '');
  const name = String(toolName || '').trim();
  const truncated = isLikelyTruncatedJson(text, errMsg);
  const isWriteLike = /^(write|write_file|create_file|edit|edit_file|apply_patch)$/i.test(name);
  const isBashLike = /^(bash|shell|run_command|localshellcall)$/i.test(name);
  if (isWriteLike) {
    return '\nHint: Output may have been truncated or contained unescaped quotes/backslashes. For large files, write a compact skeleton with Write first and fill sections incrementally with smaller Edit calls; use forward slashes (/) or escaped backslashes (\\\\) in Windows paths.';
  }
  if (truncated && isBashLike) {
    return '\nHint: The bash tool arguments JSON was truncated before closing (likely due to output length limits or an overly long chained command). Retry with a shorter, split shell command.';
  }
  if (truncated) {
    return '\nHint: The tool arguments JSON was truncated before closing. Retry with more concise arguments or split the operation into smaller calls.';
  }
  return '\nHint: Return a single valid JSON object; escape quotes, newlines (\\n), and Windows backslashes (\\\\) properly.';
}

module.exports = {
  VALID_JSON_ESCAPES,
  findCompleteJsonEnd,
  splitConcatenatedJsonObjects,
  repairMalformedJsonString,
  isEmptyJsonObject,
  isTrailingJsonNoise,
  stripMarkdownFence,
  unescapeDoubleEscapedJson,
  isLikelyTruncatedJson,
  resolveToolUsePayloads,
  parseToolArgumentsJson,
  formatToolJsonErrorHint,
};
