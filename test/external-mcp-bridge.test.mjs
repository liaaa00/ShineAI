import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridgeExt = require('../src/main/extensions/external-mcp-bridge.cjs');
const launcher = require('../src/main/extensions/external-mcp-launcher.cjs');
const webTools = require('../src/main/extensions/web-llm-tools.cjs');

test('external-mcp-bridge writes discovery file, launcher finds live port, and dispose cleans up', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-ext-mcp-'));
  const srv = http.createServer((req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();

  try {
    const handle = bridgeExt.install({ userDataDir: tmpDir, bridgePort: port, execPath: process.execPath });
    assert.equal(handle.installed, true);
    assert.equal(fs.existsSync(handle.filePath), true);
    assert.equal(handle.record.bridgePort, port);
    assert.ok(handle.record.mcpConfigSnippet.args.includes(tmpDir));

    const found = await launcher.discoverLiveBridge({ userDataDir: tmpDir });
    assert.ok(found);
    assert.equal(found.bridgePort, port);

    handle.dispose();
    assert.equal(fs.existsSync(handle.filePath), false);

    // Dead port must not be returned
    const deadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-ext-dead-'));
    try {
      bridgeExt.install({ userDataDir: deadDir, bridgePort: 1, execPath: process.execPath });
      const notFound = await launcher.discoverLiveBridge({ userDataDir: deadDir });
      assert.equal(notFound, null);
    } finally {
      fs.rmSync(deadDir, { recursive: true, force: true });
    }
  } finally {
    srv.closeAllConnections?.();
    srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('web-llm-tools recovers double-escaped JSON and adds chunking hint on truncated payloads', () => {
  const doubleEscaped = '```shineai-tool\n{\\"name\\":\\"Read\\",\\"input\\":{\\"file_path\\":\\"a.txt\\"}}\n```';
  const parsedOk = webTools.parseToolCalls(doubleEscaped);
  assert.equal(parsedOk.calls.length, 1);
  assert.equal(parsedOk.calls[0].name, 'Read');
  assert.equal(parsedOk.calls[0].input.file_path, 'a.txt');

  const longBroken = '```shineai-tool\n{"name":"Write","input":{"file_path":"big.html","content":"' + 'x'.repeat(2200) + '\n}\n```';
  const parsedBad = webTools.parseToolCalls(longBroken);
  assert.equal(parsedBad.calls.length, 1);
  assert.match(parsedBad.calls[0].error, /拆分为/);
});
