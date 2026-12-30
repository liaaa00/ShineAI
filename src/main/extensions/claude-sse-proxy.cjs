'use strict';

// Localhost streaming HTTP reverse proxy for Claude Code (including native `claude.exe`
// in `@anthropic-ai/claude-agent-sdk >= 0.3.x`, which cannot preload a Node `-r` fetch shim).
//
// When a Claude session targets a custom third-party Anthropic-compatible endpoint
// (anything other than official `api.anthropic.com`), `wrapQueryParams` rewrites
// `ANTHROPIC_BASE_URL` to `http://127.0.0.1:<port>/r/<token>` and adds `127.0.0.1,localhost`
// to `NO_PROXY`. Non-SSE requests stream through untouched; `/v1/messages` SSE responses pass
// through `AnthropicToolJsonSseRepairer` so concatenated parallel tool calls (`{...}{...}`),
// spurious `{}` prefixes, and raw control characters inside tool JSON are repaired live.

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { AnthropicToolJsonSseRepairer } = require('./claude-tool-json-shim.cjs');
const { environmentProxy } = require('./provider-proxy.cjs');

function readClaudeSettingsFileObject(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return null;
  const trimmed = filePath.trim();
  try {
    if (trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    }
    if (!fs.existsSync(trimmed)) return null;
    const parsed = JSON.parse(fs.readFileSync(trimmed, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readUserClaudeSettingsBaseUrl(homeDir = os.homedir(), configDir = '') {
  const candidates = [];
  if (typeof configDir === 'string' && configDir.trim()) {
    candidates.push(path.join(configDir.trim(), 'settings.json'));
  }
  if (homeDir) {
    candidates.push(path.join(homeDir, '.claude', 'settings.json'));
  }
  for (const file of candidates) {
    const parsed = readClaudeSettingsFileObject(file);
    const raw = parsed?.env?.ANTHROPIC_BASE_URL;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return '';
}

const HOP_BY_HOP_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function isCustomRelayBaseUrl(rawUrl, ownOrigin) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'api.anthropic.com') return false;
    if (ownOrigin && parsed.origin === ownOrigin) return false;
    return true;
  } catch {
    return false;
  }
}

function appendLocalhostNoProxy(existing) {
  const raw = typeof existing === 'string' ? existing : '';
  const items = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const lower = new Set(items.map((s) => s.toLowerCase()));
  for (const host of ['127.0.0.1', 'localhost']) {
    if (!lower.has(host)) {
      items.push(host);
      lower.add(host);
    }
  }
  return items.join(',');
}

function shouldBypassProxy(hostname, noProxyRaw) {
  const host = String(hostname || '').toLowerCase();
  if (!host || host === '127.0.0.1' || host === 'localhost' || host === '::1') return true;
  if (!noProxyRaw) return false;
  for (const entry of String(noProxyRaw).split(',')) {
    const token = entry.trim().toLowerCase();
    if (!token) continue;
    if (token === '*') return true;
    const bare = token.replace(/:\d+$/, '');
    if (host === bare) return true;
    if (bare.startsWith('.') && host.endsWith(bare)) return true;
    if (!bare.startsWith('.') && host.endsWith('.' + bare)) return true;
  }
  return false;
}

function createProxyAgent(proxyUrl, isHttpsTarget) {
  if (!proxyUrl) return undefined;
  try {
    const lower = String(proxyUrl).trim().toLowerCase();
    if (lower.startsWith('socks')) {
      const { SocksProxyAgent } = require('socks-proxy-agent');
      return new SocksProxyAgent(proxyUrl);
    }
    if (isHttpsTarget) {
      const { HttpsProxyAgent } = require('https-proxy-agent');
      return new HttpsProxyAgent(proxyUrl);
    }
    const { HttpProxyAgent } = require('http-proxy-agent');
    return new HttpProxyAgent(proxyUrl);
  } catch {
    return undefined;
  }
}

function joinUpstreamUrl(baseUrl, subPathWithQuery) {
  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, '');
  const sub = subPathWithQuery.startsWith('/') ? subPathWithQuery : '/' + subPathWithQuery;
  const qIdx = sub.indexOf('?');
  const subPath = qIdx === -1 ? sub : sub.slice(0, qIdx);
  const subQuery = qIdx === -1 ? '' : sub.slice(qIdx);
  const combinedPath = '/' + (basePath + subPath).replace(/^\/+/, '');
  const resolved = new URL(combinedPath + subQuery, base.origin);
  if (resolved.origin !== base.origin) {
    throw new Error('Upstream path attempted origin escape');
  }
  return resolved;
}

class ClaudeSseRepairProxy {
  constructor(options = {}) {
    this.logger = options.logger || console;
    this.keepaliveMs = Number.isFinite(options.keepaliveMs) ? options.keepaliveMs : 10000;
    this.upstreamIdleTimeoutMs = Number.isFinite(options.upstreamIdleTimeoutMs) ? options.upstreamIdleTimeoutMs : 300000;
    this.homeDir = options.homeDir !== undefined ? options.homeDir : os.homedir();
    this.processEnv = options.processEnv !== undefined ? options.processEnv : process.env;
    this.server = null;
    this.port = 0;
    this.origin = '';
    this.startingPromise = null;
    this.routes = new Map(); // routeId -> { baseUrl, proxyUrl, noProxy }
    this.routeKeyToId = new Map(); // dedupeKey -> routeId
    this.agentCache = new Map();
  }

  async ensureStarted() {
    if (this.server && this.port > 0) return this.port;
    if (this.startingPromise) return this.startingPromise;

    this.startingPromise = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this._handleRequest(req, res);
      });
      // Prevent Node 20's 300s default requestTimeout from cutting long streaming tool turns.
      server.requestTimeout = 0;
      server.headersTimeout = 60000;
      server.once('error', (err) => {
        this.startingPromise = null;
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        this.server = server;
        this.port = addr && typeof addr === 'object' ? addr.port : 0;
        this.origin = `http://127.0.0.1:${this.port}`;
        // Never keep Node/Electron alive solely for this helper proxy.
        if (typeof server.unref === 'function') server.unref();
        resolve(this.port);
      });
    });

    return this.startingPromise;
  }

  async close() {
    const server = this.server;
    this.server = null;
    this.port = 0;
    this.origin = '';
    this.startingPromise = null;
    this.routes.clear();
    this.routeKeyToId.clear();
    for (const agent of this.agentCache.values()) {
      try { agent?.destroy?.(); } catch {}
    }
    this.agentCache.clear();
    if (!server) return;
    await new Promise((resolve) => server.close(() => resolve()));
  }

  registerUpstream(baseUrl, { proxyUrl = null, noProxy = '' } = {}) {
    if (!this.port) throw new Error('ClaudeSseRepairProxy is not started');
    const normalizedBase = String(baseUrl || '').trim().replace(/\/+$/, '');
    const key = `${normalizedBase}\0${proxyUrl || ''}\0${noProxy || ''}`;
    let routeId = this.routeKeyToId.get(key);
    if (!routeId) {
      if (this.routes.size >= 256) {
        const oldestKey = this.routeKeyToId.keys().next().value;
        const oldestId = oldestKey !== undefined ? this.routeKeyToId.get(oldestKey) : undefined;
        if (oldestKey !== undefined) this.routeKeyToId.delete(oldestKey);
        if (oldestId !== undefined) this.routes.delete(oldestId);
      }
      routeId = crypto.randomBytes(12).toString('hex');
      this.routeKeyToId.set(key, routeId);
      this.routes.set(routeId, { baseUrl: normalizedBase, proxyUrl, noProxy });
    }
    return `${this.origin}/r/${routeId}`;
  }

  wrapQueryParams(params) {
    if (!this.port || !params || typeof params !== 'object') return params;
    const options = params.options;
    if (!options || typeof options !== 'object') return params;

    const env = options.env && typeof options.env === 'object' ? options.env : null;
    const objectSettings =
      options.settings && typeof options.settings === 'object' && !Array.isArray(options.settings)
        ? options.settings
        : null;
    const stringSettingsObj =
      typeof options.settings === 'string' && options.settings.trim()
        ? readClaudeSettingsFileObject(options.settings)
        : null;
    const settingsEnv =
      objectSettings?.env && typeof objectSettings.env === 'object'
        ? objectSettings.env
        : stringSettingsObj?.env && typeof stringSettingsObj.env === 'object'
          ? stringSettingsObj.env
          : null;

    // Claude CLI reads settings.env with higher priority than process env,
    // and falls back to CLAUDE_CONFIG_DIR/settings.json or ~/.claude/settings.json
    // when user settings are enabled, or inherited process.env.ANTHROPIC_BASE_URL.
    const settingSources = Array.isArray(options.settingSources) ? options.settingSources : null;
    const allowsUserSettings = !settingSources || settingSources.includes('user');
    const configDir =
      (typeof settingsEnv?.CLAUDE_CONFIG_DIR === 'string' && settingsEnv.CLAUDE_CONFIG_DIR.trim())
      || (typeof env?.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim())
      || (typeof this.processEnv?.CLAUDE_CONFIG_DIR === 'string' && this.processEnv.CLAUDE_CONFIG_DIR.trim())
      || '';
    const userSettingsBase = allowsUserSettings
      ? readUserClaudeSettingsBaseUrl(this.homeDir, configDir)
      : '';
    const envHasOwnBase = Boolean(env && Object.prototype.hasOwnProperty.call(env, 'ANTHROPIC_BASE_URL'));
    const processEnvBase = !envHasOwnBase && typeof this.processEnv?.ANTHROPIC_BASE_URL === 'string'
      ? this.processEnv.ANTHROPIC_BASE_URL.trim()
      : '';
    const effectiveBase =
      (typeof settingsEnv?.ANTHROPIC_BASE_URL === 'string' && settingsEnv.ANTHROPIC_BASE_URL.trim())
        ? settingsEnv.ANTHROPIC_BASE_URL.trim()
        : (typeof env?.ANTHROPIC_BASE_URL === 'string' && env.ANTHROPIC_BASE_URL.trim())
          ? env.ANTHROPIC_BASE_URL.trim()
          : userSettingsBase || processEnvBase;

    if (!isCustomRelayBaseUrl(effectiveBase, this.origin)) return params;

    const proxyEnvSource = { ...(this.processEnv || {}), ...(env || {}), ...(settingsEnv || {}) };
    const proxyUrl = environmentProxy(proxyEnvSource);
    const noProxy = proxyEnvSource.NO_PROXY || proxyEnvSource.no_proxy || '';
    const proxiedBaseUrl = this.registerUpstream(effectiveBase, { proxyUrl, noProxy });

    const nextEnv = { ...(env || {}), ANTHROPIC_BASE_URL: proxiedBaseUrl };
    nextEnv.NO_PROXY = appendLocalhostNoProxy(nextEnv.NO_PROXY || nextEnv.no_proxy);
    nextEnv.no_proxy = nextEnv.NO_PROXY;

    // Always populate options.settings.env when options.settings is unset, an object,
    // or a readable JSON settings file/string that hardcoded ANTHROPIC_BASE_URL,
    // so settings.json can never bypass this proxy.
    const nextOptions = { ...options, env: nextEnv };
    if (options.settings === undefined || objectSettings) {
      const nextSettingsEnv = {
        ...(settingsEnv || {}),
        ANTHROPIC_BASE_URL: proxiedBaseUrl,
        NO_PROXY: nextEnv.NO_PROXY,
        no_proxy: nextEnv.NO_PROXY,
      };
      nextOptions.settings = { ...(objectSettings || {}), env: nextSettingsEnv };
    } else if (stringSettingsObj) {
      const nextSettingsEnv = {
        ...(stringSettingsObj.env && typeof stringSettingsObj.env === 'object' ? stringSettingsObj.env : {}),
        ANTHROPIC_BASE_URL: proxiedBaseUrl,
        NO_PROXY: nextEnv.NO_PROXY,
        no_proxy: nextEnv.NO_PROXY,
      };
      nextOptions.settings = { ...stringSettingsObj, env: nextSettingsEnv };
    }

    return { ...params, options: nextOptions };
  }

  _getAgent(route, targetUrl) {
    if (!route.proxyUrl) return undefined;
    if (shouldBypassProxy(targetUrl.hostname, route.noProxy)) return undefined;
    const isHttps = targetUrl.protocol === 'https:';
    const cacheKey = `${isHttps ? 'https' : 'http'}::${route.proxyUrl}`;
    let agent = this.agentCache.get(cacheKey);
    if (!agent) {
      if (this.agentCache.size >= 32) {
        const oldestKey = this.agentCache.keys().next().value;
        const oldestAgent = oldestKey !== undefined ? this.agentCache.get(oldestKey) : undefined;
        if (oldestKey !== undefined) this.agentCache.delete(oldestKey);
        try { oldestAgent?.destroy?.(); } catch {}
      }
      agent = createProxyAgent(route.proxyUrl, isHttps);
      if (agent) this.agentCache.set(cacheKey, agent);
    }
    return agent;
  }

  _handleRequest(req, res) {
    const rawUrl = req.url || '/';
    const match = rawUrl.match(/^\/r\/([a-f0-9]+)(\/.*|\?.*)?$/i);
    if (!match) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found', message: 'Unknown proxy route' } }));
      return;
    }

    const route = this.routes.get(match[1]);
    if (!route) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found', message: 'Expired proxy route' } }));
      return;
    }

    const subPath = match[2] || '/';
    let targetUrl;
    try {
      targetUrl = joinUpstreamUrl(route.baseUrl, subPath);
    } catch (err) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: String(err?.message || err) } }));
      return;
    }

    const isMessagesPath = /\/(?:v1\/)?messages\/?$/i.test(targetUrl.pathname);
    const outHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower)) continue;
      if (isMessagesPath && lower === 'accept-encoding') continue;
      outHeaders[k] = v;
    }
    outHeaders.host = targetUrl.host;
    if (isMessagesPath) outHeaders['accept-encoding'] = 'identity';

    const transport = targetUrl.protocol === 'https:' ? https : http;
    const agent = this._getAgent(route, targetUrl);
    const upReq = transport.request(
      targetUrl,
      {
        method: req.method || 'POST',
        headers: outHeaders,
        ...(agent ? { agent } : {}),
      },
      (upRes) => {
        const contentType = String(upRes.headers['content-type'] || '').toLowerCase();
        const isSse = isMessagesPath && contentType.includes('text/event-stream');

        if (!isSse) {
          const passthroughHeaders = { ...upRes.headers };
          delete passthroughHeaders['transfer-encoding'];
          delete passthroughHeaders['connection'];
          res.writeHead(upRes.statusCode || 200, passthroughHeaders);
          let passthroughEnded = false;
          upRes.on('end', () => { passthroughEnded = true; });
          upRes.on('error', (err) => {
            this.logger?.warn?.(`[ClaudeSseProxy] Upstream passthrough error: ${err?.message || err}`);
            if (!res.destroyed) res.destroy(err);
          });
          upRes.on('close', () => {
            if (!passthroughEnded && !upRes.complete && !res.writableEnded && !res.destroyed) {
              res.destroy(new Error('Upstream passthrough closed prematurely'));
            }
          });
          upRes.pipe(res);
          return;
        }

        const sseHeaders = {};
        for (const [k, v] of Object.entries(upRes.headers)) {
          const lower = k.toLowerCase();
          if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'content-length' || lower === 'content-encoding') continue;
          sseHeaders[k] = v;
        }
        sseHeaders['cache-control'] = sseHeaders['cache-control'] || 'no-cache';
        res.writeHead(upRes.statusCode || 200, sseHeaders);
        if (typeof res.flushHeaders === 'function') res.flushHeaders();

        let sourceStream = upRes;
        const encoding = String(upRes.headers['content-encoding'] || '').trim().toLowerCase();
        if (encoding === 'gzip' || encoding === 'x-gzip') {
          sourceStream = upRes.pipe(zlib.createGunzip());
        } else if (encoding === 'deflate') {
          sourceStream = upRes.pipe(zlib.createInflate());
        } else if (encoding === 'br') {
          sourceStream = upRes.pipe(zlib.createBrotliDecompress());
        }
        if (sourceStream !== upRes) {
          upRes.on('error', (err) => {
            sourceStream.destroy(err);
          });
        }

        const repairer = new AnthropicToolJsonSseRepairer({
          onRepair: (info) => {
            this.logger?.info?.(
              `[ClaudeSseProxy] Repaired ${info.toolName} tool_use JSON (${info.reason}, bytes=${info.originalLen}, parts=${info.splitCount}, strippedEmpty=${info.strippedEmpty})`
            );
          },
          onUnrepairable: (info) => {
            this.logger?.warn?.(
              `[ClaudeSseProxy] Unrepairable ${info.toolName} tool_use JSON (bytes=${info.originalLen}, error=${info.error}, tail=${JSON.stringify(info.tail)})`
            );
          },
        });

        const decoder = new TextDecoder();
        let textBuffer = '';
        let lastWriteAt = Date.now();
        let lastUpstreamDataAt = Date.now();
        let upstreamEndedCleanly = false;
        let failedDownstream = false;
        let keepaliveTimer = null;
        let idleTimer = null;

        const clearTimers = () => {
          if (keepaliveTimer) {
            clearInterval(keepaliveTimer);
            keepaliveTimer = null;
          }
          if (idleTimer) {
            clearInterval(idleTimer);
            idleTimer = null;
          }
        };

        const abortDownstream = (err) => {
          if (failedDownstream || res.writableEnded || res.destroyed) return;
          failedDownstream = true;
          clearTimers();
          res.removeListener('close', onClientClose);
          if (sourceStream !== upRes) {
            try { sourceStream.destroy(); } catch {}
          }
          try { upRes.destroy(); } catch {}
          try { upReq.destroy(); } catch {}
          // Destroy downstream socket instead of calling res.end() cleanly so the
          // Claude SDK detects the truncated stream and triggers its retry handler.
          res.destroy(err instanceof Error ? err : new Error(String(err || 'Upstream SSE connection interrupted')));
        };

        if (this.keepaliveMs > 0) {
          keepaliveTimer = setInterval(() => {
            if (res.writableEnded || res.destroyed) {
              clearTimers();
              return;
            }
            if (repairer.hasOpenBufferedToolBlock() && Date.now() - lastWriteAt >= this.keepaliveMs) {
              res.write(': keepalive\n\n');
              lastWriteAt = Date.now();
            }
          }, Math.max(1000, Math.floor(this.keepaliveMs / 2)));
          if (typeof keepaliveTimer.unref === 'function') keepaliveTimer.unref();
        }

        if (this.upstreamIdleTimeoutMs > 0) {
          const checkEvery = Math.max(250, Math.min(15000, Math.floor(this.upstreamIdleTimeoutMs / 3)));
          idleTimer = setInterval(() => {
            if (res.writableEnded || res.destroyed || upstreamEndedCleanly) {
              clearTimers();
              return;
            }
            if (Date.now() - lastUpstreamDataAt >= this.upstreamIdleTimeoutMs) {
              if (repairer.hasCompletedMessage()) {
                finishCleanly();
                return;
              }
              const timeoutErr = new Error(`Upstream SSE stream idle timeout after ${this.upstreamIdleTimeoutMs}ms`);
              this.logger?.warn?.(`[ClaudeSseProxy] ${timeoutErr.message}`);
              abortDownstream(timeoutErr);
            }
          }, checkEvery);
          if (typeof idleTimer.unref === 'function') idleTimer.unref();
        }

        const emitText = (txt) => {
          if (!txt || res.writableEnded || res.destroyed) return;
          res.write(txt);
          lastWriteAt = Date.now();
        };

        const drain = () => {
          let sepIdx;
          while ((sepIdx = textBuffer.indexOf('\n\n')) !== -1) {
            const frame = textBuffer.slice(0, sepIdx);
            textBuffer = textBuffer.slice(sepIdx + 2);
            if (!frame.trim()) continue;
            let eventName = '';
            const dataLines = [];
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
            }
            if (!dataLines.length) {
              emitText(frame + '\n\n');
              continue;
            }
            const repaired = repairer.processEvent(eventName, dataLines.join('\n'));
            emitText(repaired);
          }
        };

        const onClientClose = () => {
          if (!res.writableEnded) {
            clearTimers();
            if (sourceStream !== upRes) {
              try { sourceStream.destroy(); } catch {}
            }
            try { upRes.destroy(); } catch {}
          }
        };
        res.once('close', onClientClose);

        sourceStream.on('data', (chunk) => {
          lastUpstreamDataAt = Date.now();
          textBuffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
          drain();
        });
        const finishCleanly = () => {
          if (upstreamEndedCleanly || failedDownstream) return;
          upstreamEndedCleanly = true;
          clearTimers();
          res.removeListener('close', onClientClose);
          textBuffer += decoder.decode().replace(/\r\n/g, '\n');
          drain();
          emitText(repairer.flushOpenBlocks());
          if (textBuffer.trim()) emitText(textBuffer);
          if (!res.writableEnded) res.end();
        };

        sourceStream.on('end', () => {
          clearTimers();
          if (failedDownstream) return;
          // Some third-party Anthropic-compatible relays (especially Gemini gateways) close TCP
          // immediately after emitting `message_stop` without sending the final chunked EOF frame.
          // If `message_stop` was already delivered with no open tool blocks, finish cleanly instead
          // of destroying downstream and triggering redundant retries.
          if ((upRes.aborted || upRes.complete === false) && !repairer.hasCompletedMessage()) {
            this.logger?.warn?.('[ClaudeSseProxy] Upstream SSE stream ended prematurely (incomplete HTTP response)');
            abortDownstream(new Error('Upstream SSE stream ended prematurely'));
            return;
          }
          finishCleanly();
        });
        sourceStream.on('error', (err) => {
          if (repairer.hasCompletedMessage()) {
            finishCleanly();
            return;
          }
          this.logger?.warn?.(`[ClaudeSseProxy] Upstream SSE stream error: ${err?.message || err}`);
          abortDownstream(err);
        });
        upRes.on('aborted', () => {
          if (upstreamEndedCleanly) return;
          if (repairer.hasCompletedMessage()) {
            finishCleanly();
            return;
          }
          this.logger?.warn?.('[ClaudeSseProxy] Upstream SSE response aborted before EOF');
          abortDownstream(new Error('Upstream SSE response aborted'));
        });
        upRes.on('close', () => {
          if (upstreamEndedCleanly) return;
          if (repairer.hasCompletedMessage()) {
            finishCleanly();
            return;
          }
          if (!upRes.complete) {
            this.logger?.warn?.('[ClaudeSseProxy] Upstream SSE response closed prematurely');
            abortDownstream(new Error('Upstream SSE response closed prematurely'));
          }
        });
      }
    );

    if (this.upstreamIdleTimeoutMs > 0) {
      upReq.setTimeout(this.upstreamIdleTimeoutMs, () => {
        upReq.destroy(new Error(`Upstream relay request timed out after ${this.upstreamIdleTimeoutMs}ms`));
      });
    }

    upReq.on('error', (err) => {
      if (res.headersSent) {
        if (!res.writableEnded && !res.destroyed) res.destroy(err);
        return;
      }
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          type: 'error',
          error: {
            type: 'api_error',
            message: `Upstream relay connection failed: ${err?.message || err}`,
          },
        })
      );
    });

    // Abort upstream only if the client genuinely disconnects before response ends.
    res.on('close', () => {
      if (!res.writableEnded) {
        upReq.destroy();
      }
    });

    req.pipe(upReq);
  }
}

let sharedProxy = null;

function getSharedProxy() {
  if (!sharedProxy) sharedProxy = new ClaudeSseRepairProxy();
  return sharedProxy;
}

async function ensureStarted() {
  return getSharedProxy().ensureStarted();
}

function wrapQueryParams(params) {
  if (!sharedProxy || !sharedProxy.port) return params;
  return sharedProxy.wrapQueryParams(params);
}

async function closeSharedProxy() {
  if (!sharedProxy) return;
  const current = sharedProxy;
  sharedProxy = null;
  await current.close();
}

module.exports = {
  ClaudeSseRepairProxy,
  isCustomRelayBaseUrl,
  readUserClaudeSettingsBaseUrl,
  appendLocalhostNoProxy,
  shouldBypassProxy,
  joinUpstreamUrl,
  getSharedProxy,
  ensureStarted,
  wrapQueryParams,
  closeSharedProxy,
};
