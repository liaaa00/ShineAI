import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { patchMediaAttachmentsMain } from '../scripts/patch-media-attachments.mjs';

const require = createRequire(import.meta.url);
const media = require('../src/main/extensions/chat-media-attachments.cjs');
const threadOwner = require('../src/main/extensions/codex-thread-owner.cjs');

test('OpenAiApiAdapter /chat/completions embeds mp4 as video_url and mp3 as input_audio and strips internal metadata', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-media-cc-'));
  try {
    const mp4 = path.join(tmp, 'clip.mp4');
    const mp3 = path.join(tmp, 'voice.mp3');
    const png = path.join(tmp, 'shot.png');
    fs.writeFileSync(mp4, Buffer.from('FAKE_MP4_BYTES'));
    fs.writeFileSync(mp3, Buffer.from('FAKE_MP3_BYTES'));
    fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const rawText = `请分析这个视频和音频\n[文件: ${mp4}]\n[文件: ${mp3}]`;
    const built = media.buildOpenAiUserContent({
      rawText,
      imageItems: [{ path: png, name: 'shot.png' }],
      baseText: rawText,
      supportsVision: true,
      mediaDisabledAtRuntime: false,
      logger: { info() {}, warn() {} },
    });

    assert.ok(built);
    assert.equal(built.degraded, false);
    assert.ok(Array.isArray(built.content));
    assert.equal(built.content.every((p) => media.isNonEmptyMultimodalPart(p)), true);

    const videoPart = built.content.find((p) => p.type === 'video_url');
    assert.ok(videoPart);
    assert.equal(videoPart.video_url.url, `data:video/mp4;base64,${Buffer.from('FAKE_MP4_BYTES').toString('base64')}`);

    const audioPart = built.content.find((p) => p.type === 'input_audio');
    assert.ok(audioPart);
    assert.equal(audioPart.input_audio.format, 'mp3');
    assert.equal(audioPart.input_audio.data, Buffer.from('FAKE_MP3_BYTES').toString('base64'));

    // Sanitization strips internal `_shineMedia` before sending to /chat/completions
    const sanitized = media.sanitizeChatCompletionsBody({
      model: 'gemini-4-neon',
      messages: [{ role: 'user', content: built.content }],
    });
    const outVideo = sanitized.messages[0].content.find((p) => p.type === 'video_url');
    const outAudio = sanitized.messages[0].content.find((p) => p.type === 'input_audio');
    assert.equal('_shineMedia' in outVideo, false);
    assert.equal('_shineMedia' in outAudio, false);
    assert.deepEqual(Object.keys(outVideo), ['type', 'video_url']);
    assert.deepEqual(Object.keys(outAudio), ['type', 'input_audio']);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('OpenAiApiAdapter /responses uploads video via POST /files -> input_video_reference + video_read tool, with input_file fallback on 404', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-media-resp-'));
  const mp4 = path.join(tmp, 'demo.mp4');
  fs.writeFileSync(mp4, Buffer.from('MP4_TEST_STREAM'));

  let uploadCalls = 0;
  let lastAuth = '';
  let lastMultipart = '';
  let filesStatus = 200;

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/files') {
      uploadCalls += 1;
      lastAuth = req.headers.authorization || '';
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        lastMultipart = Buffer.concat(chunks).toString('utf8');
        if (filesStatus !== 200) {
          res.writeHead(filesStatus, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Not found' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'file_vid_001', object: 'file', purpose: 'user_data' }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // 1. Native OpenAI Responses API flow when /v1/files is supported
    const built = media.buildOpenAiUserContent({
      rawText: `看看这段视频 [视频: ${mp4}]`,
      supportsVision: true,
      logger: { info() {}, warn() {} },
    });
    const messages = [{ role: 'user', content: built.content }];
    const apiClient = { config: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-test' }, userAgent: 'ShineAI-Test' };

    await media.prepareResponsesMediaUploads(apiClient, messages);
    // Second call must reuse cached file_id without re-uploading
    await media.prepareResponsesMediaUploads(apiClient, messages);

    assert.equal(uploadCalls, 1);
    assert.equal(lastAuth, 'Bearer sk-test');
    assert.ok(lastMultipart.includes('name="purpose"'));
    assert.ok(lastMultipart.includes('user_data'));
    assert.ok(lastMultipart.includes('MP4_TEST_STREAM'));

    const convertedParts = messages[0].content.map((p) => media.convertPartToResponsesInput(p)).filter(Boolean);
    const vidRef = convertedParts.find((p) => p.type === 'input_video_reference');
    assert.deepEqual(vidRef, { type: 'input_video_reference', execution: 'server', file_id: 'file_vid_001' });

    const reqBody = media.attachResponsesVideoReadToolIfNeeded({
      model: 'gpt-6.3-astra',
      input: [{ role: 'user', content: convertedParts }],
      tools: [{ type: 'function', name: 'read_file' }],
    });
    assert.equal(reqBody.tools.filter((t) => t.type === 'video_read').length, 1);
    assert.deepEqual(reqBody.tools.find((t) => t.type === 'video_read'), { type: 'video_read', execution: 'server' });

    // Calling attachResponsesVideoReadToolIfNeeded again does not duplicate video_read
    media.attachResponsesVideoReadToolIfNeeded(reqBody);
    assert.equal(reqBody.tools.filter((t) => t.type === 'video_read').length, 1);

    // 2. Fallback when gateway returns 404 on /v1/files -> emits input_file (which Gemini compat maps to inlineData)
    filesStatus = 404;
    const built2 = media.buildOpenAiUserContent({
      rawText: `看看这段视频 [视频: ${mp4}]`,
      supportsVision: true,
      logger: { info() {}, warn() {} },
    });
    const messages2 = [{ role: 'user', content: built2.content }];
    const apiClient2 = { config: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-test' } };

    await media.prepareResponsesMediaUploads(apiClient2, messages2);
    assert.equal(apiClient2._filesApiUnsupported, true);
    const fallbackParts = messages2[0].content.map((p) => media.convertPartToResponsesInput(p)).filter(Boolean);
    const inputFile = fallbackParts.find((p) => p.type === 'input_file');
    assert.ok(inputFile);
    assert.equal(inputFile.filename, 'demo.mp4');
    assert.ok(inputFile.file_data.startsWith('data:video/mp4;base64,'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('auto-degrade recognizes video/audio 400 errors and downgrades media blocks while preserving local paths', () => {
  assert.equal(media.looksLikeMediaUnsupportedError('Invalid content type: video_url is not supported'), true);
  assert.equal(media.looksLikeMediaUnsupportedError('Tool type video_read is not allowed'), true);
  assert.equal(media.looksLikeMediaUnsupportedError('model does not support input_audio'), true);
  assert.equal(media.looksLikeMediaUnsupportedError('rate limit exceeded 429'), false);

  const msgs = [{
    role: 'user',
    content: [
      { type: 'text', text: '帮我分析' },
      { type: 'video_url', video_url: { url: 'data:video/mp4;base64,AAAA' }, _shineMedia: { path: 'D:\\clip.mp4' } },
      { type: 'input_audio', input_audio: { data: 'BBBB', format: 'mp3' }, _shineMedia: { path: 'D:\\a.mp3' } },
    ],
  }];
  const changed = media.downgradeMediaBlocksInMessages(msgs);
  assert.equal(changed, true);
  assert.equal(typeof msgs[0].content, 'string');
  assert.ok(msgs[0].content.includes('D:\\clip.mp4'));
  assert.ok(msgs[0].content.includes('D:\\a.mp3'));
  assert.ok(msgs[0].content.includes('视频内容已移除'));
  assert.ok(msgs[0].content.includes('音频内容已移除'));
});

test('CodexAdapter turn/start emits schema-valid localImage/localAudio and falls back to text-only if Codex rejects multimodal variant', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-codex-media-'));
  try {
    const img = path.join(tmp, 'ui.png');
    const aud = path.join(tmp, 'note.wav');
    const vid = path.join(tmp, 'walkthrough.mp4');
    fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    fs.writeFileSync(aud, Buffer.from('RIFF_WAV'));
    fs.writeFileSync(vid, Buffer.from('MP4_BODY'));

    const prompt = `看下界面和录音\n[图片: ${img}]\n[文件: ${aud}]\n[文件: ${vid}]`;
    const inputs = media.buildCodexTurnInput(prompt, { ffmpegPath: '' });
    assert.equal(inputs[0].type, 'text');
    assert.ok(inputs[0].text.includes(vid));
    assert.deepEqual(inputs.find((x) => x.type === 'localImage'), { type: 'localImage', path: img });
    assert.deepEqual(inputs.find((x) => x.type === 'localAudio'), { type: 'localAudio', path: aud });

    // sendTurn automatically passes multimodal input and gracefully retries text-only on unknown variant error
    const rpcCalls = [];
    const fakeHost = {
      async rpc(_key, method, params) {
        rpcCalls.push({ method, params });
        if (rpcCalls.length === 1) {
          throw new Error('unknown variant `localAudio`, expected one of `text`, `image`');
        }
        return { turn: { id: 'turn-1' } };
      },
    };
    const res = await threadOwner.sendTurn(fakeHost, 'sess-1', { threadId: 'th-1' }, {
      threadId: 'th-1',
      input: [{ type: 'text', text: prompt }],
    });
    assert.equal(res.turn.id, 'turn-1');
    assert.equal(rpcCalls.length, 2);
    assert.equal(rpcCalls[0].params.input.some((x) => x.type === 'localImage'), true);
    assert.equal(rpcCalls[0].params.input.some((x) => x.type === 'localAudio'), true);
    assert.equal(rpcCalls[1].params.input.length, 1);
    assert.equal(rpcCalls[1].params.input[0].type, 'text');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('src/main/index.js has all 13 media attachment patches applied and idempotent', () => {
  const mainSrc = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  for (const marker of [
    '/* shine-media-nv */',
    '/* shine-media-cc-stream */',
    '/* shine-media-cc-nonstream */',
    '/* shine-media-resp-upload */',
    '/* shine-media-resp-tool */',
    '/* shine-media-resp-parts */',
    '/* shine-media-agentloop */',
    '/* shine-media-downgrade */',
    '/* shine-media-errcheck */',
    '/* shine-media-resp-expired */',
    '/* shine-media-codex-url */',
    '/* shine-media-codex-inject */',
    '/* shine-media-codex-proxy */',
  ]) {
    assert.ok(mainSrc.includes(marker), `missing marker ${marker}`);
  }
  assert.equal(patchMediaAttachmentsMain(mainSrc), mainSrc);
});

test('gateway contract: joinProxyTargetUrl avoids /v1/v1, expired file_id invalidates without disabling vision, 413 does not poison /v1/files, and Codex proxy injects input_video_reference + video_read', async () => {
  // 1. URL deduplication
  assert.equal(media.joinProxyTargetUrl('https://xiangxinai123.xyz/v1', '/v1/responses'), 'https://xiangxinai123.xyz/v1/responses');
  assert.equal(media.joinProxyTargetUrl('https://xiangxinai123.xyz/openai/v1', '/v1/responses'), 'https://xiangxinai123.xyz/openai/v1/responses');
  assert.equal(media.joinProxyTargetUrl('https://xiangxinai123.xyz/v1', '/responses'), 'https://xiangxinai123.xyz/v1/responses');

  // 2. Expired staged video error never disables vision permanently
  const expiredMsg = 'Video file "file_vid_abc" was not found or has expired; please upload it via POST /v1/files before calling /v1/responses';
  assert.equal(media.isStagedVideoExpiredError(expiredMsg), true);
  assert.equal(media.looksLikeMediaUnsupportedError(expiredMsg), false);

  // 3. Mock 中转站 /v1/files: first call returns 413 (must NOT poison _filesApiUnsupported),
  // second call returns file_vid_1, then after invalidation third call returns file_vid_2
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-codex-proxy-vid-'));
  const mp4 = path.join(tmp, 'clip.mp4');
  fs.writeFileSync(mp4, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]));

  let fileSeq = 0;
  let forceStatus = 413;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/files') {
      req.resume();
      req.on('end', () => {
        if (forceStatus !== 200) {
          res.writeHead(forceStatus, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Uploaded video exceeds the 128 MiB staging limit' } }));
          return;
        }
        fileSeq += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: `file_vid_${fileSeq}`, object: 'file', purpose: 'user_data', status: 'processed' }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  try {
    const apiClient = { config: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-key' } };
    const built = media.buildOpenAiUserContent({ rawText: `[视频: ${mp4}]`, supportsVision: true, logger: { info() {}, warn() {} } });
    const msgs = [{ role: 'user', content: built.content }];

    // 413 must NOT set _filesApiUnsupported
    await media.prepareResponsesMediaUploads(apiClient, msgs);
    assert.equal(Boolean(apiClient._filesApiUnsupported), false);

    // Next attempt succeeds with file_vid_1
    forceStatus = 200;
    await media.prepareResponsesMediaUploads(apiClient, msgs);
    const vidPart = msgs[0].content.find((p) => p.type === 'video_url');
    assert.equal(vidPart._shineUploadedFileId, 'file_vid_1');

    // Simulate expired file_id -> invalidate -> re-upload produces file_vid_2
    assert.equal(media.invalidateUploadedVideoFiles(apiClient, msgs), true);
    await media.prepareResponsesMediaUploads(apiClient, msgs);
    assert.equal(vidPart._shineUploadedFileId, 'file_vid_2');

    // 4. Codex CLI custom-gateway video bridge: prepareCodexTurnInput + injectPendingCodexProxyVideos
    const fakeSession = {
      threadId: 'th-vid',
      config: { apiBaseUrl: `http://127.0.0.1:${port}`, apiKey: 'sk-key' },
    };
    const codexInput = await media.prepareCodexTurnInput(fakeSession, `看第 5-10 秒发生了什么 [文件: ${mp4}]`, { ffmpegPath: '' });
    assert.equal(codexInput[0].type, 'text');
    assert.ok(codexInput[0].text.includes('/v1/files'));
    assert.equal(fakeSession._pendingCodexVideoRefs.length, 1);
    assert.equal(fakeSession._pendingCodexVideoRefs[0].fileId, 'file_vid_3');

    const proxyBody = {
      model: 'gpt-6.3-astra',
      input: [
        { role: 'developer', content: 'sys' },
        { role: 'user', content: [{ type: 'input_text', text: codexInput[0].text }] },
      ],
      tools: [{ type: 'function', name: 'shell' }],
    };
    const injected = media.injectPendingCodexProxyVideos(fakeSession, proxyBody);
    assert.equal(injected, true);
    assert.equal(fakeSession._pendingCodexVideoRefs.length, 0);
    assert.deepEqual(proxyBody.input[1].content[1], {
      type: 'input_video_reference',
      execution: 'server',
      file_id: 'file_vid_3',
    });
    assert.deepEqual(proxyBody.tools.find((t) => t.type === 'video_read'), {
      type: 'video_read',
      execution: 'server',
    });
    // Subsequent round does not re-inject
    assert.equal(media.injectPendingCodexProxyVideos(fakeSession, proxyBody), false);
  } finally {
    await new Promise((r) => server.close(r));
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});
