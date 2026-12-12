import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import {
  canProviderFetchModels,
  resolveFetchMode,
  isCliFetchModelsAdapter,
  isLocalEndpointUrl,
  partitionFetchedModels,
  addModelsToSelection
} from '../src/renderer/assets/dev-provider-fetch.mjs';

const require = createRequire(import.meta.url);
const mainFetch = require('../src/main/extensions/provider-model-fetch.cjs');

test('shouldRunCliFetch prefers URL whenever custom or relay apiBaseUrl is set on codex/grok', () => {
  assert.equal(mainFetch.shouldRunCliFetch({ adapterType: 'codex-appserver', apiBaseUrl: '' }), true);
  assert.equal(mainFetch.shouldRunCliFetch({ adapterType: 'codex-appserver', apiBaseUrl: 'https://relay.example.com/v1' }), false);
  assert.equal(mainFetch.shouldRunCliFetch({ adapterType: 'grok-acp', apiBaseUrl: '' }), true);
  assert.equal(mainFetch.shouldRunCliFetch({ adapterType: 'grok-acp', apiBaseUrl: 'https://api.x.ai/v1' }), false);
  assert.equal(mainFetch.shouldRunCliFetch({ adapterType: 'cursor-acp', apiBaseUrl: 'https://ignored.example.com' }), true);
  assert.equal(mainFetch.shouldRunCliFetch({ adapterType: 'mimo-acp', apiBaseUrl: '' }), true);
  assert.equal(mainFetch.shouldRunCliFetch({ adapterType: 'claude-sdk', apiBaseUrl: '' }), false);
  assert.equal(mainFetch.shouldRunCliFetch({ adapterType: 'gemini-headless', apiBaseUrl: '' }), false);
});

test('buildModelsEndpoints handles OpenAI, Anthropic, explicit version segments, and Google Gemini paths', () => {
  assert.deepEqual(
    mainFetch.buildModelsEndpoints('https://api.openai.com', 'codex-appserver'),
    ['https://api.openai.com/v1/models', 'https://api.openai.com/models']
  );
  assert.deepEqual(
    mainFetch.buildModelsEndpoints('https://relay.example.com/v1', 'codex-appserver'),
    ['https://relay.example.com/v1/models']
  );
  assert.deepEqual(
    mainFetch.buildModelsEndpoints('https://generativelanguage.googleapis.com', 'gemini-headless'),
    [
      'https://generativelanguage.googleapis.com/v1beta/models',
      'https://generativelanguage.googleapis.com/v1/models',
      'https://generativelanguage.googleapis.com/models'
    ]
  );
  assert.deepEqual(
    mainFetch.buildModelsEndpoints('https://generativelanguage.googleapis.com/v1beta', 'gemini-headless'),
    ['https://generativelanguage.googleapis.com/v1beta/models']
  );
  assert.deepEqual(
    mainFetch.buildModelsEndpoints('https://generativelanguage.googleapis.com/v1beta/openai', 'openai-api'),
    ['https://generativelanguage.googleapis.com/v1beta/openai/models']
  );
  assert.deepEqual(
    mainFetch.buildModelsEndpoints('https://relay.example.com', 'gemini-headless'),
    [
      'https://relay.example.com/v1/models',
      'https://relay.example.com/v1beta/models',
      'https://relay.example.com/models'
    ]
  );
});

test('buildModelFetchHeaders uses x-goog-api-key without Bearer conflict on native Gemini host', () => {
  const nativeGemini = mainFetch.buildModelFetchHeaders(
    'https://generativelanguage.googleapis.com/v1beta/models',
    'AIzaTestKey123',
    'gemini-headless'
  );
  assert.equal(nativeGemini['x-goog-api-key'], 'AIzaTestKey123');
  assert.equal(nativeGemini.Authorization, undefined);

  const oauthGemini = mainFetch.buildModelFetchHeaders(
    'https://generativelanguage.googleapis.com/v1beta/models',
    'ya29.oauth-token',
    'gemini-headless'
  );
  assert.equal(oauthGemini.Authorization, 'Bearer ya29.oauth-token');
  assert.equal(oauthGemini['x-goog-api-key'], undefined);

  const googleOpenAiCompat = mainFetch.buildModelFetchHeaders(
    'https://generativelanguage.googleapis.com/v1beta/openai/models',
    'AIzaTestKey123',
    'openai-api'
  );
  assert.equal(googleOpenAiCompat.Authorization, 'Bearer AIzaTestKey123');

  const anthropic = mainFetch.buildModelFetchHeaders(
    'https://api.anthropic.com/v1/models',
    'sk-ant-test',
    'claude-sdk'
  );
  assert.equal(anthropic['x-api-key'], 'sk-ant-test');
  assert.equal(anthropic['anthropic-version'], '2023-06-01');
});

test('parseModelsPayload strips Gemini models/ prefix and deduplicates preserving order', () => {
  const models = mainFetch.parseModelsPayload({
    models: [
      { name: 'models/gemini-2.5-pro' },
      { name: 'models/gemini-2.5-flash' },
      { name: 'models/gemini-2.5-pro' }
    ]
  }, { endpoint: 'https://generativelanguage.googleapis.com/v1beta/models' });
  assert.deepEqual(models, ['gemini-2.5-pro', 'gemini-2.5-flash']);
});

test('fetchModelsEndpoint follows nextPageToken pagination over local HTTP server', async () => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/v1beta/models' && !url.searchParams.get('pageToken')) {
      res.end(JSON.stringify({
        models: [{ name: 'models/gemini-2.5-flash' }, { name: 'models/gemini-2.5-pro' }],
        nextPageToken: 'page-2'
      }));
      return;
    }
    if (url.pathname === '/v1beta/models' && url.searchParams.get('pageToken') === 'page-2') {
      res.end(JSON.stringify({
        models: [{ name: 'models/gemini-3-pro-preview' }]
      }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not found' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    assert.equal(mainFetch.isLocalHostUrl(base), true);
    const endpoints = mainFetch.buildModelsEndpoints(base, 'gemini-headless');
    const endpoint = endpoints.find(item => item.endsWith('/v1beta/models'));
    const models = await mainFetch.fetchModelsEndpoint({
      endpoint,
      headers: mainFetch.buildModelFetchHeaders(endpoint, 'AIzaDemo', 'gemini-headless'),
      apiKey: 'AIzaDemo'
    });
    assert.deepEqual(models, ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-3-pro-preview']);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('renderer helpers enable fetch for builtin/custom adapters and prioritize URL over CLI', () => {
  assert.equal(canProviderFetchModels({ isReadonlyProvider: false, adapterType: 'claude-sdk' }), true);
  assert.equal(canProviderFetchModels({ isReadonlyProvider: false, adapterType: 'gemini-headless' }), true);
  assert.equal(canProviderFetchModels({ isReadonlyProvider: false, adapterType: 'codex-appserver' }), true);
  assert.equal(canProviderFetchModels({ isReadonlyProvider: true, adapterType: 'openai-api' }), false);
  assert.equal(canProviderFetchModels({ isReadonlyProvider: false, adapterType: 'kimi-acp' }), false);

  assert.equal(isCliFetchModelsAdapter('codex-appserver'), true);
  assert.equal(resolveFetchMode('codex-appserver', { apiBaseUrl: '' }), 'cli');
  assert.equal(resolveFetchMode('codex-appserver', { apiBaseUrl: 'https://relay.example.com/v1' }), 'url');
  assert.equal(resolveFetchMode('grok-acp', { apiBaseUrl: 'https://api.x.ai/v1' }), 'url');
  assert.equal(resolveFetchMode('claude-sdk', { apiBaseUrl: '' }), 'url');
  assert.equal(isLocalEndpointUrl('http://127.0.0.1:11434'), true);
  assert.equal(isLocalEndpointUrl('https://api.openai.com'), false);
});

test('partitionFetchedModels puts new models at top and addModelsToSelection preserves existing choices', () => {
  const { ordered, newModels, existingModels } = partitionFetchedModels(
    ['old-a', 'new-1', 'old-b', 'new-2', 'new-1'],
    ['old-a', 'old-b']
  );
  assert.deepEqual(newModels, ['new-1', 'new-2']);
  assert.deepEqual(existingModels, ['old-a', 'old-b']);
  assert.deepEqual(ordered, ['new-1', 'new-2', 'old-a', 'old-b']);

  const selected = addModelsToSelection(new Set(['old-a']), newModels);
  assert.deepEqual([...selected], ['old-a', 'new-1', 'new-2']);
});
