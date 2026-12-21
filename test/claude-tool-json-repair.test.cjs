'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const {
  AnthropicToolJsonSseRepairer,
  splitConcatenatedJsonObjects,
  repairMalformedJsonString,
  createSseRepairTransformStream,
  installToolJsonSseShim
} = require('../src/main/extensions/claude-tool-json-shim.cjs');
const {
  parseToolArgumentsJson,
  resolveToolUsePayloads,
  formatToolJsonErrorHint,
} = require('../src/main/extensions/tool-json-repair.cjs');
const { ClaudeToolLoopGuard } = require('../src/main/extensions/claude-tool-loop-guard.cjs');
const { ClaudeSseRepairProxy } = require('../src/main/extensions/claude-sse-proxy.cjs');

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

test('AnthropicToolJsonSseRepairer strips spurious leading {} and repairs raw control chars', () => {
  const r = new AnthropicToolJsonSseRepairer();
  const out = [];
  const feed = (ev, data) => out.push(r.processEvent(ev, JSON.stringify(data)));

  // Real pattern seen from Go relays: chunk 1 is `{}`, chunk 2 is real args
  feed('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_empty', name: 'ToolSearch', input: {} } });
  feed('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } });
  feed('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"select:Read"}' } });
  feed('content_block_stop', { type: 'content_block_stop', index: 0 });

  // Raw unescaped newline inside JSON string literal
  feed('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_ctrl', name: 'Write', input: {} } });
  feed('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"content":"line1\nline2","file_path":"a.js"}' } });
  feed('content_block_stop', { type: 'content_block_stop', index: 1 });

  const frames = out.join('').trim().split('\n\n').map((f) => JSON.parse(f.split('\n').find((l) => l.startsWith('data:')).slice(5).trim()));
  const starts = frames.filter((f) => f.type === 'content_block_start');
  const deltas = frames.filter((f) => f.type === 'content_block_delta');
  assert.equal(starts.length, 2, 'must not create an extra tool_use block for spurious {}');
  assert.deepEqual(JSON.parse(deltas[0].delta.partial_json), { query: 'select:Read' });
  assert.deepEqual(JSON.parse(deltas[1].delta.partial_json), { content: 'line1\nline2', file_path: 'a.js' });
  assert.equal(repairMalformedJsonString('{"a":"ok"}'), null);
});

test('ClaudeSseRepairProxy repairs gzipped /v1/messages SSE streams for native claude.exe and passes non-SSE through', async () => {
  const seenUrls = [];
  const sseBody = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","role":"assistant"}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_w","name":"Write","input":{}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"content\\":\\"// a \\\\u0026 b\\",\\"file_path\\":\\"a.js\\"}"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"content\\":\\"export const x = 1;\\",\\"file_path\\":\\"b.js\\"}"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join('');

  const upstream = http.createServer((req, res) => {
    seenUrls.push(req.url);
    if (req.url.startsWith('/relay/v1/messages')) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'content-encoding': 'gzip' });
      res.end(zlib.gzipSync(Buffer.from(sseBody, 'utf8')));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upPort = upstream.address().port;
  const proxy = new ClaudeSseRepairProxy({ keepaliveMs: 0, logger: { info() {}, warn() {} } });

  try {
    await proxy.ensureStarted();
    const upstreamBase = `http://127.0.0.1:${upPort}/relay`;

    // Official Anthropic endpoint must NOT be rewritten.
    const officialParams = proxy.wrapQueryParams({
      prompt: 'hi',
      options: { env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }, settings: { env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } } },
    });
    assert.equal(officialParams.options.env.ANTHROPIC_BASE_URL, 'https://api.anthropic.com');

    // Custom relay endpoint IS rewritten in both env and settings.env, with NO_PROXY including localhost.
    const wrapped = proxy.wrapQueryParams({
      prompt: 'hi',
      options: {
        env: { ANTHROPIC_BASE_URL: upstreamBase, NO_PROXY: 'internal.corp' },
        settings: { env: { ANTHROPIC_BASE_URL: upstreamBase } },
      },
    });
    const proxiedBase = wrapped.options.env.ANTHROPIC_BASE_URL;
    assert.ok(proxiedBase.startsWith(`http://127.0.0.1:${proxy.port}/r/`));
    assert.equal(wrapped.options.settings.env.ANTHROPIC_BASE_URL, proxiedBase);
    assert.ok(wrapped.options.env.NO_PROXY.includes('127.0.0.1'));
    assert.ok(wrapped.options.env.NO_PROXY.includes('localhost'));

    // 1. Repaired SSE /v1/messages?beta=true splits the concatenated Write calls cleanly.
    const sseRes = await fetch(`${proxiedBase}/v1/messages?beta=true`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({ model: 'gemini-4-neon', stream: true }),
    });
    assert.equal(sseRes.status, 200);
    const repairedText = await sseRes.text();
    const frames = repairedText.trim().split('\n\n').map((f) => JSON.parse(f.split('\n').find((l) => l.startsWith('data:')).slice(5).trim()));
    const toolStarts = frames.filter((f) => f.type === 'content_block_start' && f.content_block?.type === 'tool_use');
    const toolDeltas = frames.filter((f) => f.type === 'content_block_delta' && f.delta?.type === 'input_json_delta');
    assert.equal(toolStarts.length, 2);
    assert.equal(toolStarts[0].content_block.id, 'toolu_w');
    assert.equal(toolStarts[1].content_block.id, 'toolu_w_s1');
    assert.deepEqual(JSON.parse(toolDeltas[0].delta.partial_json), { content: '// a & b', file_path: 'a.js' });
    assert.deepEqual(JSON.parse(toolDeltas[1].delta.partial_json), { content: 'export const x = 1;', file_path: 'b.js' });

    // 2. Non-SSE JSON endpoint passes through untouched.
    const modelsRes = await fetch(`${proxiedBase}/v1/models`);
    assert.equal(modelsRes.status, 200);
    assert.deepEqual(await modelsRes.json(), { ok: true, path: '/relay/v1/models' });
    assert.deepEqual(seenUrls, ['/relay/v1/messages?beta=true', '/relay/v1/models']);
  } finally {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('tool-json-repair fixes Windows backslashes, trailing commas, fences, double-escaped strings, and partial split rescue', () => {
  // Unescaped Windows path backslashes + trailing comma
  const winParsed = parseToolArgumentsJson('{"file_path":"C:\\Users\\Asus\\demo\\app.js","content":"match \\s+ ok",}');
  assert.deepEqual(winParsed, { file_path: 'C:\\Users\\Asus\\demo\\app.js', content: 'match \\s+ ok' });

  // Double-escaped JSON string wrapper
  const wrapped = parseToolArgumentsJson(JSON.stringify('{"file_path":"a.txt","content":"hi"}'));
  assert.deepEqual(wrapped, { file_path: 'a.txt', content: 'hi' });

  // Double-escaped literal payload
  const doubleEsc = parseToolArgumentsJson('{\\"file_path\\":\\"b.txt\\",\\"content\\":\\"ok\\"}');
  assert.deepEqual(doubleEsc, { file_path: 'b.txt', content: 'ok' });

  // Markdown code fence wrapper
  const fenced = parseToolArgumentsJson('```json\n{"command":"echo hi"}\n```');
  assert.deepEqual(fenced, { command: 'echo hi' });

  // Spurious leading empty object
  assert.deepEqual(parseToolArgumentsJson('{}{"query":"test"}'), { query: 'test' });

  // Truncated Write still throws with an actionable splitting hint
  const truncRaw = '{"file_path":"big.js","content":"' + 'x'.repeat(2500);
  const unresolved = resolveToolUsePayloads(truncRaw);
  assert.equal(unresolved.payloads, null);
  assert.equal(unresolved.likelyTruncated, true);
  assert.match(formatToolJsonErrorHint('Write', truncRaw, new SyntaxError('Unterminated string')), /skeleton|Edit/i);

  // Partial concatenation rescue: first complete Write succeeds, truncated second tail isolated
  const repairer = new AnthropicToolJsonSseRepairer();
  const out = [];
  const feed = (ev, data) => out.push(repairer.processEvent(ev, JSON.stringify(data)));
  feed('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_p', name: 'Write', input: {} } });
  feed('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":"ok.js","content":"export const a = 1;"}{"file_path":"cut.js","content":"partial' } });
  feed('content_block_stop', { type: 'content_block_stop', index: 0 });
  const frames = out.join('').trim().split('\n\n').map((f) => JSON.parse(f.split('\n').find((l) => l.startsWith('data:')).slice(5).trim()));
  const deltas = frames.filter((f) => f.type === 'content_block_delta');
  assert.equal(deltas.length, 2);
  assert.deepEqual(JSON.parse(deltas[0].delta.partial_json), { file_path: 'ok.js', content: 'export const a = 1;' });
  assert.equal(deltas[1].delta.partial_json, '{"file_path":"cut.js","content":"partial');
});

test('ClaudeSseRepairProxy reads ~/.claude/settings.json fallback, always sets settings.env, and matches /messages/', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-claude-home-'));
  const claudeDir = path.join(tmpHome, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });

  const sseBody = [
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"Write","input":{}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"file_path\\":\\"C:\\\\Users\\\\demo\\\\a.js\\",\\"content\\":\\"ok\\",}"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  ].join('');

  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(sseBody);
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upPort = upstream.address().port;
  fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${upPort}` } }));

  const proxy = new ClaudeSseRepairProxy({ keepaliveMs: 0, homeDir: tmpHome, logger: { info() {}, warn() {} } });
  try {
    await proxy.ensureStarted();
    assert.equal(proxy.server.requestTimeout, 0);

    // Even when options.env and options.settings are unset, ~/.claude/settings.json triggers wrapping
    // and populates options.settings.env so claude.exe cannot bypass the proxy.
    const wrapped = proxy.wrapQueryParams({ prompt: 'hi', options: { env: {} } });
    const proxiedBase = wrapped.options.env.ANTHROPIC_BASE_URL;
    assert.ok(proxiedBase.startsWith(`http://127.0.0.1:${proxy.port}/r/`));
    assert.equal(wrapped.options.settings?.env?.ANTHROPIC_BASE_URL, proxiedBase);

    // Trailing slash and `/messages` (without `/v1`) also pass through SSE repairer.
    const res = await fetch(`${proxiedBase}/messages/`, { method: 'POST', body: '{}' });
    const text = await res.text();
    const frames = text.trim().split('\n\n').map((f) => JSON.parse(f.split('\n').find((l) => l.startsWith('data:')).slice(5).trim()));
    const delta = frames.find((f) => f.type === 'content_block_delta');
    assert.deepEqual(JSON.parse(delta.delta.partial_json), { file_path: 'C:\\Users\\demo\\a.js', content: 'ok' });
  } finally {
    await proxy.close();
    await new Promise((resolve) => upstream.close(resolve));
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('patchToolJsonResilienceSource is applied and idempotent in src/main/index.js', async () => {
  const { patchToolJsonResilienceSource } = await import('../scripts/patch-tool-json-resilience.mjs');
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes('/* shine-openai-tool-index-split */'));
  assert.ok(mainSrc.includes('/* shine-agent-loop-json-repair-v2 */'));
  assert.ok(mainSrc.includes('/* shine-ai-router-json-repair */'));
  assert.equal(patchToolJsonResilienceSource(mainSrc).changed, false);
});

test('tool-json-repair drops stray trailing braces/punctuation, splits comma/array parallel calls, and avoids phantom failed tool blocks', () => {
  // 1. Extra trailing brace/comma after valid JSON (exact pattern that previously spawned a phantom broken second Read)
  const extraBrace = resolveToolUsePayloads('{"file_path":"剧本.txt"}}');
  assert.deepEqual(extraBrace.payloads, ['{"file_path":"剧本.txt"}']);
  assert.equal(extraBrace.repaired, true);
  assert.equal(extraBrace.reason, 'stripped_trailing_noise');

  const extraComma = resolveToolUsePayloads('{"file_path":"剧本.txt"},');
  assert.deepEqual(extraComma.payloads, ['{"file_path":"剧本.txt"}']);
  assert.equal(extraComma.repaired, true);

  // 2. Comma-separated parallel tool calls
  const commaPair = resolveToolUsePayloads('{"file_path":"a.txt"}, {"file_path":"b.txt"}');
  assert.deepEqual(commaPair.payloads, ['{"file_path":"a.txt"}', '{"file_path":"b.txt"}']);
  assert.equal(commaPair.repaired, true);

  // 3. Array-wrapped parallel tool calls
  const arrayPair = resolveToolUsePayloads('[{"file_path":"a.txt"},{"file_path":"b.txt"}]');
  assert.deepEqual(arrayPair.payloads, ['{"file_path":"a.txt"}', '{"file_path":"b.txt"}']);
  assert.equal(arrayPair.repaired, true);
  assert.deepEqual(parseToolArgumentsJson('[{"file_path":"a.txt"},{"file_path":"b.txt"}]'), { file_path: 'a.txt' });

  // 4. SSE repairer emits ONLY 1 clean Read block for `{"file_path":"剧本.txt"}}` and `{"file_path":"剧本.txt"}</tool_call>`
  const r = new AnthropicToolJsonSseRepairer();
  const out = [];
  const feed = (ev, data) => out.push(r.processEvent(ev, JSON.stringify(data)));
  feed('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_r1', name: 'Read', input: {} } });
  feed('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":"剧本.txt"}}' } });
  feed('content_block_stop', { type: 'content_block_stop', index: 0 });
  feed('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_r2', name: 'Read', input: {} } });
  feed('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"file_path":"02-原生投喂词格式.md"}</tool_call>' } });
  feed('content_block_stop', { type: 'content_block_stop', index: 1 });

  const frames = out.join('').trim().split('\n\n').map((f) => JSON.parse(f.split('\n').find((l) => l.startsWith('data:')).slice(5).trim()));
  const starts = frames.filter((f) => f.type === 'content_block_start');
  const deltas = frames.filter((f) => f.type === 'content_block_delta');
  assert.equal(starts.length, 2, 'must not spawn phantom broken tool_use blocks from stray braces or closing tags');
  assert.deepEqual(JSON.parse(deltas[0].delta.partial_json), { file_path: '剧本.txt' });
  assert.deepEqual(JSON.parse(deltas[1].delta.partial_json), { file_path: '02-原生投喂词格式.md' });
});

test('ClaudeSseRepairProxy detects CLAUDE_CONFIG_DIR, process.env.ANTHROPIC_BASE_URL, and string options.settings file', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-claude-cfgdir-'));
  const customCfgDir = path.join(tmpDir, 'custom-claude');
  const settingsFile = path.join(tmpDir, 'explicit-settings.json');
  fs.mkdirSync(customCfgDir, { recursive: true });
  fs.writeFileSync(path.join(customCfgDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://cfgdir-relay.example/v1' } }));
  fs.writeFileSync(settingsFile, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://file-relay.example/v1' }, customFlag: true }));

  const proxy = new ClaudeSseRepairProxy({
    keepaliveMs: 0,
    homeDir: path.join(tmpDir, 'empty-home'),
    processEnv: { ANTHROPIC_BASE_URL: 'https://proc-relay.example/v1' },
    logger: { info() {}, warn() {} },
  });
  try {
    await proxy.ensureStarted();

    // 1. CLAUDE_CONFIG_DIR takes priority over process.env
    const fromCfgDir = proxy.wrapQueryParams({ prompt: 'hi', options: { env: { CLAUDE_CONFIG_DIR: customCfgDir } } });
    assert.ok(fromCfgDir.options.env.ANTHROPIC_BASE_URL.startsWith(`http://127.0.0.1:${proxy.port}/r/`));
    const cfgRouteId = fromCfgDir.options.env.ANTHROPIC_BASE_URL.split('/r/')[1];
    assert.equal(proxy.routes.get(cfgRouteId).baseUrl, 'https://cfgdir-relay.example/v1');

    // 2. Inherited process.env.ANTHROPIC_BASE_URL when options.env does not override it
    const fromProc = proxy.wrapQueryParams({ prompt: 'hi', options: { env: {} } });
    assert.ok(fromProc.options.env.ANTHROPIC_BASE_URL.startsWith(`http://127.0.0.1:${proxy.port}/r/`));
    const procRouteId = fromProc.options.env.ANTHROPIC_BASE_URL.split('/r/')[1];
    assert.equal(proxy.routes.get(procRouteId).baseUrl, 'https://proc-relay.example/v1');

    // 3. String options.settings file path is parsed and rewritten so claude.exe cannot bypass proxy
    const fromFile = proxy.wrapQueryParams({ prompt: 'hi', options: { env: {}, settings: settingsFile } });
    assert.ok(fromFile.options.env.ANTHROPIC_BASE_URL.startsWith(`http://127.0.0.1:${proxy.port}/r/`));
    assert.equal(fromFile.options.settings.customFlag, true);
    assert.equal(fromFile.options.settings.env.ANTHROPIC_BASE_URL, fromFile.options.env.ANTHROPIC_BASE_URL);
    const fileRouteId = fromFile.options.env.ANTHROPIC_BASE_URL.split('/r/')[1];
    assert.equal(proxy.routes.get(fileRouteId).baseUrl, 'https://file-relay.example/v1');
  } finally {
    await proxy.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
