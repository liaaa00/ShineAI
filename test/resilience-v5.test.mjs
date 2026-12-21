import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  MAX_IMAGE_BYTES,
  MAX_RAW_IMAGE_BYTES,
  VIEW_IMAGE_TOOL_DEF,
  executeViewImage,
} from '../src/main/extensions/openai-view-image.cjs';
import {
  applyHunksToContent,
  executeApplyPatch,
  findUniqueReplacementMatch,
} from '../src/main/extensions/tolerant-edit.cjs';
import {
  ToolRoundRecovery,
  isPermanentConfigUnavailableError,
} from '../src/main/extensions/tool-round-recovery.cjs';
import relayVideoSettings from '../src/main/chunks/relayVideoSettings-DKFXhQI8.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makePathGuard(allowedRoot) {
  return {
    getAllowedRoots: () => [allowedRoot],
    async assertPathAllowed(p) {
      return path.resolve(allowedRoot, p);
    },
  };
}

test('Resilience v5 Fix A: view_image auto-compresses oversized screenshots (>1.5 MB, <=20 MB)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-v5-img-'));
  try {
    // Build a synthetic 1.8 MB PNG header + payload (exceeds 1.5 MB wire budget, under 20 MB cap)
    const pngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x07, 0x80, // width 1920
      0x00, 0x00, 0x04, 0x38, // height 1080
    ]);
    const fakeBigPng = Buffer.concat([pngHeader, Buffer.alloc(1_850_000, 0xab)]);
    const shotPath = path.join(dir, 'v1_3_20.png');
    fs.writeFileSync(shotPath, fakeBigPng);

    // Fake JPEG output (valid SOI + SOF0 1600x900)
    const fakeJpeg = Buffer.from([
      0xff, 0xd8,
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x84, 0x06, 0x40, // 900 height, 1600 width
      0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
      0xff, 0xd9,
    ]);
    let capturedImages = null;
    let compressorCalled = false;

    const msg = await executeViewImage(makePathGuard(dir), { file_path: shotPath }, {
      compressImage(buf, mime, target) {
        compressorCalled = true;
        assert.equal(buf.length, fakeBigPng.length);
        assert.equal(mime, 'image/png');
        assert.ok(target < MAX_IMAGE_BYTES);
        return { buf: fakeJpeg, mimeType: 'image/jpeg', dims: { width: 1600, height: 900 } };
      },
      onToolImages(imgs) {
        capturedImages = imgs;
      },
    });

    assert.equal(compressorCalled, true);
    assert.ok(Array.isArray(capturedImages) && capturedImages.length === 1);
    assert.equal(capturedImages[0].mimeType, 'image/jpeg');
    assert.equal(Buffer.from(capturedImages[0].data, 'base64').equals(fakeJpeg), true);
    assert.match(msg, /auto-compressed from 1\.76 MB image\/png -> \d+ KB image\/jpeg/);
    assert.match(msg, /1600x900/);
    assert.match(VIEW_IMAGE_TOOL_DEF.description, /20 MB/);

    // When compressor returns null, clear error explains auto-compression failed
    await assert.rejects(
      executeViewImage(makePathGuard(dir), { file_path: shotPath }, { compressImage: () => null }),
      /could not be auto-compressed/
    );

    // SVG stays rejected with read_file hint
    const svgPath = path.join(dir, 'icon.svg');
    fs.writeFileSync(svgPath, '<svg></svg>', 'utf8');
    await assert.rejects(
      executeViewImage(makePathGuard(dir), { file_path: svgPath }),
      /use read_file/
    );

    assert.equal(MAX_RAW_IMAGE_BYTES, 20 * 1024 * 1024);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Resilience v5 Fix B1: apply_patch resolves sequential multi-hunk self-collision (Screenshots 8 & 9 replay)', () => {
  // Exact structure from whale.js:
  // Hunk #1 flips upper loop from (a, c, b, b, c, d) -> (a, b, c, b, d, c).
  // Hunk #2 flips lower loop from (a, b, c, b, d, c) -> (a, c, b, b, c, d).
  // Previously Hunk #2 saw BOTH Hunk #1's newly written line AND the real target below -> "matched 2 locations"!
  const whaleSrc = [
    'function buildFin() {',
    '  for (let i = 0; i < n; i++) {',
    '    // s increases with i (+Z), c moves from leading to trailing (-X): a,c,b gives +Y',
    '    indices.push(a, c, b, b, c, d);',
    '  }',
    '}',
    '',
    'function buildFluke() {',
    '  for (let i = 0; i < m; i++) {',
    '    // fluke surface winding',
    '    indices.push(a, b, c, b, d, c);',
    '  }',
    '}',
    '',
  ].join('\n');

  const hunks = [
    {
      header: '',
      lines: [
        { tag: '-', text: '    // s increases with i (+Z), c moves from leading to trailing (-X): a,c,b gives +Y' },
        { tag: '-', text: '    indices.push(a, c, b, b, c, d);' },
        { tag: '+', text: '    // s increases with i (+Z), c moves from leading to trailing (-X): a,b,c gives +Y' },
        { tag: '+', text: '    indices.push(a, b, c, b, d, c);' },
      ],
    },
    {
      header: '',
      lines: [
        { tag: '-', text: '    indices.push(a, b, c, b, d, c);' },
        { tag: '+', text: '    indices.push(a, c, b, b, c, d);' },
      ],
    },
  ];

  const res = applyHunksToContent('whale.js', whaleSrc, hunks);
  assert.equal(res.stagesUsed[0], 'exact');
  assert.equal(res.stagesUsed[1], 'exact_sequential');
  assert.ok(res.content.includes('function buildFin() {\n  for (let i = 0; i < n; i++) {\n    // s increases with i (+Z), c moves from leading to trailing (-X): a,b,c gives +Y\n    indices.push(a, b, c, b, d, c);'));
  assert.ok(res.content.includes('function buildFluke() {\n  for (let i = 0; i < m; i++) {\n    // fluke surface winding\n    indices.push(a, c, b, b, c, d);'));
});

test('Resilience v5 Fix B2: apply_patch supports @@ anchor disambiguation & whitespace_normalized (Screenshot 5 replay)', () => {
  // Screenshot 5: model omitted space in `#include<emissivemap_fragment>` when file has `#include <emissivemap_fragment>`
  const shaderSrc = [
    'shader.onBeforeCompile = (s) => {',
    "  s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `",
    '    #include <emissivemap_fragment>',
    '    // 侧逆光轮廓（湿润皮肤的边缘光）',
    '    vec3 rim = uRimCol * fres * 1.35;',
    '  `);',
    '};',
  ].join('\n');

  const oldBlock = [
    "  s.fragmentShader = s.fragmentShader.replace('#include<emissivemap_fragment>', `",
    '    #include <emissivemap_fragment>',
    '    // 侧逆光轮廓（湿润皮肤的边缘光）',
    '    vec3 rim = uRimCol * fres * 1.35;',
  ].join('\n');
  const newBlock = [
    "  s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `",
    '    #include <emissivemap_fragment>',
    '    // 侧逆光轮廓（湿润皮肤的边缘光）',
    '    vec3 rim = uRimCol * fres * 2.2;',
  ].join('\n');

  const m = findUniqueReplacementMatch(shaderSrc, oldBlock, newBlock);
  assert.equal(m.ok, true);
  assert.equal(m.stage, 'whitespace_normalized');

  // @@ <anchor> header disambiguation when identical block appears in two functions
  const twoFns = [
    'function firstFn() {',
    '  return compute(1);',
    '}',
    'function secondFn() {',
    '  return compute(1);',
    '}',
  ].join('\n');

  const anchored = applyHunksToContent('two.js', twoFns, [{
    header: 'function secondFn()',
    lines: [
      { tag: '-', text: '  return compute(1);' },
      { tag: '+', text: '  return compute(2);' },
    ],
  }]);
  assert.equal(anchored.stagesUsed[0], 'exact_anchored');
  assert.ok(anchored.content.includes('function firstFn() {\n  return compute(1);'));
  assert.ok(anchored.content.includes('function secondFn() {\n  return compute(2);'));
});

test('Resilience v5 Fix B3: apply_patch failure diagnostics include numbered match contexts, closest lines & typo hints (Screenshot 7 replay)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-v5-patch-'));
  try {
    const file = path.join(dir, 'main.js');
    fs.writeFileSync(file, [
      'function a() {',
      '  const x = 1;',
      '  doWork(x);',
      '}',
      'function b() {',
      '  const x = 1;',
      '  doWork(x);',
      '}',
      'function spawnSpray() {',
      '  spray.spawn(',
      '    -6.2 + (Math.random()-0.5)*5.0, 2.3 + Math.random()*1.3, 10.2',
      '  );',
      '}',
    ].join('\n'), 'utf8');

    // 1. True ambiguity must fail safely AND output numbered Occurrence 1 / Occurrence 2 contexts
    await assert.rejects(
      executeApplyPatch(makePathGuard(dir), {
        patch: [
          '*** Begin Patch',
          `*** Update File: ${file}`,
          '@@',
          '-  doWork(x);',
          '+  doWork(x + 1);',
          '*** End Patch',
        ].join('\n'),
      }),
      (err) => {
        assert.match(err.message, /matched 2 locations/);
        assert.match(err.message, /Occurrence 1 \(around line 3\)/);
        assert.match(err.message, /Occurrence 2 \(around line 7\)/);
        assert.match(err.message, /\b3 \|   doWork\(x\);/);
        assert.match(err.message, /\b7 \|   doWork\(x\);/);
        return true;
      }
    );

    // 2. Screenshot 7 typo: accidental identical '-' and '+' line + not_found must print closest actual lines & typo hint
    await assert.rejects(
      executeApplyPatch(makePathGuard(dir), {
        patch: [
          '*** Begin Patch',
          `*** Update File: ${file}`,
          '@@',
          '-  spray.spawn(',
          '-    -7.5 + (Math.random()-0.5)*5.5, 2.0 + Math.random()*1.4, 8.5',
          '+  spray.spawn(',
          '-    -6.2 + (Math.random()-0.5)*5.0, 2.3 + Math.random()*1.3, 10.2',
          '+    -6.2 + (Math.random()-0.5)*5.0, 2.3 + Math.random()*1.3, 10.2',
          '*** End Patch',
        ].join('\n'),
      }),
      (err) => {
        assert.match(err.message, /not found in the file/);
        assert.match(err.message, /Hint: hunk has identical "-" and "\+" line/);
        assert.match(err.message, /Closest actual file content/);
        assert.match(err.message, /10 \|   spray\.spawn\(/);
        return true;
      }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Resilience v5 Fix C: RelayVideoMcpServer tools/list & HTTP 405 error instruct fallback to code rendering, and ToolRoundRecovery soft-pauses it', async () => {
  // Spin up a tiny mock nginx 405 server (exact replay of Screenshot 1)
  const server = http.createServer((req, res) => {
    res.writeHead(405, { 'Content-Type': 'text/html' });
    res.end('<html><head><title>405 Not Allowed</title></head><body><center><h1>405 Not Allowed</h1></center><hr><center>nginx</center></body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const child = spawn(process.execPath, [path.join(root, 'src/main/mcp/RelayVideoMcpServer.js')], {
    env: {
      ...process.env,
      RELAY_VIDEO_BASE_URL: `http://127.0.0.1:${port}`,
      RELAY_VIDEO_API_KEY: 'sk-mock-test-key',
      RELAY_VIDEO_MODEL: 'sora-2',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  try {
    let buffer = '';
    const responses = new Map();
    const waiters = new Map();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id != null) {
            responses.set(msg.id, msg);
            const w = waiters.get(msg.id);
            if (w) { waiters.delete(msg.id); w(msg); }
          }
        } catch {}
      }
    });

    const rpc = (id, method, params = {}) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP RPC timeout for ${method}`)), 8000);
      waiters.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    await rpc(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });

    const listRes = await rpc(2, 'tools/list');
    const genVideo = listRes.result?.tools?.find((t) => t.name === 'generate_video');
    assert.ok(genVideo, 'generate_video tool must be listed');
    assert.match(genVideo.description, /do NOT use for programmatic 3D\/WebGL\/Three\.js/i);
    assert.match(genVideo.description, /do NOT stop at writing a prompt file/i);
    assert.match(genVideo.description, /fall back to coding and rendering/i);

    const callRes = await rpc(3, 'tools/call', {
      name: 'generate_video',
      arguments: { prompt: 'Humpback whale breaching cinematic ocean shot' },
    });
    assert.equal(callRes.result?.isError, true);
    const errText = callRes.result?.content?.[0]?.text || '';
    assert.match(errText, /405|Not Allowed/i);
    assert.match(errText, /当前会话内该生视频接口不可用/);
    assert.match(errText, /直接改用代码渲染交付，不要仅写 prompt 文件就结束/);

    // Verify ToolRoundRecovery recognizes this real 405 error as permanent & soft-pauses generate_video immediately
    assert.equal(isPermanentConfigUnavailableError(errText), true);
    const guard = new ToolRoundRecovery();
    const loopMethods = {
      resolveToolFailureIdentity: (name, args) => {
        const p = JSON.parse(args || '{}');
        return { trackKey: `${name}\0${p.server_id}\0${p.tool_name}`, displayName: `${name}(${p.server_id}/${p.tool_name})` };
      },
      isSoftToolFailure: () => false,
    };
    const vidArgs = JSON.stringify({ server_id: 'relay-video', tool_name: 'generate_video', arguments: { prompt: 'whale' } });
    const stopped = guard.observe(loopMethods, [{
      toolName: 'call_mcp_tool',
      toolCall: { id: 'c1', function: { arguments: vidArgs } },
      toolResult: errText,
      isError: true,
    }]);
    assert.equal(stopped, false);
    assert.equal(guard.blocked(loopMethods, 'call_mcp_tool', vidArgs), true);
  } finally {
    child.kill();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('Resilience v5 Fix C2: relayVideoSettings never hijacks chat provider URL when videoGeneration is unconfigured and setup prompt allows code-rendered animations', () => {
  // Unconfigured videoGeneration must return null even if session has a chat/Codex apiBaseUrl + apiKey
  assert.equal(
    relayVideoSettings.resolveRelayVideoConfig({}, { apiBaseUrl: 'https://codex-gateway.example/v1', apiKey: 'sk-chat-key' }),
    null
  );
  assert.equal(
    relayVideoSettings.buildRelayVideoCredentialEnv({}, { apiBaseUrl: 'https://codex-gateway.example/v1', apiKey: 'sk-chat-key' }),
    null
  );

  // Explicitly configured videoGeneration still resolves with source === 'settings'
  const configured = relayVideoSettings.resolveRelayVideoConfig(
    { videoGeneration: { apiBaseUrl: 'https://video.example/v1/videos', apiKey: 'sk-vid-key', model: 'sora-2', protocol: 'openai' } },
    { apiBaseUrl: 'https://codex-gateway.example/v1', apiKey: 'sk-chat-key' }
  );
  assert.deepEqual(configured, {
    apiBaseUrl: 'https://video.example/v1/videos',
    apiKey: 'sk-vid-key',
    model: 'sora-2',
    protocol: 'openai',
    source: 'settings',
  });

  // Setup reminder when unconfigured explicitly tells Codex/models to code & render animation tasks instead of stopping at prompt.md
  const reminder = relayVideoSettings.buildVideoGenerationSetupReminder({});
  assert.match(reminder, /直接编写并渲染代码动画交付/);
  assert.match(reminder, /不要只写 prompt 文件就结束/);
  assert.equal(
    relayVideoSettings.buildVideoGenerationSetupReminder({
      videoGeneration: { apiBaseUrl: 'https://video.example/v1/videos', apiKey: 'sk-vid-key' },
    }),
    ''
  );
});

test('Resilience v5 Fix D: renderer omits duplicate red failure label when BackgroundToolUI.Badge is present', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes('/* shine-resilience-v5-relay-vid-desc */'));

  const rvSrc = fs.readFileSync(path.join(root, 'src/main/mcp/RelayVideoMcpServer.js'), 'utf8');
  assert.ok(rvSrc.includes('/* shine-resilience-v5-vid-tool-desc */'));
  assert.ok(rvSrc.includes('/* shine-resilience-v5-vid-405-fallback */'));

  const riSrc = fs.readFileSync(path.join(root, 'src/main/mcp/RelayImageMcpServer.js'), 'utf8');
  assert.ok(riSrc.includes('/* shine-resilience-v5-img-405-fallback */'));

  const rendSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(rendSrc.includes('/* shine-resilience-v5-bg-no-dup-fail */ !backgroundJob && isResult && isHardError'));
});
