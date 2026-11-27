import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const adapter = require('../src/main/extensions/image-async-adapter.cjs');

// 一个最小的异步网关：POST 立刻回排队任务，GET 任务地址才给图。
// 这正是 xiagnxinai 这类只代理 seedream 的站点的行为，也是对话生图失败的原因。
function startFakeGateway({ b64, pollsUntilDone = 2, rejectSize = false }) {
  let polls = 0;
  const seen = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/images/generations') {
      let raw = '';
      req.on('data', c => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        seen.push(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'mcp_test_1', object: 'image', status: 'queued' }));
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/media/tasks/mcp_test_1') {
      polls += 1;
      if (polls < pollsUntilDone) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'mcp_test_1', status: 'running', progress: 40 }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'mcp_test_1', status: 'succeeded', progress: 100, image_url: 'http://127.0.0.1:' + server.address().port + '/img.png' }));
      return;
    }
    if (req.method === 'GET' && req.url === '/img.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(Buffer.from(b64, 'base64'));
      return;
    }
    res.writeHead(404).end('{}');
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen, polls: () => polls }));
  });
}

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('异步网关：排队任务会被轮询到出图，并翻成 data[].b64_json', async () => {
  const gateway = await startFakeGateway({ b64: PNG_B64 });
  // 轮询间隔 2.5s 是给真实上游的，这里缩短以免测试变慢。
  const started = await adapter.start({
    upstreamBase: 'http://127.0.0.1:' + gateway.port + '/v1',
    apiKey: 'k',
    model: 'seedream-5.0',
  });
  try {
    const res = await fetch(started.origin + '/v1/images/generations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'seedream-5.0', prompt: 'a cat', n: 1 }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.length, 1);
    assert.equal(typeof body.data[0].b64_json, 'string');
    assert.ok(body.data[0].b64_json.length > 0);
    assert.ok(gateway.polls() >= 2, '应当至少轮询两次');
  } finally {
    await started.close();
    gateway.server.close();
  }
});

test('尺寸翻译：不把像素尺寸透传给只认比例的画图模型', () => {
  const params = adapter.translateSize('1024x1024');
  assert.equal(params.aspect_ratio, '1:1');
  assert.equal(params.resolution, '2K');
  assert.equal(params.size, undefined, '不能带 size，否则上游会以像素不足拒绝');
  assert.equal(adapter.translateSize('1792x1024').aspect_ratio, '16:9');
  assert.equal(adapter.translateSize('1024x1792').aspect_ratio, '9:16');
  assert.deepEqual(adapter.translateSize('1024'), {});
  assert.deepEqual(adapter.translateSize(''), {});
});

test('尺寸翻译：用户说 4K 就给 4K，不再恒定 2K', () => {
  assert.equal(adapter.translateSize('4K').resolution, '4K');
  assert.equal(adapter.translateSize('3K').resolution, '3K');
  assert.equal(adapter.translateSize('1024x1792 4K').resolution, '4K');
  assert.equal(adapter.translateSize('16:9 3K').resolution, '3K');
  // 像素尺寸按短边推档位：4096 短边属于 4K，2048 属于 2K。
  assert.equal(adapter.translateSize('4096x4096').resolution, '4K');
  assert.equal(adapter.translateSize('2048x2048').resolution, '2K');
});

test('尺寸翻译：未知像素比例取最近邻，不静默改成方图', () => {
  // 2048x872 ≈ 2.35，最接近 21:9；旧实现会错误地回退成 1:1。
  assert.equal(adapter.translateSize('2048x872').aspect_ratio, '21:9');
  assert.equal(adapter.translateSize('1344x1024').aspect_ratio, '4:3');
  // 直接写比例也认
  assert.equal(adapter.translateSize('21:9').aspect_ratio, '21:9');
  assert.equal(adapter.translateSize('9:16').aspect_ratio, '9:16');
});

test('尺寸翻译：auto 与无法识别的写法交给上游默认值', () => {
  assert.deepEqual(adapter.translateSize('auto'), {});
  assert.deepEqual(adapter.translateSize('abc'), {});
  assert.deepEqual(adapter.translateSize(undefined), {});
  // 只写分辨率时补 1:1，与 MCP 默认方图一致
  assert.deepEqual(adapter.translateSize('4K'), { aspect_ratio: '1:1', resolution: '4K' });
});

test('两条通道的尺寸翻译必须一致', () => {
  const direct = require('../src/main/extensions/direct-image.cjs');
  for (const size of ['1024x1024', '1024x1792 4K', '2048x872', '21:9', 'auto', '']) {
    assert.deepEqual(adapter.translateSize(size), direct.sizeParameters(size), '同一次画图在设置页和对话里必须得到相同参数：' + size);
  }
  // 只给分辨率时适配层补 1:1，直连不补；分辨率必须一致
  assert.equal(adapter.translateSize('3K').resolution, direct.sizeParameters('3K').resolution);
});

test('只对异步风格的生图配置启用适配层', () => {
  // seedream 这类模型名命中异步特征
  assert.equal(adapter.shouldAdapt({ imageGeneration: { apiBaseUrl: 'https://x/v1', apiKey: 'k', model: 'seedream-5.0' } }), true);
  // 显式标注 async 也算
  assert.equal(adapter.shouldAdapt({ imageGeneration: { apiBaseUrl: 'https://x/v1', apiKey: 'k', model: 'whatever', mode: 'async' } }), true);
  // 标准同步网关保持原样，不绕一圈
  assert.equal(adapter.shouldAdapt({ imageGeneration: { apiBaseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'gpt-image-1' } }), false);
  // 缺地址或缺密钥都不启用
  assert.equal(adapter.shouldAdapt({ imageGeneration: { apiBaseUrl: '', apiKey: 'k', model: 'seedream-5.0' } }), false);
  assert.equal(adapter.shouldAdapt({ imageGeneration: { apiBaseUrl: 'https://x/v1', apiKey: '', model: 'seedream-5.0' } }), false);
  assert.equal(adapter.shouldAdapt({}), false);
  assert.equal(adapter.shouldAdapt(null), false);
});

test('任务结果解析：兼容各网关把图放在不同字段', () => {
  const one = url => [{ url, revisedPrompt: '' }];
  assert.deepEqual(adapter.collectImageRefs({ data: [{ url: 'u1' }] }), one('u1'));
  assert.deepEqual(adapter.collectImageRefs({ output: [{ url: 'u2' }] }), one('u2'));
  assert.deepEqual(adapter.collectImageRefs({ image_url: 'u3' }), one('u3'));
  assert.deepEqual(adapter.collectImageRefs({ result_url: 'u4' }), one('u4'));
  assert.deepEqual(adapter.collectImageRefs({ data: ['u5'] }), one('u5'));
  assert.deepEqual(adapter.collectImageRefs({ b64_json: 'AAA' }), [{ b64: 'AAA', revisedPrompt: '' }]);
  // data 与单图字段同时存在时只要 data，避免重复出图
  assert.deepEqual(adapter.collectImageRefs({ data: [{ url: 'u6' }], image_url: 'u7' }), one('u6'));
  assert.deepEqual(adapter.collectImageRefs({}), []);
  assert.deepEqual(adapter.collectImageRefs(null), []);
});

test('注入给 MCP 的环境变量必须同时改掉凭据文件路径', () => {
  // 真实踩过的坑：MCP 只读 RELAY_IMAGE_LIVE_CREDS_PATH 指向的文件时，环境变量
  // 里的 BASE_URL 会被忽略。设置页写过一次凭据文件后，适配层就被整个绕过，
  // 异步接口又被当同步解析，于是"地址密钥都对却每次都失败"。
  const settings = {
    imageGeneration: { apiBaseUrl: 'https://xiangxinai123.xyz/v1', apiKey: 'k', model: 'seedream-5.0' },
  };
  const env = adapter.mcpEnvFor(settings);
  assert.ok(env.RELAY_IMAGE_BASE_URL, '必须指向本机适配层');
  assert.match(env.RELAY_IMAGE_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\/v1$/, '必须给出确定的回环地址');
  assert.ok(env.RELAY_IMAGE_LIVE_CREDS_PATH, '必须覆盖凭据文件路径，否则 MCP 会读到真实地址');
  assert.match(env.RELAY_IMAGE_LIVE_CREDS_PATH, /adapter-credentials\.json$/, '不能覆盖设置页自己写的那份文件');
  // 真实上游凭据只用于适配层，MCP 不该直接拿到
  assert.equal(env.RELAY_IMAGE_UPSTREAM_BASE_URL, 'https://xiangxinai123.xyz/v1');
  assert.equal(env.RELAY_IMAGE_UPSTREAM_API_KEY, 'k');
});

test('不需要适配的同步网关不注入任何覆盖', () => {
  // gpt-image 系列是同步接口，绕适配层只会变慢，必须原样放过
  const env = adapter.mcpEnvFor({ imageGeneration: { apiBaseUrl: 'https://x/v1', apiKey: 'k', model: 'gpt-image-1' } });
  assert.deepEqual(env, {});
});

test('端口被占用时，注入地址要跟上实际监听端口', async () => {
  const net = require('node:net');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-image-adapter-'));
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const previousHome = process.env[homeKey];
  process.env[homeKey] = testHome;
  const blocker = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(0, '127.0.0.1', resolve);
    });
    const blockedPort = blocker.address().port;
    const stateDir = path.join(testHome, '.claudeops', 'relay-image-mcp', '_state');
    fs.mkdirSync(stateDir, { recursive: true });
    const portFile = path.join(stateDir, 'adapter-port.txt');
    fs.writeFileSync(portFile, String(blockedPort));
    const settings = { imageGeneration: { apiBaseUrl: 'https://x/v1', apiKey: 'k', model: 'seedream-5.0' } };
    assert.equal(adapter.originForSync(settings), `http://127.0.0.1:${blockedPort}`);
    const real = await adapter.originFor(settings);
    assert.notEqual(real, `http://127.0.0.1:${blockedPort}`);
    assert.equal(fs.readFileSync(portFile, 'utf8'), new URL(real).port);
    const env = adapter.mcpEnvFor(settings);
    assert.equal(env.RELAY_IMAGE_BASE_URL, `${real}/v1`);
    assert.equal(env.RELAY_IMAGE_LIVE_CREDS_PATH, path.join(stateDir, 'adapter-credentials.json'));
  } finally {
    if (blocker.listening) await new Promise(resolve => blocker.close(resolve));
    await adapter.shutdown();
    if (previousHome === undefined) delete process.env[homeKey];
    else process.env[homeKey] = previousHome;
    fs.rmSync(testHome, { recursive: true, force: true });
  }
});
