'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AnthropicToolJsonSseRepairer,
  splitConcatenatedJsonObjects,
  createSseRepairTransformStream,
  installToolJsonSseShim
} = require('../src/main/extensions/claude-tool-json-shim.cjs');
const { ClaudeToolLoopGuard } = require('../src/main/extensions/claude-tool-loop-guard.cjs');

test('splitConcatenatedJsonObjects splits adjacent JSON objects without touching valid single JSON', () => {
  const single = splitConcatenatedJsonObjects('{"file_path":"a.md"}');
  assert.equal(single.objects, null);

  const pair = splitConcatenatedJsonObjects('{"file_path":"a.md"}{"file_path":"b.md"}');
  assert.deepEqual(pair.objects, ['{"file_path":"a.md"}', '{"file_path":"b.md"}']);
  assert.equal(pair.remainder, '');

  const partialSecond = splitConcatenatedJsonObjects('{"file_path":"a.md"}\n{"file_path":"b');
  assert.deepEqual(partialSecond.objects, ['{"file_path":"a.md"}']);
  assert.equal(partialSecond.remainder, '\n{"file_path":"b');
});

test('AnthropicToolJsonSseRepairer splits concatenated tool_use input_json_delta into separate tool_use blocks and shifts indices', () => {
  const r = new AnthropicToolJsonSseRepairer();
  const out = [];
  const feed = (ev, data) => out.push(r.processEvent(ev, JSON.stringify(data)));

  feed('content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'tool_use', id: 'toolu_01', name: 'Read', input: {} }
  });
  feed('content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json: '{"file_path":"a.md"}{"file_path":"b.md"}' }
  });
  feed('content_block_stop', { type: 'content_block_stop', index: 0 });
  feed('content_block_start', {
    type: 'content_block_start',
    index: 1,
    content_block: { type: 'text', text: '' }
  });

  const joined = out.join('');
  const frames = joined.trim().split('\n\n').map((f) => {
    const dataLine = f.split('\n').find((l) => l.startsWith('data:'));
    return JSON.parse(dataLine.slice(5).trim());
  });

  assert.equal(frames[0].type, 'content_block_start');
  assert.equal(frames[0].index, 0);
  assert.equal(frames[0].content_block.id, 'toolu_01');

  assert.equal(frames[1].type, 'content_block_delta');
  assert.equal(frames[1].index, 0);
  assert.equal(frames[1].delta.partial_json, '{"file_path":"a.md"}');

  assert.equal(frames[2].type, 'content_block_stop');
  assert.equal(frames[2].index, 0);

  assert.equal(frames[3].type, 'content_block_start');
  assert.equal(frames[3].index, 1);
  assert.equal(frames[3].content_block.id, 'toolu_01_s1');
  assert.equal(frames[3].content_block.name, 'Read');

  assert.equal(frames[4].type, 'content_block_delta');
  assert.equal(frames[4].index, 1);
  assert.equal(frames[4].delta.partial_json, '{"file_path":"b.md"}');

  assert.equal(frames[5].type, 'content_block_stop');
  assert.equal(frames[5].index, 1);

  assert.equal(frames[6].type, 'content_block_start');
  assert.equal(frames[6].index, 2);
  assert.equal(frames[6].content_block.type, 'text');
});

test('installToolJsonSseShim repairs streaming /v1/messages SSE responses end-to-end', async () => {
  const sseBody = [
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_x","name":"Read","input":{}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"file_path\\":\\"1.md\\"}"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"file_path\\":\\"2.md\\"}"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n'
  ].join('');

  const encoder = new TextEncoder();
  const fakeHost = {
    fetch: async () => new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(sseBody));
          controller.close();
        }
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    )
  };
  installToolJsonSseShim(fakeHost);
  const res = await fakeHost.fetch('https://relay.example/v1/messages', { method: 'POST', body: '{}' });
  const text = await res.text();
  assert.match(text, /"id":"toolu_x_s1"/);
  assert.match(text, /"partial_json":"\{\\"file_path\\":\\"1\.md\\"\}"/);
  assert.match(text, /"partial_json":"\{\\"file_path\\":\\"2\.md\\"\}"/);
});

test('ClaudeToolLoopGuard trips after 4 consecutive InputValidationError failures and resets on success', () => {
  const guard = new ClaudeToolLoopGuard(4);
  const errText = '<tool_use_error>InputValidationError: Read was called with input that could not be parsed as JSON</tool_use_error>';

  assert.equal(guard.observeToolResult('s1', { isError: true, resultText: errText }).tripped, false);
  assert.equal(guard.observeToolResult('s1', { isError: true, resultText: errText }).tripped, false);
  // A successful tool call resets the streak
  assert.equal(guard.observeToolResult('s1', { isError: false, resultText: 'ok' }).tripped, false);
  assert.equal(guard.observeToolResult('s1', { isError: true, resultText: errText }).tripped, false);
  assert.equal(guard.observeToolResult('s1', { isError: true, resultText: errText }).tripped, false);
  assert.equal(guard.observeToolResult('s1', { isError: true, resultText: errText }).tripped, false);

  const fourth = guard.observeToolResult('s1', { isError: true, resultText: errText });
  assert.equal(fourth.tripped, true);
  assert.equal(fourth.count, 4);
});
