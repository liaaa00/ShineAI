'use strict';

// Repairs third-party Anthropic-compatible /v1/messages SSE streams that:
// 1. Concatenate multiple JSON objects into one tool_use block's input_json_delta
//    (e.g. `{"file_path":"a.md"}{"file_path":"b.md"}` or parallel `Write` calls).
// 2. Prepend/append spurious empty `{}` objects (e.g. `{}{"query":"..."}`).
// 3. Emit raw unescaped control characters (newline/tab/CR) inside JSON string values.
// 4. Reuse a content_block index without emitting `content_block_stop` first.
//
// Used both by the legacy JS CLI fetch preload shim AND by `claude-sse-proxy.cjs`
// (which works with the native `claude.exe` binary in `@anthropic-ai/claude-agent-sdk >= 0.3.x`).

const {
  findCompleteJsonEnd,
  splitConcatenatedJsonObjects,
  repairMalformedJsonString,
  isEmptyJsonObject,
  isTrailingJsonNoise,
  resolveToolUsePayloads,
} = require('./tool-json-repair.cjs');

function isMessagesUrl(input) {
  try {
    const raw = typeof input === 'string' ? input : input?.url;
    if (!raw) return false;
    return /\/(?:v1\/)?messages\/?$/i.test(new URL(raw).pathname);
  } catch {
    return false;
  }
}

class AnthropicToolJsonSseRepairer {
  constructor(options = {}) {
    this.indexOffset = 0;
    this.blocks = new Map(); // origIndex -> block state
    this.sawMessageStop = false;
    this.onRepair = typeof options.onRepair === 'function' ? options.onRepair : null;
    this.onUnrepairable = typeof options.onUnrepairable === 'function' ? options.onUnrepairable : null;
  }

  hasCompletedMessage() {
    return this.sawMessageStop && !this.hasOpenBufferedToolBlock();
  }

  _outIndex(origIndex) {
    const b = this.blocks.get(origIndex);
    return b ? b.outIndex : origIndex + this.indexOffset;
  }

  _formatEvent(eventName, payload) {
    return `event: ${eventName || payload.type}\ndata: ${JSON.stringify(payload)}\n\n`;
  }

  hasOpenBufferedToolBlock() {
    for (const block of this.blocks.values()) {
      if (block.isToolUse && !block.closed) return true;
    }
    return false;
  }

  _closeToolBlock(block) {
    if (!block || !block.isToolUse || block.closed) return '';
    block.closed = true;

    let out = '';
    const raw = block.partialJson;
    if (!raw.trim()) {
      if (block.seedInput) {
        out += this._formatEvent('content_block_delta', {
          type: 'content_block_delta',
          index: block.outIndex,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.seedInput) },
        });
      }
      out += this._formatEvent('content_block_stop', {
        type: 'content_block_stop',
        index: block.outIndex,
      });
      return out;
    }

    let resolved = resolveToolUsePayloads(raw);
    if (!resolved.payloads) {
      // If a relay concatenated one or more complete tool calls followed by a truncated tail,
      // rescue the complete objects onto their own blocks and isolate the truncated tail onto
      // a trailing block so only the incomplete call needs a retry.
      const repairedForSplit = repairMalformedJsonString(raw) || raw;
      const partialSplit = splitConcatenatedJsonObjects(repairedForSplit);
      const rescued = (partialSplit.objects || []).filter((o) => !isEmptyJsonObject(o));
      if (rescued.length > 0 && partialSplit.remainder && /\S/.test(partialSplit.remainder)) {
        const remTrim = partialSplit.remainder.trim();
        const strippedEmpty = (partialSplit.objects || []).length - rescued.length;
        if (isTrailingJsonNoise(remTrim)) {
          resolved = {
            payloads: rescued,
            repaired: true,
            reason: 'partial_split_dropped_noise',
            strippedEmpty,
          };
        } else if (remTrim.startsWith('{')) {
          resolved = {
            payloads: [...rescued, remTrim],
            repaired: true,
            reason: 'partial_split_rescue',
            strippedEmpty,
          };
        } else {
          // Stray trailing non-JSON tag/text (e.g. `</tool_call>`) after complete tool object(s):
          // drop it instead of spawning a phantom broken second tool_use block.
          resolved = {
            payloads: rescued,
            repaired: true,
            reason: 'partial_split_dropped_junk',
            strippedEmpty,
          };
        }
      }
    }
    if (!resolved.payloads) {
      if (this.onUnrepairable) {
        try {
          this.onUnrepairable({
            toolName: block.name,
            toolId: block.id,
            originalLen: raw.length,
            tail: raw.slice(-160),
            error: resolved.error || 'JSON parse failed',
            likelyTruncated: Boolean(resolved.likelyTruncated),
          });
        } catch {}
      }
      out += this._formatEvent('content_block_delta', {
        type: 'content_block_delta',
        index: block.outIndex,
        delta: { type: 'input_json_delta', partial_json: raw },
      });
      out += this._formatEvent('content_block_stop', {
        type: 'content_block_stop',
        index: block.outIndex,
      });
      return out;
    }

    if (resolved.repaired && this.onRepair) {
      try {
        this.onRepair({
          toolName: block.name,
          toolId: block.id,
          originalLen: raw.length,
          splitCount: resolved.payloads.length,
          strippedEmpty: resolved.strippedEmpty || 0,
          reason: resolved.reason,
        });
      } catch {}
    }

    // First object emits onto the already-started block.
    out += this._formatEvent('content_block_delta', {
      type: 'content_block_delta',
      index: block.outIndex,
      delta: { type: 'input_json_delta', partial_json: resolved.payloads[0] },
    });
    out += this._formatEvent('content_block_stop', {
      type: 'content_block_stop',
      index: block.outIndex,
    });

    // Any additional split objects get fresh tool_use blocks with shifted indices.
    for (let k = 1; k < resolved.payloads.length; k++) {
      this.indexOffset += 1;
      block.splitCount += 1;
      block.outIndex += 1;
      const newId = `${block.id}_s${block.splitCount}`;
      out += this._formatEvent('content_block_start', {
        type: 'content_block_start',
        index: block.outIndex,
        content_block: { type: 'tool_use', id: newId, name: block.name, input: {} },
      });
      out += this._formatEvent('content_block_delta', {
        type: 'content_block_delta',
        index: block.outIndex,
        delta: { type: 'input_json_delta', partial_json: resolved.payloads[k] },
      });
      out += this._formatEvent('content_block_stop', {
        type: 'content_block_stop',
        index: block.outIndex,
      });
    }

    return out;
  }

  flushOpenBlocks() {
    let out = '';
    for (const block of this.blocks.values()) {
      if (block.isToolUse && !block.closed) {
        out += this._closeToolBlock(block);
      }
    }
    return out;
  }

  processEvent(eventName, rawData) {
    if (!rawData || rawData === '[DONE]') {
      return `event: ${eventName || 'message'}\ndata: ${rawData}\n\n`;
    }
    let payload;
    try {
      payload = JSON.parse(rawData);
    } catch {
      return (eventName ? `event: ${eventName}\n` : '') + `data: ${rawData}\n\n`;
    }

    const type = payload?.type;
    if (type === 'content_block_start' && typeof payload.index === 'number') {
      const origIndex = payload.index;
      let prefix = '';
      // Some relays reuse an index without sending content_block_stop first.
      const prev = this.blocks.get(origIndex);
      if (prev && prev.isToolUse && !prev.closed) {
        prefix += this._closeToolBlock(prev);
        this.indexOffset += 1;
      }

      const outIndex = origIndex + this.indexOffset;
      const cb = payload.content_block;
      const isToolUse = cb?.type === 'tool_use';
      let seedInput = null;
      let emittedCb = cb;
      if (isToolUse && cb.input && typeof cb.input === 'object' && Object.keys(cb.input).length > 0) {
        seedInput = cb.input;
        emittedCb = { ...cb, input: {} };
      }

      this.blocks.set(origIndex, {
        isToolUse,
        id: cb?.id || `toolu_split_${origIndex}`,
        name: cb?.name || 'Read',
        partialJson: '',
        seedInput,
        splitCount: 0,
        outIndex,
        closed: false,
      });

      const nextPayload =
        outIndex !== origIndex || emittedCb !== cb
          ? { ...payload, index: outIndex, content_block: emittedCb }
          : payload;
      return prefix + this._formatEvent(eventName || type, nextPayload);
    }

    if (type === 'content_block_delta' && typeof payload.index === 'number') {
      const origIndex = payload.index;
      const block = this.blocks.get(origIndex);
      if (!block || !block.isToolUse || payload.delta?.type !== 'input_json_delta') {
        const outIndex = this._outIndex(origIndex);
        if (outIndex !== origIndex) payload = { ...payload, index: outIndex };
        return this._formatEvent(eventName || type, payload);
      }

      const chunk = typeof payload.delta.partial_json === 'string' ? payload.delta.partial_json : '';
      block.partialJson += chunk;
      // Hold tool_use JSON deltas until content_block_stop so leading `{}` or
      // multi-chunk concatenated objects can be repaired cleanly before emission.
      return '';
    }

    if (type === 'content_block_stop' && typeof payload.index === 'number') {
      const origIndex = payload.index;
      const block = this.blocks.get(origIndex);
      if (block && block.isToolUse) {
        return this._closeToolBlock(block);
      }
      const outIndex = this._outIndex(origIndex);
      if (outIndex !== origIndex) payload = { ...payload, index: outIndex };
      return this._formatEvent(eventName || type, payload);
    }

    if (type === 'message_delta' || type === 'message_stop') {
      const prefix = this.flushOpenBlocks();
      if (type === 'message_stop') this.sawMessageStop = true;
      return prefix + this._formatEvent(eventName || type, payload);
    }

    return this._formatEvent(eventName || type, payload);
  }
}

function createSseRepairTransformStream(options = {}) {
  const repairer = new AnthropicToolJsonSseRepairer(options);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let textBuffer = '';

  function drainCompleteEvents(controller) {
    textBuffer = textBuffer.replace(/\r\n/g, '\n');
    let sepIdx;
    while ((sepIdx = textBuffer.indexOf('\n\n')) !== -1) {
      const frame = textBuffer.slice(0, sepIdx);
      textBuffer = textBuffer.slice(sepIdx + 2);
      if (!frame.trim()) continue;
      let eventName = '';
      const dataLines = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (!dataLines.length) {
        controller.enqueue(encoder.encode(frame + '\n\n'));
        continue;
      }
      const repaired = repairer.processEvent(eventName, dataLines.join('\n'));
      if (repaired) controller.enqueue(encoder.encode(repaired));
    }
  }

  return new TransformStream({
    transform(chunk, controller) {
      textBuffer += decoder.decode(chunk, { stream: true });
      drainCompleteEvents(controller);
    },
    flush(controller) {
      textBuffer += decoder.decode();
      drainCompleteEvents(controller);
      const pending = repairer.flushOpenBlocks();
      if (pending) controller.enqueue(encoder.encode(pending));
      if (textBuffer.trim()) {
        controller.enqueue(encoder.encode(textBuffer));
      }
    },
  });
}

function installToolJsonSseShim(host = globalThis) {
  const originalFetch = host.fetch;
  if (typeof originalFetch !== 'function' || originalFetch.__shineToolJsonSsePatched) return;
  const wrapped = async function shineToolJsonSseFetch(input, init) {
    const response = await originalFetch.apply(this, arguments);
    try {
      if (
        response &&
        response.body &&
        typeof response.body.pipeThrough === 'function' &&
        isMessagesUrl(input) &&
        String(response.headers?.get?.('content-type') || '').toLowerCase().includes('text/event-stream')
      ) {
        const transformedBody = response.body.pipeThrough(createSseRepairTransformStream());
        return new Response(transformedBody, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      }
    } catch {
      // Never break streaming if SSE wrapping fails.
    }
    return response;
  };
  wrapped.__shineToolJsonSsePatched = true;
  host.fetch = wrapped;
}

// Only auto-patch globalThis.fetch when explicitly preloaded into a child Node CLI process
// via `-r .../claude-tool-json-shim.cjs` with SHINEAI_PRELOAD_TOOL_JSON_SHIM=1; never mutate
// the Electron main process's globalThis.fetch merely from `require()`.
if (process.env.SHINEAI_PRELOAD_TOOL_JSON_SHIM === '1' && typeof globalThis.fetch === 'function') {
  installToolJsonSseShim(globalThis);
}

module.exports = {
  AnthropicToolJsonSseRepairer,
  splitConcatenatedJsonObjects,
  repairMalformedJsonString,
  resolveToolUsePayloads,
  createSseRepairTransformStream,
  installToolJsonSseShim,
};
