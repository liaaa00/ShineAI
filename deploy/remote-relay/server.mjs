// ShineAI Self-Hosted Multi-User Blind E2EE Relay Server (for bare public-IP Linux VPS or Docker)
//
// Security guarantees:
//   - Zero-knowledge blind forwarding: never decrypts or persists prompts, code, diffs, or photos.
//   - Multi-user tenant isolation:
//       * Every host binds its `hostId` with a per-host cryptographic `ownerHash` (derived from a
//         desktop-only 256-bit `hostSecret` never shared with phones or QR codes). No other user
//         can hijack or overwrite an existing `hostId`.
//       * Supports both `RELAY_AUTH_MODE=open` (multi-user community relay where end-users connect
//         out-of-the-box and security is enforced by per-host ownership + 120s single-use QR secret
//         + X25519/ChaCha20-Poly1305 E2EE + IP/pair rate limits) AND `RELAY_AUTH_MODE=token`
//         (private invite-key gated relay, supporting single RELAY_TOKEN or comma-separated RELAY_TOKENS).
//       * Ephemeral 120s `pair_window_open` maps SHA-256(pairCode) -> hostId so 6-digit manual pairing
//         works unambiguously even when hundreds of users are online simultaneously.
//   - Serves the bundled minimalist mobile web UI on GET / (safe over bare http://<IP>:<PORT>
//     because all session traffic uses application-layer X25519 + ChaCha20-Poly1305 E2EE).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createUpdateMirror } from './update-mirror.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

let WebSocketServer;
try {
  ({ WebSocketServer } = require('ws'));
} catch {
  // Fallback when executed inside the ShineAI monorepo root without local node_modules
  ({ WebSocketServer } = require(path.resolve(__dirname, '../../node_modules/ws')));
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function safeTokenEqual(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (!b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex');
}

function sendJson(ws, obj) {
  if (!ws || ws.readyState !== 1) return false;
  try {
    ws.send(JSON.stringify(obj));
    return true;
  } catch {
    return false;
  }
}

function sanitizeId(value, maxLen = 64) {
  const s = String(value || '').trim();
  if (!s || s.length > maxLen || !/^[A-Za-z0-9._-]+$/.test(s)) return '';
  return s;
}

function sanitizeHex(value, expectedLen = 64) {
  const s = String(value || '').trim().toLowerCase();
  if (s.length !== expectedLen || !/^[0-9a-f]+$/.test(s)) return '';
  return s;
}

function resolveDefaultStaticDir() {
  const localPublic = path.join(__dirname, 'public');
  if (fs.existsSync(path.join(localPublic, 'index.html'))) return localPublic;
  const repoMobile = path.resolve(__dirname, '../../src/remote-mobile');
  if (fs.existsSync(path.join(repoMobile, 'index.html'))) return repoMobile;
  return localPublic;
}

export function createRelayServer({
  port = Number(process.env.PORT || 8765),
  host = process.env.HOST || '0.0.0.0',
  authMode = process.env.RELAY_AUTH_MODE || '',
  relayToken = process.env.RELAY_TOKEN || '',
  relayTokens = process.env.RELAY_TOKENS || '',
  staticDir = resolveDefaultStaticDir(),
  maxPayloadBytes = 12 * 1024 * 1024,
  maxHosts = Number(process.env.MAX_HOSTS || 500),
  maxPhones = Number(process.env.MAX_PHONES || 1500),
  maxConnectionsPerIp = Number(process.env.MAX_CONN_PER_IP || 40),
  heartbeatMs = 30000,
  updatesMirror = null,
  updatesMirrorEnabled = String(process.env.UPDATES_MIRROR_ENABLED || '').trim() === '1',
  updatesDir = process.env.UPDATES_DIR || path.join(__dirname, 'updates'),
  updatesSigningKeyPath = process.env.UPDATES_SIGNING_KEY || path.join(__dirname, 'keys', 'update-signing.pem'),
  updatesSyncIntervalMs = Number(process.env.UPDATES_SYNC_INTERVAL_MS || 15 * 60 * 1000),
  logger = console,
} = {}) {
  const startedAt = Date.now();
  const mirror = updatesMirror || createUpdateMirror({
    enabled: updatesMirrorEnabled,
    updatesDir,
    signingKeyPath: updatesSigningKeyPath,
    syncIntervalMs: updatesSyncIntervalMs,
    logger,
  });
  const normalizedAuthMode = String(authMode || '').trim().toLowerCase() === 'open' ? 'open' : 'token';
  const configuredTokens = [
    ...String(relayTokens || '').split(',').map((s) => s.trim()).filter(Boolean),
    ...(String(relayToken || '').trim() ? [String(relayToken).trim()] : []),
  ];
  const uniqueTokens = [...new Set(configuredTokens)];
  const effectiveToken = normalizedAuthMode === 'open'
    ? ''
    : (uniqueTokens[0] || crypto.randomBytes(18).toString('base64url'));
  const acceptedTokens = normalizedAuthMode === 'open'
    ? []
    : (uniqueTokens.length ? uniqueTokens : [effectiveToken]);

  const hosts = new Map(); // hostId -> { ws, hostId, hostName, hostPub, ownerHash, platform, connectedAt, ip }
  const hostOwners = new Map(); // hostId -> { ownerHash, lastSeenAt } (survives brief reconnects!)
  const phones = new Map(); // deviceId -> { ws, deviceId, hostIds: Set<string>, connectedAt, ip }
  const pairWindows = new Map(); // codeHash -> { hostId, expiresAt }
  const authFailuresByIp = new Map(); // ip -> { count, resetAt }
  const pairAttemptsByIp = new Map(); // ip -> { count, resetAt }
  const activeConnsByIp = new Map(); // ip -> count

  function matchesAnyToken(provided) {
    if (normalizedAuthMode === 'open') return true;
    for (const expected of acceptedTokens) {
      if (safeTokenEqual(provided, expected)) return true;
    }
    return false;
  }

  function isRateLimited(map, ip, maxCount) {
    const now = Date.now();
    const rec = map.get(ip);
    if (!rec || now > rec.resetAt) return false;
    return rec.count >= maxCount;
  }

  function recordFailure(map, ip, windowMs = 5 * 60 * 1000) {
    const now = Date.now();
    const rec = map.get(ip);
    if (!rec || now > rec.resetAt) {
      map.set(ip, { count: 1, resetAt: now + windowMs });
    } else {
      rec.count += 1;
    }
  }

  function pruneExpiredPairWindows() {
    const now = Date.now();
    for (const [k, rec] of pairWindows.entries()) {
      if (rec.expiresAt <= now) pairWindows.delete(k);
    }
    // Evict stale offline host ownership entries older than 7 days to keep RAM bounded
    const ownerTtl = 7 * 24 * 60 * 60 * 1000;
    for (const [hId, owner] of hostOwners.entries()) {
      if (!hosts.has(hId) && now - owner.lastSeenAt > ownerTtl) hostOwners.delete(hId);
    }
  }

  function clearHostPairWindows(hostId) {
    for (const [k, rec] of pairWindows.entries()) {
      if (rec.hostIds) {
        rec.hostIds.delete(hostId);
        if (rec.hostIds.size === 0) pairWindows.delete(k);
      } else if (rec.hostId === hostId) {
        pairWindows.delete(k);
      }
    }
  }

  function notifyHostStatus(hostId, online, meta = {}) {
    for (const phone of phones.values()) {
      if (phone.hostIds.has(hostId)) {
        sendJson(phone.ws, {
          t: 'host_status',
          hostId,
          online,
          hostName: meta.hostName || '',
          platform: meta.platform || '',
          ts: Date.now(),
        });
      }
    }
  }

  function serveStatic(req, res, pathname) {
    const cleanPath = pathname === '/' ? '/index.html' : pathname;
    const resolved = path.resolve(staticDir, '.' + cleanPath);
    const rootResolved = path.resolve(staticDir);
    if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }
    fs.readFile(resolved, (err, data) => {
      if (err) {
        if (!path.extname(cleanPath)) {
          fs.readFile(path.join(rootResolved, 'index.html'), (err2, indexData) => {
            if (err2) {
              res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
              res.end('Mobile UI assets not found');
              return;
            }
            res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'], 'Cache-Control': 'no-cache' });
            res.end(indexData);
          });
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' || ext === '.mjs' || ext === '.css' ? 'no-cache' : 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
    });
  }

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({
        ok: true,
        service: 'shineai-remote-relay',
        version: 2,
        authMode: normalizedAuthMode,
        multiUser: true,
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        hostsOnline: hosts.size,
        phonesOnline: phones.size,
        updatesMirror: mirror.getStatus(),
      }));
      return;
    }

    if (mirror.handleHttpRequest(req, res, url.pathname, url.searchParams)) {
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, url.pathname);
      return;
    }

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
  });
  // Allow long-running ~1GB installer uploads and Range downloads on modest bandwidth.
  server.requestTimeout = 0;

  const wss = new WebSocketServer({ noServer: true, maxPayload: maxPayloadBytes });

  server.on('upgrade', (req, socket, head) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    if (isRateLimited(authFailuresByIp, ip, 25)) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if ((activeConnsByIp.get(ip) || 0) >= maxConnectionsPerIp) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const token = url.searchParams.get('token') || req.headers['x-shineai-relay-token'] || '';
    if (!matchesAnyToken(token)) {
      recordFailure(authFailuresByIp, ip);
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.clientIp = ip;
      activeConnsByIp.set(ip, (activeConnsByIp.get(ip) || 0) + 1);
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.role = null;
    ws.entityId = '';
    const ip = ws.clientIp || 'unknown';

    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (raw) => {
      ws.isAlive = true;
      let msg;
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
      } catch {
        sendJson(ws, { t: 'error', code: 'BAD_JSON', message: 'Invalid JSON frame' });
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      switch (msg.t) {
        case 'ping':
          sendJson(ws, { t: 'pong', ts: Date.now() });
          return;

        case 'host_register': {
          const hostId = sanitizeId(msg.hostId);
          if (!hostId) {
            sendJson(ws, { t: 'error', code: 'BAD_HOST_ID', message: 'Invalid hostId' });
            return;
          }
          if (!hosts.has(hostId) && hosts.size >= maxHosts) {
            sendJson(ws, { t: 'error', code: 'RELAY_CAPACITY', message: '中继在线电脑数量已达上限，请稍后再试' });
            return;
          }
          const hostPub = String(msg.hostPub || '').slice(0, 128);
          const explicitOwnerHash = sanitizeHex(msg.ownerHash, 64);
          const fallbackOwnerHash = hostPub ? sha256Hex(`pub:${hostId}:${hostPub}`) : '';
          const providedOwnerHash = explicitOwnerHash || fallbackOwnerHash;
          const existingOwner = hostOwners.get(hostId);
          const isLegacyUpgrade = Boolean(
            existingOwner?.isLegacyFallback
            && explicitOwnerHash
            && hostPub
            && existingOwner.hostPub
            && safeTokenEqual(hostPub, existingOwner.hostPub)
          );
          if (existingOwner && existingOwner.ownerHash && providedOwnerHash && !isLegacyUpgrade && !safeTokenEqual(providedOwnerHash, existingOwner.ownerHash)) {
            recordFailure(authFailuresByIp, ip);
            sendJson(ws, { t: 'error', code: 'HOST_ID_OWNED', message: '该 hostId 已被其他设备占用' });
            try { ws.close(4003, 'Host ID owned by another key'); } catch {}
            return;
          }
          if (existingOwner && existingOwner.ownerHash && !providedOwnerHash) {
            recordFailure(authFailuresByIp, ip);
            sendJson(ws, { t: 'error', code: 'HOST_ID_OWNED', message: '缺少 host 所有权凭证' });
            try { ws.close(4003, 'Missing owner credential'); } catch {}
            return;
          }

          const prev = hosts.get(hostId);
          if (prev && prev.ws !== ws) {
            try { prev.ws.close(4000, 'Replaced by newer host connection'); } catch {}
          }
          ws.role = 'host';
          ws.entityId = hostId;
          if (providedOwnerHash) {
            hostOwners.set(hostId, {
              ownerHash: providedOwnerHash,
              hostPub,
              isLegacyFallback: !explicitOwnerHash,
              lastSeenAt: Date.now(),
            });
          }
          const record = {
            ws,
            hostId,
            hostName: String(msg.hostName || 'ShineAI PC').slice(0, 64),
            hostPub,
            ownerHash: providedOwnerHash,
            platform: String(msg.platform || '').slice(0, 32),
            connectedAt: Date.now(),
            ip,
          };
          hosts.set(hostId, record);
          sendJson(ws, { t: 'host_registered', hostId, authMode: normalizedAuthMode, ts: Date.now() });
          notifyHostStatus(hostId, true, record);
          return;
        }

        case 'pair_window_open': {
          const hostId = sanitizeId(msg.hostId);
          const codeHash = sanitizeHex(msg.codeHash, 64);
          if (!hostId || !codeHash || ws.role !== 'host' || ws.entityId !== hostId) return;
          pruneExpiredPairWindows();
          clearHostPairWindows(hostId);
          const ttlMs = Math.max(10_000, Math.min(300_000, Number(msg.ttlMs) || 120_000));
          const expiresAt = Date.now() + ttlMs;
          const existing = pairWindows.get(codeHash);
          if (existing && existing.expiresAt > Date.now() && existing.hostIds) {
            existing.hostIds.add(hostId);
            existing.expiresAt = Math.max(existing.expiresAt, expiresAt);
          } else {
            pairWindows.set(codeHash, { hostIds: new Set([hostId]), expiresAt });
          }
          return;
        }

        case 'pair_window_close': {
          const hostId = sanitizeId(msg.hostId);
          if (!hostId || ws.role !== 'host' || ws.entityId !== hostId) return;
          clearHostPairWindows(hostId);
          return;
        }

        case 'phone_register': {
          const deviceId = sanitizeId(msg.deviceId);
          if (!deviceId) {
            sendJson(ws, { t: 'error', code: 'BAD_DEVICE_ID', message: 'Invalid deviceId' });
            return;
          }
          if (!phones.has(deviceId) && phones.size >= maxPhones) {
            sendJson(ws, { t: 'error', code: 'RELAY_CAPACITY', message: '中继在线手机数量已达上限，请稍后再试' });
            return;
          }
          const devicePub = String(msg.devicePub || '').slice(0, 128);
          const prev = phones.get(deviceId);
          if (prev && prev.devicePub && devicePub && !safeTokenEqual(prev.devicePub, devicePub)) {
            recordFailure(authFailuresByIp, ip);
            sendJson(ws, { t: 'error', code: 'DEVICE_ID_OWNED', message: '设备身份校验冲突' });
            try { ws.close(4003, 'Device ID owned by another key'); } catch {}
            return;
          }
          if (prev && prev.ws !== ws) {
            try { prev.ws.close(4000, 'Replaced by newer device connection'); } catch {}
          }
          ws.role = 'phone';
          ws.entityId = deviceId;
          const watched = new Set(
            Array.isArray(msg.hostIds)
              ? msg.hostIds.map((h) => sanitizeId(h)).filter(Boolean).slice(0, 32)
              : []
          );
          phones.set(deviceId, { ws, deviceId, devicePub, hostIds: watched, connectedAt: Date.now(), ip });

          const snapshot = [];
          for (const hId of watched) {
            const h = hosts.get(hId);
            snapshot.push({
              hostId: hId,
              online: Boolean(h),
              hostName: h?.hostName || '',
              platform: h?.platform || '',
            });
          }
          sendJson(ws, { t: 'phone_registered', deviceId, hosts: snapshot, ts: Date.now() });
          return;
        }

        case 'pair_request': {
          if (isRateLimited(pairAttemptsByIp, ip, 10)) {
            sendJson(ws, { t: 'pair_response', ok: false, error: '配对尝试过于频繁，请 5 分钟后再试' });
            return;
          }
          pruneExpiredPairWindows();
          let hostId = sanitizeId(msg.hostId);
          const deviceId = sanitizeId(msg.deviceId);
          const pairCode = String(msg.pairCode || '').trim().slice(0, 16);
          if (!hostId && pairCode) {
            const matchedWindow = pairWindows.get(sha256Hex(pairCode));
            if (matchedWindow && matchedWindow.expiresAt > Date.now()) {
              const ids = matchedWindow.hostIds ? [...matchedWindow.hostIds] : (matchedWindow.hostId ? [matchedWindow.hostId] : []);
              if (ids.length === 1) {
                hostId = ids[0];
              } else if (ids.length > 1) {
                sendJson(ws, { t: 'pair_response', ok: false, error: '当前有两台电脑生成了相同配对码，请直接扫描电脑端二维码完成配对' });
                return;
              }
            } else if (hosts.size === 1 && normalizedAuthMode === 'token') {
              // Single-user private relay backwards compatibility when host did not open pair_window
              hostId = [...hosts.keys()][0];
            }
          }
          if (!hostId || !deviceId || ws.role !== 'phone' || ws.entityId !== deviceId) {
            recordFailure(pairAttemptsByIp, ip);
            sendJson(ws, { t: 'pair_response', ok: false, error: '配对码无效或已过期，请直接扫电脑端二维码或核对 6 位配对码' });
            return;
          }
          const targetHost = hosts.get(hostId);
          if (!targetHost) {
            recordFailure(pairAttemptsByIp, ip);
            sendJson(ws, { t: 'pair_response', hostId, deviceId, ok: false, error: '目标电脑当前未在线，请确认电脑端 ShineAI 已开启远程控制' });
            return;
          }
          const phoneRec = phones.get(deviceId);
          if (phoneRec) phoneRec.hostIds.add(hostId);
          sendJson(targetHost.ws, {
            t: 'pair_request',
            hostId,
            deviceId,
            deviceName: String(msg.deviceName || 'Android').slice(0, 64),
            devicePub: String(msg.devicePub || '').slice(0, 128),
            pairCode,
            proof: String(msg.proof || '').slice(0, 128),
          });
          return;
        }

        case 'pair_response': {
          const deviceId = sanitizeId(msg.deviceId);
          const hostId = sanitizeId(msg.hostId);
          if (!deviceId || !hostId || ws.role !== 'host' || ws.entityId !== hostId) return;
          if (msg.ok) clearHostPairWindows(hostId);
          const targetPhone = phones.get(deviceId);
          if (!targetPhone) return;
          if (!msg.ok && targetPhone.ip) {
            recordFailure(pairAttemptsByIp, targetPhone.ip);
          }
          sendJson(targetPhone.ws, {
            t: 'pair_response',
            hostId,
            deviceId,
            ok: Boolean(msg.ok),
            error: msg.error ? String(msg.error).slice(0, 200) : undefined,
            hostName: msg.hostName ? String(msg.hostName).slice(0, 64) : undefined,
            hostPub: msg.hostPub ? String(msg.hostPub).slice(0, 128) : undefined,
            platform: msg.platform ? String(msg.platform).slice(0, 32) : undefined,
          });
          return;
        }

        case 'e2ee_hello': {
          const hostId = sanitizeId(msg.hostId);
          const deviceId = sanitizeId(msg.deviceId);
          if (!hostId || !deviceId || ws.role !== 'phone' || ws.entityId !== deviceId) return;
          const targetHost = hosts.get(hostId);
          if (!targetHost) {
            sendJson(ws, { t: 'e2ee_hello_ack', hostId, deviceId, ok: false, code: 'HOST_OFFLINE', error: '电脑当前离线' });
            return;
          }
          const phoneRec = phones.get(deviceId);
          if (phoneRec) phoneRec.hostIds.add(hostId);
          sendJson(targetHost.ws, {
            t: 'e2ee_hello',
            hostId,
            deviceId,
            ephPub: String(msg.ephPub || '').slice(0, 128),
            nonce: String(msg.nonce || '').slice(0, 64),
            auth: String(msg.auth || '').slice(0, 128),
          });
          return;
        }

        case 'e2ee_hello_ack': {
          const hostId = sanitizeId(msg.hostId);
          const deviceId = sanitizeId(msg.deviceId);
          if (!hostId || !deviceId || ws.role !== 'host' || ws.entityId !== hostId) return;
          const targetPhone = phones.get(deviceId);
          if (!targetPhone) return;
          sendJson(targetPhone.ws, {
            t: 'e2ee_hello_ack',
            hostId,
            deviceId,
            ok: Boolean(msg.ok),
            code: msg.code ? String(msg.code).slice(0, 40) : undefined,
            error: msg.error ? String(msg.error).slice(0, 200) : undefined,
            ephPub: msg.ephPub ? String(msg.ephPub).slice(0, 128) : undefined,
            nonce: msg.nonce ? String(msg.nonce).slice(0, 64) : undefined,
            ack: msg.ack ? String(msg.ack).slice(0, 128) : undefined,
          });
          return;
        }

        case 'e2ee_error': {
          const hostId = sanitizeId(msg.hostId);
          const deviceId = sanitizeId(msg.deviceId);
          if (!hostId || !deviceId || ws.role !== 'host' || ws.entityId !== hostId) return;
          const targetPhone = phones.get(deviceId);
          if (!targetPhone) return;
          sendJson(targetPhone.ws, {
            t: 'e2ee_error',
            hostId,
            deviceId,
            code: msg.code ? String(msg.code).slice(0, 40) : 'REHANDSHAKE_REQUIRED',
            error: msg.error ? String(msg.error).slice(0, 200) : '加密通道需要重新握手',
          });
          return;
        }

        case 'e2ee_frame': {
          // Blind ciphertext forwarding — relay inspects routing headers ONLY.
          const hostId = sanitizeId(msg.hostId);
          const deviceId = sanitizeId(msg.deviceId);
          const seq = Number(msg.seq);
          if (!hostId || !deviceId || !Number.isSafeInteger(seq) || seq <= 0 || typeof msg.ct !== 'string') return;

          if (ws.role === 'phone' && ws.entityId === deviceId && msg.to === 'host') {
            const targetHost = hosts.get(hostId);
            if (!targetHost) {
              sendJson(ws, { t: 'host_status', hostId, online: false, ts: Date.now() });
              return;
            }
            sendJson(targetHost.ws, { t: 'e2ee_frame', hostId, deviceId, seq, ct: msg.ct });
            return;
          }
          if (ws.role === 'host' && ws.entityId === hostId && msg.to === 'phone') {
            const targetPhone = phones.get(deviceId);
            if (!targetPhone) return;
            sendJson(targetPhone.ws, { t: 'e2ee_frame', hostId, deviceId, seq, ct: msg.ct });
            return;
          }
          return;
        }

        case 'device_revoked': {
          const hostId = sanitizeId(msg.hostId);
          const deviceId = sanitizeId(msg.deviceId);
          if (!hostId || !deviceId || ws.role !== 'host' || ws.entityId !== hostId) return;
          const targetPhone = phones.get(deviceId);
          if (targetPhone) {
            sendJson(targetPhone.ws, { t: 'device_revoked', hostId, deviceId });
          }
          return;
        }

        default:
          return;
      }
    });

    ws.on('close', () => {
      const rem = Math.max(0, (activeConnsByIp.get(ip) || 1) - 1);
      if (rem === 0) activeConnsByIp.delete(ip);
      else activeConnsByIp.set(ip, rem);

      if (ws.role === 'host' && ws.entityId) {
        const cur = hosts.get(ws.entityId);
        if (cur && cur.ws === ws) {
          hosts.delete(ws.entityId);
          clearHostPairWindows(ws.entityId);
          const owner = hostOwners.get(ws.entityId);
          if (owner) owner.lastSeenAt = Date.now();
          notifyHostStatus(ws.entityId, false, cur);
        }
      } else if (ws.role === 'phone' && ws.entityId) {
        const cur = phones.get(ws.entityId);
        if (cur && cur.ws === ws) {
          phones.delete(ws.entityId);
          for (const hId of cur.hostIds) {
            const h = hosts.get(hId);
            if (h) sendJson(h.ws, { t: 'phone_disconnected', deviceId: ws.entityId, ts: Date.now() });
          }
        }
      }
    });
  });

  const heartbeat = setInterval(() => {
    pruneExpiredPairWindows();
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        try { ws.terminate(); } catch {}
        continue;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch {}
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  return {
    server,
    wss,
    mirror,
    authMode: normalizedAuthMode,
    relayToken: effectiveToken,
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve();
        });
      });
      mirror.start();
      const addr = server.address();
      return { host: addr.address, port: addr.port, authMode: normalizedAuthMode, relayToken: effectiveToken };
    },
    async close() {
      mirror.stop();
      clearInterval(heartbeat);
      for (const ws of wss.clients) {
        try { ws.terminate(); } catch {}
      }
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
    },
    stats() {
      return { hostsOnline: hosts.size, phonesOnline: phones.size, authMode: normalizedAuthMode };
    },
  };
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const relay = createRelayServer();
  relay.start().then((info) => {
    console.log('');
    console.log('=====================================================');
    console.log('  ShineAI Multi-User Blind E2EE Relay Ready');
    console.log('=====================================================');
    console.log(`  Listen : http://${info.host}:${info.port}`);
    console.log(`  Health : http://127.0.0.1:${info.port}/health`);
    console.log(`  Auth   : ${info.authMode === 'open' ? 'OPEN multi-user (per-host E2EE + owner lock)' : `TOKEN (${info.relayToken})`}`);
    console.log('  Mode   : Zero-knowledge E2EE (X25519 + ChaCha20-Poly1305)');
    console.log('=====================================================');
    console.log('');
  }).catch((err) => {
    console.error('[shineai-relay] Failed to start:', err);
    process.exit(1);
  });

  const shutdown = () => {
    relay.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
