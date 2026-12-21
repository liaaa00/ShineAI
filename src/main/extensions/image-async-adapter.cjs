'use strict';
// 生图协议的本地适配层。
//
// 为什么需要它：对话里的画图走的是内置 MCP（RelayImageMcpServer），它按 OpenAI
// 2024 年的同步语义工作 —— 一次 POST /images/generations 直接拿回
// `data:[{b64_json|url}]`，否则就报「未在 SSE 响应中找到 image_generation_call 结果」。
//
// 但很多聚合网关（例如只代理 seedream / sora 的站点）实际是异步的：
//   POST /v1/images/generations -> { id:"mcp_xxx", status:"queued", object:"image" }
//   GET  /v1/media/tasks/{id}   -> { status:"succeeded", result_url:"https://..." }
// 而且它们只认 aspect_ratio + resolution，收到 1024x1024 的 size 会以
// 「image size must be at least 3686400 pixels」直接判参数非法。
//
// 直接把混淆的 MCP 服务器改掉既不可读也不可测，所以这里在本机起一个极小的
// HTTP 服务，把「同步请求」翻译成「异步提交 + 轮询 + 取回字节」，再用 MCP 期待的
// b64_json 形态回给它。MCP 的 RELAY_IMAGE_BASE_URL 指向这个服务即可，上游真实
// 地址和密钥仍由主进程按设置注入（见 RELAY_IMAGE_UPSTREAM_*）。
//
// 只监听 127.0.0.1，随机端口，无外部可达面。
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const POLL_INTERVAL_MS = 2500;
const TASK_TIMEOUT_MS = 540000;
const DOWNLOAD_TIMEOUT_MS = 180000;
const MAX_REQUEST_BODY_BYTES = 1024 * 1024; // 1 MiB DoS cap

let cachedAdapterToken = null;
function getAdapterToken() {
  if (!cachedAdapterToken) cachedAdapterToken = crypto.randomBytes(24).toString('hex');
  return cachedAdapterToken;
}

function tokenMatches(provided, expected) {
  if (!expected) return true;
  if (typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const trim = value => (typeof value === 'string' ? value.trim() : '');

// 尺寸翻译必须和直连通道完全一致，否则同一次画图在设置页和对话里会得到
// 不同比例。这里直接复用 direct-image 的实现，不在两处各写一份。
// direct-image 顶层只依赖 fs/os/path，不会拉起 electron，可安全 require。
const { sizeParameters } = require('./direct-image.cjs');
function translateSize(size) {
  const params = sizeParameters(size);
  // 只给分辨率、没给比例时补齐 1:1：MCP 那边默认就是方图，显式写出更可预期。
  if (params.resolution && !params.aspect_ratio) params.aspect_ratio = '1:1';
  return params;
}

function statusOf(body) {
  const raw = body && (body.status || body.state || body.phase);
  return typeof raw === 'string' ? raw.toLowerCase() : '';
}

const DONE_STATES = ['succeeded', 'success', 'completed', 'complete', 'done', 'finished'];
const FAILED_STATES = ['failed', 'failure', 'error', 'cancelled', 'canceled', 'rejected'];

function taskEndpoints(root, id) {
  const base = root.replace(/\/+$/, '');
  const origin = base.replace(/\/v1$/i, '');
  return Array.from(new Set([
    origin + '/v1/media/tasks/' + encodeURIComponent(id),
    base + '/media/tasks/' + encodeURIComponent(id),
    base + '/images/generations/' + encodeURIComponent(id),
  ]));
}

// 各网关把图片放在不同字段里，按常见顺序挑第一个非空的。
// 统一输出 { url, revisedPrompt } 或 { b64 }，下游不必再分情况处理。
function collectImageRefs(body) {
  if (!body || typeof body !== 'object') return [];
  const refs = [];
  const take = item => {
    if (typeof item === 'string' && item.trim()) { refs.push({ url: item.trim(), revisedPrompt: '' }); return; }
    if (!item || typeof item !== 'object') return;
    if (typeof item.b64_json === 'string' && item.b64_json.trim()) {
      refs.push({ b64: item.b64_json.trim(), revisedPrompt: item.revised_prompt || '' });
      return;
    }
    const url = item.url || item.image_url || item.result_url;
    if (typeof url === 'string' && url.trim()) {
      refs.push({ url: url.trim(), revisedPrompt: item.revised_prompt || '' });
    }
  };
  for (const pool of [body.data, body.output, body.results, body.images, body.result?.data]) {
    if (Array.isArray(pool)) pool.forEach(take);
  }
  if (!refs.length) take(body);
  if (!refs.length && body.result && typeof body.result === 'object') take(body.result);
  return refs;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

async function readJson(response) {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return null; }
}

// 提交一次生图。返回 { refs } 或抛错（错误信息直接给用户看）。
async function submitAndWait({ upstreamBase, apiKey, model, prompt, size, count, signal }) {
  const base = upstreamBase.replace(/\/+$/, '');
  const origin = base.replace(/\/v1$/i, '');
  const url = /\/images\/generations$/i.test(base) ? base : origin + '/v1/images/generations';
  const payload = {
    model,
    prompt,
    n: Math.max(1, Math.min(10, Number(count) || 1)),
    ...translateSize(size),
  };
  const submit = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey },
    body: JSON.stringify(payload),
    signal,
  });
  const submitted = await readJson(submit);
  if (!submit.ok) {
    const detail = submitted?.error?.message || submitted?.message || JSON.stringify(submitted || {}).slice(0, 200);
    throw new Error('上游返回 ' + submit.status + '：' + detail);
  }
  // 已经是同步结果就直接用。
  let refs = collectImageRefs(submitted);
  if (refs.length) return refs;

  const id = trim(submitted?.id || submitted?.task_id || submitted?.request_id);
  if (!id) throw new Error('上游既没有返回图片，也没有返回任务号。');

  const endpoints = taskEndpoints(base, id);
  const deadline = Date.now() + TASK_TIMEOUT_MS;
  let lastError = '';
  while (Date.now() < deadline) {
    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, { headers: { authorization: 'Bearer ' + apiKey }, signal });
        if (!res.ok) { lastError = 'HTTP ' + res.status; continue; }
        const body = await readJson(res);
        const state = statusOf(body);
        if (FAILED_STATES.includes(state)) {
          const msg = body?.error?.message || body?.error || body?.message || '生图任务失败';
          throw new Error(String(msg));
        }
        refs = collectImageRefs(body);
        if (refs.length) return refs;
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        if (/生图任务失败|上游返回/.test(error.message)) throw error;
        lastError = error.message;
      }
    }
    await sleep(POLL_INTERVAL_MS, signal);
  }
  throw new Error('生图任务超时（' + Math.round(TASK_TIMEOUT_MS / 1000) + ' 秒）' + (lastError ? '：' + lastError : ''));
}

async function toBase64(ref, signal) {
  if (ref.b64) return ref.b64;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  signal?.addEventListener?.('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(ref.url, { signal: controller.signal });
    if (!res.ok) throw new Error('下载生成的图片失败：HTTP ' + res.status);
    return Buffer.from(await res.arrayBuffer()).toString('base64');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onParentAbort);
  }
}

// 供 MCP 调用：兼容它的几种入口写法（POST JSON、GET 轮询、/images/edits 透传失败）。
function createAdapter({ upstreamBase, apiKey, model, authToken = '' }) {
  return http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    try {
      // Reject cross-origin browser requests (DNS rebinding / CSRF protection).
      const origin = req.headers?.origin;
      if (typeof origin === 'string' && origin.trim().length > 0) {
        return send(403, { error: { message: 'forbidden origin' } });
      }
      if (authToken) {
        const auth = String(req.headers?.authorization || '');
        const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
        const xKey = String(req.headers?.['x-api-key'] || '').trim();
        if (!tokenMatches(bearer || xKey, authToken)) {
          return send(401, { error: { message: 'unauthorized' } });
        }
      }
      // 模型清单：MCP/设置页都可能来问，直接回单一模型即可。
      if (req.method === 'GET' && /\/models$/i.test(req.url || '')) {
        return send(200, { object: 'list', data: [{ id: model, object: 'model' }] });
      }
      if (req.method !== 'POST') return send(405, { error: { message: 'only POST is supported' } });

      let raw = '';
      let byteLen = 0;
      for await (const chunk of req) {
        byteLen += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
        if (byteLen > MAX_REQUEST_BODY_BYTES) {
          return send(413, { error: { message: '请求体过大' } });
        }
        raw += chunk;
      }
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch {
        return send(400, { error: { message: '请求体不是 JSON' } });
      }
      const prompt = trim(body.prompt);
      if (!prompt) return send(400, { error: { message: '缺少 prompt' } });

      const signal = AbortSignal.timeout(TASK_TIMEOUT_MS);
      const refs = await submitAndWait({
        upstreamBase,
        apiKey,
        model: trim(body.model) || model,
        prompt,
        size: body.size,
        count: body.n || body.count || 1,
        signal,
      });
      const data = [];
      for (const ref of refs) {
        data.push({ b64_json: await toBase64(ref, signal), revised_prompt: ref.revisedPrompt || '' });
      }
      return send(200, { created: Math.floor(Date.now() / 1000), data });
    } catch (error) {
      const message = error?.name === 'AbortError' ? '生图超时' : (error?.message || String(error));
      return send(502, { error: { message } });
    }
  });
}

// 上游凭据的来源。正常路径是主进程按设置传进来；如果是独立运行（调试或
// 手工把 MCP 指过来），则回落到 RELAY_IMAGE_UPSTREAM_* 环境变量。
function resolveUpstream({ upstreamBase, apiKey, model }) {
  return {
    upstreamBase: trim(upstreamBase) || trim(process.env.RELAY_IMAGE_UPSTREAM_BASE_URL),
    apiKey: trim(apiKey) || trim(process.env.RELAY_IMAGE_UPSTREAM_API_KEY),
    model: trim(model) || trim(process.env.RELAY_IMAGE_DEFAULT_MODEL) || 'seedream-5.0',
  };
}

// 启动适配层。返回 { origin, close } —— origin 就是要填进 RELAY_IMAGE_BASE_URL 的地址。
// fixedPort: 用固定基准端口，方便主进程同步注入时提前知道地址（随机端口则无法预知）。
function start(options = {}) {
  const { upstreamBase, apiKey, model } = resolveUpstream(options);
  if (!upstreamBase || !apiKey) {
    return Promise.reject(new Error('适配层缺少上游地址或密钥'));
  }
  const authToken = options.authToken !== undefined ? String(options.authToken || '') : (options.fixedPort ? getAdapterToken() : '');
  const createServer = () => createAdapter({ upstreamBase, apiKey, model, authToken });
  if (!options.fixedPort) {
    const server = createServer();
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port || 0, '127.0.0.1', () => {
        if (typeof server.unref === 'function') server.unref();
        const address = server.address();
        resolve({
          origin: 'http://127.0.0.1:' + address.port,
          authToken,
          close: () => new Promise(done => server.close(done)),
        });
      });
    });
  }
  return startOnFreePort(createServer).then(({ server, port }) => {
    if (typeof server.unref === 'function') server.unref();
    return {
      origin: 'http://127.0.0.1:' + port,
      authToken,
      close: () => new Promise(done => server.close(done)),
    };
  });
}

// 主进程只关心「设置里的这个地址该不该走适配层」。判断依据是上游是否像异步网关：
// 这一步不能靠猜，所以默认只对明确异步的地址启用，其余保持原样，避免把本来同步
// 就能用的网关绕一圈反而变慢或出错。
//
// 目前的启用条件：地址可解析、有密钥，且设置里标了 async（设置页写入的
// imageGeneration.mode === 'async'），或模型名命中已知异步图模（seedream/sora 系）。
const ASYNC_MODEL_HINT = /seedream|sora|doubao|jimeng|kling|flux-kontext/i;

function shouldAdapt(settings) {
  const section = settings?.imageGeneration;
  if (!section || typeof section !== 'object') return false;
  const baseUrl = trim(section.apiBaseUrl) || trim(section.baseUrl);
  if (!baseUrl || !trim(section.apiKey)) return false;
  if (trim(section.mode).toLowerCase() === 'async') return true;
  return ASYNC_MODEL_HINT.test(trim(section.model));
}

// 缓存已启动的适配层：同一组上游凭据只起一个，配置变化时重建。
let running = null;
let starting = null;

// 端口原来是随机的，但 MCP 的环境变量注入是同步的：拿不到端口就无法在
// 同一次注入里给出地址。所以固定一个基准端口，被占用时顺延。
//
// 顺延会带来一个坑：注入时还不知道最终落在哪个端口，若恰好被别的程序占用，
// 注入出去的地址就是错的，MCP 会连到别人身上。所以把实际端口落盘，
// 下次注入直接读这个文件；启动时也优先复用文件里的端口，让二者始终自洽。
const ADAPTER_PORT_BASE = 45873;
const ADAPTER_PORT_TRIES = 20;

function stateDirPath() {
  const override = trim(process.env.SHINEAI_DEV_IMAGE_STATE_DIR);
  if (override && path.isAbsolute(override)) return override;
  return path.join(os.homedir(), '.claudeops', 'relay-image-mcp', '_state');
}

function portFilePath() {
  return path.join(stateDirPath(), 'adapter-port.txt');
}

function readRecordedPort() {
  try {
    const raw = fs.readFileSync(portFilePath(), 'utf8').trim();
    const port = Number(raw);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : 0;
  } catch {
    return 0;
  }
}

function writeRecordedPort(port) {
  try {
    const file = portFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(port), 'utf8');
  } catch { /* 记不住端口只影响下一次注入的准确性，不影响本次运行 */ }
}

function configKey(section) {
  return [trim(section.apiBaseUrl) || trim(section.baseUrl), trim(section.apiKey), trim(section.model) || 'seedream-5.0'].join('|');
}

// MCP 优先读 RELAY_IMAGE_LIVE_CREDS_PATH 指向的凭据文件，而不是环境变量。
// 只要设置页写过一次这份文件，它里面就是真实上游地址，适配层会被整个绕过，
// 于是异步接口又被当成同步解析而失败。所以适配模式下要把这个环境变量指向
// 我们自己写的一份文件，内容指向本机适配层。
function credentialsPath() {
  return path.join(stateDirPath(), 'adapter-credentials.json');
}

function writeCredentialsFile(origin, section) {
  const file = credentialsPath();
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    apiBaseUrl: origin.replace(/\/+$/, '') + '/v1',
    // Per-launch loopback bearer token validated by the local adapter server.
    apiKey: getAdapterToken(),
    model: trim(section.model) || 'seedream-5.0',
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
    return file;
  } catch {
    return '';
  }
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = error => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function startOnFreePort(createServer) {
  let lastError = null;
  // 先试上次实际用的端口，端口不变，之前写出去的环境变量就依然有效。
  const recorded = readRecordedPort();
  const candidates = [];
  if (recorded && recorded !== ADAPTER_PORT_BASE) candidates.push(recorded);
  for (let i = 0; i < ADAPTER_PORT_TRIES; i++) candidates.push(ADAPTER_PORT_BASE + i);

  for (const port of candidates) {
    const server = createServer();
    try {
      await listen(server, port);
      writeRecordedPort(port);
      return { server, port };
    } catch (error) {
      lastError = error;
      try { server.close(); } catch { /* 未监听成功，关掉即可 */ }
      if (error?.code !== 'EADDRINUSE') throw error;
    }
  }
  throw lastError || new Error('适配层找不到可用端口');
}

async function originFor(settings) {
  if (!shouldAdapt(settings)) return '';
  const section = settings.imageGeneration;
  const key = configKey(section);
  if (running && running.key === key) return running.origin;
  if (starting) {
    const done = await starting.catch(() => null);
    if (done && done.key === key) return done.origin;
    if (running && running.key === key) return running.origin;
  }
  starting = (async () => {
    if (running) {
      try { await running.close(); } catch { /* 旧实例关不掉也不影响新实例 */ }
      running = null;
    }
    const upstreamBase = trim(section.apiBaseUrl) || trim(section.baseUrl);
    const apiKey = trim(section.apiKey);
    const model = trim(section.model) || 'seedream-5.0';
    const { origin, close } = await start({ upstreamBase, apiKey, model, fixedPort: true });
    writeCredentialsFile(origin, section);
    running = { key, origin, close };
    return running;
  })();
  try {
    const result = await starting;
    return result.origin;
  } finally {
    starting = null;
  }
}

// 注入环境变量时是同步调用，只能算出地址、不能等 listen 完成。
// 优先用上一次实际监听的端口（已落盘），其次才是基准端口。
const predictedOrigin = () => 'http://127.0.0.1:' + (readRecordedPort() || ADAPTER_PORT_BASE);

// 注入环境变量时是同步调用。固定基准端口的意义就在这里：可以立刻算出地址，
// 不必等 listen 完成。适配层在 register 阶段就已经预启动（那远远早于 MCP 被
// spawn），所以这里不必也不应该去启动服务 —— 注入函数保持纯读，没有副作用。
function originForSync(settings) {
  if (!shouldAdapt(settings)) return '';
  const key = configKey(settings.imageGeneration);
  if (running && running.key === key) return running.origin;
  return predictedOrigin();
}

// 供主进程注入 MCP 环境变量用：适配模式下把 MCP 指向本机适配层，并让它的
// 凭据文件也指向适配层（否则 MCP 会优先读真实地址而绕过适配）。
function mcpEnvFor(settings) {
  const origin = originForSync(settings);
  if (!origin) return {};
  const section = settings?.imageGeneration || {};
  return {
    RELAY_IMAGE_BASE_URL: origin.replace(/\/+$/, '') + '/v1',
    // 必须有值，否则 MCP 回落到默认凭据路径，又会读到真实上游地址。
    RELAY_IMAGE_LIVE_CREDS_PATH: writeCredentialsFile(origin, section) || credentialsPath(),
    RELAY_IMAGE_UPSTREAM_BASE_URL: trim(section.apiBaseUrl) || trim(section.baseUrl),
    RELAY_IMAGE_UPSTREAM_API_KEY: trim(section.apiKey),
  };
}

function register({ database }) {
  const settings = () => {
    try { return database?.getAppSettings?.() || {}; } catch { return {}; }
  };

  // 适配层要在 MCP 被 spawn 之前就监听好，否则同步注入给出的地址还没人应答，
  // 第一次画图会撞上连接失败。启动一个本机监听只占几毫秒，且 listen 是异步的，
  // 不阻塞启动流程；失败（比如端口全被占）也只是回到「本次不启用适配层」。
  void originFor(settings()).catch(() => {});

  const electron = require('electron');
  electron.ipcMain.handle('image-channel:adapter-status', async () => {
    const current = settings();
    if (!shouldAdapt(current)) {
      return { enabled: false, reason: '当前生图配置按同步接口处理，不需要适配层' };
    }
    try {
      const origin = await originFor(current);
      return { enabled: !!origin, origin };
    } catch (error) {
      return { enabled: false, error: error?.message || String(error) };
    }
  });

  return { available: true };
}

// 关掉已经启动的适配层。主进程退出时不需要特意调用（进程结束端口自然释放），
// 但测试必须显式关闭，否则监听句柄会让测试进程一直不退出。
async function shutdown() {
  if (starting) await starting.catch(() => {});
  if (running) {
    try { await running.close(); } catch { /* 已经关了 */ }
    running = null;
  }
}

module.exports = {
  start,
  createAdapter,
  translateSize,
  sizeParameters,
  collectImageRefs,
  submitAndWait,
  register,
  shouldAdapt,
  originFor,
  originForSync,
  mcpEnvFor,
  shutdown,
};

if (require.main === module) {
  // 独立运行（调试用）：node image-async-adapter.cjs <upstreamBase> <apiKey> [model]
  const [upstreamBase, apiKey, model] = process.argv.slice(2);
  start({ upstreamBase, apiKey, model }).then(({ origin }) => {
    process.stdout.write('image async adapter listening on ' + origin + '\n');
  });
}
