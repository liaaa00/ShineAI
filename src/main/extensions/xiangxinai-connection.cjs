'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_BASE_URL = 'https://xiangxinai123.xyz';
const STATE_FILE = 'xiangxinai-connection.json';
const PROVIDER_NAME = '相信AI · ShineAI 内测';
const KEY_NAME = 'ShineAI 内测设备';

function trim(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isAllowedTestLoopback(url) {
  const configured = trim(process.env.SHINEAI_XIANGXINAI_TEST_BASE_URL);
  if (!configured) return false;
  try {
    const allowed = new URL(configured);
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && url.origin === allowed.origin;
  } catch {
    return false;
  }
}

function normalizeBaseUrl(value) {
  const fallback = trim(process.env.SHINEAI_XIANGXINAI_TEST_BASE_URL) || DEFAULT_BASE_URL;
  const url = new URL(trim(value) || fallback);
  if ((url.protocol !== 'https:' && !isAllowedTestLoopback(url)) || url.username || url.password || url.search || url.hash) {
    throw new Error('相信AI地址必须是 HTTPS 网站地址');
  }
  return url.href.replace(/\/$/, '');
}

function jsonHeaders(token) {
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

function unwrap(payload) {
  if (payload && typeof payload === 'object' && payload.data !== undefined) return payload.data;
  return payload;
}

function errorMessage(payload, status) {
  const value = payload?.message || payload?.error?.message || payload?.error || payload?.detail;
  return trim(value) || `相信AI请求失败（HTTP ${status}）`;
}

async function requestJson(fetchImpl, url, options = {}) {
  const response = await fetchImpl(url, { ...options, signal: options.signal || AbortSignal.timeout(20000) });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = { message: text.slice(0, 300) }; }
  if (!response.ok) throw Object.assign(new Error(errorMessage(payload, response.status)), { status: response.status, payload });
  return payload;
}

function extractLogin(payload) {
  const value = unwrap(payload) || {};
  if (value.requires_2fa || value.requires2FA) {
    return { requires2FA: true, tempToken: trim(value.temp_token || value.tempToken), userEmailMasked: trim(value.user_email_masked || value.userEmailMasked) };
  }
  const accessToken = trim(value.access_token || value.accessToken || value.token);
  if (!accessToken) throw new Error('相信AI登录响应缺少访问令牌');
  return {
    requires2FA: false,
    accessToken,
    refreshToken: trim(value.refresh_token || value.refreshToken),
    expiresIn: Number(value.expires_in || value.expiresIn) || null,
    user: value.user || null,
  };
}

function extractCreatedKey(payload) {
  const value = unwrap(payload) || {};
  const key = trim(value.key || value.api_key || value.token);
  if (!key) throw new Error('相信AI创建 Key 的响应没有返回 Key');
  return {
    id: value.id ?? null,
    key,
    name: trim(value.name) || KEY_NAME,
    groupId: value.group_id ?? value.groupId ?? null,
    quota: value.quota ?? null,
    quotaUsed: value.quota_used ?? value.quotaUsed ?? null,
    expiresAt: value.expires_at || value.expiresAt || null,
  };
}

function normalizeModels(payload) {
  const value = unwrap(payload);
  const models = Array.isArray(value) ? value : Array.isArray(value?.data) ? value.data : [];
  return models.map(item => typeof item === 'string' ? item : item?.id || item?.name).filter(Boolean).map(String);
}

function normalizeUsage(payload) {
  const value = unwrap(payload) || {};
  const quota = value.quota || {};
  const limit = value.limit ?? quota.limit ?? null;
  const used = value.used ?? quota.used ?? value.quota_used ?? null;
  const remaining = value.remaining ?? quota.remaining ?? (limit != null && used != null ? Number(limit) - Number(used) : null);
  return {
    mode: value.mode || null,
    unit: value.unit || null,
    balance: value.balance ?? null,
    limit: value.limit ?? quota.limit ?? null,
    used: value.used ?? quota.used ?? value.quota_used ?? null,
    remaining,
    isValid: value.isValid ?? value.is_valid ?? null,
    fetchedAt: new Date().toISOString(),
  };
}

function makeDeviceLabel() {
  return `${KEY_NAME} · ${process.platform}-${process.arch}`;
}

function isUsableSecretKey(value) {
  const key = trim(value);
  return Boolean(key && !key.includes('*') && !key.includes('...') && !key.includes('…'));
}

function formatProviderConfig(baseUrl, apiKey, models) {
  return {
    name: PROVIDER_NAME,
    adapterType: 'openai-api',
    command: 'api',
    enabled: true,
    apiBaseUrl: `${normalizeBaseUrl(baseUrl)}/v1`,
    apiKey,
    defaultModel: models[0] || 'gpt-4o-mini',
    availableModels: models,
  };
}

function upsertLocalProvider(provider, onProviderChanged, config) {
  if (!provider) return null;
  if (typeof provider.getAllProviders === 'function' && typeof provider.createProvider === 'function') {
    const existingProvider = provider.getAllProviders().find(item => trim(item?.name) === PROVIDER_NAME);
    const providerId = existingProvider?.id || null;
    let result;
    if (providerId && typeof provider.updateProvider === 'function') {
      provider.updateProvider(providerId, config);
      result = { success: true, provider: { ...existingProvider, ...config, id: providerId } };
    } else {
      result = { success: true, provider: provider.createProvider(config) };
    }
    onProviderChanged?.();
    return result;
  }
  if (typeof provider.create === 'function') {
    return provider.create({ ...config, source: 'xiangxinai' });
  }
  return null;
}

function createClient({ baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch } = {}) {
  const origin = normalizeBaseUrl(baseUrl);
  const api = (pathName) => `${origin}${pathName}`;
  return {
    async login(email, password) {
      return extractLogin(await requestJson(fetchImpl, api('/api/v1/auth/login'), { method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ email: trim(email), password }) }));
    },
    async login2FA(tempToken, totpCode) {
      return extractLogin(await requestJson(fetchImpl, api('/api/v1/auth/login/2fa'), { method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ temp_token: trim(tempToken), totp_code: trim(totpCode) }) }));
    },
    async refresh(refreshToken) {
      return extractLogin(await requestJson(fetchImpl, api('/api/v1/auth/refresh'), { method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ refresh_token: refreshToken }) }));
    },
    async profile(accessToken) {
      return unwrap(await requestJson(fetchImpl, api('/api/v1/auth/me'), { headers: jsonHeaders(accessToken) }));
    },
    async groups(accessToken) {
      return unwrap(await requestJson(fetchImpl, api('/api/v1/groups/available'), { headers: jsonHeaders(accessToken) }));
    },
    async listKeys(accessToken) {
      return unwrap(await requestJson(fetchImpl, api('/api/v1/keys?page=1&page_size=100'), { headers: jsonHeaders(accessToken) }));
    },
    async createKey(accessToken, groupId = null) {
      const payload = { name: makeDeviceLabel(), ...(groupId == null ? {} : { group_id: groupId }) };
      return extractCreatedKey(await requestJson(fetchImpl, api('/api/v1/keys'), { method: 'POST', headers: jsonHeaders(accessToken), body: JSON.stringify(payload) }));
    },
    async deleteKey(accessToken, id) {
      if (id == null) return { success: false, error: 'Key id is missing' };
      return unwrap(await requestJson(fetchImpl, api(`/api/v1/keys/${encodeURIComponent(id)}`), { method: 'DELETE', headers: jsonHeaders(accessToken) }));
    },
    async models(apiKey) {
      return normalizeModels(await requestJson(fetchImpl, api('/v1/models'), { headers: jsonHeaders(apiKey) }));
    },
    async usage(apiKey) {
      return normalizeUsage(await requestJson(fetchImpl, api('/v1/usage'), { headers: jsonHeaders(apiKey) }));
    },
  };
}

function createStore(userData, cryptoStore = {}) {
  const file = path.join(userData, STATE_FILE);
  const encrypt = value => {
    if (typeof cryptoStore.encryptString === 'function') return { encrypted: cryptoStore.encryptString(String(value)) };
    throw new Error('系统安全存储不可用，无法保存相信AI登录凭据');
  };
  const decrypt = value => {
    if (!value || typeof value.encrypted !== 'string' || typeof cryptoStore.decryptString !== 'function') return '';
    return cryptoStore.decryptString(value.encrypted);
  };
  const read = () => {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      const secrets = saved?.secrets || {};
      return { ...saved, accessToken: decrypt(secrets.accessToken), refreshToken: decrypt(secrets.refreshToken), apiKey: decrypt(secrets.apiKey) };
    } catch { return null; }
  };
  const save = async value => {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const { accessToken, refreshToken, apiKey, ...publicValue } = value || {};
    const payload = {
      ...publicValue,
      secrets: {
        accessToken: encrypt(accessToken || ''),
        refreshToken: encrypt(refreshToken || ''),
        apiKey: encrypt(apiKey || ''),
      },
    };
    const temporary = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(temporary, JSON.stringify(payload, null, 2), { mode: 0o600 });
    await fsp.rename(temporary, file);
  };
  const clear = async () => { await fsp.rm(file, { force: true }); };
  return { file, read, save, clear };
}

function redactState(state) {
  if (!state) return { connected: false };
  return {
    connected: Boolean(state.accessToken && state.apiKey),
    baseUrl: state.baseUrl,
    user: state.user ? { id: state.user.id ?? null, email: state.user.email || null, username: state.user.username || null } : null,
    keyId: state.keyId ?? null,
    keyName: state.keyName || KEY_NAME,
    providerId: state.providerId || null,
    models: Array.isArray(state.models) ? state.models : [],
    usage: state.usage || null,
    connectedAt: state.connectedAt || null,
  };
}

function register({ ipcMain, userData, fetchImpl = globalThis.fetch, provider, onProviderChanged, safeStorage }) {
  const cryptoStore = {
    encryptString(value) {
      if (!safeStorage?.isEncryptionAvailable?.()) throw new Error('系统安全存储不可用，无法保存相信AI登录凭据');
      return safeStorage.encryptString(value).toString('base64');
    },
    decryptString(value) {
      if (!safeStorage?.isEncryptionAvailable?.()) throw new Error('系统安全存储不可用，无法读取相信AI登录凭据');
      return safeStorage.decryptString(Buffer.from(value, 'base64'));
    },
  };
  const store = createStore(userData, cryptoStore);
  const clientFor = baseUrl => createClient({ baseUrl, fetchImpl });
  const publicState = () => redactState(store.read());

  ipcMain.handle('xiangxinai:state', () => publicState());
  ipcMain.handle('xiangxinai:login', async (_event, input = {}) => {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const login = await clientFor(baseUrl).login(input.email, input.password);
    return login.requires2FA ? login : await connect(login, baseUrl);
  });
  ipcMain.handle('xiangxinai:login-2fa', async (_event, input = {}) => {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const login = await clientFor(baseUrl).login2FA(input.tempToken, input.totpCode);
    return connect(login, baseUrl);
  });
  ipcMain.handle('xiangxinai:refresh', async () => {
    const state = store.read();
    if (!state?.apiKey) return { success: false, error: '相信AI尚未连接', state: publicState() };
    const client = clientFor(state.baseUrl);
    const models = await client.models(state.apiKey);
    const usage = await client.usage(state.apiKey);
    if (state.providerId && provider?.updateProvider) {
      try {
        provider.updateProvider(state.providerId, {
          enabled: true,
          apiBaseUrl: `${normalizeBaseUrl(state.baseUrl)}/v1`,
          apiKey: state.apiKey,
          defaultModel: models[0] || 'gpt-4o-mini',
          availableModels: models,
        });
        onProviderChanged?.();
      } catch {}
    }
    await store.save({ ...state, models, usage, refreshedAt: new Date().toISOString() });
    return { success: true, state: publicState() };
  });
  ipcMain.handle('xiangxinai:logout', async () => {
    const state = store.read();
    if (state?.accessToken && state.keyId) {
      try { await clientFor(state.baseUrl).deleteKey(state.accessToken, state.keyId); } catch {}
    }
    if (state?.providerId && provider?.updateProvider) {
      try {
        provider.updateProvider(state.providerId, { enabled: false, apiKey: '' });
        onProviderChanged?.();
      } catch {}
    }
    await store.clear();
    return { success: true, state: publicState() };
  });

  async function connect(login, baseUrl) {
    const client = clientFor(baseUrl);
    const groups = await client.groups(login.accessToken);
    const groupList = Array.isArray(groups) ? groups : Array.isArray(groups?.items) ? groups.items : Array.isArray(groups?.data) ? groups.data : [];
    const groupId = groupList.length > 0 ? (groupList[0]?.id ?? null) : null;
    const existingKeys = await client.listKeys(login.accessToken);
    const keyList = Array.isArray(existingKeys) ? existingKeys : Array.isArray(existingKeys?.items) ? existingKeys.items : Array.isArray(existingKeys?.data) ? existingKeys.data : [];
    const existing = keyList.find(item => trim(item?.name) === makeDeviceLabel() && item?.status !== 'inactive');
    let key = existing && isUsableSecretKey(existing.key || existing.api_key || existing.token) ? extractCreatedKey(existing) : null;
    if (!key) {
      if (existing?.id != null) {
        try { await client.deleteKey(login.accessToken, existing.id); } catch {}
      }
      key = await client.createKey(login.accessToken, groupId);
    }
    const models = await client.models(key.key);
    const usage = await client.usage(key.key);
    const providerConfig = formatProviderConfig(baseUrl, key.key, models);
    const providerResult = await upsertLocalProvider(provider, onProviderChanged, providerConfig);
    const state = { baseUrl, accessToken: login.accessToken, refreshToken: login.refreshToken || null, user: login.user || null, keyId: key.id, keyName: key.name, apiKey: key.key, models, usage, providerId: providerResult?.provider?.id || providerResult?.id || null, connectedAt: new Date().toISOString() };
    await store.save(state);
    return { success: true, state: redactState(state), provider: providerResult };
  }

  return { state: publicState, store };
}

module.exports = { DEFAULT_BASE_URL, PROVIDER_NAME, KEY_NAME, normalizeBaseUrl, extractLogin, extractCreatedKey, normalizeModels, normalizeUsage, makeDeviceLabel, createClient, createStore, redactState, register };
