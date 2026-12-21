import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { patchQaFixesMainSource } from '../scripts/patch-qa-fixes.mjs';

const require = createRequire(import.meta.url);
const {
  switchInactiveSessionProvider,
  classifyProviderHealth,
} = require('../src/main/extensions/session-provider-switch.cjs');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('switchInactiveSessionProvider persists provider/model on historical DB sessions without failing', () => {
  const updates = [];
  const emitted = [];
  let cacheInvalidated = false;

  const providers = {
    'claude-code': { id: 'claude-code', adapterType: 'claude-sdk', defaultModel: 'claude-opus-5-5' },
    'oai': { id: 'oai', adapterType: 'openai-api', defaultModel: 'deepseek-v4' },
  };
  const dbSessions = {
    's-hist': { id: 's-hist', providerId: 'oai', status: 'completed', config: { providerId: 'oai', model: 'deepseek-v4', workingDirectory: 'd:/work' } },
  };

  const host = {
    getDatabase: () => ({
      getSession: (id) => dbSessions[id] || null,
      getProvider: (id) => providers[id] || null,
      updateSession: (id, patch) => updates.push({ id, patch }),
    }),
    resolveProvider: (id) => providers[id] || null,
    emit: (event, sid, payload) => emitted.push({ event, sid, payload }),
    invalidateSessionsCache: () => { cacheInvalidated = true; },
  };

  const missing = switchInactiveSessionProvider(host, 'nope', 'claude-code', {});
  assert.equal(missing.success, false);
  assert.match(missing.error, /会话不存在/);

  const res = switchInactiveSessionProvider(host, 's-hist', 'claude-code', { model: 'claude-sonnet-4-6' });
  assert.equal(res.success, true);
  assert.equal(res.switchType, 'cross_adapter');
  assert.equal(res.model, 'claude-sonnet-4-6');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].patch.providerId, 'claude-code');
  assert.equal(updates[0].patch.config.model, 'claude-sonnet-4-6');
  assert.equal(updates[0].patch.config.workingDirectory, 'd:/work');
  assert.equal(emitted[0].event, 'session-init-data');
  assert.equal(cacheInvalidated, true);
});

test('classifyProviderHealth never marks a successful connection red due to slow reasoning latency', () => {
  assert.equal(classifyProviderHealth(true, 450), 'green');
  assert.equal(classifyProviderHealth(true, 2400), 'green');
  assert.equal(classifyProviderHealth(true, 5500), 'yellow');
  assert.equal(classifyProviderHealth(true, 12000), 'yellow');
  assert.equal(classifyProviderHealth(false, 200), 'red');
});

test('patchQaFixesMainSource is applied and idempotent in src/main/index.js', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes('/* shine-switch-provider-inactive */'));
  assert.ok(mainSrc.includes('/* shine-provider-health-threshold */'));
  assert.ok(mainSrc.includes('/* shine-allowed-powershell */'));
  assert.equal(patchQaFixesMainSource(mainSrc).changed, false);
});
