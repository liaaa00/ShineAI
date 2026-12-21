'use strict';
// Direct image generation for any session.
//
// Why this exists: the bundled relay-image MCP server is only injected into Codex
// sessions (it writes `CODEX_HOME/config.toml`). A session running any other
// adapter therefore has no image tool at all, and the settings page's endpoint,
// key and model are silently unused — the UI says "configured" while every
// generation fails because no channel exists.
//
// This module provides the same capability through the main process, so the
// configured image channel works regardless of which provider a session uses.
// It speaks the OpenAI-compatible `/images/generations` shape, which is what the
// endpoint documented in the settings page implements, and it reports the real
// upstream error instead of a generic failure.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_MODEL = 'gpt-image-2';
const TIMEOUT_MS = 600000;

const trim = value => (typeof value === 'string' ? value.trim() : '');

// `allowLiveFileFallback` 默认开启：设置页与 MCP 两个入口可能各写一份配置，
// 允许回退能保证二者不会互相矛盾。但调用方明确表示「只看这份设置」时必须能关掉，
// 否则磁盘上残留的旧凭据会让「未配置」被误判成已配置。
function credentialsFrom(settings, { allowLiveFileFallback = true } = {}) {
  const section = settings?.imageGeneration;
  const flat = section && typeof section === 'object' ? section : {};
  const read = config => ({
    apiBaseUrl: trim(config?.apiBaseUrl) || trim(config?.baseUrl),
    apiKey: trim(config?.apiKey),
    model: trim(config?.model) || DEFAULT_MODEL,
  });
  if (trim(flat.apiBaseUrl) || trim(flat.apiKey)) {
    return { ...read(flat), source: 'settings' };
  }
  if (!allowLiveFileFallback) {
    return { apiBaseUrl: '', apiKey: '', model: DEFAULT_MODEL, source: 'none' };
  }
  // Fall back to the live-credentials file the settings page also writes, so the
  // two entry points cannot disagree.
  try {
    const file = path.join(os.homedir(), '.claudeops', 'relay-image-mcp', '_state', 'live-credentials.json');
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && trim(parsed.apiBaseUrl)) {
        return {
          apiBaseUrl: trim(parsed.apiBaseUrl),
          apiKey: trim(parsed.apiKey),
          model: trim(parsed.model) || DEFAULT_MODEL,
          source: 'live-file',
        };
      }
    }
  } catch { /* fall through to not-configured */ }
  return { apiBaseUrl: '', apiKey: '', model: DEFAULT_MODEL, source: 'none' };
}

// The settings page accepts a base URL that already ends in /v1 (and validates that
// it does), so the endpoint is appended rather than re-prefixed. Appending to a URL
// that already carries the path is what produces /v1/v1/... 404s.
function endpointFor(apiBaseUrl) {
  const base = trim(apiBaseUrl).replace(/\/+$/, '');
  if (!base) return '';
  if (/\/images\/generations$/i.test(base)) return base;
  if (/\/v1$/i.test(base) || /\/openai\/v1$/i.test(base)) return base + '/images/generations';
  return base + '/v1/images/generations';
}

function describeError(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body || {});
  let detail = '';
  try {
    const parsed = JSON.parse(text);
    detail = parsed?.error?.message || parsed?.message || parsed?.error || '';
  } catch { detail = text; }
  detail = String(detail || '').slice(0, 300);
  if (status === 401 || status === 403) return '鉴权失败（' + status + '）：密钥无效或没有该模型的权限' + (detail ? '。' + detail : '');
  if (status === 404) return '接口不存在（404）：地址可能不是 OpenAI 兼容的 /images/generations' + (detail ? '。' + detail : '');
  if (status === 429) return '限流或额度不足（429）' + (detail ? '：' + detail : '');
  return '上游返回 ' + status + (detail ? '：' + detail : '');
}

// 异步任务的轮询设置。部分聚合网关（例如只暴露 seedream 这类画图模型的站点）
// 不在 /images/generations 上同步返回图片，而是立刻回一个排队任务：
//   { "id": "mcp_xxx", "status": "queued", "object": "image" }
// 真正的结果要再到 /v1/media/tasks/{id}（或 /v1/images/generations/{id}）查询。
// 旧实现只读 data[]，于是这种网关永远报「上游没有返回图片」。
const POLL_INTERVAL_MS = 2500;
const ASYNC_TOTAL_TIMEOUT_MS = 540000;

function taskIdOf(body) {
  if (!body || typeof body !== 'object') return '';
  const id = body.id || body.task_id || body.taskId || body.request_id || body.requestId;
  return typeof id === 'string' ? id.trim() : '';
}

// 任务对象里真正装图片的字段，各家叫法不同，这里按常见顺序取第一个可用的。
function imagesFromTask(body) {
  if (!body || typeof body !== 'object') return [];
  const pools = [body.data, body.output, body.results, body.images, body.result && body.result.data];
  for (const pool of pools) {
    if (Array.isArray(pool) && pool.length) return pool;
  }
  // 单图形态：{ image_url } / { url } / { result_url } / { b64_json }
  const single = body.image_url || body.url || body.result_url || body.b64_json;
  if (typeof single === 'string' && single.trim()) {
    return [body.b64_json ? { b64_json: body.b64_json } : { url: single }];
  }
  const nested = body.result;
  if (nested && typeof nested === 'object') {
    const deep = nested.image_url || nested.url || nested.result_url || nested.b64_json;
    if (typeof deep === 'string' && deep.trim()) {
      return [nested.b64_json ? { b64_json: nested.b64_json } : { url: deep }];
    }
  }
  return [];
}

function statusOf(body) {
  const raw = body && (body.status || body.state || body.phase);
  return typeof raw === 'string' ? raw.toLowerCase() : '';
}

const DONE_STATES = ['succeeded', 'success', 'completed', 'complete', 'done', 'finished'];
const FAILED_STATES = ['failed', 'failure', 'error', 'cancelled', 'canceled', 'rejected'];

// 任务查询地址：优先用上游自己声明的 status_endpoint，其次按常见路径试。
function taskEndpoints(apiBaseUrl, id) {
  const list = [];
  const base = trim(apiBaseUrl).replace(/\/+$/, '');
  const root = base.replace(/\/v1$/i, '');
  list.push(root + '/v1/media/tasks/' + encodeURIComponent(id));
  list.push(base + '/media/tasks/' + encodeURIComponent(id));
  list.push(base + '/images/generations/' + encodeURIComponent(id));
  return Array.from(new Set(list));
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

async function waitForTask({ apiBaseUrl, apiKey, id, signal }) {
  const endpoints = taskEndpoints(apiBaseUrl, id);
  const deadline = Date.now() + ASYNC_TOTAL_TIMEOUT_MS;
  let lastError = '';
  while (Date.now() < deadline) {
    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, {
          method: 'GET',
          headers: { authorization: 'Bearer ' + apiKey },
          signal,
        });
        if (!res.ok) { lastError = 'HTTP ' + res.status; continue; }
        const body = JSON.parse(await res.text());
        const state = statusOf(body);
        if (FAILED_STATES.includes(state)) {
          const msg = body?.error?.message || body?.error || body?.message || '生图任务失败';
          return { error: String(msg) };
        }
        const items = imagesFromTask(body);
        if (items.length && (DONE_STATES.includes(state) || !state || (body.progress ?? 0) >= 100)) {
          return { items };
        }
        if (items.length && state === '') return { items };
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    await sleep(POLL_INTERVAL_MS, signal);
  }
  return { error: '生图任务超时（' + Math.round(ASYNC_TOTAL_TIMEOUT_MS / 1000) + ' 秒未完成）' + (lastError ? '：' + lastError : '') };
}

// 尺寸翻译。seedream 这类模型不接受任意 WxH：它要 aspect_ratio + resolution，
// 而且对总像素有下限（1024x1024 会被拒：至少 3686400 像素）。发 size 会被上游
// 优先采纳并撞上这条限制，所以只发它能正确解释的两个字段。
//
// 支持三种写法，可以组合（空格或逗号分隔，先后顺序无关）：
//   "1024x1792"      像素尺寸 -> 按真实宽高算出最接近的比例，分辨率按短边推
//   "9:16"           直接指定比例
//   "4K"             直接指定分辨率
// 例："1024x1792 4K" = 竖图 4K。无法识别的写法返回空对象，交给上游默认值处理。
const SUPPORTED_RATIOS = ['1:1', '3:4', '4:3', '16:9', '9:16', '3:2', '2:3', '21:9'];
const SUPPORTED_RESOLUTIONS = ['2K', '3K', '4K'];

// 短边决定档位：2K≈2048、3K≈3072、4K≈4096。上游只给 2K/3K/4K 三档，
// 取不低于请求短边的最小档，避免"要 4K 却给 2K"这类静默降级。
function resolutionFor(width, height) {
  const shortSide = Math.min(width, height);
  if (shortSide <= 2560) return '2K';
  if (shortSide <= 3584) return '3K';
  return '4K';
}

// 按真实宽高比挑最接近的受支持比例。之前未命中就一律回退 1:1，
// 导致 2048x872 这类宽幅被悄悄画成方图，这里改为取最近邻。
function ratioFor(width, height) {
  const target = width / height;
  let best = SUPPORTED_RATIOS[0];
  let bestDelta = Infinity;
  for (const ratio of SUPPORTED_RATIOS) {
    const [w, h] = ratio.split(':').map(Number);
    const delta = Math.abs(target - w / h);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = ratio;
    }
  }
  return best;
}

function parseResolution(token) {
  const match = /^([234])\s*k$/i.exec(token);
  if (!match) return '';
  const value = match[1].toUpperCase() + 'K';
  return SUPPORTED_RESOLUTIONS.includes(value) ? value : '';
}

function sizeParameters(size) {
  const raw = String(size || '').trim();
  if (!raw) return {};
  const params = {};
  for (const token of raw.split(/[\s,，、]+/).filter(Boolean)) {
    if (token === 'auto') continue;
    const ratio = /^(\d+)\s*:\s*(\d+)$/.exec(token);
    if (ratio) {
      const normalized = Number(ratio[1]) + ':' + Number(ratio[2]);
      if (SUPPORTED_RATIOS.includes(normalized)) params.aspect_ratio = normalized;
      else params.aspect_ratio = ratioFor(Number(ratio[1]), Number(ratio[2]));
      continue;
    }
    const pixels = /^(\d+)\s*[x*×]\s*(\d+)$/i.exec(token);
    if (pixels) {
      const width = Number(pixels[1]);
      const height = Number(pixels[2]);
      if (width > 0 && height > 0) {
        params.aspect_ratio = ratioFor(width, height);
        params.resolution = resolutionFor(width, height);
      }
      continue;
    }
    const resolution = parseResolution(token);
    if (resolution) params.resolution = resolution;
  }
  return params;
}

async function generate({ settings, prompt, size, count = 1, outDir, signal, allowLiveFileFallback = true }) {
  const creds = credentialsFrom(settings, { allowLiveFileFallback });
  if (!creds.apiBaseUrl) {
    return { success: false, error: '还没有填生图地址。请在 设置 → AI 模型 → 生图 里填写地址和密钥。', code: 'not-configured' };
  }
  if (!creds.apiKey) {
    return { success: false, error: '生图地址已填但缺少密钥，请求会被拒绝。请补上生图密钥。', code: 'missing-key' };
  }
  const url = endpointFor(creds.apiBaseUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });
  try {
    const payload = { model: creds.model, prompt, n: Math.max(1, Math.min(4, Number(count) || 1)) };
    Object.assign(payload, sizeParameters(size));
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + creds.apiKey },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const raw = await res.text();
    if (!res.ok) {
      return { success: false, error: describeError(res.status, raw), code: 'upstream-' + res.status, url, model: creds.model };
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch {
      return { success: false, error: '上游返回的不是 JSON，可能不是 OpenAI 兼容接口。', code: 'bad-response', url };
    }
    let items = Array.isArray(parsed?.data) ? parsed.data : [];
    // 同步没给图，但给了任务号 —— 这是异步网关，继续轮询直到出图。
    if (!items.length) {
      const id = taskIdOf(parsed);
      const state = statusOf(parsed);
      if (id && !DONE_STATES.includes(state)) {
        const outcome = await waitForTask({ apiBaseUrl: creds.apiBaseUrl, apiKey: creds.apiKey, id, signal: controller.signal });
        if (outcome.error) {
          return { success: false, error: '生图任务未完成：' + outcome.error, code: 'async-failed', url, model: creds.model, taskId: id };
        }
        items = outcome.items;
      }
    }
    if (!items.length) {
      const hint = taskIdOf(parsed) ? '（任务 ' + taskIdOf(parsed) + ' 没有取到图片）' : '';
      return { success: false, error: '上游没有返回图片（data 为空）。' + hint, code: 'no-image', url, model: creds.model };
    }
    // Persist to disk so the renderer can display a local file the same way it
    // displays any other generated asset.
    const dir = outDir || path.join(os.homedir(), '.claudeops', 'relay-image-mcp', 'gateway');
    fs.mkdirSync(dir, { recursive: true });
    const saved = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const file = path.join(dir, 'direct-' + Date.now() + '-' + i + '.png');
      if (item?.b64_json) {
        fs.writeFileSync(file, Buffer.from(item.b64_json, 'base64'));
        saved.push({ path: file, revisedPrompt: item.revised_prompt || '' });
      } else if (item?.url) {
        const img = await fetch(item.url, { signal: controller.signal });
        if (!img.ok) continue;
        fs.writeFileSync(file, Buffer.from(await img.arrayBuffer()));
        saved.push({ path: file, revisedPrompt: item.revised_prompt || '', sourceUrl: item.url });
      }
    }
    if (!saved.length) {
      return { success: false, error: '上游返回了图片条目，但没有可下载的内容（既无 b64_json 也无 url）。', code: 'no-image-bytes', url };
    }
    return { success: true, images: saved, model: creds.model, source: creds.source };
  } catch (error) {
    if (error?.name === 'AbortError') return { success: false, error: '生图请求超时（' + Math.round(TIMEOUT_MS / 1000) + ' 秒）。', code: 'timeout', url };
    return { success: false, error: '请求生图接口失败：' + (error instanceof Error ? error.message : String(error)), code: 'network', url };
  } finally {
    clearTimeout(timeout);
  }
}

// IPC surface. Registered from the same bootstrap as the other extensions.
function register({ database }) {
  const electron = require('electron');
  const settings = () => {
    try { return database?.getAppSettings?.() || {}; } catch { return {}; }
  };

  electron.ipcMain.handle('image-channel:generate', async (_event, options) => {
    try {
      const prompt = String(options?.prompt || '').trim();
      if (!prompt) return { success: false, error: '缺少提示词。', code: 'empty-prompt' };
      return await generate({
        settings: settings(),
        prompt,
        size: options?.size,
        count: options?.count,
      });
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error), code: 'internal' };
    }
  });

  // Answers "would a generation work right now" without spending a model call:
  // it reports whether the address and key are present and what endpoint would be
  // used. Nothing is inferred beyond what the settings contain.
  electron.ipcMain.handle('image-channel:check', () => {
    const creds = credentialsFrom(settings());
    return {
      configured: !!creds.apiBaseUrl,
      hasKey: !!creds.apiKey,
      source: creds.source,
      model: creds.model,
      endpoint: endpointFor(creds.apiBaseUrl),
      // The relay MCP server only exists in Codex sessions; this channel does not
      // depend on it, which is the point of the channel.
      worksWithoutCodex: true,
    };
  });

  return { available: true };
}

module.exports = { generate, credentialsFrom, endpointFor, describeError, sizeParameters, register, DEFAULT_MODEL };
