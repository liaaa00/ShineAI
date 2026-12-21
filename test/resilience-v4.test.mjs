import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  ToolRoundRecovery,
  normalizeBashCommandIdentity,
  stripLeakedToolCallMarkup,
  isPermanentConfigUnavailableError,
  isTimeoutFailureError,
} from '../src/main/extensions/tool-round-recovery.cjs';
import {
  resolveModelContextWindow,
  resolveModelMaxOutputTokens,
  extractMaxTokensCapFromError,
  isEllipsisPlaceholderText,
} from '../src/main/extensions/harness-optimization.cjs';
import { formatToolJsonErrorHint } from '../src/main/extensions/tool-json-repair.cjs';
import { BrowserDomCdpProvider } from '../resources/builtin-mcps/shineai-claw/dist/computer-use/providers/browser/provider.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const loopMethods = {
  resolveToolFailureIdentity(name, args) {
    if (name === 'call_mcp_tool') {
      try {
        const parsed = JSON.parse(args || '{}');
        const srv = parsed.server_id || parsed.arguments?.server_id || '';
        const tn = parsed.tool_name || parsed.arguments?.tool_name || '';
        if (srv && tn) {
          return { trackKey: `${name}\0${srv}\0${tn}`, displayName: `${name}(${srv}/${tn})` };
        }
      } catch {}
    }
    return { trackKey: name, displayName: name };
  },
  isSoftToolFailure(text) {
    return text === 'denied';
  },
};

function makeResult(name, argsObj, isError = true, text = 'command timed out') {
  return {
    toolName: name,
    toolCall: { id: `call_${Math.random().toString(36).slice(2, 8)}`, function: { arguments: JSON.stringify(argsObj) } },
    toolResult: text,
    isError,
  };
}

test('Resilience v4 #1a: bash commands are isolated by logical command signature, not globally banned', () => {
  const id1 = normalizeBashCommandIdentity('bash', JSON.stringify({
    command: 'cd whale-breach-cinematic && node scripts/capture.mjs --times 0,8.2 --width 1280 | tail -30',
  }));
  const id2 = normalizeBashCommandIdentity('bash', JSON.stringify({
    command: 'cd whale-breach-cinematic && timeout 100 node scripts/capture.mjs --times 0 --width 1280 2>&1',
  }));
  const id3 = normalizeBashCommandIdentity('bash', JSON.stringify({
    command: 'curl -s -o /dev/null http://localhost:5173/ ; tasklist | grep chrome',
  }));
  assert.equal(id1.trackKey, 'bash:node:scripts/capture.mjs');
  assert.equal(id2.trackKey, 'bash:node:scripts/capture.mjs');
  assert.equal(id3.trackKey, 'bash:curl');
  assert.notEqual(id1.trackKey, id3.trackKey);

  // Exact replay of session-1797759450050: capture.mjs timeout -> curl+tasklist timeout -> timeout 100 capture.mjs
  const guard = new ToolRoundRecovery();
  assert.equal(isTimeoutFailureError('Error: command timed out after 120000ms'), true);
  assert.equal(guard.observe(loopMethods, [makeResult('bash', { command: 'cd whale && node scripts/capture.mjs --times 0,8' })]), false);
  assert.equal(guard.observe(loopMethods, [makeResult('bash', { command: 'curl -s http://localhost:5173/ ; tasklist' })]), false);
  assert.equal(guard.observe(loopMethods, [makeResult('bash', { command: 'cd whale && timeout 100 node scripts/capture.mjs --times 0' })]), false);

  // Timeout errors on bash have a lenient 5-strike threshold (neither capture.mjs nor ls is paused after 2-4 timeouts!)
  assert.equal(guard.observe(loopMethods, [makeResult('bash', { command: 'node scripts/capture.mjs --times 1' })]), false);
  assert.equal(guard.observe(loopMethods, [makeResult('bash', { command: 'node scripts/capture.mjs --times 2' })]), false);
  assert.equal(guard.blocked(loopMethods, 'bash', JSON.stringify({ command: 'node scripts/capture.mjs --times 3' })), false);

  // 5th consecutive timeout reaches lenient threshold -> pauses ONLY capture.mjs, NOT other bash commands
  assert.equal(guard.observe(loopMethods, [makeResult('bash', { command: 'node scripts/capture.mjs --times 3' })]), false);
  assert.equal(guard.blocked(loopMethods, 'bash', JSON.stringify({ command: 'node scripts/capture.mjs --times 4' })), true);
  assert.equal(guard.blocked(loopMethods, 'bash', JSON.stringify({ command: 'ls -la' })), false);
  assert.match(guard.preBlockReason(loopMethods, 'bash', JSON.stringify({ command: 'node scripts/capture.mjs' })), /bash\(node scripts\/capture\.mjs\)/);

  // Non-timeout hard failures on bash still pause at 3 (strict for deterministic crashes)
  const hardGuard = new ToolRoundRecovery();
  for (let i = 0; i < 3; i += 1) {
    assert.equal(hardGuard.observe(loopMethods, [makeResult('bash', { command: `node scripts/crash.mjs --try ${i}` }, true, 'ReferenceError: x is not defined')]), false);
  }
  assert.equal(hardGuard.blocked(loopMethods, 'bash', JSON.stringify({ command: 'node scripts/crash.mjs' })), true);
  assert.equal(hardGuard.blocked(loopMethods, 'bash', JSON.stringify({ command: 'ls -la' })), false);

  // Editing capture.mjs automatically un-pauses bash:node:scripts/capture.mjs so the model can re-test its fix
  assert.equal(guard.observe(loopMethods, [makeResult('edit_file', { file_path: 'scripts/capture.mjs' }, false, 'Edited')]), false);
  assert.equal(guard.blocked(loopMethods, 'bash', JSON.stringify({ command: 'node scripts/capture.mjs --times 0' })), false);
});

test('Resilience v4 #1b: browser_new_tab lifts pause, 1-chance grace on paused hit, and attributes actual paused error', () => {
  const guard = new ToolRoundRecovery();
  const shotArgs = { server_id: 'shineai-claw', tool_name: 'browser_screenshot', arguments: { format: 'jpeg' } };
  const focusArgs = { server_id: 'shineai-claw', tool_name: 'window_focus', arguments: { handle: 6621700 } };

  // 5 consecutive CDP timeouts (with varied timeout/quality/savePath like real debugging) pause browser_screenshot
  for (let i = 0; i < 5; i += 1) {
    const variedShot = { server_id: 'shineai-claw', tool_name: 'browser_screenshot', arguments: { format: 'jpeg', quality: 70 + i * 5, timeoutMs: 20000 + i * 5000 } };
    assert.equal(guard.observe(loopMethods, [makeResult('call_mcp_tool', variedShot, true, 'Timed out waiting for CDP command Page.enable')]), false);
    if (i < 4) assert.equal(guard.blocked(loopMethods, 'call_mcp_tool', JSON.stringify(shotArgs)), false);
  }
  assert.equal(guard.blocked(loopMethods, 'call_mcp_tool', JSON.stringify(shotArgs)), true);
  // preBlockReason names the actual sub-tool, not just generic call_mcp_tool
  assert.match(guard.preBlockReason(loopMethods, 'call_mcp_tool', JSON.stringify(shotArgs)), /shineai-claw\/browser_screenshot/);

  // Unrelated window_focus error happens in between
  assert.equal(guard.observe(loopMethods, [makeResult('call_mcp_tool', focusArgs, true, 'Focus failed: not_foreground')]), false);

  // Model opens a new browser tab -> lifts browser_screenshot pause!
  assert.equal(guard.observe(loopMethods, [makeResult('call_mcp_tool', { server_id: 'shineai-claw', tool_name: 'browser_new_tab', arguments: { url: 'http://127.0.0.1:8137' } }, false, '{"ok":true}')]), false);
  assert.equal(guard.blocked(loopMethods, 'call_mcp_tool', JSON.stringify(shotArgs)), false);

  // Non-timeout failures pause at 3; 1st hit on paused gives 1 grace turn (false), 2nd hit stops (true) and cites browser_screenshot NOT window_focus
  const guard2 = new ToolRoundRecovery();
  for (let i = 0; i < 3; i += 1) {
    guard2.observe(loopMethods, [makeResult('call_mcp_tool', shotArgs, true, 'CDP target crashed')]);
  }
  guard2.observe(loopMethods, [makeResult('call_mcp_tool', focusArgs, true, 'Focus failed: not_foreground')]);
  assert.equal(guard2.observe(loopMethods, [makeResult('call_mcp_tool', shotArgs, true, 'paused')]), false, 'First hit on paused tool gives 1 grace turn to pivot');
  assert.equal(guard2.observe(loopMethods, [makeResult('call_mcp_tool', shotArgs, true, 'paused')]), true, 'Second ignored hit on paused tool stops turn');
  assert.match(guard2.lastError, /browser_screenshot/);
  assert.doesNotMatch(guard2.lastError, /window_focus/);
});

test('Resilience v4 #1c: stripLeakedToolCallMarkup removes raw DeepSeek XML leaks in finish()', async () => {
  const leaked = '<tool_call>call_mcp_tool<arg_key>arguments</arg_key><arg_value>{"format":"jpeg"}</arg_value><arg_key>server_id</arg_key><arg_value>shineai-claw</arg_value></tool_call>';
  assert.equal(stripLeakedToolCallMarkup(leaked), '');
  assert.equal(stripLeakedToolCallMarkup(`已完成代码写入。\n\n${leaked}`), '已完成代码写入。');

  const messages = [];
  const events = [];
  const loop = {
    ...loopMethods,
    systemPromptBuilder: { buildAsMessage: () => ({ role: 'system', content: 'sys' }) },
    turnSystemInstruction: '',
    contextManager: { getCompressedMessages: () => [{ role: 'user', content: 'hi' }], addMessage: (m) => messages.push(m) },
    apiClient: { async chatCompletionStream() { return { content: leaked, toolCalls: [] }; } },
    recordRoundUsage() {},
    setState() {},
    emit: (n, p) => events.push({ n, p }),
    buildTurnCompletePayload: (p) => p,
  };
  const guard = new ToolRoundRecovery();
  guard.observe(loopMethods, [makeResult('bash', { command: 'node a.js' }, true, 'timeout')]);
  await guard.finish(loop);
  assert.equal(messages.length, 1);
  assert.doesNotMatch(messages[0].content, /<tool_call>|<arg_key>/);
  assert.match(messages[0].content, /工具执行受阻，已停止自动重试/);
});

test('Resilience v4 #1d/#4: unconfigured relay media error soft-pauses that tool immediately without killing the turn', () => {
  const errMsg = '生视频密钥未配置，请到 设置 → AI 模型 → 生视频 配置。当前会话内该通道不可用且不会自动生效，请勿再次调用或重复探测 generate_video，直接改用其他方案或向用户说明。';
  assert.equal(isPermanentConfigUnavailableError(errMsg), true);

  const guard = new ToolRoundRecovery();
  const vidArgs = { server_id: 'relay-video', tool_name: 'generate_video', arguments: { prompt: 'whale' } };
  assert.equal(guard.observe(loopMethods, [makeResult('call_mcp_tool', vidArgs, true, errMsg)]), false);
  // Immediately blocked on next probe without needing 3 failures
  assert.equal(guard.blocked(loopMethods, 'call_mcp_tool', JSON.stringify(vidArgs)), true);
  assert.match(guard.preBlockReason(loopMethods, 'call_mcp_tool', JSON.stringify(vidArgs)), /请勿重复调用|未配置/);
  // Hitting soft-paused once does NOT kill the whole turn
  assert.equal(guard.observe(loopMethods, [makeResult('call_mcp_tool', vidArgs, true, 'soft paused')]), false);
});

test('Resilience v4 #2: shineai-claw captureScreenshot respects caller timeoutMs beyond 5s', async () => {
  // Spin up a tiny mock CDP server that delays Page.enable response by 650ms.
  // With defaultTimeoutMs=300ms (simulating slow page > default), passing timeoutMs=3000 must succeed!
  const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const server = http.createServer((req, res) => {
    const port = server.address().port;
    if (req.url === '/json/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        Browser: 'Chrome/130.0.0.0',
        webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser`,
      }));
      return;
    }
    if (req.url === '/json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{
        id: 't1',
        type: 'page',
        title: 'Heavy WebGL',
        url: 'http://127.0.0.1:8137/index.html',
        webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/t1`,
      }]));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const sockets = new Set();
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const sendFrame = (obj) => {
      const payload = Buffer.from(JSON.stringify(obj), 'utf8');
      const header = payload.length < 126
        ? Buffer.from([0x81, payload.length])
        : Buffer.from([0x81, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
      socket.write(Buffer.concat([header, payload]));
    };
    socket.on('data', (buf) => {
      if (buf.length < 6) return;
      const len = buf[1] & 0x7f;
      let offset = 2;
      let payloadLen = len;
      if (len === 126) { payloadLen = buf.readUInt16BE(2); offset = 4; }
      const mask = buf.subarray(offset, offset + 4);
      const data = Buffer.from(buf.subarray(offset + 4, offset + 4 + payloadLen));
      for (let i = 0; i < data.length; i += 1) data[i] ^= mask[i % 4];
      const msg = JSON.parse(data.toString('utf8'));
      if (msg.method === 'Page.enable') {
        setTimeout(() => sendFrame({ id: msg.id, result: {} }), 650);
      } else if (msg.method === 'Page.captureScreenshot') {
        setTimeout(() => sendFrame({ id: msg.id, result: { data: PNG_1X1 } }), 200);
      } else if (msg.method === 'Runtime.evaluate') {
        sendFrame({ id: msg.id, result: { result: { value: { url: 'http://127.0.0.1:8137/index.html', title: 'Heavy WebGL' } } } });
      } else {
        sendFrame({ id: msg.id, result: {} });
      }
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const provider = new BrowserDomCdpProvider({ browserURL: `http://127.0.0.1:${port}`, defaultTimeoutMs: 300 });
    const shot = await provider.captureScreenshot({ format: 'png', timeoutMs: 10_000 });
    assert.equal(shot.ok, true);
    assert.equal(shot.mimeType, 'image/png');
    assert.ok(shot.byteLength > 0);
  } finally {
    for (const s of sockets) s.destroy();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('Resilience v4 #3: DeepSeek V4 dated IDs match 1M context + 64K maxOutputTokens & bash JSON hint is accurate', () => {
  assert.equal(resolveModelContextWindow('deepseek-v4-1-flash-1214-261214'), 1_000_000);
  assert.equal(resolveModelContextWindow('deepseek-v4.1-flash-1214'), 1_000_000);
  assert.equal(resolveModelMaxOutputTokens('deepseek-v4-1-flash-1214-261214'), 65_536);
  assert.equal(resolveModelMaxOutputTokens('deepseek-v4-pro'), 65_536);

  assert.equal(extractMaxTokensCapFromError('InvalidParameter: max_tokens must be in [1, 32768]', 65536), 32768);
  assert.equal(extractMaxTokensCapFromError('max_tokens cannot exceed 16384 for this model', 65536), 16384);
  assert.equal(extractMaxTokensCapFromError('unrelated network error', 65536), null);

  const bashHint = formatToolJsonErrorHint('bash', '{"command": "npm install vite@5.4.11 puppete', new SyntaxError('Unexpected end of JSON input'));
  assert.doesNotMatch(bashHint, /compact skeleton with Write/);
  assert.match(bashHint, /shorter, split shell command/);

  const writeHint = formatToolJsonErrorHint('write_file', '{"file_path": "a.js", "content": "abc', new SyntaxError('Unexpected end of JSON input'));
  assert.match(writeHint, /compact skeleton with Write/);
});

test('Resilience v4 #5: standalone ellipsis placeholder helper and renderer/main markers are wired', () => {
  assert.equal(isEllipsisPlaceholderText('...'), true);
  assert.equal(isEllipsisPlaceholderText('  …  '), true);
  assert.equal(isEllipsisPlaceholderText('。。。'), true);
  assert.equal(isEllipsisPlaceholderText('已完成。'), false);

  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes('/* shine-resilience-v4-maxtokens */'));
  assert.ok(mainSrc.includes('/* shine-resilience-v4-maxtokens-clamp */'));
  assert.ok(mainSrc.includes('/* shine-resilience-v4-preblock-input */'));
  assert.ok(mainSrc.includes('/* shine-resilience-v4-relay-vid-desc */'));
  assert.ok(mainSrc.includes('/* shine-resilience-v4-relay-img-desc */'));

  const rendSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(rendSrc.includes('/* shine-resilience-v4-filter-ellipsis */'));
});
