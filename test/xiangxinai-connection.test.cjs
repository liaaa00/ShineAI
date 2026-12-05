'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  createClient,
  createStore,
  normalizeModels,
  normalizeUsage,
  redactState,
  makeDeviceLabel,
  KEY_NAME,
} = require('../src/main/extensions/xiangxinai-connection.cjs');

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function routeFetch(routes, calls) {
  return async (url, options = {}) => {
    calls.push({ url, options });
    const pathname = new URL(url).pathname;
    const route = routes.find(item => pathname === item.path && (!item.method || item.method === (options.method || 'GET')));
    if (!route) return response({ message: `unhandled ${options.method || 'GET'} ${url}` }, 404);
    return typeof route.body === 'function' ? route.body(url, options) : response(route.body, route.status || 200);
  };
}

function ipcFixture() {
  const handlers = new Map();
  return {
    ipcMain: { handle(name, handler) { handlers.set(name, handler); } },
    invoke(name, input) {
      const handler = handlers.get(name);
      assert.ok(handler, `missing IPC handler ${name}`);
      return handler({}, input);
    },
  };
}

function safeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value, 'utf8'),
    decryptString: value => Buffer.from(value).toString('utf8'),
  };
}

test('normalizers preserve models and distinguish absent usage from zero', () => {
  assert.deepEqual(normalizeModels({ data: [{ id: 'gpt-a' }, { name: 'image-b' }, 'video-c', {}] }), ['gpt-a', 'image-b', 'video-c']);
  const usage = normalizeUsage({ mode: 'quota_limited', quota: { limit: 0.01, used: 0 }, unit: 'USD' });
  assert.equal(usage.mode, 'quota_limited');
  assert.equal(usage.unit, 'USD');
  assert.equal(usage.limit, 0.01);
  assert.equal(usage.used, 0);
  assert.equal(usage.remaining, 0.01);
  assert.equal(typeof usage.fetchedAt, 'string');
  const noAmount = normalizeUsage({ mode: 'wallet', unit: 'CNY' });
  assert.equal(noAmount.remaining, null);
  assert.equal(noAmount.balance, null);
});

test('desktop connection logs in, creates one device key, creates provider, and redacts secrets', async t => {
  const directory = await fs.mkdtemp(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'xiangxinai-connection-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const calls = [];
  const fetch = routeFetch([
    { path: '/api/v1/auth/login', method: 'POST', body: { access_token: 'access-1', refresh_token: 'refresh-1', user: { id: 7, email: 'test@example.com' } } },
    { path: '/api/v1/groups/available', body: [{ id: 'fast' }] },
    { path: '/api/v1/keys', method: 'GET', body: { data: [] } },
    { path: '/api/v1/keys', method: 'POST', body: { data: { id: 91, key: 'sk-live-test', name: makeDeviceLabel(), group_id: 'fast' } } },
    { path: '/v1/models', body: { data: [{ id: 'GPT-fast' }, { id: 'GPT-mini' }] } },
    { path: '/v1/usage', body: { data: { mode: 'quota_limited', quota: { limit: 0.01, used: 0 }, unit: 'USD' } } },
  ], calls);
  const providers = [];
  const ipc = ipcFixture();
  const extension = require('../src/main/extensions/xiangxinai-connection.cjs');
  extension.register({ ipcMain: ipc.ipcMain, userData: directory, fetchImpl: fetch, safeStorage: safeStorage(), provider: {
    create: async value => { providers.push(value); return { provider: { id: 'provider-91' } }; },
  } });

  const result = await ipc.invoke('xiangxinai:login', { baseUrl: 'https://example.test', email: 'test@example.com', password: 'secret' });
  assert.equal(result.success, true);
  assert.equal(result.state.connected, true);
  assert.deepEqual(result.state.models, ['GPT-fast', 'GPT-mini']);
  assert.equal(result.state.usage.remaining, 0.01);
  assert.equal(result.state.user.email, 'test@example.com');
  assert.equal(result.state.providerId, 'provider-91');
  assert.equal(providers[0].apiKey, 'sk-live-test');
  assert.equal(providers[0].apiBaseUrl, 'https://example.test/v1');
  assert.equal(providers[0].defaultModel, 'GPT-fast');
  assert.equal(result.state.apiKey, undefined);
  assert.equal(calls.filter(call => new URL(call.url).pathname === '/api/v1/keys' && call.options.method === 'POST').length, 1);

  const saved = JSON.parse(await fs.readFile(path.join(directory, 'xiangxinai-connection.json'), 'utf8'));
  assert.equal(saved.secrets.apiKey.encrypted, Buffer.from('sk-live-test').toString('base64'));
  assert.equal(saved.secrets.accessToken.encrypted, Buffer.from('access-1').toString('base64'));
});

test('two-factor login continues with the temporary token and connects after verification', async t => {
  const directory = await fs.mkdtemp(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'xiangxinai-2fa-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const calls = [];
  const fetch = routeFetch([
    { path: '/api/v1/auth/login', method: 'POST', body: { requires_2fa: true, temp_token: 'temp-1', user_email_masked: 't***@example.com' } },
    { path: '/api/v1/auth/login/2fa', method: 'POST', body: { access_token: 'access-2', user: { id: 8, email: 'totp@example.com' } } },
    { path: '/api/v1/groups/available', body: [] },
    { path: '/api/v1/keys', method: 'GET', body: [] },
    { path: '/api/v1/keys', method: 'POST', body: { id: 92, key: 'sk-2fa-test', name: makeDeviceLabel() } },
    { path: '/v1/models', body: ['GPT-fast'] },
    { path: '/v1/usage', body: { mode: 'quota_limited', limit: 1, used: 0, unit: 'CNY' } },
  ], calls);
  const ipc = ipcFixture();
  require('../src/main/extensions/xiangxinai-connection.cjs').register({ ipcMain: ipc.ipcMain, userData: directory, fetchImpl: fetch, safeStorage: safeStorage() });

  const first = await ipc.invoke('xiangxinai:login', { baseUrl: 'https://example.test', email: 'totp@example.com', password: 'secret' });
  assert.deepEqual(first, { requires2FA: true, tempToken: 'temp-1', userEmailMasked: 't***@example.com' });
  const second = await ipc.invoke('xiangxinai:login-2fa', { baseUrl: 'https://example.test', tempToken: 'temp-1', totpCode: '123456' });
  assert.equal(second.success, true);
  const twoFactorBody = JSON.parse(calls.find(call => call.url.endsWith('/api/v1/auth/login/2fa')).options.body);
  assert.deepEqual(twoFactorBody, { temp_token: 'temp-1', totp_code: '123456' });
});

test('logout revokes the connected device key and removes encrypted local state', async t => {
  const directory = await fs.mkdtemp(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'xiangxinai-logout-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createStore(directory, {
    encryptString: value => Buffer.from(value).toString('base64'),
    decryptString: value => Buffer.from(value, 'base64').toString('utf8'),
  });
  await store.save({ accessToken: 'access', refreshToken: '', apiKey: 'secret-key', keyId: 123, user: { id: 1 }, models: [], usage: null });
  const calls = [];
  const ipc = ipcFixture();
  require('../src/main/extensions/xiangxinai-connection.cjs').register({ ipcMain: ipc.ipcMain, userData: directory, safeStorage: safeStorage(), fetchImpl: routeFetch([{ path: '/api/v1/keys/123', method: 'DELETE', body: { success: true } }], calls) });
  const result = await ipc.invoke('xiangxinai:logout');
  assert.equal(result.success, true);
  assert.equal((await fs.stat(path.join(directory, 'xiangxinai-connection.json')).catch(() => null)), null);
  assert.equal(new URL(calls[0].url).pathname, '/api/v1/keys/123');
  assert.equal(calls[0].options.method, 'DELETE');
  assert.equal(calls[0].options.headers.authorization, 'Bearer access');
});

test('redacted state never exposes access or API keys', () => {
  const state = redactState({ accessToken: 'access', apiKey: 'secret', connected: true, keyId: 1, models: [KEY_NAME] });
  assert.equal(state.accessToken, undefined);
  assert.equal(state.apiKey, undefined);
  assert.equal(state.connected, true);
});

test('database provider adapter creates, updates, refreshes, disables on logout, and replaces masked keys', async t => {
  const directory = await fs.mkdtemp(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'xiangxinai-db-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const calls = [];
  let createdKeyCalls = 0;
  let modelVersion = 1;
  const fetch = routeFetch([
    { path: '/api/v1/auth/login', method: 'POST', body: { access_token: 'access-db', refresh_token: 'refresh-db', user: { id: 9, email: 'member@example.com' } } },
    { path: '/api/v1/groups/available', body: [{ id: 12, name: 'GPT-fast' }, { id: 15, name: 'backup' }] },
    { path: '/api/v1/keys', method: 'GET', body: { items: [{ id: 55, name: makeDeviceLabel(), key: 'sk-abc***xyz', status: 'active' }] } },
    { path: '/api/v1/keys/55', method: 'DELETE', body: { success: true } },
    { path: '/api/v1/keys', method: 'POST', body: () => { createdKeyCalls++; return response({ data: { id: 70 + createdKeyCalls, key: `sk-real-${createdKeyCalls}`, name: makeDeviceLabel(), group_id: 12 } }); } },
    { path: '/api/v1/keys/72', method: 'DELETE', body: { success: true } },
    { path: '/v1/models', body: () => response({ data: modelVersion === 1 ? [{ id: 'gpt-a' }, { id: 'gpt-b' }] : [{ id: 'gpt-c' }] }) },
    { path: '/v1/usage', body: { data: { mode: 'quota_limited', quota: { limit: 5, used: 1, remaining: 4 }, unit: 'USD' } } },
  ], calls);

  const records = [];
  let broadcastCount = 0;
  const db = {
    getAllProviders: () => records.map(item => ({ ...item })),
    createProvider: data => {
      const created = { id: `prov-${records.length + 1}`, ...data };
      records.push(created);
      return created;
    },
    updateProvider: (id, patch) => {
      const target = records.find(item => item.id === id);
      assert.ok(target, `missing provider ${id}`);
      Object.assign(target, patch);
    },
  };
  const ipc = ipcFixture();
  require('../src/main/extensions/xiangxinai-connection.cjs').register({
    ipcMain: ipc.ipcMain,
    userData: directory,
    fetchImpl: fetch,
    safeStorage: safeStorage(),
    provider: db,
    onProviderChanged: () => { broadcastCount++; },
  });

  const first = await ipc.invoke('xiangxinai:login', { baseUrl: 'https://example.test', email: 'member@example.com', password: 'secret' });
  assert.equal(first.success, true);
  assert.equal(records.length, 1);
  assert.equal(records[0].apiKey, 'sk-real-1');
  assert.deepEqual(records[0].availableModels, ['gpt-a', 'gpt-b']);
  assert.equal(broadcastCount, 1);
  assert.equal(calls.some(call => new URL(call.url).pathname === '/api/v1/keys/55' && call.options.method === 'DELETE'), true);
  const createPayload = JSON.parse(calls.find(call => new URL(call.url).pathname === '/api/v1/keys' && call.options.method === 'POST').options.body);
  assert.equal(createPayload.group_id, 12);

  // Re-login updates the existing local provider instead of failing on duplicate name.
  const second = await ipc.invoke('xiangxinai:login', { baseUrl: 'https://example.test', email: 'member@example.com', password: 'secret' });
  assert.equal(second.success, true);
  assert.equal(records.length, 1);
  assert.equal(records[0].apiKey, 'sk-real-2');
  assert.equal(broadcastCount, 2);

  // Refresh updates provider models and broadcasts change.
  modelVersion = 2;
  const refreshed = await ipc.invoke('xiangxinai:refresh');
  assert.equal(refreshed.success, true);
  assert.deepEqual(refreshed.state.models, ['gpt-c']);
  assert.deepEqual(records[0].availableModels, ['gpt-c']);
  assert.equal(broadcastCount, 3);

  // Logout revokes device key and disables/clears the local provider.
  const out = await ipc.invoke('xiangxinai:logout');
  assert.equal(out.success, true);
  assert.equal(records[0].enabled, false);
  assert.equal(records[0].apiKey, '');
  assert.equal(broadcastCount, 4);
});
