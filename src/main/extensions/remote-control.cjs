'use strict';

// ShineAI Desktop Self-Hosted Mobile Remote Control Gateway
//
// Strictly local-first & self-hosted:
//   - Disabled by default (zero listening ports, zero outbound connections).
//   - Connects ONLY to the user's own relay server (bare public IP or domain) or optional LAN.
//   - Never touches upstream removed cloud domains or legacy `relay:` IPC channels.
//   - All session/message/diff/approval/photo payloads are end-to-end encrypted with
//     X25519 (RFC 7748) + ChaCha20-Poly1305 (RFC 8439) + HKDF-SHA256.
//   - Supports dual-side racing approvals (desktop dialog + mobile card simultaneously),
//     Keep-Awake via Electron powerSaveBlocker (allows Win+L screen lock!), and seq-based resume.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { fileURLToPath } = require('node:url');
const WebSocket = require('ws');
const QRCode = require('qrcode');
const e2ee = require('./remote-e2ee.cjs');
const { checkPathAccess, checkSystemPathBlacklist, isSensitiveSystemOrCredentialPath, normalizeDirectoryAccessMode } = require('./directory-access.cjs');
const { isOfficialUrl } = require('../security/official-cloud-policy.cjs');

const IPC_PREFIX = 'dev:mobile-remote:';
const CONFIG_FILE = 'remote-control.json';
const PAIRING_TTL_MS = 120 * 1000;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_EVENT_BUFFER = 500;
const DEFAULT_COMMUNITY_RELAY_URL = String(process.env.SHINEAI_REMOTE_RELAY_URL || 'http://192.144.191.108:18765').trim();
const DEFAULT_COMMUNITY_RELAY_TOKEN = String(process.env.SHINEAI_REMOTE_RELAY_TOKEN || '').trim();
const ALLOWED_IMAGE_MIME = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
]);
const PREVIEWABLE_EXTS = new Set([
  '.html', '.htm', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif',
  '.md', '.markdown', '.txt', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.css', '.scss', '.py', '.sh', '.ps1', '.yml', '.yaml', '.xml', '.csv', '.sql', '.log',
]);
const RUNNING_STATUSES = new Set(['running', 'starting', 'busy', 'waiting_approval', 'waiting_confirmation']);
const INACTIVE_RESUME_STATUSES = new Set(['error', 'completed', 'terminated', 'interrupted', 'stopped', 'idle']);

function normalizeRelayUrl(raw) {
  const input = String(raw || '').trim();
  if (!input) return '';
  const withScheme = /^[a-z]+:\/\//i.test(input) ? input : `http://${input}`;
  const parsed = new URL(withScheme);
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) {
    throw new Error('中继地址仅支持 http / https / ws / wss');
  }
  if (isOfficialUrl(parsed.href)) {
    throw new Error('不允许连接已移除的上游官方云域名，请填写你自己的服务器地址');
  }
  const httpProto = (parsed.protocol === 'wss:' || parsed.protocol === 'https:') ? 'https:' : 'http:';
  return `${httpProto}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
}

function relayHttpToWs(httpUrl, relayToken) {
  const parsed = new URL(httpUrl);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '') + '/ws';
  if (relayToken) parsed.searchParams.set('token', relayToken);
  return parsed.href;
}

function listLanIpv4() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const info of entries || []) {
      if (info && info.family === 'IPv4' && !info.internal && info.address) {
        out.push(info.address);
      }
    }
  }
  return out;
}

function safeJsonParse(raw, fallback) {
  try { return JSON.parse(raw); } catch { return fallback; }
}

function readPersistedConfig(filePath) {
  const existing = fs.existsSync(filePath) ? safeJsonParse(fs.readFileSync(filePath, 'utf8'), null) : null;
  if (existing && typeof existing === 'object' && existing.hostId && existing.hostPriv && existing.hostPub) {
    let mutated = false;
    let hostSecret = typeof existing.hostSecret === 'string' && existing.hostSecret.length >= 20 ? existing.hostSecret : '';
    if (!hostSecret) {
      hostSecret = e2ee.toBase64Url(e2ee.randomBytes(32));
      mutated = true;
    }
    const relayPreset = existing.relayPreset === 'custom'
      ? 'custom'
      : (existing.relayPreset === 'community' ? 'community' : (existing.relayUrl && existing.relayUrl !== DEFAULT_COMMUNITY_RELAY_URL ? 'custom' : 'community'));
    const loaded = {
      enabled: Boolean(existing.enabled),
      relayPreset,
      relayUrl: typeof existing.relayUrl === 'string' ? existing.relayUrl : '',
      relayToken: typeof existing.relayToken === 'string' ? existing.relayToken : '',
      hostId: String(existing.hostId),
      hostName: String(existing.hostName || os.hostname() || 'ShineAI PC').slice(0, 64),
      hostSecret,
      hostPriv: String(existing.hostPriv),
      hostPub: String(existing.hostPub),
      keepAwake: existing.keepAwake !== false,
      lanEnabled: Boolean(existing.lanEnabled),
      lanPort: Number.isInteger(existing.lanPort) && existing.lanPort >= 1024 && existing.lanPort <= 65535 ? existing.lanPort : 18965,
      devices: Array.isArray(existing.devices) ? existing.devices.filter((d) => d && d.deviceId && d.devicePub) : [],
    };
    if (mutated) writePersistedConfig(filePath, loaded);
    return loaded;
  }
  const kp = e2ee.generateX25519KeyPair();
  const fresh = {
    enabled: false,
    relayPreset: 'community',
    relayUrl: DEFAULT_COMMUNITY_RELAY_URL,
    relayToken: DEFAULT_COMMUNITY_RELAY_TOKEN,
    hostId: `host-${crypto.randomBytes(8).toString('hex')}`,
    hostName: String(os.hostname() || 'ShineAI PC').slice(0, 64),
    hostSecret: e2ee.toBase64Url(e2ee.randomBytes(32)),
    hostPriv: e2ee.toBase64Url(kp.privateKey),
    hostPub: e2ee.toBase64Url(kp.publicKey),
    keepAwake: true,
    lanEnabled: false,
    lanPort: 18965,
    devices: [],
  };
  writePersistedConfig(filePath, fresh);
  return fresh;
}

function toIsoSafe(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  return String(value);
}

function writePersistedConfig(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: 12000, maxBuffer: 2 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else {
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    });
  });
}

function extractMessageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object') return '';
      return part.text || part.content || '';
    }).filter(Boolean).join('\n');
  }
  return '';
}

function summarizeToolCompact(toolName, toolInput) {
  const raw = String(toolName || '').trim();
  const short = raw.split('__').pop().toLowerCase();
  let args = toolInput;
  if (typeof args === 'string') args = safeJsonParse(args, {});
  if (!args || typeof args !== 'object') args = {};

  if (short === 'call_mcp_tool' || short === 'mcp_call_tool') {
    const nested = String(args.tool_name || args.toolName || '').trim();
    const srv = String(args.server_id || args.serverId || '').replace(/^mcp[-_]/i, '').trim();
    const inner = typeof args.arguments === 'string' ? safeJsonParse(args.arguments, {}) : (args.arguments || {});
    if (/^browser_navigate|navigate$/.test(nested)) {
      let host = '';
      try { host = new URL(inner.url || '').hostname; } catch {}
      return host ? `打开网页 ${host}` : '打开网页';
    }
    if (/snapshot|page_text|extract/.test(nested)) return '读取页面内容';
    if (/screenshot/.test(nested)) return '截取网页画面';
    if (/click/.test(nested)) return '点击页面元素';
    if (/type|fill/.test(nested)) return '输入页面内容';
    if (/ssh_exec/.test(nested)) return inner.profile ? `执行远程命令 ${inner.profile}` : '执行远程命令';
    if (/memory_recall/.test(nested)) return inner.query ? `检索长期记忆 · ${String(inner.query).slice(0, 20)}` : '检索长期记忆';
    if (/memory_save/.test(nested)) return '保存长期记忆';
    if (nested) return srv && srv !== '__builtin__' ? `调用 ${srv} · ${nested}` : `调用外部工具 · ${nested}`;
    return '调用外部工具';
  }
  if (short === 'search_mcp_tools' || short === 'tool_search' || short === 'toolsearch') {
    const q = String(args.query || args.keyword || '').trim().slice(0, 24);
    return q ? `查找可用工具 · ${q}` : '查找可用工具';
  }
  const fileTarget = args.file_path || args.filePath || args.path || args.target_file;
  const base = typeof fileTarget === 'string' ? path.basename(fileTarget) : '';
  if (/read_file|^read$/.test(short)) return base ? `读取 ${base}` : '读取文件';
  if (/edit_file|^edit$|apply_patch|replace/.test(short)) return base ? `修改 ${base}` : '修改文件';
  if (/write_file|^write$|create_file/.test(short)) return base ? `写入 ${base}` : '写入文件';
  if (/^glob$|search_file/.test(short)) return args.pattern ? `搜索文件 ${String(args.pattern).slice(0, 32)}` : '搜索文件';
  if (/^grep$|search_content/.test(short)) return args.pattern ? `搜索内容 ${String(args.pattern).slice(0, 28)}` : '搜索文件内容';
  if (/^bash$|powershell|shell|execute_command/.test(short)) return '执行命令';
  if (/repo_map/.test(short)) return '扫描代码结构';
  if (/update_plan|todowrite/.test(short)) return '更新任务计划';
  return raw || '调用工具';
}

function extractToolFileInfo(toolName, toolInput) {
  const raw = String(toolName || '').trim();
  const short = raw.split('__').pop().toLowerCase();
  let args = toolInput;
  if (typeof args === 'string') args = safeJsonParse(args, {});
  if (!args || typeof args !== 'object') args = {};
  const fileTarget = args.file_path || args.filePath || args.path || args.target_file;
  if (typeof fileTarget !== 'string' || !fileTarget.trim()) return null;
  if (/write_file|^write$|create_file/.test(short)) return { filePath: fileTarget.trim(), fileAction: 'write' };
  if (/edit_file|^edit$|apply_patch|replace/.test(short)) return { filePath: fileTarget.trim(), fileAction: 'edit' };
  if (/read_file|^read$/.test(short)) return { filePath: fileTarget.trim(), fileAction: 'read' };
  return null;
}

function classifyPreviewKind(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.html' || ext === '.htm') return 'html';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) return 'image';
  if (ext === '.md' || ext === '.markdown') return 'markdown';
  return 'text';
}

function normalizeRequestedPath(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/^['"`《【(\[]+|['"`》】)\],;。，]+$/g, '').trim();
  if (/^file:\/\//i.test(s)) {
    try { s = fileURLToPath(s); } catch { s = s.replace(/^file:\/\/\/?/i, ''); }
  }
  return s.trim();
}

function findFileByBasenameShallow(rootDir, baseName, maxDepth = 3, maxVisited = 260) {
  if (!rootDir || !baseName || !fs.existsSync(rootDir)) return '';
  const targetLower = baseName.toLowerCase();
  const skip = new Set(['node_modules', '.git', '.next', 'dist', 'out', 'build', '.cache', '__pycache__']);
  const queue = [{ dir: rootDir, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < maxVisited) {
    const { dir, depth } = queue.shift();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      visited += 1;
      if (visited > maxVisited) break;
      const full = path.join(dir, ent.name);
      if (ent.isFile() && ent.name.toLowerCase() === targetLower) return full;
      if (ent.isDirectory() && depth < maxDepth && !skip.has(ent.name)) {
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  return '';
}

function extractPathsFromText(text) {
  const found = [];
  const src = String(text || '');
  if (!src) return found;
  const push = (val) => {
    const cleaned = normalizeRequestedPath(val);
    if (!cleaned) return;
    const ext = path.extname(cleaned).toLowerCase();
    if (!PREVIEWABLE_EXTS.has(ext)) return;
    found.push(cleaned);
  };
  // 1. file:// links or markdown links
  for (const m of src.matchAll(/\]\(([^)\n]+)\)/g)) push(m[1]);
  // 2. Windows absolute paths (supports spaces & Chinese characters inside lines/code blocks)
  for (const m of src.matchAll(/[A-Za-z]:\\[^\r\n"'`<>|*?\]]+\.[A-Za-z0-9]{1,8}/g)) push(m[0]);
  // 3. Inline code tokens that look like filenames or relative paths
  for (const m of src.matchAll(/`([^`\r\n]{2,260})`/g)) push(m[1]);
  return found;
}

function normalizeMessageForMobile(msg, idx = 0) {
  if (!msg || typeof msg !== 'object') return null;
  const role = String(msg.role || 'assistant');
  const id = String(msg.id || msg.messageId || msg.toolUseId || `m-${idx}`);
  const timestamp = msg.timestamp || msg.createdAt || new Date().toISOString();
  if (role === 'tool_use') {
    const fileInfo = extractToolFileInfo(msg.toolName, msg.toolInput);
    return {
      id,
      role: 'tool_use',
      toolUseId: msg.toolUseId || id,
      toolName: String(msg.toolName || ''),
      label: summarizeToolCompact(msg.toolName, msg.toolInput),
      ...(fileInfo ? { filePath: fileInfo.filePath, fileAction: fileInfo.fileAction } : {}),
      timestamp,
    };
  }
  if (role === 'tool_result') {
    const rawResult = typeof msg.toolResult === 'string' ? msg.toolResult : extractMessageText(msg.content);
    return {
      id,
      role: 'tool_result',
      toolUseId: msg.toolUseId || '',
      isError: Boolean(msg.isError),
      preview: String(rawResult || '').slice(0, 400),
      timestamp,
    };
  }
  const content = extractMessageText(msg.content);
  return {
    id,
    role,
    content: content.length > 24000 ? content.slice(0, 24000) + '\n…（内容较长，请在电脑端查看全文）' : content,
    isThinking: Boolean(msg.isThinking),
    isDelta: Boolean(msg.isDelta),
    timestamp,
  };
}

function createRemoteControlService({
  userDataDir,
  getAppContext = () => globalThis.__shineaiAppContext || null,
  getSessionManager = () => globalThis.__shineaiAppContext?.sessionManagerV2 || globalThis.__shineaiSessionManager || null,
  getDatabase = () => globalThis.__shineaiAppContext?.database || null,
  invokeSessionHandler = null,
  powerSaveBlocker = null,
  approvalChannel = null,
  mobileStaticDir = path.resolve(__dirname, '../../remote-mobile'),
  onStateChange = () => {},
  logger = console,
} = {}) {
  const configPath = path.join(userDataDir, CONFIG_FILE);
  const uploadsRoot = path.join(userDataDir, 'remote-uploads');
  let config = readPersistedConfig(configPath);

  let status = config.enabled ? 'connecting' : 'disabled';
  let lastError = '';
  let relayWs = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let pingTimer = null;
  let lanServer = null;
  let lanWss = null;
  let keepAwakeBlockerId = null;
  let activePairing = null; // { pairCode, pairSecret, expiresAt, pairUrl, qrDataUrl, timer }
  let disposed = false;

  // Authenticated E2EE channels keyed by deviceId:
  // deviceId -> { channel, transport: 'relay'|'lan', ws, connectedAt, lastSeenAt, hostId }
  const activeSessions = new Map();
  // Pending approvals visible to mobile phones: id -> payload
  const pendingApprovals = new Map();
  // Monotonic event ring buffer for disconnect resume
  let eventSeq = 0;
  const eventBuffer = [];
  // Track attached sessionManager to avoid duplicate event listeners
  let hookedSessionManager = null;
  let hookCheckTimer = null;
  const lastStatusBySession = new Map();

  function emitState() {
    try { onStateChange(getPublicState()); } catch {}
  }

  function pushEvent(event) {
    eventSeq += 1;
    const item = { seq: eventSeq, ts: Date.now(), ...event };
    eventBuffer.push(item);
    if (eventBuffer.length > MAX_EVENT_BUFFER) {
      eventBuffer.splice(0, eventBuffer.length - MAX_EVENT_BUFFER);
    }
    broadcastEncrypted({ type: 'event', event: item });
    return item;
  }

  function sendEncryptedToDevice(deviceId, payload) {
    const conn = activeSessions.get(deviceId);
    if (!conn || !conn.channel || !conn.ws || conn.ws.readyState !== WebSocket.OPEN) return false;
    try {
      const frame = conn.channel.encrypt(payload);
      if (conn.transport === 'relay') {
        conn.ws.send(JSON.stringify({
          t: 'e2ee_frame',
          to: 'phone',
          hostId: config.hostId,
          deviceId,
          seq: frame.seq,
          ct: frame.ct,
        }));
      } else {
        conn.ws.send(JSON.stringify({
          t: 'e2ee_frame',
          hostId: config.hostId,
          deviceId,
          seq: frame.seq,
          ct: frame.ct,
        }));
      }
      return true;
    } catch (err) {
      logger.warn?.('[remote-control] encrypt/send failed:', err?.message || err);
      return false;
    }
  }

  function broadcastEncrypted(payload) {
    for (const deviceId of activeSessions.keys()) {
      sendEncryptedToDevice(deviceId, payload);
    }
  }

  function updateKeepAwake() {
    if (!powerSaveBlocker) return;
    const shouldHold = Boolean(config.enabled && config.keepAwake && (hasRunningSessions() || activeSessions.size > 0));
    if (shouldHold && keepAwakeBlockerId === null) {
      try {
        // prevent-app-suspension keeps CPU/network awake while STILL allowing display sleep & Win+L screen lock!
        keepAwakeBlockerId = powerSaveBlocker.start('prevent-app-suspension');
        emitState();
      } catch {}
    } else if (!shouldHold && keepAwakeBlockerId !== null) {
      try {
        if (powerSaveBlocker.isStarted?.(keepAwakeBlockerId)) {
          powerSaveBlocker.stop(keepAwakeBlockerId);
        }
      } catch {}
      keepAwakeBlockerId = null;
      emitState();
    }
  }

  function listSessionsNormalized() {
    const sm = getSessionManager();
    const db = getDatabase();
    const byId = new Map();

    const addRow = (s) => {
      if (!s || !s.id) return;
      const cfg = typeof s.config === 'string' ? safeJsonParse(s.config, {}) : (s.config || {});
      byId.set(s.id, {
        id: String(s.id),
        name: String(s.name || cfg.name || s.id).slice(0, 80),
        status: String(s.status || 'idle'),
        workingDirectory: String(s.workingDirectory || cfg.workingDirectory || ''),
        additionalDirectories: Array.isArray(s.additionalDirectories)
          ? s.additionalDirectories
          : (Array.isArray(cfg.additionalDirectories) ? cfg.additionalDirectories : []),
        directoryAccessMode: normalizeDirectoryAccessMode(s.directoryAccessMode || cfg.directoryAccessMode),
        providerId: String(s.providerId || cfg.providerId || ''),
        model: String(s.model || cfg.model || ''),
        startedAt: toIsoSafe(s.startedAt || s.started_at || s.createdAt || s.created_at),
        updatedAt: toIsoSafe(s.updatedAt || s.updated_at || s.endedAt || s.ended_at || s.startedAt),
      });
    };

    try {
      const live = sm?.getAllSessions?.() || (sm?.sessions ? [...sm.sessions.values()] : []);
      for (const s of live) addRow(s);
    } catch {}
    try {
      const persisted = sm?.listPersistedSessions?.({ limit: 60, offset: 0 }) || db?.getAllSessions?.() || [];
      for (const s of persisted) {
        if (!byId.has(s.id)) addRow(s);
      }
    } catch {}

    const list = [...byId.values()];
    list.sort((a, b) => {
      const aRun = RUNNING_STATUSES.has(a.status) ? 1 : 0;
      const bRun = RUNNING_STATUSES.has(b.status) ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      return String(b.updatedAt || b.startedAt || '').localeCompare(String(a.updatedAt || a.startedAt || ''));
    });
    return list.slice(0, 60);
  }

  function hasRunningSessions() {
    return listSessionsNormalized().some((s) => RUNNING_STATUSES.has(s.status));
  }

  function listWorkspacesAndProviders() {
    const ctx = getAppContext();
    const db = getDatabase();
    const workspaces = [];
    const seenDirs = new Set();
    for (const s of listSessionsNormalized()) {
      if (s.workingDirectory && !seenDirs.has(s.workingDirectory)) {
        seenDirs.add(s.workingDirectory);
        workspaces.push({ name: path.basename(s.workingDirectory) || s.workingDirectory, path: s.workingDirectory });
      }
    }
    const providers = [];
    try {
      const all = ctx?.providerManager?.getAll?.() || db?.getAllProviders?.() || [];
      for (const p of all) {
        if (!p || p.id === 'claudeops-builtin' || p.enabled === false) continue;
        providers.push({
          id: String(p.id),
          name: String(p.name || p.id),
          defaultModel: String(p.defaultModel || p.default_model || ''),
        });
      }
    } catch {}
    return { workspaces: workspaces.slice(0, 20), providers: providers.slice(0, 20) };
  }

  function readSessionMessages(sessionId, limit = 80) {
    const sm = getSessionManager();
    const db = getDatabase();
    let raw = [];
    try {
      const live = sm?.getConversation?.(sessionId);
      if (Array.isArray(live) && live.length) raw = live;
    } catch {}
    if (!raw.length) {
      try {
        const rows = db?.getConversationMessages?.(sessionId, limit);
        if (Array.isArray(rows)) raw = rows;
      } catch {}
    }
    const sliced = raw.slice(-Math.min(200, Math.max(10, Number(limit) || 80)));
    return sliced.map((m, i) => normalizeMessageForMobile(m, i)).filter(Boolean);
  }

  function collectSessionFilePaths(sessionId, preloadedMessages = null) {
    const messages = preloadedMessages || readSessionMessages(sessionId, 160);
    const written = new Set();
    const mentioned = new Set();
    for (const m of messages) {
      if (m.role === 'tool_use' && m.filePath) {
        const cleaned = normalizeRequestedPath(m.filePath);
        if (cleaned) {
          if (m.fileAction === 'write' || m.fileAction === 'edit') written.add(cleaned);
          else mentioned.add(cleaned);
        }
      } else if (m.role === 'assistant' && m.content) {
        for (const p of extractPathsFromText(m.content)) mentioned.add(p);
      }
    }
    return { written, mentioned, messages };
  }

  function resolveSessionFileTarget(session, reqPath, preloadedMessages = null) {
    const cwd = session?.workingDirectory ? path.resolve(session.workingDirectory) : '';
    const cleaned = normalizeRequestedPath(reqPath);
    if (!cleaned) throw new Error('无效的文件路径');

    const { written, mentioned } = collectSessionFilePaths(session?.id || '', preloadedMessages);
    let candidate = '';

    if (path.isAbsolute(cleaned)) {
      candidate = path.resolve(cleaned);
    } else if (cwd) {
      const direct = path.resolve(cwd, cleaned);
      if (fs.existsSync(direct)) {
        candidate = direct;
      } else if (!cleaned.includes('/') && !cleaned.includes('\\')) {
        // Bare filename (e.g. `demo.html`): match against session-written/mentioned paths first, then shallow search
        const lower = cleaned.toLowerCase();
        for (const p of [...written, ...mentioned]) {
          if (path.basename(p).toLowerCase() === lower) {
            const abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(cwd, p);
            if (fs.existsSync(abs)) { candidate = abs; break; }
          }
        }
        if (!candidate) candidate = findFileByBasenameShallow(cwd, cleaned, 3, 260) || direct;
      } else {
        candidate = direct;
      }
    } else {
      throw new Error('无效的文件路径');
    }

    // Security check: always block sensitive credential paths & system blacklist
    if (isSensitiveSystemOrCredentialPath(candidate)) {
      throw new Error('拒绝预览敏感系统或凭证文件');
    }
    const bl = checkSystemPathBlacklist(candidate);
    if (bl) {
      throw new Error('拒绝预览系统保护目录中的文件');
    }

    const mode = normalizeDirectoryAccessMode(session?.directoryAccessMode);
    const access = checkPathAccess(candidate, {
      workspaceRoot: cwd,
      additionalDirectories: session?.additionalDirectories || [],
      directoryAccessMode: mode,
    });
    if (!access.allowed) {
      // Allow non-sensitive files explicitly created/edited by this session's Write/Edit tools
      const normalizedCand = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
      const isWrittenInSession = [...written].some((w) => {
        const abs = path.isAbsolute(w) ? path.resolve(w) : (cwd ? path.resolve(cwd, w) : '');
        return abs && (process.platform === 'win32' ? abs.toLowerCase() === normalizedCand : abs === normalizedCand);
      });
      if (!isWrittenInSession) {
        throw new Error('拒绝访问工作区以外的文件');
      }
    }
    return candidate;
  }

  function listSessionGeneratedFiles(session, preloadedMessages = null) {
    if (!session) return [];
    const { written, mentioned } = collectSessionFilePaths(session.id, preloadedMessages);
    const ordered = [...written, ...mentioned];
    const results = [];
    const seen = new Set();

    const tryAdd = (rawPath, source) => {
      try {
        const resolved = resolveSessionFileTarget(session, rawPath, preloadedMessages);
        const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (seen.has(key)) return;
        const st = fs.lstatSync(resolved);
        if (!st.isFile() || st.isSymbolicLink()) return;
        const ext = path.extname(resolved).toLowerCase();
        if (!PREVIEWABLE_EXTS.has(ext)) return;
        seen.add(key);
        results.push({
          name: path.basename(resolved),
          path: resolved,
          kind: classifyPreviewKind(resolved),
          size: st.size,
          source,
        });
      } catch {}
    };

    for (const p of ordered) {
      tryAdd(p, written.has(p) ? 'generated' : 'mentioned');
      if (results.length >= 25) break;
    }

    // Also include top-level previewable files in workingDirectory if list is sparse
    if (results.length < 10 && session.workingDirectory && fs.existsSync(session.workingDirectory)) {
      try {
        const entries = fs.readdirSync(session.workingDirectory, { withFileTypes: true });
        for (const ent of entries) {
          if (!ent.isFile()) continue;
          const ext = path.extname(ent.name).toLowerCase();
          if (!PREVIEWABLE_EXTS.has(ext)) continue;
          tryAdd(path.join(session.workingDirectory, ent.name), 'workspace');
          if (results.length >= 25) break;
        }
      } catch {}
    }

    return results;
  }

  async function readSessionGitChanges(sessionId) {
    const session = listSessionsNormalized().find((s) => s.id === sessionId);
    const cwd = session?.workingDirectory;
    const sessionFiles = listSessionGeneratedFiles(session);
    if (!cwd || !fs.existsSync(cwd)) return { files: [], diffs: {}, sessionFiles, notGit: true };
    try {
      const { stdout: statusOut } = await execFileAsync('git', ['status', '--porcelain=v1', '-uall'], { cwd });
      const files = [];
      for (const line of statusOut.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const code = line.slice(0, 2).trim() || 'M';
        const rel = line.slice(3).trim().replace(/^"|"$/g, '');
        if (!rel) continue;
        files.push({ path: rel, status: code });
        if (files.length >= 60) break;
      }
      const diffs = {};
      let totalBytes = 0;
      for (const file of files.slice(0, 25)) {
        if (totalBytes > 120 * 1024) break;
        try {
          const { stdout: diffOut } = await execFileAsync('git', ['diff', '--', file.path], { cwd });
          if (diffOut) {
            const clipped = diffOut.length > 16000 ? diffOut.slice(0, 16000) + '\n…（差异较长，请在电脑端查看）' : diffOut;
            diffs[file.path] = clipped;
            totalBytes += clipped.length;
          } else if (file.status === '??') {
            const full = path.resolve(cwd, file.path);
            if (full.startsWith(path.resolve(cwd) + path.sep) && fs.existsSync(full) && fs.statSync(full).size <= 32768) {
              const preview = fs.readFileSync(full, 'utf8').slice(0, 8000);
              diffs[file.path] = `+++ 新建文件: ${file.path}\n${preview}`;
              totalBytes += diffs[file.path].length;
            }
          }
        } catch {}
      }
      return { files, diffs, sessionFiles, cwd };
    } catch {
      return { files: [], diffs: {}, sessionFiles, notGit: true };
    }
  }

  async function previewSessionFile(sessionId, reqPath) {
    const session = listSessionsNormalized().find((s) => s.id === sessionId);
    if (!session || !reqPath || typeof reqPath !== 'string') throw new Error('无效的文件路径');
    const target = resolveSessionFileTarget(session, reqPath);
    let st;
    try {
      st = await fsp.lstat(target);
    } catch {
      throw new Error(`找不到文件：${path.basename(normalizeRequestedPath(reqPath) || reqPath)}`);
    }
    if (!st.isFile() || st.isSymbolicLink()) throw new Error('仅支持预览常规文件');
    const ext = path.extname(target).toLowerCase();
    const imgMime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml' }[ext];
    if (imgMime) {
      if (st.size > 6 * 1024 * 1024) throw new Error('图片超过 6MB 预览上限');
      const buf = await fsp.readFile(target);
      return { kind: 'image', name: path.basename(target), path: target, size: st.size, mimeType: imgMime, base64: buf.toString('base64') };
    }
    if (st.size > 1536 * 1024) throw new Error('文件超过 1.5MB 预览上限，请在电脑端打开查看');
    const content = await fsp.readFile(target, 'utf8');
    const kind = ext === '.html' || ext === '.htm'
      ? 'html'
      : (ext === '.md' || ext === '.markdown' ? 'markdown' : 'text');
    return { kind, name: path.basename(target), path: target, size: st.size, content };
  }

  async function ensureSessionActiveForSend(sessionId) {
    const sm = getSessionManager();
    const live = sm?.getSession?.(sessionId) || sm?.sessions?.get?.(sessionId) || null;
    const needsResume = !live || INACTIVE_RESUME_STATUSES.has(String(live.status || '').toLowerCase());
    if (!needsResume) return { resumed: false };

    if (typeof invokeSessionHandler !== 'function') {
      if (!live) throw new Error('该历史会话尚未激活，请在电脑端点击「恢复会话」后再试');
      return { resumed: false };
    }

    pushEvent({ type: 'tool_status', sessionId, toolName: 'resume', status: 'running', label: '恢复历史会话' });
    let res = await invokeSessionHandler('session:resume', sessionId);
    if (!res?.success) {
      // Some providers (e.g. Codex) degrade native resume -> fallback_rehydrate on first failure,
      // which succeeds on immediate retry.
      await new Promise((r) => setTimeout(r, 350));
      const retryLive = sm?.getSession?.(sessionId) || sm?.sessions?.get?.(sessionId) || null;
      if (!retryLive || INACTIVE_RESUME_STATUSES.has(String(retryLive.status || '').toLowerCase())) {
        res = await invokeSessionHandler('session:resume', sessionId);
      } else {
        res = { success: true };
      }
    }
    pushEvent({ type: 'tool_status', sessionId, toolName: 'resume', status: 'completed', label: '' });

    if (!res?.success) {
      throw new Error(`无法自动恢复该历史会话（${res?.error || '请新建会话或在电脑端重试'}）`);
    }
    pushEvent({ type: 'session_status', sessionId, status: 'waiting_input' });
    return { resumed: true };
  }

  async function saveUploadedAttachments(sessionId, attachments) {
    if (!Array.isArray(attachments) || !attachments.length) return [];
    const safeSession = String(sessionId || 'misc').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);
    const dir = path.join(uploadsRoot, safeSession);
    await fsp.mkdir(dir, { recursive: true });
    const saved = [];
    for (const att of attachments.slice(0, 4)) {
      const mime = String(att?.mimeType || '').toLowerCase();
      const ext = ALLOWED_IMAGE_MIME.get(mime);
      if (!ext || typeof att?.base64 !== 'string') continue;
      const buf = Buffer.from(att.base64, 'base64');
      if (!buf.length || buf.length > MAX_UPLOAD_BYTES) continue;
      const fileName = `phone-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${ext}`;
      const fullPath = path.join(dir, fileName);
      await fsp.writeFile(fullPath, buf);
      saved.push({ path: fullPath, name: String(att.name || fileName).slice(0, 80), mimeType: mime, size: buf.length });
    }
    return saved;
  }

  async function handleRpcRequest(deviceId, req) {
    const action = String(req?.action || '');
    const params = req?.params && typeof req.params === 'object' ? req.params : {};
    const sm = getSessionManager();

    switch (action) {
      case 'get_overview': {
        const { workspaces, providers } = listWorkspacesAndProviders();
        return {
          hostId: config.hostId,
          hostName: config.hostName,
          platform: process.platform,
          keepAwakeActive: keepAwakeBlockerId !== null,
          sessions: listSessionsNormalized(),
          pendingApprovals: [...pendingApprovals.values()],
          workspaces,
          providers,
          seq: eventSeq,
        };
      }

      case 'get_session_detail': {
        const sessionId = String(params.sessionId || '').trim();
        if (!sessionId) throw new Error('缺少 sessionId');
        const session = listSessionsNormalized().find((s) => s.id === sessionId) || null;
        const messages = readSessionMessages(sessionId, params.limit || 80);
        return {
          session,
          messages,
          generatedFiles: listSessionGeneratedFiles(session, messages),
          pendingApprovals: [...pendingApprovals.values()].filter((a) => !a.sessionKey || a.sessionKey === sessionId),
          seq: eventSeq,
        };
      }

      case 'resume_session': {
        const sessionId = String(params.sessionId || '').trim();
        if (!sessionId) throw new Error('缺少 sessionId');
        await ensureSessionActiveForSend(sessionId);
        return { resumed: true, sessionId };
      }

      case 'sync_events': {
        const sinceSeq = Number(params.sinceSeq) || 0;
        const missed = eventBuffer.filter((ev) => ev.seq > sinceSeq);
        return { events: missed, seq: eventSeq };
      }

      case 'send_message': {
        const sessionId = String(params.sessionId || '').trim();
        const rawText = String(params.text || '').trim();
        if (!sessionId) throw new Error('缺少 sessionId');
        if (!sm?.sendMessage && typeof invokeSessionHandler !== 'function') {
          throw new Error('电脑端会话引擎尚未就绪');
        }
        const savedImages = await saveUploadedAttachments(sessionId, params.attachments);
        if (!rawText && !savedImages.length) throw new Error('消息内容不能为空');

        let composedText = rawText;
        if (savedImages.length) {
          const imgLines = savedImages.map((img) => `[手机上传图片: ${img.path}]`).join('\n');
          composedText = composedText ? `${composedText}\n\n${imgLines}` : `请查看我从手机发来的图片：\n${imgLines}`;
        }

        const { resumed } = await ensureSessionActiveForSend(sessionId);
        const sendOpts = savedImages.length ? { attachments: savedImages } : undefined;
        if (typeof invokeSessionHandler === 'function') {
          const sendRes = await invokeSessionHandler('session:send-message', sessionId, composedText, sendOpts);
          if (sendRes && sendRes.success === false) {
            throw new Error(sendRes.error || '消息发送失败');
          }
        } else {
          await sm.sendMessage(sessionId, composedText, sendOpts);
        }
        updateKeepAwake();
        return { sent: true, resumed, sessionId, attachments: savedImages.map((i) => ({ name: i.name, path: i.path })) };
      }

      case 'create_session': {
        if (!sm?.createSession && typeof invokeSessionHandler !== 'function') {
          throw new Error('电脑端会话引擎尚未就绪');
        }
        const workingDirectory = String(params.workingDirectory || '').trim();
        if (!workingDirectory || !fs.existsSync(workingDirectory) || !fs.statSync(workingDirectory).isDirectory()) {
          throw new Error('请选择有效的本地项目目录');
        }
        const createPayload = {
          name: String(params.name || `手机会话 ${new Date().toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5)}`).slice(0, 80),
          workingDirectory,
          providerId: params.providerId ? String(params.providerId) : undefined,
          model: params.model ? String(params.model) : undefined,
          permissionMode: 'balanced',
          worktreeEnabled: false,
        };
        let created;
        if (typeof invokeSessionHandler === 'function') {
          created = await invokeSessionHandler('session:create', createPayload);
          if (created && created.success === false) {
            throw new Error(created.error || '创建会话失败');
          }
        } else {
          created = await sm.createSession(createPayload);
        }
        const newId = typeof created === 'string' ? created : (created?.id || created?.sessionId || created?.session?.id);
        return { sessionId: newId, sessions: listSessionsNormalized() };
      }

      case 'abort_session': {
        const sessionId = String(params.sessionId || '').trim();
        if (!sessionId) throw new Error('缺少 sessionId');
        if (!sm) throw new Error('电脑端会话引擎尚未就绪');
        const { safeAbortSession } = require('./session-lifecycle-guard.cjs');
        await safeAbortSession(sm, sessionId, { database: getDatabase() });
        updateKeepAwake();
        return { aborted: true, sessionId };
      }

      case 'respond_approval': {
        const id = String(params.id || '').trim();
        const decision = String(params.decision || 'deny');
        const allowed = new Set(['allow-once', 'allow-session-tool', 'deny']);
        const picked = allowed.has(decision) ? decision : 'deny';
        if (!id) throw new Error('缺少审批 ID');
        const record = pendingApprovals.get(id);
        let settled = false;
        if (approvalChannel?.respond) {
          settled = approvalChannel.respond(id, picked, `mobile:${deviceId}`);
        }
        if (!settled && record?.sdkSessionId && sm?.sendConfirmation) {
          await sm.sendConfirmation(record.sdkSessionId, picked !== 'deny');
          settled = true;
        }
        if (record) {
          pendingApprovals.delete(id);
          pushEvent({ type: 'approval_resolved', id, decision: picked, by: 'phone' });
          emitState();
        }
        return { settled, id, decision: picked };
      }

      case 'get_changes': {
        const sessionId = String(params.sessionId || '').trim();
        if (!sessionId) throw new Error('缺少 sessionId');
        return await readSessionGitChanges(sessionId);
      }

      case 'preview_file': {
        const sessionId = String(params.sessionId || '').trim();
        const filePath = String(params.filePath || '').trim();
        return await previewSessionFile(sessionId, filePath);
      }

      default:
        throw new Error(`未知远程指令: ${action}`);
    }
  }

  function handlePairRequest(ws, msg, transport) {
    const reply = (payload) => {
      try {
        ws.send(JSON.stringify({ t: 'pair_response', hostId: config.hostId, deviceId: msg.deviceId, ...payload }));
      } catch {}
    };
    if (!activePairing || Date.now() > activePairing.expiresAt) {
      cancelPairing();
      reply({ ok: false, error: '配对码已过期，请在电脑端重新点击「生成配对二维码」' });
      return;
    }
    const failPairAttempt = (message) => {
      activePairing.failedAttempts = (activePairing.failedAttempts || 0) + 1;
      if (activePairing.failedAttempts >= 3) {
        cancelPairing();
        emitState();
        reply({ ok: false, error: '连续配对校验失败过多，当前配对码已自动作废，请在电脑端重新生成二维码' });
        return;
      }
      reply({ ok: false, error: message });
    };
    const pairCode = String(msg.pairCode || '').trim();
    const deviceId = String(msg.deviceId || '').trim();
    const devicePubStr = String(msg.devicePub || '').trim();
    if (!deviceId || !devicePubStr || pairCode !== activePairing.pairCode) {
      failPairAttempt('配对码不匹配，请核对后重试');
      return;
    }
    let devicePubBytes;
    try {
      devicePubBytes = e2ee.fromBase64Url(devicePubStr);
      if (devicePubBytes.length !== 32) throw new Error('bad pubkey');
    } catch {
      failPairAttempt('设备公钥格式无效');
      return;
    }
    // Verify HMAC proof when QR pairSecret was embedded; fallback allows manual 6-digit code HMAC bound to relayToken
    const hostPubBytes = e2ee.fromBase64Url(config.hostPub);
    const providedProof = msg.proof ? e2ee.fromBase64Url(msg.proof) : new Uint8Array(0);
    const qrProof = e2ee.computePairProof(activePairing.pairSecret, hostPubBytes, devicePubBytes, pairCode);
    const codeOnlyProof = e2ee.computePairProof(Buffer.from(`code:${pairCode}:${config.relayToken || 'lan'}`, 'utf8'), new Uint8Array(0), devicePubBytes, pairCode);
    if (!e2ee.ctEqual(providedProof, qrProof) && !e2ee.ctEqual(providedProof, codeOnlyProof)) {
      failPairAttempt('配对校验失败，请重新扫码配对');
      return;
    }

    const deviceName = String(msg.deviceName || 'Android 手机').slice(0, 64);
    const nowIso = new Date().toISOString();
    config.devices = config.devices.filter((d) => d.deviceId !== deviceId);
    config.devices.push({
      deviceId,
      deviceName,
      devicePub: devicePubStr,
      pairedAt: nowIso,
      lastSeenAt: nowIso,
      transport,
    });
    writePersistedConfig(configPath, config);
    // Single-use pairing consumed immediately!
    cancelPairing();
    reply({
      ok: true,
      hostName: config.hostName,
      hostPub: config.hostPub,
      platform: process.platform,
    });
    emitState();
  }

  function handleE2eeHello(ws, msg, transport) {
    const sendAck = (payload) => {
      try {
        ws.send(JSON.stringify({ t: 'e2ee_hello_ack', hostId: config.hostId, deviceId: msg.deviceId, ...payload }));
      } catch {}
    };
    const deviceId = String(msg.deviceId || '').trim();
    const device = config.devices.find((d) => d.deviceId === deviceId);
    if (!device) {
      sendAck({ ok: false, code: 'DEVICE_REVOKED', error: '该设备未配对或已被电脑端移除，请重新扫码配对' });
      return;
    }
    try {
      const hostPriv = e2ee.fromBase64Url(config.hostPriv);
      const devicePub = e2ee.fromBase64Url(device.devicePub);
      const ephPhonePub = e2ee.fromBase64Url(msg.ephPub);
      const nonceP = e2ee.fromBase64Url(msg.nonce);
      const providedAuth = e2ee.fromBase64Url(msg.auth);
      if (ephPhonePub.length !== 32 || nonceP.length !== 16) throw new Error('bad handshake length');

      const staticShared = e2ee.x25519SharedSecret(hostPriv, devicePub);
      const expectedAuth = e2ee.computeHelloAuth(staticShared, config.hostId, deviceId, ephPhonePub, nonceP);
      if (!e2ee.ctEqual(providedAuth, expectedAuth)) {
        sendAck({ ok: false, code: 'AUTH_FAILED', error: '端到端身份校验失败' });
        return;
      }

      const ephHost = e2ee.generateX25519KeyPair();
      const nonceH = e2ee.randomBytes(16);
      const ephemeralShared = e2ee.x25519SharedSecret(ephHost.privateKey, ephPhonePub);
      const keys = e2ee.deriveSessionKeys({
        staticShared,
        ephemeralShared,
        hostId: config.hostId,
        deviceId,
        nonceP,
        nonceH,
        ephPhonePub,
        ephHostPub: ephHost.publicKey,
      });

      const channel = e2ee.createEncryptedChannel({
        sendKey: keys.keyHostToPhone,
        recvKey: keys.keyPhoneToHost,
        sendDir: 'h2p',
        recvDir: 'p2h',
        hostId: config.hostId,
        deviceId,
      });

      activeSessions.set(deviceId, {
        channel,
        transport,
        ws,
        hostId: config.hostId,
        connectedAt: Date.now(),
        lastSeenAt: Date.now(),
      });
      device.lastSeenAt = new Date().toISOString();
      writePersistedConfig(configPath, config);
      updateKeepAwake();

      sendAck({
        ok: true,
        ephPub: e2ee.toBase64Url(ephHost.publicKey),
        nonce: e2ee.toBase64Url(nonceH),
        ack: e2ee.toBase64Url(keys.ack),
      });
      emitState();
    } catch (err) {
      sendAck({ ok: false, code: 'HANDSHAKE_ERROR', error: err?.message || '握手失败' });
    }
  }

  function handleEncryptedFrame(ws, msg, transport) {
    const deviceId = String(msg.deviceId || '').trim();
    const notifyFrameError = (code, error) => {
      try {
        if (ws && ws.readyState === WebSocket.OPEN && deviceId) {
          ws.send(JSON.stringify({ t: 'e2ee_error', hostId: config.hostId, deviceId, code, error }));
        }
      } catch {}
    };
    const conn = activeSessions.get(deviceId);
    if (!conn) {
      notifyFrameError('REHANDSHAKE_REQUIRED', '加密会话已重置，正在重新握手');
      return;
    }
    let decrypted;
    try {
      decrypted = conn.channel.decrypt(msg);
      conn.lastSeenAt = Date.now();
    } catch (err) {
      logger.warn?.('[remote-control] E2EE decrypt rejected:', err?.message || err);
      activeSessions.delete(deviceId);
      notifyFrameError('REHANDSHAKE_REQUIRED', `密文解密失败（${err?.message || '请重连'}）`);
      emitState();
      return;
    }
    if (!decrypted || typeof decrypted !== 'object') return;
    if (decrypted.type === 'rpc_req') {
      const reqId = String(decrypted.reqId || '');
      Promise.resolve()
        .then(() => handleRpcRequest(deviceId, decrypted))
        .then((data) => {
          sendEncryptedToDevice(deviceId, { type: 'rpc_res', reqId, ok: true, data });
        })
        .catch((err) => {
          sendEncryptedToDevice(deviceId, { type: 'rpc_res', reqId, ok: false, error: err?.message || String(err) });
        });
    }
  }

  function handleSocketMessage(ws, raw, transport) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.t) {
      case 'host_registered':
        status = 'connected';
        lastError = '';
        reconnectAttempts = 0;
        if (activePairing && Date.now() < activePairing.expiresAt) {
          try {
            ws.send(JSON.stringify({
              t: 'pair_window_open',
              hostId: config.hostId,
              codeHash: e2ee.sha256Hex(activePairing.pairCode),
              ttlMs: Math.max(10_000, activePairing.expiresAt - Date.now()),
            }));
          } catch {}
        }
        emitState();
        return;
      case 'error':
        logger.warn?.('[remote-control] relay error:', msg.code || 'UNKNOWN', msg.message || '');
        if (msg.code === 'HOST_ID_OWNED' || msg.code === 'RELAY_CAPACITY') {
          status = 'error';
          lastError = String(msg.message || msg.code);
          emitState();
        }
        return;
      case 'pair_request':
        handlePairRequest(ws, msg, transport);
        return;
      case 'e2ee_hello':
        handleE2eeHello(ws, msg, transport);
        return;
      case 'e2ee_frame':
        handleEncryptedFrame(ws, msg, transport);
        return;
      case 'phone_disconnected': {
        const dId = String(msg.deviceId || '');
        if (dId && activeSessions.get(dId)?.transport === transport) {
          activeSessions.delete(dId);
          updateKeepAwake();
          emitState();
        }
        return;
      }
      default:
        return;
    }
  }

  function disconnectRelay() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    if (relayWs) {
      const old = relayWs;
      relayWs = null;
      try { old.removeAllListeners(); old.terminate(); } catch {}
    }
    for (const [deviceId, conn] of activeSessions.entries()) {
      if (conn.transport === 'relay') activeSessions.delete(deviceId);
    }
  }

  function scheduleReconnect() {
    if (disposed || !config.enabled || !config.relayUrl) return;
    if (reconnectTimer) return;
    const delayMs = Math.min(30000, 1500 * Math.pow(1.7, Math.min(reconnectAttempts, 7)));
    reconnectAttempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectRelay();
    }, delayMs);
    reconnectTimer.unref?.();
  }

  function connectRelay() {
    disconnectRelay();
    if (disposed || !config.enabled) {
      status = 'disabled';
      emitState();
      return;
    }
    if (!config.relayUrl) {
      status = config.lanEnabled ? 'connected' : 'idle';
      lastError = config.lanEnabled ? '' : '请先填写你的 Linux 服务器地址与密钥';
      emitState();
      return;
    }

    let wsUrl;
    try {
      wsUrl = relayHttpToWs(config.relayUrl, config.relayToken);
    } catch (err) {
      status = 'error';
      lastError = err.message;
      emitState();
      return;
    }

    status = 'connecting';
    lastError = '';
    emitState();

    const ws = new WebSocket(wsUrl, { handshakeTimeout: 10000 });
    relayWs = ws;

    ws.on('open', () => {
      if (relayWs !== ws) return;
      const ownerHash = e2ee.computeHostOwnerHash(
        e2ee.fromBase64Url(config.hostSecret),
        config.hostId,
        e2ee.fromBase64Url(config.hostPub)
      );
      ws.send(JSON.stringify({
        t: 'host_register',
        hostId: config.hostId,
        hostName: config.hostName,
        hostPub: config.hostPub,
        ownerHash,
        platform: process.platform,
      }));
      pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify({ t: 'ping' })); } catch {}
        }
      }, 25000);
      pingTimer.unref?.();
    });

    ws.on('message', (data) => {
      if (relayWs !== ws) return;
      handleSocketMessage(ws, data, 'relay');
    });

    ws.on('error', (err) => {
      if (relayWs !== ws) return;
      status = 'error';
      lastError = err?.message?.includes('401') ? '中继密钥不正确（401）' : `中继连接失败：${err?.message || '网络异常'}`;
      emitState();
    });

    ws.on('close', (code) => {
      if (relayWs !== ws) return;
      disconnectRelay();
      if (config.enabled) {
        if (code !== 4003 || status !== 'error') {
          status = 'connecting';
        }
        emitState();
        scheduleReconnect();
      }
    });
  }

  function stopLanServer() {
    if (lanWss) {
      try {
        for (const client of lanWss.clients) client.terminate();
        lanWss.close();
      } catch {}
      lanWss = null;
    }
    if (lanServer) {
      try { lanServer.close(); } catch {}
      lanServer = null;
    }
    for (const [deviceId, conn] of activeSessions.entries()) {
      if (conn.transport === 'lan') activeSessions.delete(deviceId);
    }
  }

  function startLanServer() {
    stopLanServer();
    if (disposed || !config.enabled || !config.lanEnabled) return;
    const MIME = { '.html': 'text/html; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };
    lanServer = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, mode: 'lan', hostId: config.hostId }));
        return;
      }
      const clean = urlPath === '/' ? '/index.html' : urlPath;
      const rootDir = path.resolve(mobileStaticDir);
      const target = path.resolve(rootDir, '.' + clean);
      if (target !== rootDir && !target.startsWith(rootDir + path.sep)) {
        res.writeHead(403); res.end('Forbidden'); return;
      }
      fs.readFile(target, (err, buf) => {
        if (err) { res.writeHead(404); res.end('Not Found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream' });
        res.end(buf);
      });
    });
    lanWss = new WebSocket.Server({ server: lanServer, path: '/ws', maxPayload: 12 * 1024 * 1024 });
    lanWss.on('connection', (ws) => {
      ws.on('message', (raw) => handleSocketMessage(ws, raw, 'lan'));
      ws.on('close', () => {
        for (const [dId, conn] of activeSessions.entries()) {
          if (conn.ws === ws) activeSessions.delete(dId);
        }
        updateKeepAwake();
        emitState();
      });
    });
    lanServer.on('error', (err) => {
      logger.warn?.('[remote-control] LAN server error:', err?.message || err);
    });
    lanServer.listen(config.lanPort, '0.0.0.0');
  }

  function hookSessionManagerEvents() {
    const sm = getSessionManager();
    if (!sm || sm === hookedSessionManager || typeof sm.on !== 'function') return;
    hookedSessionManager = sm;

    sm.on('conversation-message', (sessionId, message) => {
      if (!config.enabled || !activeSessions.size) return;
      const normalized = normalizeMessageForMobile(message);
      if (!normalized) return;
      pushEvent({ type: 'session_message', sessionId: String(sessionId || ''), message: normalized });
    });

    sm.on('status-change', (sessionId, nextStatus) => {
      const sid = String(sessionId || '');
      const st = String(nextStatus || '');
      const prev = lastStatusBySession.get(sid);
      lastStatusBySession.set(sid, st);
      updateKeepAwake();
      if (!config.enabled) return;
      const session = listSessionsNormalized().find((s) => s.id === sid);
      pushEvent({ type: 'session_status', sessionId: sid, status: st, name: session?.name || sid });

      if (prev && RUNNING_STATUSES.has(prev) && (st === 'waiting_input' || st === 'completed' || st === 'done')) {
        pushEvent({
          type: 'task_alert',
          level: 'done',
          sessionId: sid,
          sessionName: session?.name || sid,
          title: '任务已完成',
          body: `${session?.name || '会话'} 已完成当前轮次`,
        });
      } else if (st === 'error' || st === 'failed') {
        pushEvent({
          type: 'task_alert',
          level: 'error',
          sessionId: sid,
          sessionName: session?.name || sid,
          title: '任务执行异常',
          body: `${session?.name || '会话'} 执行出错，请查看详情`,
        });
      }
    });

    sm.on('tool-status', (sessionId, info) => {
      if (!config.enabled || !activeSessions.size) return;
      pushEvent({
        type: 'tool_status',
        sessionId: String(sessionId || ''),
        toolName: String(info?.toolName || ''),
        status: String(info?.status || ''),
        label: summarizeToolCompact(info?.toolName, info?.detail),
      });
    });
  }

  function cancelPairing() {
    const hadActive = Boolean(activePairing);
    if (activePairing?.timer) clearTimeout(activePairing.timer);
    activePairing = null;
    if (hadActive && relayWs && relayWs.readyState === WebSocket.OPEN) {
      try { relayWs.send(JSON.stringify({ t: 'pair_window_close', hostId: config.hostId })); } catch {}
    }
  }

  async function startPairing() {
    if (!config.enabled) throw new Error('请先开启「手机远程控制」开关');
    if (!config.relayUrl && !config.lanEnabled) throw new Error('请先配置 Linux 中继地址，或开启局域网直连');
    cancelPairing();

    const pairCode = String(crypto.randomInt(100000, 1000000));
    const pairSecret = e2ee.randomBytes(32);
    const expiresAt = Date.now() + PAIRING_TTL_MS;
    const lanAddrs = config.lanEnabled ? listLanIpv4().map((ip) => `http://${ip}:${config.lanPort}`) : [];
    const baseEntry = config.relayUrl || lanAddrs[0];

    const pairPayload = {
      v: 1,
      r: config.relayUrl || '',
      t: config.relayToken || '',
      l: lanAddrs[0] || '',
      h: config.hostId,
      k: config.hostPub,
      c: pairCode,
      s: e2ee.toBase64Url(pairSecret),
      n: config.hostName,
    };
    const encoded = e2ee.toBase64Url(Buffer.from(JSON.stringify(pairPayload), 'utf8'));
    const pairUrl = `${baseEntry}/#pair=${encoded}`;
    const qrDataUrl = await QRCode.toDataURL(pairUrl, { errorCorrectionLevel: 'M', margin: 2, width: 224 });

    const timer = setTimeout(() => {
      activePairing = null;
      emitState();
    }, PAIRING_TTL_MS);
    timer.unref?.();

    activePairing = { pairCode, pairSecret, expiresAt, pairUrl, qrDataUrl, timer, failedAttempts: 0 };
    if (relayWs && relayWs.readyState === WebSocket.OPEN) {
      try {
        relayWs.send(JSON.stringify({
          t: 'pair_window_open',
          hostId: config.hostId,
          codeHash: e2ee.sha256Hex(pairCode),
          ttlMs: PAIRING_TTL_MS,
        }));
      } catch {}
    }
    emitState();
    return getPublicState();
  }

  function saveConfig(patch = {}) {
    const next = { ...config };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (patch.relayPreset === 'community' || patch.relayPreset === 'custom') {
      next.relayPreset = patch.relayPreset;
      if (patch.relayPreset === 'community') {
        next.relayUrl = DEFAULT_COMMUNITY_RELAY_URL;
        if (typeof patch.relayToken !== 'string') next.relayToken = DEFAULT_COMMUNITY_RELAY_TOKEN;
      }
    }
    if (typeof patch.relayUrl === 'string') {
      next.relayUrl = patch.relayUrl.trim() ? normalizeRelayUrl(patch.relayUrl) : '';
      if (patch.relayPreset === undefined && next.relayUrl && next.relayUrl !== DEFAULT_COMMUNITY_RELAY_URL) {
        next.relayPreset = 'custom';
      }
    }
    if (typeof patch.relayToken === 'string') next.relayToken = patch.relayToken.trim().slice(0, 256);
    if (typeof patch.hostName === 'string' && patch.hostName.trim()) next.hostName = patch.hostName.trim().slice(0, 64);
    if (typeof patch.keepAwake === 'boolean') next.keepAwake = patch.keepAwake;
    if (typeof patch.lanEnabled === 'boolean') next.lanEnabled = patch.lanEnabled;
    if (patch.lanPort !== undefined) {
      const p = Number(patch.lanPort);
      if (Number.isInteger(p) && p >= 1024 && p <= 65535) next.lanPort = p;
    }
    if (next.relayPreset === 'community' && !next.relayUrl) {
      next.relayUrl = DEFAULT_COMMUNITY_RELAY_URL;
    }
    config = next;
    writePersistedConfig(configPath, config);
    if (!config.enabled) {
      cancelPairing();
      disconnectRelay();
      stopLanServer();
      status = 'disabled';
      lastError = '';
      updateKeepAwake();
    } else {
      hookSessionManagerEvents();
      startLanServer();
      connectRelay();
      updateKeepAwake();
    }
    emitState();
    return getPublicState();
  }

  async function testRelay(overrideUrl) {
    const targetUrl = normalizeRelayUrl(overrideUrl !== undefined ? overrideUrl : config.relayUrl);
    if (!targetUrl) return { ok: false, error: '请先填写 Linux 中继地址（如 http://192.144.191.108:8765）' };
    const start = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${targetUrl}/health`, { signal: controller.signal });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        return { ok: false, error: `中继健康检查异常（HTTP ${res.status}）` };
      }
      return {
        ok: true,
        latencyMs: Date.now() - start,
        authMode: data.authMode || 'token',
        multiUser: Boolean(data.multiUser),
        hostsOnline: data.hostsOnline ?? 0,
        phonesOnline: data.phonesOnline ?? 0,
      };
    } catch (err) {
      return { ok: false, error: `无法连接到中继：${err?.name === 'AbortError' ? '连接超时（请检查服务器防火墙是否放行端口）' : (err?.message || '网络错误')}` };
    } finally {
      clearTimeout(timeout);
    }
  }

  function revokeDevice(deviceId) {
    const id = String(deviceId || '').trim();
    config.devices = config.devices.filter((d) => d.deviceId !== id);
    writePersistedConfig(configPath, config);
    const conn = activeSessions.get(id);
    if (conn) {
      activeSessions.delete(id);
      if (conn.transport === 'lan') {
        try { conn.ws.close(4003, 'Device revoked'); } catch {}
      }
    }
    if (relayWs && relayWs.readyState === WebSocket.OPEN) {
      try { relayWs.send(JSON.stringify({ t: 'device_revoked', hostId: config.hostId, deviceId: id })); } catch {}
    }
    updateKeepAwake();
    emitState();
    return getPublicState();
  }

  function revokeAllDevices() {
    const ids = config.devices.map((d) => d.deviceId);
    for (const id of ids) revokeDevice(id);
    return getPublicState();
  }

  // Dual-side racing approval bridge: wraps an optional desktop consumer (dialog) so
  // both desktop and online phones see the approval request; whichever answers first wins!
  function createCompositeApprovalConsumer(desktopConsumer) {
    return (payload) => {
      const enriched = {
        ...payload,
        summary: summarizeToolCompact(payload.toolName, payload.toolInput),
      };
      if (config.enabled) {
        pendingApprovals.set(payload.id, enriched);
        pushEvent({ type: 'approval_request', approval: enriched });
        pushEvent({
          type: 'task_alert',
          level: 'approval',
          sessionId: payload.sessionKey || '',
          title: '需要你的审批确认',
          body: `${enriched.summary}（点击立即处理）`,
        });
        emitState();
      }
      if (typeof desktopConsumer !== 'function') {
        // Leave pending for mobile phone (via approvalChannel.respond) or timeout -> deny
        return undefined;
      }
      return Promise.resolve()
        .then(() => desktopConsumer(payload))
        .then((res) => {
          if (pendingApprovals.has(payload.id)) {
            pendingApprovals.delete(payload.id);
            const decision = typeof res === 'string' ? res : res?.decision;
            if (decision) {
              pushEvent({ type: 'approval_resolved', id: payload.id, decision, by: 'desktop' });
            }
            emitState();
          }
          return res;
        });
    };
  }

  function getPublicState() {
    const lanAddrs = config.lanEnabled ? listLanIpv4().map((ip) => `http://${ip}:${config.lanPort}`) : [];
    return {
      enabled: config.enabled,
      status,
      lastError,
      relayPreset: config.relayPreset || 'community',
      defaultCommunityRelayUrl: DEFAULT_COMMUNITY_RELAY_URL,
      relayUrl: config.relayUrl,
      relayToken: config.relayToken,
      hostId: config.hostId,
      hostName: config.hostName,
      keepAwake: config.keepAwake,
      keepAwakeActive: keepAwakeBlockerId !== null,
      lanEnabled: config.lanEnabled,
      lanPort: config.lanPort,
      lanUrls: lanAddrs,
      devices: config.devices.map((d) => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        pairedAt: d.pairedAt,
        lastSeenAt: d.lastSeenAt,
        online: activeSessions.has(d.deviceId),
        transport: activeSessions.get(d.deviceId)?.transport || null,
      })),
      pairing: activePairing ? {
        active: true,
        pairCode: activePairing.pairCode,
        expiresAt: activePairing.expiresAt,
        pairUrl: activePairing.pairUrl,
        qrDataUrl: activePairing.qrDataUrl,
      } : null,
      pendingApprovalsCount: pendingApprovals.size,
    };
  }

  function start() {
    hookSessionManagerEvents();
    hookCheckTimer = setInterval(() => hookSessionManagerEvents(), 2000);
    hookCheckTimer.unref?.();
    if (config.enabled) {
      startLanServer();
      connectRelay();
      updateKeepAwake();
    }
  }

  function dispose() {
    disposed = true;
    if (hookCheckTimer) { clearInterval(hookCheckTimer); hookCheckTimer = null; }
    cancelPairing();
    disconnectRelay();
    stopLanServer();
    if (keepAwakeBlockerId !== null && powerSaveBlocker) {
      try { powerSaveBlocker.stop(keepAwakeBlockerId); } catch {}
      keepAwakeBlockerId = null;
    }
  }

  return {
    start,
    dispose,
    getPublicState,
    saveConfig,
    testRelay,
    startPairing,
    cancelPairing,
    revokeDevice,
    revokeAllDevices,
    createCompositeApprovalConsumer,
    handleRpcRequest,
    _internal: {
      getConfig: () => config,
      getActiveSessions: () => activeSessions,
      getPendingApprovals: () => pendingApprovals,
      pushEvent,
    },
  };
}

function registerMobileRemote({ ipcMain, BrowserWindow, powerSaveBlocker, config, approvalChannel, invokeSessionHandler }) {
  const broadcast = (state) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      try { win.webContents.send(`${IPC_PREFIX}changed`, state); } catch {}
    }
  };

  const service = createRemoteControlService({
    userDataDir: config.userData,
    powerSaveBlocker,
    approvalChannel,
    invokeSessionHandler,
    onStateChange: broadcast,
  });

  ipcMain.handle(`${IPC_PREFIX}state`, () => service.getPublicState());
  ipcMain.handle(`${IPC_PREFIX}save-config`, (_e, patch) => {
    try {
      return { success: true, state: service.saveConfig(patch || {}) };
    } catch (err) {
      return { success: false, error: err?.message || String(err), state: service.getPublicState() };
    }
  });
  ipcMain.handle(`${IPC_PREFIX}test-relay`, (_e, payload) => service.testRelay(payload?.relayUrl));
  ipcMain.handle(`${IPC_PREFIX}start-pairing`, async () => {
    try {
      return { success: true, state: await service.startPairing() };
    } catch (err) {
      return { success: false, error: err?.message || String(err), state: service.getPublicState() };
    }
  });
  ipcMain.handle(`${IPC_PREFIX}cancel-pairing`, () => {
    service.cancelPairing();
    return { success: true, state: service.getPublicState() };
  });
  ipcMain.handle(`${IPC_PREFIX}revoke-device`, (_e, payload) => {
    return { success: true, state: service.revokeDevice(payload?.deviceId) };
  });
  ipcMain.handle(`${IPC_PREFIX}revoke-all`, () => {
    return { success: true, state: service.revokeAllDevices() };
  });

  service.start();
  return service;
}

module.exports = {
  IPC_PREFIX,
  DEFAULT_COMMUNITY_RELAY_URL,
  normalizeRelayUrl,
  relayHttpToWs,
  summarizeToolCompact,
  createRemoteControlService,
  registerMobileRemote,
};
