import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/main/mcp/RelayVideoMcpServer.js', import.meta.url));

test('video relay preserves audio selection on the wire in multipart and JSON', async t => {
  const dir = await mkdtemp(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'relay-audio-'));
  const received = [];
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/v1/videos');
      const type = req.headers['content-type'];
      const raw = new Response(req, { headers: { 'content-type': type } });
      if (type.startsWith('multipart/form-data')) {
        received.push(Object.fromEntries(await raw.formData()));
        res.writeHead(415).end('Expected application/json');
      } else {
        received.push(await raw.json());
        // Stop after capture: this regression concerns the create request only.
        res.writeHead(400).end('fixture capture complete');
      }
    } catch (error) { res.writeHead(500).end(error.message); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/proxy|^relay_|^shineai_|^spectrai_|^node_options$/i.test(key)));
  Object.assign(env, { HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir,
    RELAY_VIDEO_BASE_URL: `http://127.0.0.1:${server.address().port}/v1/videos`, RELAY_VIDEO_API_KEY: 'fixture',
    RELAY_VIDEO_OUTPUT_DIR: dir, RELAY_VIDEO_STATE_DIR: dir, RELAY_VIDEO_REQUEST_TIMEOUT_MS: '5000' });
  const child = spawn(process.execPath, [entry], { cwd: dir, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
    lines.close();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  let id = 0;
  async function call(method, params) {
    // Initialization includes cold Node/SDK startup under the parallel test runner.
    // Keep the create-request deadline separate: this test checks wire values,
    // not whether Windows can cold-start an MCP process within ten seconds.
    const timeoutMs = method === 'initialize' ? 30000 : 10000;
    const response = once(lines, 'line', { signal: AbortSignal.timeout(timeoutMs) });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    let line;
    try {
      [line] = await response;
    } catch (error) {
      throw new Error(`Video relay ${method} did not respond within ${timeoutMs}ms; captured HTTP requests=${received.length}; child exit=${child.exitCode}; signal=${child.signalCode}`, { cause: error });
    }
    const reply = JSON.parse(line);
    assert.equal(reply.id, id);
    assert.ok(reply.result, line);
    return reply.result;
  }
  await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  for (const [model, audio, expected] of [['seedance2.0', true, true], ['seedance2.0', false, false], ['seedance2.0', undefined, true], ['sora-2', undefined, undefined], ['custom-video', false, false]]) {
    await t.test(`${model}, audio=${audio}`, async () => {
      received.length = 0;
      await call('tools/call', { name: 'generate_video', arguments: { model, protocol: 'openai', prompt: 'fixture', generate_audio: audio } });
      assert.equal(received.length, 2);
      const [form, json] = received;
      assert.equal(form.generate_audio, expected === undefined ? undefined : String(expected));
      assert.equal(json.generate_audio, expected);
    });
  }
});
