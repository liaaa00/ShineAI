import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

const requests = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  requests.push({
    method: req.method,
    path: url.pathname + url.search,
    auth: req.headers.authorization || '',
    xApiKey: req.headers['x-api-key'] || '',
    xGoogKey: req.headers['x-goog-api-key'] || ''
  });
  res.setHeader('Content-Type', 'application/json');

  if (url.pathname === '/claude/v1/models') {
    res.end(JSON.stringify({
      data: [{ id: 'claude-opus-4-6' }, { id: 'claude-sonnet-4-7-latest' }, { id: 'claude-haiku-4-6' }]
    }));
    return;
  }
  if (url.pathname === '/codex-relay/v1/models') {
    res.end(JSON.stringify({
      data: [{ id: 'gpt-6.3-pro-latest' }, { id: 'gpt-6-astra' }]
    }));
    return;
  }
  if (url.pathname === '/gemini-native/v1beta/models') {
    if (url.searchParams.get('pageToken') === 'p2') {
      res.end(JSON.stringify({ models: [{ name: 'models/gemini-3.0-pro' }] }));
      return;
    }
    res.end(JSON.stringify({
      models: [{ name: 'models/gemini-2.5-pro' }, { name: 'models/gemini-2.5-flash-lite' }],
      nextPageToken: 'p2'
    }));
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: 'Not found' }));
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const dataDir = path.join(root, '.test-data', `provider-fetch-smoke-${Date.now()}`);
let app;

try {
  const opened = await openIsolatedDevApp(dataDir, { auth: 19339, meeting: 18109 });
  app = opened.app;
  const page = opened.page;
  await page.waitForFunction(() => window.shineAI?.provider?.fetchModels, undefined, { timeout: 120000 });
  await completeOnboarding(page);

  // 1. IPC verification: custom codex-appserver fetches from configured URL even without API key on localhost
  const codexCustom = await page.evaluate(({ origin }) => window.shineAI.provider.fetchModels({
    adapterType: 'codex-appserver',
    apiBaseUrl: `${origin}/codex-relay`,
    apiKey: ''
  }), { origin });
  assert.equal(codexCustom.success, true, JSON.stringify(codexCustom));
  assert.deepEqual(codexCustom.models, ['gpt-6.3-pro-latest', 'gpt-6-astra']);

  // 2. IPC verification: codex-appserver without apiBaseUrl falls back to bundled CLI `codex debug models`
  const codexCli = await page.evaluate(() => window.shineAI.provider.fetchModels({ adapterType: 'codex-appserver' }));
  assert.equal(codexCli.success, true, JSON.stringify(codexCli));
  assert.equal(codexCli.endpoint, 'codex debug models');
  assert.ok(codexCli.models.includes('gpt-6.2-sol'));

  // 3. IPC verification: gemini-headless hits /v1beta/models, sends x-goog-api-key, follows nextPageToken & strips models/
  const geminiRes = await page.evaluate(({ origin }) => window.shineAI.provider.fetchModels({
    adapterType: 'gemini-headless',
    apiBaseUrl: `${origin}/gemini-native`,
    apiKey: 'AIza-local-fixture'
  }), { origin });
  assert.equal(geminiRes.success, true, JSON.stringify(geminiRes));
  assert.deepEqual(geminiRes.models, ['gemini-2.5-pro', 'gemini-2.5-flash-lite', 'gemini-3.0-pro']);
  const geminiReq = requests.find(r => r.path.startsWith('/gemini-native/v1beta/models'));
  assert.equal(geminiReq.xGoogKey, 'AIza-local-fixture');

  // 4. Real UI verification on Built-in Providers (Claude Code, Codex CLI, Gemini CLI)
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByText('全部设置', { exact: true }).click();
  await page.getByRole('button', { name: 'AI 模型', exact: true }).click();

  // Built-in Claude Code: fill URL & Key -> Fetch from URL -> Picker shows 新模型 on top -> Select new -> Apply
  await page.getByRole('button', { name: /Claude Code/ }).first().click();
  await page.locator('[data-provider-field="apiKey"]').fill('sk-ant-fixture');
  await page.locator('[data-provider-field="apiBaseUrl"]').fill(`${origin}/claude`);
  await page.getByRole('button', { name: '从 URL 获取', exact: true }).click();
  await page.getByTestId('fetch-models-picker').waitFor();
  await page.getByTestId('fetch-models-new-summary').waitFor();
  const badges = await page.getByTestId('fetch-models-new-badge').count();
  assert.equal(badges, 2);
  await page.getByTestId('fetch-models-picker-select-new').click();
  await page.getByTestId('fetch-models-picker-confirm').click();
  await page.locator('[data-testid="available-model-input"][value="claude-sonnet-4-7-latest"]').waitFor();
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await page.waitForTimeout(300);
  const claudeReq = requests.find(r => r.path === '/claude/v1/models');
  assert.equal(claudeReq.xApiKey, 'sk-ant-fixture');

  // Built-in Codex CLI: starts with CLI button when URL empty -> switches to URL button when URL is filled -> fetches from URL
  await page.getByRole('button', { name: /Codex CLI/ }).last().click();
  await page.getByRole('button', { name: '从 CLI 获取', exact: true }).waitFor();
  await page.locator('[data-provider-field="apiBaseUrl"]').fill(`${origin}/codex-relay/v1`);
  await page.locator('[data-provider-field="apiKey"]').fill('sk-codex-fixture');
  await page.getByRole('button', { name: '从 URL 获取', exact: true }).click();
  await page.getByTestId('fetch-models-picker').waitFor();
  await page.getByTestId('fetch-models-picker-select-new').click();
  await page.getByTestId('fetch-models-picker-confirm').click();
  await page.locator('[data-testid="available-model-input"][value="gpt-6.3-pro-latest"]').waitFor();
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await page.waitForTimeout(300);

  // Built-in Gemini CLI: shows Fetch from URL and pulls /v1beta/models
  await page.getByRole('button', { name: /Gemini CLI/ }).last().click();
  await page.locator('[data-provider-field="apiBaseUrl"]').fill(`${origin}/gemini-native`);
  await page.locator('[data-provider-field="apiKey"]').fill('AIza-ui-fixture');
  await page.getByRole('button', { name: '从 URL 获取', exact: true }).click();
  await page.getByTestId('fetch-models-picker').waitFor();
  await page.getByTestId('fetch-models-picker-select-new').click();
  await page.getByTestId('fetch-models-picker-confirm').click();
  await page.locator('[data-testid="available-model-input"][value="gemini-3.0-pro"]').waitFor();

  console.log(JSON.stringify({
    checks: {
      customCodexUrlFirst: true,
      codexCliFallback: true,
      geminiV1BetaPaginationAndPrefixStrip: true,
      builtinClaudeCodeUrlFetchAndNewPicker: true,
      builtinCodexUrlSwitchAndNewPicker: true,
      builtinGeminiUrlFetchAndNewPicker: true
    },
    httpRequests: requests.length
  }, null, 2));
} finally {
  if (app) await app.close();
  await new Promise(resolve => server.close(resolve));
}
