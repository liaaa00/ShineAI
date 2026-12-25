// ShineAI Minimalist Android/Mobile Remote Client
// Runs over bare http://<public-ip>:<port> OR Capacitor https://localhost.
// End-to-end encrypted with X25519 + ChaCha20-Poly1305 (remote-e2ee.mjs).

import {
  generateX25519KeyPair,
  x25519SharedSecret,
  computePairProof,
  computeHelloAuth,
  deriveSessionKeys,
  createEncryptedChannel,
  ctEqual,
  randomBytes,
  toBase64Url,
  fromBase64Url,
  utf8ToBytes,
  bytesToUtf8,
} from './remote-e2ee.mjs';

const STORAGE_DEVICE = 'shineai_mobile_device_v1';
const STORAGE_HOSTS = 'shineai_mobile_hosts_v1';
const RUNNING_STATUSES = new Set(['running', 'starting', 'busy', 'waiting_approval', 'waiting_confirmation']);

const $ = (id) => document.getElementById(id);

function sanitizeDeviceModel(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'Android 手机';
  const cleaned = s.replace(/\s+Build\/.*$/i, '').replace(/;\s*wv$/i, '').trim();
  return (cleaned || s).slice(0, 32);
}

function loadDeviceIdentity() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_DEVICE) || 'null');
    if (saved && saved.deviceId && saved.priv && saved.pub) {
      const cleaned = sanitizeDeviceModel(saved.deviceName);
      if (cleaned !== saved.deviceName) {
        saved.deviceName = cleaned;
        localStorage.setItem(STORAGE_DEVICE, JSON.stringify(saved));
      }
      return saved;
    }
  } catch {}
  const kp = generateX25519KeyPair();
  const ua = navigator.userAgent || '';
  const modelMatch = ua.match(/Android [^;]+;\s*([^)]+)\)/i);
  const identity = {
    deviceId: `phone-${toBase64Url(randomBytes(12))}`,
    deviceName: modelMatch ? sanitizeDeviceModel(modelMatch[1]) : 'Android 手机',
    priv: toBase64Url(kp.privateKey),
    pub: toBase64Url(kp.publicKey),
  };
  localStorage.setItem(STORAGE_DEVICE, JSON.stringify(identity));
  return identity;
}

function loadPairedHosts() {
  try {
    const list = JSON.parse(localStorage.getItem(STORAGE_HOSTS) || '[]');
    return Array.isArray(list) ? list.filter((h) => h && h.hostId && h.hostPub) : [];
  } catch {
    return [];
  }
}

function savePairedHosts(list) {
  localStorage.setItem(STORAGE_HOSTS, JSON.stringify(list));
}

function normalizeHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const full = /^[a-z]+:\/\//i.test(s) ? s : `http://${s}`;
  const u = new URL(full);
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

function httpToWsUrl(httpUrl, token) {
  const u = new URL(httpUrl);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = u.pathname.replace(/\/+$/, '') + '/ws';
  if (token) u.searchParams.set('token', token);
  return u.href;
}

function formatRelTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  const days = Math.floor(diffSec / 86400);
  return days === 1 ? '昨天' : `${days}d`;
}

function showToast(msg, duration = 2400) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), duration);
}

function notifyMobileAlert(title, body) {
  try { navigator.vibrate?.([120, 60, 120]); } catch {}
  if (window.__shineMobileNativeBridge?.notify) {
    try { window.__shineMobileNativeBridge.notify({ title, body }); return; } catch {}
  }
  if (typeof Notification === 'function' && Notification.permission === 'granted') {
    try { new Notification(title, { body }); } catch {}
  }
}

async function copyText(text, label = '内容') {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(`已复制${label}`);
  } catch {
    showToast('复制失败');
  }
}

// ==================== Safe Lightweight Markdown & File-Link Renderer ====================
// Uses DOM nodes only (zero untrusted innerHTML) to prevent XSS.
// Turns previewable file links, inline filenames and path blocks into one-tap file preview triggers.

const PREVIEWABLE_FILE_RE = /\.(html?|svg|png|jpe?g|webp|gif|md|markdown|txt|json|m?cjs|js|tsx?|jsx|css|scss|py|sh|ps1|ya?ml|xml|csv|sql|log)$/i;

function isPreviewableFileRef(raw) {
  const s = String(raw || '').trim().replace(/^['"`]+|['"`]+$/g, '');
  if (!s || s.length > 280 || /\r|\n/.test(s)) return false;
  if (/^https?:\/\//i.test(s)) return false;
  if (/^file:\/\//i.test(s)) return PREVIEWABLE_FILE_RE.test(s.split(/[?#]/)[0]);
  if (!PREVIEWABLE_FILE_RE.test(s)) return false;
  // Avoid matching plain prose sentences that merely end with a filename
  if (/[，。！？；：]/.test(s) && !/^[A-Za-z]:\\/.test(s)) return false;
  return true;
}

function fileBasename(p) {
  const clean = String(p || '').replace(/^file:\/\/\/?/i, '').split(/[?#]/)[0];
  const parts = clean.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] || clean;
}

function fileKindLabel(p) {
  const ext = (fileBasename(p).match(/\.([A-Za-z0-9]+)$/)?.[1] || '').toLowerCase();
  if (ext === 'html' || ext === 'htm') return 'HTML';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext)) return '图片';
  if (ext === 'md' || ext === 'markdown') return 'MD';
  return ext ? ext.toUpperCase().slice(0, 5) : '文件';
}

function extractMessageFileRefs(markdown) {
  const refs = [];
  const seen = new Set();
  const add = (candidate) => {
    const clean = String(candidate || '').trim().replace(/^['"`]+|['"`]+$/g, '');
    if (!isPreviewableFileRef(clean)) return;
    const key = fileBasename(clean).toLowerCase();
    // Prefer full absolute path over bare filename for the same basename
    const existingIdx = refs.findIndex((r) => fileBasename(r).toLowerCase() === key);
    if (existingIdx >= 0) {
      if ((/^[A-Za-z]:\\|^\//.test(clean) || clean.includes('/') || clean.includes('\\')) && !refs[existingIdx].includes('\\') && !refs[existingIdx].includes('/')) {
        refs[existingIdx] = clean;
      }
      return;
    }
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(clean);
  };
  const src = String(markdown || '');
  for (const m of src.matchAll(/[A-Za-z]:\\[^\r\n"'`<>|*?\]]+\.[A-Za-z0-9]{1,8}/g)) add(m[0]);
  for (const m of src.matchAll(/\]\(([^)\r\n]+)\)/g)) add(m[1]);
  for (const m of src.matchAll(/`([^`\r\n]{2,260})`/g)) add(m[1]);
  return refs;
}

function createInlineFileButton(label, fileRef) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'file-inline-pill';
  btn.textContent = `📄 ${label}`;
  btn.onclick = (e) => {
    e.stopPropagation();
    void openFilePreview(fileRef);
  };
  return btn;
}

function appendInlineMarkdown(parent, text) {
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+))/g;
  let last = 0;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) {
      parent.appendChild(document.createTextNode(text.slice(last, match.index)));
    }
    const raw = match[0];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      const inner = raw.slice(1, -1);
      if (isPreviewableFileRef(inner)) {
        parent.appendChild(createInlineFileButton(fileBasename(inner), inner));
      } else {
        const code = document.createElement('code');
        code.className = 'inline-code';
        code.textContent = inner;
        parent.appendChild(code);
      }
    } else if (raw.startsWith('**') && raw.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = raw.slice(2, -2);
      parent.appendChild(strong);
    } else if (match[2] && match[3]) {
      const href = match[3];
      if (/^https?:\/\//i.test(href)) {
        const a = document.createElement('a');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = match[2];
        parent.appendChild(a);
      } else if (isPreviewableFileRef(href)) {
        parent.appendChild(createInlineFileButton(match[2], href));
      } else {
        parent.appendChild(document.createTextNode(match[2]));
      }
    } else if (match[4]) {
      const a = document.createElement('a');
      a.href = match[4];
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = match[4];
      parent.appendChild(a);
    }
    last = match.index + raw.length;
  }
  if (last < text.length) {
    parent.appendChild(document.createTextNode(text.slice(last)));
  }
}

function renderMarkdownInto(container, markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let paraLines = [];

  const flushParagraph = () => {
    if (!paraLines.length) return;
    const p = document.createElement('p');
    appendInlineMarkdown(p, paraLines.join('\n'));
    container.appendChild(p);
    paraLines = [];
  };

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fenceMatch = line.match(/^```([a-zA-Z0-9._+-]*)\s*$/);
    if (fenceMatch) {
      flushParagraph();
      const lang = fenceMatch[1] || 'code';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeText = codeLines.join('\n');
      const trimmedSingle = codeText.trim();
      const isSingleFilePath = !trimmedSingle.includes('\n') && isPreviewableFileRef(trimmedSingle);

      const card = document.createElement('div');
      card.className = 'code-card';
      const head = document.createElement('div');
      head.className = 'code-card-head';
      const langEl = document.createElement('span');
      langEl.textContent = isSingleFilePath ? `${fileKindLabel(trimmedSingle)} 文件路径` : lang;
      const actions = document.createElement('div');
      actions.className = 'code-card-actions';
      if (isSingleFilePath) {
        const prevBtn = document.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'code-preview-btn';
        prevBtn.textContent = '查看文件';
        prevBtn.onclick = () => void openFilePreview(trimmedSingle);
        actions.appendChild(prevBtn);
      }
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'code-copy-btn';
      copyBtn.textContent = '复制';
      copyBtn.onclick = () => void copyText(codeText, isSingleFilePath ? '路径' : '代码');
      actions.appendChild(copyBtn);
      head.append(langEl, actions);
      const pre = document.createElement('pre');
      pre.textContent = codeText;
      if (isSingleFilePath) {
        pre.style.cursor = 'pointer';
        pre.onclick = () => void openFilePreview(trimmedSingle);
      }
      card.append(head, pre);
      container.appendChild(card);
      continue;
    }

    // Blank line
    if (!line.trim()) {
      flushParagraph();
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      const tag = headingMatch[1].length === 1 ? 'h1' : headingMatch[1].length === 2 ? 'h2' : 'h3';
      const h = document.createElement(tag);
      appendInlineMarkdown(h, headingMatch[2]);
      container.appendChild(h);
      i += 1;
      continue;
    }

    // Blockquote
    if (line.startsWith('> ')) {
      flushParagraph();
      const quoteLines = [];
      while (i < lines.length && lines[i].startsWith('> ')) {
        quoteLines.push(lines[i].slice(2));
        i += 1;
      }
      const bq = document.createElement('blockquote');
      appendInlineMarkdown(bq, quoteLines.join('\n'));
      container.appendChild(bq);
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      flushParagraph();
      const ul = document.createElement('ul');
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInlineMarkdown(li, lines[i].replace(/^\s*[-*•]\s+/, ''));
        ul.appendChild(li);
        i += 1;
      }
      container.appendChild(ul);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      flushParagraph();
      const ol = document.createElement('ol');
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const li = document.createElement('li');
        appendInlineMarkdown(li, lines[i].replace(/^\s*\d+\.\s+/, ''));
        ol.appendChild(li);
        i += 1;
      }
      container.appendChild(ol);
      continue;
    }

    paraLines.push(line);
    i += 1;
  }

  flushParagraph();
}

// ==================== Application State ====================

const device = loadDeviceIdentity();
const state = {
  hosts: loadPairedHosts(),
  activeHostId: '',
  view: 'pair', // 'pair' | 'sessions' | 'chat'
  connStatus: 'disconnected', // 'disconnected' | 'connecting' | 'handshaking' | 'connected' | 'offline'
  connLabel: '未连接',
  ws: null,
  channel: null,
  pendingRpcs: new Map(),
  pendingHandshake: null,
  lastSeq: 0,
  sessions: [],
  sessionQuery: '',
  workspaces: [],
  providers: [],
  pendingApprovals: [],
  activeSessionId: '',
  messages: [],
  generatedFiles: [],
  liveToolText: '',
  isSending: false,
  attachments: [],
  reconnectTimer: null,
  pingTimer: null,
  isRecording: false,
  speechRec: null,
  syncState: 'idle', // 'idle' | 'syncing' | 'ready' | 'error'
  syncError: '',
  rehandshakeCount: 0,
};

if (state.hosts.length > 0) {
  state.activeHostId = state.hosts[0].hostId;
}

function activeHost() {
  return state.hosts.find((h) => h.hostId === state.activeHostId) || null;
}

// ==================== Encrypted RPC & Transport ====================

function sendRaw(obj) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
  state.ws.send(JSON.stringify(obj));
  return true;
}

function rpc(action, params = {}, timeoutMs = 20000) {
  const host = activeHost();
  if (!host || !state.channel || state.connStatus !== 'connected') {
    return Promise.reject(new Error('当前未建立加密连接'));
  }
  const reqId = `r-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const frame = state.channel.encrypt({ type: 'rpc_req', reqId, action, params });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pendingRpcs.delete(reqId);
      reject(new Error('请求超时，请检查网络连接'));
    }, timeoutMs);
    state.pendingRpcs.set(reqId, { resolve, reject, timer });
    const ok = sendRaw({
      t: 'e2ee_frame',
      to: 'host',
      hostId: host.hostId,
      deviceId: device.deviceId,
      seq: frame.seq,
      ct: frame.ct,
    });
    if (!ok) {
      clearTimeout(timer);
      state.pendingRpcs.delete(reqId);
      reject(new Error('WebSocket 未连接'));
    }
  });
}

function rejectAllPendingRpcs(reason) {
  for (const [id, entry] of state.pendingRpcs.entries()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
    state.pendingRpcs.delete(id);
  }
}

function setConnStatus(status, label) {
  state.connStatus = status;
  state.connLabel = label;
  const dot = $('conn-dot');
  dot.className = 'dot ' + (
    status === 'connected' ? 'dot-green'
      : status === 'connecting' || status === 'handshaking' ? 'dot-amber'
        : status === 'offline' ? 'dot-red'
          : 'dot-muted'
  );
  $('conn-text').textContent = label;
}

function disconnectSocket() {
  clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  clearInterval(state.pingTimer);
  state.pingTimer = null;
  state.channel = null;
  state.pendingHandshake = null;
  rejectAllPendingRpcs('连接已重置');
  if (state.ws) {
    const old = state.ws;
    state.ws = null;
    try { old.onclose = null; old.onerror = null; old.onmessage = null; old.close(); } catch {}
  }
}

function scheduleReconnect() {
  if (!activeHost() || state.view === 'pair') return;
  if (state.reconnectTimer) return;
  const delay = document.hidden ? 8000 : 2500;
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connectToActiveHost();
  }, delay);
}

function startE2eeHandshake(host) {
  setConnStatus('handshaking', '加密握手中…');
  const ephPhone = generateX25519KeyPair();
  const nonceP = randomBytes(16);
  const phonePriv = fromBase64Url(device.priv);
  const hostPub = fromBase64Url(host.hostPub);
  const staticShared = x25519SharedSecret(phonePriv, hostPub);
  const auth = computeHelloAuth(staticShared, host.hostId, device.deviceId, ephPhone.publicKey, nonceP);
  state.pendingHandshake = { host, ephPhone, nonceP, staticShared };
  sendRaw({
    t: 'e2ee_hello',
    hostId: host.hostId,
    deviceId: device.deviceId,
    ephPub: toBase64Url(ephPhone.publicKey),
    nonce: toBase64Url(nonceP),
    auth: toBase64Url(auth),
  });
}

function connectToActiveHost() {
  disconnectSocket();
  const host = activeHost();
  if (!host) {
    switchView('pair');
    return;
  }
  const baseUrl = host.relayUrl || host.lanUrl;
  if (!baseUrl) {
    setConnStatus('offline', '缺少服务器地址');
    return;
  }

  setConnStatus('connecting', '连接中…');
  const wsUrl = httpToWsUrl(baseUrl, host.relayToken);
  const ws = new WebSocket(wsUrl);
  state.ws = ws;

  ws.onopen = () => {
    if (state.ws !== ws) return;
    sendRaw({
      t: 'phone_register',
      deviceId: device.deviceId,
      devicePub: device.pub,
      hostIds: state.hosts.map((h) => h.hostId),
    });
    state.pingTimer = setInterval(() => {
      if (!document.hidden && state.ws?.readyState === WebSocket.OPEN) {
        sendRaw({ t: 'ping' });
      }
    }, 25000);
  };

  ws.onmessage = (evt) => {
    if (state.ws !== ws) return;
    let msg;
    try { msg = JSON.parse(evt.data); } catch { return; }
    handleRelayMessage(msg);
  };

  ws.onerror = () => {
    if (state.ws !== ws) return;
    setConnStatus('offline', '连接失败');
  };

  ws.onclose = () => {
    if (state.ws !== ws) return;
    state.channel = null;
    rejectAllPendingRpcs('连接已断开');
    setConnStatus('offline', '连接断开，重连中…');
    scheduleReconnect();
  };
}

function handleRelayMessage(msg) {
  const host = activeHost();
  switch (msg.t) {
    case 'phone_registered': {
      if (!host) return;
      const info = Array.isArray(msg.hosts) ? msg.hosts.find((h) => h.hostId === host.hostId) : null;
      if (info && !info.online) {
        setConnStatus('offline', '电脑当前离线');
        if (state.view === 'sessions') renderSessions();
        return;
      }
      startE2eeHandshake(host);
      return;
    }

    case 'host_status': {
      if (host && msg.hostId === host.hostId) {
        if (msg.online) {
          if (state.connStatus !== 'connected') startE2eeHandshake(host);
        } else {
          state.channel = null;
          setConnStatus('offline', '电脑已离线');
          if (state.view === 'sessions') renderSessions();
        }
      }
      renderHostSwitcher();
      return;
    }

    case 'device_revoked': {
      if (host && msg.hostId === host.hostId) {
        state.hosts = state.hosts.filter((h) => h.hostId !== host.hostId);
        savePairedHosts(state.hosts);
        state.activeHostId = state.hosts[0]?.hostId || '';
        disconnectSocket();
        showToast('电脑端已解绑此手机，请重新扫码连接', 4000);
        switchView(state.activeHostId ? 'sessions' : 'pair');
      }
      return;
    }

    case 'e2ee_hello_ack': {
      const hs = state.pendingHandshake;
      state.pendingHandshake = null;
      if (!msg.ok || !hs) {
        if (msg.code === 'DEVICE_REVOKED') {
          showToast(msg.error || '授权已失效，请重新扫码连接', 4000);
          setConnStatus('offline', '授权已失效');
        } else if (msg.code === 'HOST_OFFLINE') {
          setConnStatus('offline', '电脑当前离线');
        } else {
          setConnStatus('offline', msg.error || '加密握手失败');
        }
        if (state.view === 'sessions') renderSessions();
        return;
      }
      try {
        const ephHostPub = fromBase64Url(msg.ephPub);
        const nonceH = fromBase64Url(msg.nonce);
        const ackProvided = fromBase64Url(msg.ack);
        const ephemeralShared = x25519SharedSecret(hs.ephPhone.privateKey, ephHostPub);
        const keys = deriveSessionKeys({
          staticShared: hs.staticShared,
          ephemeralShared,
          hostId: hs.host.hostId,
          deviceId: device.deviceId,
          nonceP: hs.nonceP,
          nonceH,
          ephPhonePub: hs.ephPhone.publicKey,
          ephHostPub,
        });
        if (!ctEqual(ackProvided, keys.ack)) {
          setConnStatus('offline', '电脑身份校验失败');
          return;
        }
        state.channel = createEncryptedChannel({
          sendKey: keys.keyPhoneToHost,
          recvKey: keys.keyHostToPhone,
          sendDir: 'p2h',
          recvDir: 'h2p',
          hostId: hs.host.hostId,
          deviceId: device.deviceId,
        });
        state.syncState = 'syncing';
        state.syncError = '';
        state.rehandshakeCount = 0;
        setConnStatus('connected', '已加密连接');
        if (state.view === 'sessions') renderSessions();
        void refreshOverviewAndResume();
      } catch (err) {
        setConnStatus('offline', err?.message || '密钥派生失败');
      }
      return;
    }

    case 'e2ee_error': {
      state.channel = null;
      rejectAllPendingRpcs(msg.error || '加密通道需要重新握手');
      if (host && state.rehandshakeCount < 2) {
        state.rehandshakeCount += 1;
        startE2eeHandshake(host);
      } else {
        state.syncState = 'error';
        state.syncError = msg.error || '加密通道异常，请点击下方按钮重试';
        setConnStatus('offline', '连接异常');
        if (state.view === 'sessions') renderSessions();
      }
      return;
    }

    case 'e2ee_frame': {
      if (!state.channel) return;
      let decrypted;
      try {
        decrypted = state.channel.decrypt(msg);
      } catch (err) {
        console.warn('[mobile] decrypt error:', err);
        setConnStatus('offline', '正在恢复连接…');
        connectToActiveHost();
        return;
      }
      handleDecryptedPayload(decrypted);
      return;
    }

    default:
      return;
  }
}

function handleDecryptedPayload(payload) {
  if (!payload || typeof payload !== 'object') return;
  if (payload.type === 'rpc_res') {
    const entry = state.pendingRpcs.get(payload.reqId);
    if (!entry) return;
    clearTimeout(entry.timer);
    state.pendingRpcs.delete(payload.reqId);
    if (payload.ok) entry.resolve(payload.data);
    else entry.reject(new Error(payload.error || '请求失败'));
    return;
  }
  if (payload.type === 'event' && payload.event) {
    applyHostEvent(payload.event);
  }
}

function applyHostEvent(ev) {
  if (Number(ev.seq) > state.lastSeq) state.lastSeq = Number(ev.seq);

  switch (ev.type) {
    case 'session_status': {
      const target = state.sessions.find((s) => s.id === ev.sessionId);
      if (target) {
        target.status = ev.status;
        if (ev.name) target.name = ev.name;
      } else {
        state.sessions.unshift({ id: ev.sessionId, name: ev.name || ev.sessionId, status: ev.status, updatedAt: new Date().toISOString() });
      }
      if (state.view === 'sessions') renderSessions();
      if (state.view === 'chat' && state.activeSessionId === ev.sessionId) updateChatRunningUI();
      return;
    }

    case 'session_message': {
      if (state.view === 'chat' && state.activeSessionId === ev.sessionId && ev.message) {
        mergeSessionMessage(ev.message);
        renderChatMessages(isChatNearBottom());
      }
      return;
    }

    case 'tool_status': {
      if (state.view === 'chat' && state.activeSessionId === ev.sessionId) {
        state.liveToolText = ev.status === 'completed' ? '' : (ev.label ? `正在${ev.label}` : '正在执行步骤…');
        updateChatRunningUI();
      }
      return;
    }

    case 'approval_request': {
      if (ev.approval && !state.pendingApprovals.some((a) => a.id === ev.approval.id)) {
        state.pendingApprovals.unshift(ev.approval);
        renderApprovalBanner();
        notifyMobileAlert('ShineAI 等待审批', ev.approval.summary || ev.approval.toolName || '高危操作确认');
      }
      return;
    }

    case 'approval_resolved': {
      state.pendingApprovals = state.pendingApprovals.filter((a) => a.id !== ev.id);
      renderApprovalBanner();
      if (ev.by === 'desktop') showToast('该审批已在电脑端处理');
      return;
    }

    case 'task_alert': {
      if (ev.level === 'done' || ev.level === 'error') {
        notifyMobileAlert(ev.title || 'ShineAI 通知', ev.body || '');
        showToast(`${ev.title}：${ev.body || ''}`, 3500);
      }
      return;
    }

    default:
      return;
  }
}

function mergeSessionMessage(incoming) {
  const idx = state.messages.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    state.messages[idx] = incoming;
  } else {
    state.messages.push(incoming);
    if (state.messages.length > 240) state.messages.splice(0, state.messages.length - 240);
  }
}

async function refreshOverviewAndResume() {
  state.syncState = 'syncing';
  state.syncError = '';
  const refreshBtn = $('btn-refresh');
  refreshBtn?.classList.add('spinning');
  if (state.view === 'sessions' && !state.sessions.length) renderSessions();
  try {
    if (state.lastSeq > 0) {
      const synced = await rpc('sync_events', { sinceSeq: state.lastSeq });
      for (const ev of synced.events || []) applyHostEvent(ev);
    }
    const overview = await rpc('get_overview');
    state.sessions = overview.sessions || [];
    state.workspaces = overview.workspaces || [];
    state.providers = overview.providers || [];
    state.pendingApprovals = overview.pendingApprovals || [];
    state.lastSeq = Math.max(state.lastSeq, Number(overview.seq) || 0);
    if (overview.hostName && activeHost()) {
      const cur = activeHost();
      if (cur.hostName !== overview.hostName) {
        cur.hostName = overview.hostName;
        savePairedHosts(state.hosts);
        if (state.view === 'sessions') $('header-title').textContent = cur.hostName;
      }
    }
    state.syncState = 'ready';
    state.syncError = '';
    renderApprovalBanner();
    renderHostSwitcher();
    if (state.view === 'chat' && state.activeSessionId) {
      await openSession(state.activeSessionId);
    } else {
      switchView('sessions');
      renderSessions();
    }
  } catch (err) {
    state.syncState = 'error';
    state.syncError = err?.message || '同步会话失败';
    showToast(state.syncError, 3200);
    if (state.view === 'sessions') renderSessions();
  } finally {
    refreshBtn?.classList.remove('spinning');
  }
}

// ==================== Pairing Flow ====================

async function executePairing({ relayUrl, relayToken, lanUrl = '', hostId, hostPub = '', pairCode, pairSecret = '', deviceName }) {
  const statusBox = $('pair-status-box');
  const setBox = (text, isErr = false) => {
    statusBox.textContent = text;
    statusBox.className = isErr ? 'status-box error' : 'status-box';
    statusBox.classList.remove('hidden');
  };

  if (deviceName) {
    device.deviceName = sanitizeDeviceModel(deviceName);
    localStorage.setItem(STORAGE_DEVICE, JSON.stringify(device));
  }

  const normalizedUrl = normalizeHttpUrl(relayUrl || lanUrl || window.location.origin);
  if (!normalizedUrl) {
    setBox('未获取到服务器地址，请展开下方高级选项填写', true);
    return;
  }
  const cleanCode = String(pairCode || '').replace(/\s+/g, '');
  if (!cleanCode || cleanCode.length < 6) {
    setBox('请输入电脑端显示的 6 位数字配对码', true);
    return;
  }

  setBox('正在校验一次性配对码…');
  disconnectSocket();

  const wsUrl = httpToWsUrl(normalizedUrl, relayToken);
  await new Promise((resolve) => {
    let finished = false;
    const done = (ok, errText) => {
      if (finished) return;
      finished = true;
      if (!ok && errText) setBox(errText, true);
      resolve();
    };
    const ws = new WebSocket(wsUrl);
    const timeout = setTimeout(() => {
      try { ws.close(); } catch {}
      done(false, '连接超时，请确认电脑端已开启远程控制');
    }, 12000);

    ws.onopen = () => {
      ws.send(JSON.stringify({
        t: 'phone_register',
        deviceId: device.deviceId,
        devicePub: device.pub,
        hostIds: hostId ? [hostId] : [],
      }));
      const hostPubBytes = hostPub ? fromBase64Url(hostPub) : new Uint8Array(0);
      const devicePubBytes = fromBase64Url(device.pub);
      const secretBytes = pairSecret
        ? fromBase64Url(pairSecret)
        : utf8ToBytes(`code:${cleanCode}:${relayToken || 'lan'}`);
      const proof = computePairProof(secretBytes, hostPubBytes, devicePubBytes, cleanCode);
      ws.send(JSON.stringify({
        t: 'pair_request',
        hostId: hostId || '',
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        devicePub: device.pub,
        pairCode: cleanCode,
        proof: toBase64Url(proof),
      }));
    };

    ws.onmessage = (evt) => {
      let msg;
      try { msg = JSON.parse(evt.data); } catch { return; }
      if (msg.t === 'pair_response') {
        clearTimeout(timeout);
        try { ws.close(); } catch {}
        if (!msg.ok) {
          done(false, msg.error || '配对被拒绝');
          return;
        }
        const entry = {
          hostId: msg.hostId || hostId,
          hostName: msg.hostName || 'ShineAI PC',
          hostPub: msg.hostPub || hostPub,
          platform: msg.platform || '',
          relayUrl: normalizedUrl,
          relayToken: relayToken || '',
          lanUrl: lanUrl ? normalizeHttpUrl(lanUrl) : '',
          pairedAt: new Date().toISOString(),
        };
        state.hosts = state.hosts.filter((h) => h.hostId !== entry.hostId);
        state.hosts.unshift(entry);
        savePairedHosts(state.hosts);
        state.activeHostId = entry.hostId;
        state.lastSeq = 0;
        statusBox.classList.add('hidden');
        showToast(`已连接 · ${entry.hostName}`);
        done(true);
        switchView('sessions');
        connectToActiveHost();
      }
    };

    ws.onerror = () => {
      clearTimeout(timeout);
      done(false, '无法连接到服务器，请检查网络状态');
    };
  });
}

function tryHandleQrHashPairing() {
  const hash = window.location.hash || '';
  if (!hash.startsWith('#pair=')) return false;
  const encoded = hash.slice(6).trim();
  try { history.replaceState(null, '', window.location.pathname); } catch {}
  try {
    const parsed = JSON.parse(bytesToUtf8(fromBase64Url(encoded)));
    if (!parsed || !parsed.h || !parsed.k || !parsed.c) return false;
    switchView('pair');
    $('input-relay-url').value = parsed.r || window.location.origin;
    $('input-relay-token').value = parsed.t || '';
    $('input-host-id').value = parsed.h || '';
    $('input-pair-code').value = parsed.c || '';
    $('input-device-name').value = device.deviceName;
    void executePairing({
      relayUrl: parsed.r || window.location.origin,
      relayToken: parsed.t || '',
      lanUrl: parsed.l || '',
      hostId: parsed.h,
      hostPub: parsed.k,
      pairCode: parsed.c,
      pairSecret: parsed.s || '',
      deviceName: device.deviceName,
    });
    return true;
  } catch {
    return false;
  }
}

// ==================== UI Rendering ====================

function switchView(view) {
  state.view = view;
  $('view-pair').classList.toggle('hidden', view !== 'pair');
  $('view-sessions').classList.toggle('hidden', view !== 'sessions');
  $('view-chat').classList.toggle('hidden', view !== 'chat');
  $('btn-back').classList.toggle('hidden', view !== 'chat');
  $('btn-diff').classList.toggle('hidden', view !== 'chat');
  $('btn-new-session').classList.toggle('hidden', view !== 'sessions');
  $('btn-refresh').classList.toggle('hidden', view !== 'sessions');

  if (view === 'pair') {
    $('header-title').textContent = 'ShineAI';
    setConnStatus('disconnected', '扫码或输入配对码连接');
    $('input-relay-url').value = $('input-relay-url').value || window.location.origin;
    $('input-device-name').value = device.deviceName;
  } else if (view === 'sessions') {
    $('header-title').textContent = activeHost()?.hostName || 'ShineAI';
    renderHostSwitcher();
    renderSessions();
  } else if (view === 'chat') {
    const s = state.sessions.find((x) => x.id === state.activeSessionId);
    $('header-title').textContent = s?.name || '会话详情';
    updateChatRunningUI();
  }
}

function renderHostSwitcher() {
  const el = $('host-switcher');
  if (state.hosts.length <= 1) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  el.innerHTML = '';
  for (const h of state.hosts) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `host-chip${h.hostId === state.activeHostId ? ' active' : ''}`;
    btn.textContent = h.hostName || '我的电脑';
    btn.onclick = () => {
      if (state.activeHostId === h.hostId) return;
      state.activeHostId = h.hostId;
      state.lastSeq = 0;
      state.sessions = [];
      state.sessionQuery = '';
      $('input-session-search').value = '';
      $('header-title').textContent = h.hostName || 'ShineAI';
      connectToActiveHost();
    };
    el.appendChild(btn);
  }
}

function renderApprovalBanner() {
  const banner = $('approval-banner');
  if (!state.pendingApprovals.length) {
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }
  const ap = state.pendingApprovals[0];
  banner.classList.remove('hidden');
  banner.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'approval-head';
  const badge = document.createElement('span');
  badge.className = 'approval-badge';
  badge.textContent = state.pendingApprovals.length > 1
    ? `高危操作待审批 · 共 ${state.pendingApprovals.length} 项`
    : '高危操作待审批';
  head.appendChild(badge);

  const summary = document.createElement('div');
  summary.className = 'approval-summary';
  summary.textContent = ap.summary || ap.toolName || '工具执行确认';

  const actions = document.createElement('div');
  actions.className = 'approval-actions';

  const mkBtn = (label, cls, decision) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.onclick = async () => {
      b.disabled = true;
      try {
        await rpc('respond_approval', { id: ap.id, decision });
        state.pendingApprovals = state.pendingApprovals.filter((x) => x.id !== ap.id);
        renderApprovalBanner();
        showToast(decision === 'deny' ? '已拒绝该操作' : '已批准执行');
      } catch (err) {
        b.disabled = false;
        showToast(err?.message || '审批发送失败');
      }
    };
    return b;
  };
  actions.append(
    mkBtn('允许一次', 'btn-allow-once', 'allow-once'),
    mkBtn('本会话允许', 'btn-allow-session', 'allow-session-tool'),
    mkBtn('拒绝', 'btn-deny', 'deny'),
  );

  banner.append(head, summary);
  if (ap.reason) {
    const detail = document.createElement('div');
    detail.className = 'approval-detail';
    detail.textContent = ap.reason;
    banner.appendChild(detail);
  }
  banner.appendChild(actions);
}

function renderEmptyCard(box, { title, desc, buttonText = '', onClick = null, spinning = false }) {
  const card = document.createElement('div');
  card.className = 'empty-card';
  const icon = document.createElement('div');
  icon.className = 'empty-icon';
  if (spinning) {
    const sp = document.createElement('span');
    sp.className = 'spinner';
    sp.style.width = '20px';
    sp.style.height = '20px';
    icon.appendChild(sp);
  } else {
    icon.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>';
  }
  const t = document.createElement('div');
  t.className = 'empty-title';
  t.textContent = title;
  const d = document.createElement('div');
  d.className = 'empty-desc';
  d.textContent = desc;
  card.append(icon, t, d);
  if (buttonText && onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'primary-btn';
    btn.style.height = '38px';
    btn.style.marginTop = '4px';
    btn.textContent = buttonText;
    btn.onclick = onClick;
    card.appendChild(btn);
  }
  box.appendChild(card);
}

function renderSessions() {
  const box = $('sessions-container');
  const searchWrap = $('session-search-wrap');
  searchWrap.classList.toggle('hidden', state.sessions.length < 6);
  box.innerHTML = '';

  if (!state.sessions.length) {
    if (state.syncState === 'error') {
      renderEmptyCard(box, {
        title: '同步失败',
        desc: state.syncError || '暂时无法从电脑端获取会话，请确认电脑端 ShineAI 正在运行。',
        buttonText: '重新连接并同步',
        onClick: () => {
          if (state.connStatus === 'connected' && state.channel) void refreshOverviewAndResume();
          else connectToActiveHost();
        },
      });
    } else if (state.connStatus === 'connected' && state.syncState === 'syncing') {
      renderEmptyCard(box, {
        title: '正在同步会话…',
        desc: '端到端加密通道已建立，正在从你的电脑读取会话列表。',
        spinning: true,
      });
    } else if (state.connStatus === 'connected') {
      renderEmptyCard(box, {
        title: '还没有进行中的会话',
        desc: '点击下方按钮，直接遥控你的电脑新建一个工作会话。',
        buttonText: '新建会话',
        onClick: () => openNewSessionSheet(),
      });
    } else if (state.connStatus === 'offline') {
      renderEmptyCard(box, {
        title: '电脑当前不在线',
        desc: '请确认电脑端 ShineAI 已打开，并在「设置 → 远程控制」中保持开启。',
        buttonText: '重新连接',
        onClick: () => connectToActiveHost(),
      });
    } else {
      renderEmptyCard(box, {
        title: '正在连接电脑端…',
        desc: '正在建立端到端加密连接，请稍候。',
        spinning: true,
      });
    }
    return;
  }

  const q = state.sessionQuery.trim().toLowerCase();
  const filtered = q
    ? state.sessions.filter((s) => `${s.name || ''} ${s.workingDirectory || ''} ${s.model || ''}`.toLowerCase().includes(q))
    : state.sessions;

  if (!filtered.length) {
    box.innerHTML = '<div class="empty-state">没有匹配的会话</div>';
    return;
  }

  const running = filtered.filter((s) => RUNNING_STATUSES.has(s.status));
  const others = filtered.filter((s) => !RUNNING_STATUSES.has(s.status));

  const renderGroup = (title, items) => {
    if (!items.length) return;
    const sec = document.createElement('section');
    const lbl = document.createElement('div');
    lbl.className = 'section-label';
    lbl.textContent = `${title} · ${items.length}`;
    const list = document.createElement('div');
    list.className = 'session-list';

    for (const s of items) {
      const isRun = RUNNING_STATUSES.has(s.status);
      const isApproval = s.status === 'waiting_approval' || s.status === 'waiting_confirmation';
      const isErr = s.status === 'error' || s.status === 'failed';

      const card = document.createElement('button');
      card.type = 'button';
      card.className = `session-card${isRun ? ' is-running' : ''}`;

      const top = document.createElement('div');
      top.className = 'session-card-top';

      const nameWrap = document.createElement('div');
      nameWrap.className = 'session-name-wrap';
      if (isRun) {
        const dot = document.createElement('span');
        dot.className = `dot ${isApproval ? 'dot-amber' : 'dot-green dot-pulse'}`;
        nameWrap.appendChild(dot);
      }
      const name = document.createElement('span');
      name.className = 'session-name';
      name.textContent = s.name || s.id;
      nameWrap.appendChild(name);

      const right = document.createElement('div');
      right.className = 'session-right';
      if (isApproval) {
        const b = document.createElement('span');
        b.className = 'badge badge-warn';
        b.textContent = '待审批';
        right.appendChild(b);
      } else if (isRun) {
        const b = document.createElement('span');
        b.className = 'badge badge-run';
        b.textContent = '运行中';
        right.appendChild(b);
      } else if (isErr) {
        const b = document.createElement('span');
        b.className = 'badge badge-err';
        b.textContent = '异常';
        right.appendChild(b);
      } else {
        const rel = formatRelTime(s.updatedAt || s.startedAt);
        if (rel) {
          const tEl = document.createElement('span');
          tEl.className = 'session-time';
          tEl.textContent = rel;
          right.appendChild(tEl);
        }
      }
      const chev = document.createElement('span');
      chev.className = 'session-chevron';
      chev.textContent = '›';
      right.appendChild(chev);

      top.append(nameWrap, right);

      const meta = document.createElement('div');
      meta.className = 'session-meta';
      const dirName = s.workingDirectory ? s.workingDirectory.split(/[/\\]/).filter(Boolean).pop() : '';
      if (dirName) {
        const chip = document.createElement('span');
        chip.className = 'meta-chip';
        chip.textContent = dirName;
        meta.appendChild(chip);
      }
      if (s.model || s.providerId) {
        const mEl = document.createElement('span');
        mEl.className = 'meta-model';
        mEl.textContent = s.model || s.providerId;
        meta.appendChild(mEl);
      }

      card.append(top, meta);
      card.onclick = () => void openSession(s.id);
      list.appendChild(card);
    }
    sec.append(lbl, list);
    box.appendChild(sec);
  };

  renderGroup('进行中', running);
  renderGroup('全部会话', others);
}

function isChatNearBottom() {
  const box = $('chat-messages');
  return box.scrollHeight - box.scrollTop - box.clientHeight < 90;
}

function updateScrollBottomBtn() {
  const btn = $('btn-scroll-bottom');
  if (!btn || state.view !== 'chat') return;
  btn.classList.toggle('hidden', isChatNearBottom());
}

async function openSession(sessionId) {
  state.activeSessionId = sessionId;
  state.messages = [];
  state.generatedFiles = [];
  state.liveToolText = '';
  switchView('chat');
  $('btn-diff-label').textContent = '文件';
  $('chat-messages').innerHTML = '<div class="empty-state">正在解密同步会话记录…</div>';
  try {
    const detail = await rpc('get_session_detail', { sessionId, limit: 100 });
    state.messages = detail.messages || [];
    state.generatedFiles = Array.isArray(detail.generatedFiles) ? detail.generatedFiles : [];
    state.lastSeq = Math.max(state.lastSeq, Number(detail.seq) || 0);
    $('btn-diff-label').textContent = state.generatedFiles.length > 0 ? `文件 (${state.generatedFiles.length})` : '文件';
    if (detail.session) {
      const idx = state.sessions.findIndex((s) => s.id === sessionId);
      if (idx >= 0) state.sessions[idx] = detail.session;
      $('header-title').textContent = detail.session.name || sessionId;
    }
    renderChatMessages(true);
    updateChatRunningUI();
  } catch (err) {
    $('chat-messages').innerHTML = `<div class="empty-state">${err?.message || '加载失败'}</div>`;
  }
}

function buildToolRow(m, res) {
  const row = document.createElement('div');
  row.className = `tool-row${res?.isError ? ' is-error' : ''}`;
  const left = document.createElement('div');
  left.className = 'tool-label-wrap';
  const dot = document.createElement('span');
  dot.className = `dot ${!res ? 'dot-amber' : res.isError ? 'dot-red' : 'dot-green'}`;
  const lbl = document.createElement('span');
  lbl.className = 'tool-label';
  lbl.textContent = m.label || m.toolName || '执行步骤';
  left.append(dot, lbl);
  row.appendChild(left);

  if (m.filePath && isPreviewableFileRef(m.filePath) && (!res || !res.isError)) {
    const viewBtn = document.createElement('button');
    viewBtn.type = 'button';
    viewBtn.className = 'tool-view-btn';
    viewBtn.textContent = '查看';
    viewBtn.onclick = (e) => {
      e.stopPropagation();
      void openFilePreview(m.filePath);
    };
    row.appendChild(viewBtn);
  } else {
    const st = document.createElement('span');
    st.className = 'tool-state';
    st.textContent = !res ? '进行中' : res.isError ? '失败' : '完成';
    row.appendChild(st);
  }
  return row;
}

function createFilePreviewCard(fileRef, customLabel = '') {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'file-preview-card';
  const left = document.createElement('div');
  left.className = 'file-card-left';
  const tag = document.createElement('span');
  tag.className = 'file-kind-tag';
  tag.textContent = fileKindLabel(fileRef);
  const name = document.createElement('span');
  name.className = 'file-card-name';
  name.textContent = customLabel || fileBasename(fileRef);
  left.append(tag, name);

  const cta = document.createElement('span');
  cta.className = 'file-card-cta';
  cta.textContent = fileKindLabel(fileRef) === 'HTML' ? '打开预览 ›' : '查看 ›';
  card.append(left, cta);
  card.onclick = () => void openFilePreview(fileRef);
  return card;
}

function renderChatMessages(scrollToBottom = false) {
  const box = $('chat-messages');
  box.innerHTML = '';
  if (!state.messages.length) {
    box.innerHTML = '<div class="empty-state">会话暂无消息，在下方输入指令即可遥控电脑开始工作。</div>';
    updateScrollBottomBtn();
    return;
  }

  const resultsByUseId = new Map();
  for (const m of state.messages) {
    if (m.role === 'tool_result' && m.toolUseId) resultsByUseId.set(m.toolUseId, m);
  }

  let completedToolRun = [];
  const flushToolRun = () => {
    if (!completedToolRun.length) return;
    if (completedToolRun.length === 1) {
      box.appendChild(buildToolRow(completedToolRun[0].m, completedToolRun[0].res));
    } else {
      const details = document.createElement('details');
      details.className = 'tool-group';
      const summary = document.createElement('summary');
      summary.textContent = `已完成 ${completedToolRun.length} 个执行步骤`;
      const body = document.createElement('div');
      body.className = 'tool-group-body';
      for (const item of completedToolRun) body.appendChild(buildToolRow(item.m, item.res));
      details.append(summary, body);
      box.appendChild(details);
    }
    completedToolRun = [];
  };

  for (const m of state.messages) {
    if (m.role === 'tool_result') continue;

    if (m.role === 'tool_use') {
      const res = resultsByUseId.get(m.toolUseId);
      if (res && !res.isError) {
        completedToolRun.push({ m, res });
        continue;
      }
      flushToolRun();
      box.appendChild(buildToolRow(m, res));
      continue;
    }

    flushToolRun();

    if (m.role === 'user') {
      const el = document.createElement('div');
      el.className = 'msg-user';
      el.textContent = m.content || '';
      box.appendChild(el);
    } else if (m.isThinking) {
      if (!m.content?.trim()) continue;
      const details = document.createElement('details');
      details.className = 'thinking-box';
      const summary = document.createElement('summary');
      summary.textContent = '思考过程';
      const body = document.createElement('div');
      body.className = 'thinking-body';
      body.textContent = m.content;
      details.append(summary, body);
      box.appendChild(details);
    } else if (m.content?.trim()) {
      const el = document.createElement('div');
      el.className = 'msg-assistant';
      renderMarkdownInto(el, m.content);
      const fileRefs = extractMessageFileRefs(m.content);
      if (fileRefs.length) {
        const cardsWrap = document.createElement('div');
        cardsWrap.className = 'file-cards-row';
        for (const ref of fileRefs.slice(0, 4)) {
          cardsWrap.appendChild(createFilePreviewCard(ref));
        }
        el.appendChild(cardsWrap);
      }
      box.appendChild(el);
    }
  }

  flushToolRun();

  if (scrollToBottom) {
    requestAnimationFrame(() => {
      box.scrollTop = box.scrollHeight;
      updateScrollBottomBtn();
    });
  } else {
    updateScrollBottomBtn();
  }
}

function updateChatRunningUI() {
  const s = state.sessions.find((x) => x.id === state.activeSessionId);
  const isRun = Boolean(s && RUNNING_STATUSES.has(s.status));
  const showLive = isRun || state.isSending;
  $('btn-stop').classList.toggle('hidden', !isRun);
  $('btn-send').classList.toggle('hidden', isRun);
  $('chat-live-bar').classList.toggle('hidden', !showLive);
  $('chat-live-text').textContent = state.liveToolText || (state.isSending ? '正在唤醒会话并发送指令…' : '电脑端 ShineAI 正在推进任务…');
}

// ==================== Composer: Send, Stop, Photo Upload, Voice-to-Draft ====================

async function compressImageFile(file) {
  const rawBuf = await file.arrayBuffer();
  const maxDirect = 1.8 * 1024 * 1024;
  if (rawBuf.byteLength <= maxDirect) {
    const bytes = new Uint8Array(rawBuf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return { name: file.name || 'photo.jpg', mimeType: file.type || 'image/jpeg', base64: btoa(bin), previewUrl: URL.createObjectURL(file) };
  }
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
  return { name: (file.name || 'photo').replace(/\.\w+$/, '.jpg'), mimeType: 'image/jpeg', base64: dataUrl.split(',')[1], previewUrl: dataUrl };
}

function renderAttachments() {
  const strip = $('attachment-strip');
  strip.innerHTML = '';
  strip.classList.toggle('hidden', !state.attachments.length);
  state.attachments.forEach((att, idx) => {
    const wrap = document.createElement('div');
    wrap.className = 'att-thumb';
    const img = document.createElement('img');
    img.src = att.previewUrl;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.textContent = '×';
    rm.onclick = () => { state.attachments.splice(idx, 1); renderAttachments(); };
    wrap.append(img, rm);
    strip.appendChild(wrap);
  });
}

async function handleSend() {
  if (state.isSending) return;
  const input = $('input-message');
  const text = input.value.trim();
  if (!text && !state.attachments.length) return;
  if (!state.activeSessionId) return;

  const atts = state.attachments.map(({ name, mimeType, base64 }) => ({ name, mimeType, base64 }));
  const prevAttachments = state.attachments.slice();
  input.value = '';
  input.style.height = 'auto';
  state.attachments = [];
  renderAttachments();

  const localId = `local-${Date.now()}`;
  state.messages.push({ id: localId, role: 'user', content: text || `[发送 ${atts.length} 张图片]` });
  state.isSending = true;
  renderChatMessages(true);
  updateChatRunningUI();

  try {
    const res = await rpc('send_message', { sessionId: state.activeSessionId, text, attachments: atts }, 45000);
    if (res?.resumed) showToast('已自动恢复历史会话并发送');
    const s = state.sessions.find((x) => x.id === state.activeSessionId);
    if (s) s.status = 'running';
  } catch (err) {
    // Roll back failed optimistic bubble and restore draft so nothing is lost
    state.messages = state.messages.filter((m) => m.id !== localId);
    if (!input.value.trim() && text) {
      input.value = text;
      input.style.height = 'auto';
      input.style.height = Math.min(128, input.scrollHeight) + 'px';
    }
    if (!state.attachments.length && prevAttachments.length) {
      state.attachments = prevAttachments;
      renderAttachments();
    }
    renderChatMessages(false);
    showToast(err?.message || '发送失败', 3600);
  } finally {
    state.isSending = false;
    state.liveToolText = '';
    updateChatRunningUI();
  }
}

function toggleVoiceToDraft() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    showToast('当前浏览器未开放语音接口，可直接使用手机输入法语音键', 3000);
    return;
  }
  const btn = $('btn-voice');
  if (state.isRecording && state.speechRec) {
    state.speechRec.stop();
    return;
  }
  const rec = new SpeechRec();
  rec.lang = 'zh-CN';
  rec.interimResults = true;
  rec.continuous = false;
  const input = $('input-message');
  const prefix = input.value ? input.value + ' ' : '';

  rec.onstart = () => {
    state.isRecording = true;
    state.speechRec = rec;
    btn.classList.add('recording');
    showToast('正在听写到草稿框，说完确认后发送…');
  };
  rec.onresult = (event) => {
    let transcript = '';
    for (let i = 0; i < event.results.length; i++) transcript += event.results[i][0].transcript;
    input.value = prefix + transcript;
    input.style.height = 'auto';
    input.style.height = Math.min(128, input.scrollHeight) + 'px';
  };
  rec.onerror = () => { showToast('语音识别未获取结果'); };
  rec.onend = () => {
    state.isRecording = false;
    state.speechRec = null;
    btn.classList.remove('recording');
    input.focus();
  };
  rec.start();
}

// ==================== Slide-Up Sheets (Diff / New Session / Hosts) ====================

function openSheet(title, renderFn, { allowFullscreen = false } = {}) {
  const panel = $('sheet-backdrop').querySelector('.sheet-panel');
  const fsBtn = $('sheet-fullscreen');
  panel?.classList.remove('is-fullscreen');
  if (fsBtn) {
    fsBtn.textContent = '全屏';
    fsBtn.classList.toggle('hidden', !allowFullscreen);
  }
  $('sheet-title').textContent = title;
  const body = $('sheet-body');
  body.innerHTML = '';
  renderFn(body);
  $('sheet-backdrop').classList.remove('hidden');
}

function closeSheet() {
  const panel = $('sheet-backdrop').querySelector('.sheet-panel');
  panel?.classList.remove('is-fullscreen');
  $('sheet-backdrop').classList.add('hidden');
}

async function openDiffSheet() {
  if (!state.activeSessionId) return;
  openSheet('文件与代码改动', (body) => {
    body.innerHTML = '<div class="empty-state">正在读取会话文件与改动…</div>';
  });
  try {
    const res = await rpc('get_changes', { sessionId: state.activeSessionId });
    const body = $('sheet-body');
    body.innerHTML = '';
    const sessionFiles = Array.isArray(res.sessionFiles) ? res.sessionFiles : [];
    const gitFiles = Array.isArray(res.files) ? res.files : [];

    if (sessionFiles.length) {
      const lbl = document.createElement('div');
      lbl.className = 'section-label';
      lbl.textContent = `会话与工作区文件 · ${sessionFiles.length}`;
      body.appendChild(lbl);
      const wrap = document.createElement('div');
      wrap.className = 'file-cards-row';
      for (const sf of sessionFiles) {
        wrap.appendChild(createFilePreviewCard(sf.path, sf.name));
      }
      body.appendChild(wrap);
    }

    if (gitFiles.length) {
      const lbl = document.createElement('div');
      lbl.className = 'section-label';
      lbl.style.marginTop = sessionFiles.length ? '8px' : '0';
      lbl.textContent = `Git 改动 · ${gitFiles.length}`;
      body.appendChild(lbl);

      for (const f of gitFiles) {
        const wrap = document.createElement('div');
        wrap.style.display = 'flex';
        wrap.style.flexDirection = 'column';
        wrap.style.gap = '6px';

        const row = document.createElement('div');
        row.className = 'tool-row';
        const left = document.createElement('div');
        left.className = 'tool-label-wrap';
        const stChip = document.createElement('span');
        const code = String(f.status || 'M');
        stChip.className = `diff-status ${code.includes('D') ? 'diff-status-d' : (code.includes('?') || code.includes('A')) ? 'diff-status-a' : 'diff-status-m'}`;
        stChip.textContent = code === '??' ? 'NEW' : code;
        const pathEl = document.createElement('span');
        pathEl.className = 'tool-label';
        pathEl.textContent = f.path;
        left.append(stChip, pathEl);

        const previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.className = 'pill-btn';
        previewBtn.textContent = '预览';
        previewBtn.onclick = () => void openFilePreview(f.path);
        row.append(left, previewBtn);
        wrap.appendChild(row);

        if (res.diffs?.[f.path]) {
          const pre = document.createElement('div');
          pre.className = 'diff-block';
          for (const line of res.diffs[f.path].split('\n')) {
            const span = document.createElement('div');
            if (line.startsWith('+') && !line.startsWith('+++')) span.className = 'diff-add';
            else if (line.startsWith('-') && !line.startsWith('---')) span.className = 'diff-del';
            else if (line.startsWith('@@')) span.className = 'diff-hunk';
            span.textContent = line;
            pre.appendChild(span);
          }
          wrap.appendChild(pre);
        }
        body.appendChild(wrap);
      }
    }

    if (!sessionFiles.length && !gitFiles.length) {
      body.innerHTML = '<div class="empty-state">当前工作区暂无可预览文件或未提交的代码改动。</div>';
    }
  } catch (err) {
    $('sheet-body').innerHTML = `<div class="empty-state">${err?.message || '读取失败'}</div>`;
  }
}

async function openFilePreview(filePath) {
  openSheet(`加载中 · ${fileBasename(filePath)}`, (body) => {
    body.innerHTML = '<div class="empty-state">正在从电脑端解密读取文件…</div>';
  });
  try {
    const file = await rpc('preview_file', { sessionId: state.activeSessionId, filePath });
    const allowFs = file.kind === 'html' || file.kind === 'image';
    openSheet(file.name, (body) => {
      if (file.kind === 'image') {
        const img = document.createElement('img');
        img.src = `data:${file.mimeType};base64,${file.base64}`;
        img.style.maxWidth = '100%';
        img.style.borderRadius = '12px';
        img.style.margin = '0 auto';
        img.style.display = 'block';
        body.appendChild(img);
      } else if (file.kind === 'html') {
        const iframe = document.createElement('iframe');
        iframe.sandbox = 'allow-scripts';
        iframe.srcdoc = file.content;
        iframe.className = 'preview-iframe';
        body.appendChild(iframe);
      } else if (file.kind === 'markdown') {
        const mdWrap = document.createElement('div');
        mdWrap.className = 'msg-assistant';
        renderMarkdownInto(mdWrap, file.content || '');
        body.appendChild(mdWrap);
      } else {
        const card = document.createElement('div');
        card.className = 'code-card';
        const head = document.createElement('div');
        head.className = 'code-card-head';
        const lbl = document.createElement('span');
        lbl.textContent = file.name;
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'code-copy-btn';
        copyBtn.textContent = '复制全文';
        copyBtn.onclick = () => void copyText(file.content || '', '文件内容');
        head.append(lbl, copyBtn);
        const pre = document.createElement('pre');
        pre.textContent = file.content || '';
        card.append(head, pre);
        body.appendChild(card);
      }
    }, { allowFullscreen: allowFs });
  } catch (err) {
    closeSheet();
    showToast(err?.message || '预览失败', 3200);
  }
}

function openNewSessionSheet() {
  openSheet('在电脑上新建会话', (body) => {
    const form = document.createElement('form');
    form.className = 'form-stack';

    const dirField = document.createElement('label');
    dirField.className = 'field';
    dirField.innerHTML = '<span>本地项目目录</span>';
    const dirSelect = document.createElement('select');
    for (const w of state.workspaces) {
      const opt = document.createElement('option');
      opt.value = w.path;
      opt.textContent = `${w.name} (${w.path})`;
      dirSelect.appendChild(opt);
    }
    const customOpt = document.createElement('option');
    customOpt.value = '__custom__';
    customOpt.textContent = '手动输入其他路径…';
    dirSelect.appendChild(customOpt);
    dirField.appendChild(dirSelect);

    const customDir = document.createElement('input');
    customDir.type = 'text';
    customDir.placeholder = '例如 D:\\AI\\ShineAI';
    customDir.className = state.workspaces.length ? 'hidden' : '';
    dirSelect.onchange = () => customDir.classList.toggle('hidden', dirSelect.value !== '__custom__');
    dirField.appendChild(customDir);

    const provField = document.createElement('label');
    provField.className = 'field';
    provField.innerHTML = '<span>模型服务商</span>';
    const provSelect = document.createElement('select');
    for (const p of state.providers) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.defaultModel ? `${p.name} (${p.defaultModel})` : p.name;
      provSelect.appendChild(opt);
    }
    provField.appendChild(provSelect);

    const nameField = document.createElement('label');
    nameField.className = 'field';
    nameField.innerHTML = '<span>会话名称（选填）</span>';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.placeholder = '例如 排查接口超时';
    nameField.appendChild(nameInput);

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'primary-btn full-width';
    submit.textContent = '创建并进入会话';

    form.append(dirField, provField, nameField, submit);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const wd = dirSelect.value === '__custom__' ? customDir.value.trim() : dirSelect.value;
      if (!wd) { showToast('请选择或填写项目目录'); return; }
      const prov = state.providers.find((p) => p.id === provSelect.value);
      submit.disabled = true;
      try {
        const res = await rpc('create_session', {
          name: nameInput.value.trim() || undefined,
          workingDirectory: wd,
          providerId: prov?.id,
          model: prov?.defaultModel || undefined,
        });
        if (res.sessions) state.sessions = res.sessions;
        closeSheet();
        if (res.sessionId) await openSession(res.sessionId);
      } catch (err) {
        submit.disabled = false;
        showToast(err?.message || '创建失败');
      }
    };
    body.appendChild(form);
  });
}

function openHostsSheet() {
  openSheet('已连接的电脑', (body) => {
    if (!state.hosts.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.style.padding = '20px 10px';
      empty.textContent = '暂未配对电脑';
      body.appendChild(empty);
    }
    for (const h of state.hosts) {
      const isCurrent = h.hostId === state.activeHostId;
      const row = document.createElement('div');
      row.className = 'session-card';
      const top = document.createElement('div');
      top.className = 'session-card-top';

      const nameWrap = document.createElement('div');
      nameWrap.className = 'session-name-wrap';
      const title = document.createElement('span');
      title.className = 'session-name';
      title.textContent = h.hostName || '我的电脑';
      nameWrap.appendChild(title);
      if (isCurrent) {
        const curBadge = document.createElement('span');
        curBadge.className = 'badge badge-ok';
        curBadge.textContent = '当前';
        nameWrap.appendChild(curBadge);
      }

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'pill-btn';
      removeBtn.textContent = '解绑';
      removeBtn.onclick = (e) => {
        e.stopPropagation();
        state.hosts = state.hosts.filter((x) => x.hostId !== h.hostId);
        savePairedHosts(state.hosts);
        if (state.activeHostId === h.hostId) {
          state.activeHostId = state.hosts[0]?.hostId || '';
          disconnectSocket();
        }
        closeSheet();
        if (state.activeHostId) { switchView('sessions'); connectToActiveHost(); }
        else switchView('pair');
      };
      top.append(nameWrap, removeBtn);

      const sub = document.createElement('div');
      sub.className = 'session-meta';
      sub.textContent = h.platform ? `${h.platform === 'win32' ? 'Windows' : h.platform === 'darwin' ? 'macOS' : h.platform} · 端到端加密` : '端到端加密';
      row.append(top, sub);
      row.onclick = () => {
        state.activeHostId = h.hostId;
        state.lastSeq = 0;
        closeSheet();
        switchView('sessions');
        connectToActiveHost();
      };
      body.appendChild(row);
    }

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'primary-btn full-width';
    addBtn.textContent = '配对新电脑';
    addBtn.onclick = () => { closeSheet(); switchView('pair'); };
    body.appendChild(addBtn);

    if (activeHost()) {
      const reconnBtn = document.createElement('button');
      reconnBtn.type = 'button';
      reconnBtn.className = 'secondary-btn full-width';
      reconnBtn.textContent = '重新连接当前电脑';
      reconnBtn.onclick = () => { closeSheet(); connectToActiveHost(); };
      body.appendChild(reconnBtn);
    }
  });
}

// ==================== Event Listeners & Boot ====================

$('btn-back').onclick = () => {
  state.activeSessionId = '';
  switchView('sessions');
};
$('btn-refresh').onclick = () => {
  if (state.connStatus === 'connected' && state.channel) void refreshOverviewAndResume();
  else connectToActiveHost();
};
$('btn-diff').onclick = () => void openDiffSheet();
$('btn-new-session').onclick = () => openNewSessionSheet();
$('btn-hosts').onclick = () => openHostsSheet();
$('sheet-close').onclick = () => closeSheet();
$('sheet-fullscreen').onclick = () => {
  const panel = $('sheet-backdrop').querySelector('.sheet-panel');
  if (!panel) return;
  const next = panel.classList.toggle('is-fullscreen');
  $('sheet-fullscreen').textContent = next ? '退出全屏' : '全屏';
};
$('sheet-backdrop').onclick = (e) => { if (e.target === $('sheet-backdrop')) closeSheet(); };

$('input-session-search').addEventListener('input', (e) => {
  state.sessionQuery = e.target.value || '';
  renderSessions();
});

$('chat-messages').addEventListener('scroll', () => updateScrollBottomBtn(), { passive: true });
$('btn-scroll-bottom').onclick = () => {
  const box = $('chat-messages');
  box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
};

$('pair-form').onsubmit = (e) => {
  e.preventDefault();
  void executePairing({
    relayUrl: $('input-relay-url').value || window.location.origin,
    relayToken: $('input-relay-token').value,
    hostId: $('input-host-id').value.trim(),
    pairCode: $('input-pair-code').value.trim(),
    deviceName: $('input-device-name').value.trim(),
  });
};

$('btn-send').onclick = () => void handleSend();
$('btn-stop').onclick = async () => {
  if (!state.activeSessionId) return;
  try {
    await rpc('abort_session', { sessionId: state.activeSessionId });
    showToast('已发送中断指令');
  } catch (err) {
    showToast(err?.message || '停止失败');
  }
};
$('btn-voice').onclick = () => toggleVoiceToDraft();

$('input-message').addEventListener('input', (e) => {
  const el = e.target;
  el.style.height = 'auto';
  el.style.height = Math.min(128, el.scrollHeight) + 'px';
});
$('input-message').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void handleSend();
  }
});

$('input-photo').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []).slice(0, 4);
  for (const f of files) {
    try {
      const processed = await compressImageFile(f);
      state.attachments.push(processed);
    } catch {}
  }
  e.target.value = '';
  renderAttachments();
});

// Resume seamlessly when returning from background / screen unlock
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && activeHost()) {
    if (state.connStatus === 'connected') {
      void refreshOverviewAndResume();
    } else {
      connectToActiveHost();
    }
  }
});

// Native Capacitor hook (for Phase 2 APK QR scanner)
if (window.__shineMobileNativeBridge?.scanQr) {
  const btn = $('btn-native-scan');
  btn.classList.remove('hidden');
  btn.onclick = async () => {
    try {
      const scanned = await window.__shineMobileNativeBridge.scanQr();
      if (scanned && scanned.includes('#pair=')) {
        window.location.hash = scanned.slice(scanned.indexOf('#pair='));
        tryHandleQrHashPairing();
      }
    } catch {}
  };
}

// Boot
if (!tryHandleQrHashPairing()) {
  if (activeHost()) {
    switchView('sessions');
    connectToActiveHost();
  } else {
    switchView('pair');
  }
}
