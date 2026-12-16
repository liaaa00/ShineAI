'use strict';

// Preloaded into the bundled @anthropic-ai/claude-agent-sdk Node child process.
// Repairs third-party Anthropic-compatible /v1/messages SSE streams that
// concatenate multiple JSON objects into one tool_use block's input_json_delta
// (e.g. `{"file_path":"a.md"}{"file_path":"b.md"}`), splitting them into
// valid separate tool_use blocks so Claude CLI does not fail with
// `InputValidationError: ... could not be parsed as JSON`.

function isMessagesUrl(input) {
  try {
    const raw = typeof input === 'string' ? input : input?.url;
    if (!raw) return false;
    return /\/v1\/messages$/i.test(new URL(raw).pathname);
  } catch {
    return false;
  }
}

// Find the index right after the first complete top-level JSON object/array in `str`,
// or -1 if the first object is still incomplete or invalid.
function findCompleteJsonEnd(str) {
  let i = 0;
  while (i < str.length && /\s/.test(str[i])) i++;
  if (i >= str.length) return -1;
  const open = str[i];
  if (open !== '{' && open !== '[') return -1;
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (; i < str.length; i++) {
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
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function splitConcatenatedJsonObjects(buffer) {
  const objects = [];
  let rest = buffer;
  while (true) {
    const end = findCompleteJsonEnd(rest);
    if (end === -1) break;
    const head = rest.slice(0, end).trim();
    const tail = rest.slice(end);
    // Only split if there is non-whitespace after this complete JSON object,
    // indicating a concatenated second object rather than a normal single object.
    if (!/\S/.test(tail)) {
      return { objects: objects.length ? [...objects, head] : null, remainder: '' };
    }
    try {
      JSON.parse(head);
    } catch {
      return { objects: null, remainder: buffer };
    }
    objects.push(head);
    rest = tail;
  }
  if (objects.length > 0) {
    return { objects, remainder: rest };
  }
  return { objects: null, remainder: buffer };
}

class AnthropicToolJsonSseRepairer {
  constructor() {
    this.indexOffset = 0;
    this.blocks = new Map(); // origIndex -> { isToolUse, id, name, partialJson, splitCount, outIndex }
  }

  _outIndex(origIndex) {
    const b = this.blocks.get(origIndex);
    return b ? b.outIndex : origIndex + this.indexOffset;
  }

  _formatEvent(eventName, payload) {
    return `event: ${eventName || payload.type}\ndata: ${JSON.stringify(payload)}\n\n`;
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
      const outIndex = origIndex + this.indexOffset;
      const cb = payload.content_block;
      const isToolUse = cb?.type === 'tool_use';
      this.blocks.set(origIndex, {
        isToolUse,
        id: cb?.id || `toolu_split_${origIndex}`,
        name: cb?.name || 'Read',
        partialJson: '',
        splitCount: 0,
        outIndex
      });
      if (outIndex !== origIndex) {
        payload = { ...payload, index: outIndex };
      }
      return this._formatEvent(eventName || type, payload);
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
      const combined = block.partialJson + chunk;
      const split = splitConcatenatedJsonObjects(combined);

      if (!split.objects) {
        block.partialJson = combined;
        const outIndex = block.outIndex;
        if (outIndex !== origIndex) payload = { ...payload, index: outIndex };
        return this._formatEvent(eventName || type, payload);
      }

      // We detected concatenated JSON objects like `{"file_path":"a"}{"file_path":"b"}`!
      let out = '';
      // Replace current block's remaining delta with the tail of the first object
      const firstObj = split.objects[0];
      const alreadySentLen = block.partialJson.length;
      const firstSuffix = firstObj.slice(Math.min(alreadySentLen, firstObj.length));
      if (firstSuffix) {
        out += this._formatEvent('content_block_delta', {
          type: 'content_block_delta',
          index: block.outIndex,
          delta: { type: 'input_json_delta', partial_json: firstSuffix }
        });
      }
      // Close the first tool_use block
      out += this._formatEvent('content_block_stop', {
        type: 'content_block_stop',
        index: block.outIndex
      });

      // Emit each subsequent complete object as its own tool_use block
      for (let k = 1; k < split.objects.length; k++) {
        this.indexOffset += 1;
        block.splitCount += 1;
        block.outIndex += 1;
        const newId = `${block.id}_s${block.splitCount}`;
        out += this._formatEvent('content_block_start', {
          type: 'content_block_start',
          index: block.outIndex,
          content_block: { type: 'tool_use', id: newId, name: block.name, input: {} }
        });
        out += this._formatEvent('content_block_delta', {
          type: 'content_block_delta',
          index: block.outIndex,
          delta: { type: 'input_json_delta', partial_json: split.objects[k] }
        });
        if (k < split.objects.length - 1 || /\S/.test(split.remainder)) {
          out += this._formatEvent('content_block_stop', {
            type: 'content_block_stop',
            index: block.outIndex
          });
        }
      }

      if (/\S/.test(split.remainder)) {
        this.indexOffset += 1;
        block.splitCount += 1;
        block.outIndex += 1;
        const newId = `${block.id}_s${block.splitCount}`;
        out += this._formatEvent('content_block_start', {
          type: 'content_block_start',
          index: block.outIndex,
          content_block: { type: 'tool_use', id: newId, name: block.name, input: {} }
        });
        out += this._formatEvent('content_block_delta', {
          type: 'content_block_delta',
          index: block.outIndex,
          delta: { type: 'input_json_delta', partial_json: split.remainder.trimStart() }
        });
        block.partialJson = split.remainder.trimStart();
      } else {
        block.partialJson = split.objects[split.objects.length - 1];
      }
      return out;
    }

    if (type === 'content_block_stop' && typeof payload.index === 'number') {
      const origIndex = payload.index;
      const outIndex = this._outIndex(origIndex);
      if (outIndex !== origIndex) payload = { ...payload, index: outIndex };
      return this._formatEvent(eventName || type, payload);
    }

    return this._formatEvent(eventName || type, payload);
  }
}

function createSseRepairTransformStream() {
  const repairer = new AnthropicToolJsonSseRepairer();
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
      controller.enqueue(encoder.encode(repaired));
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
      if (textBuffer.trim()) {
        controller.enqueue(encoder.encode(textBuffer));
      }
    }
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
          headers: response.headers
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

if (typeof globalThis.fetch === 'function') installToolJsonSseShim(globalThis);

module.exports = {
  AnthropicToolJsonSseRepairer,
  splitConcatenatedJsonObjects,
  createSseRepairTransformStream,
  installToolJsonSseShim
};
