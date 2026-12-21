import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  patchAgentDispatchPoolMainSource,
  patchAgentDispatchPoolRendererSource,
} from '../scripts/patch-agent-dispatch-pool.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {
  readGlobalPoolFromAppSettings,
  readEffectivePool,
  isModelAllowedForProvider,
  pickModelForProvider,
  resolveSpawnRoute,
} = require('../src/main/extensions/agent-dispatch-pool.cjs');
const { assertRoute } = require('../src/main/extensions/session-collaboration.cjs');

test('readEffectivePool falls back live to global app_settings when session config lacks pool', () => {
  const globalPref = readGlobalPoolFromAppSettings({
    'agent-dispatch-pool': JSON.stringify({
      allowedAgentProviders: ['claude-code', 'codex'],
      allowedAgentModels: { 'claude-code': ['claude-haiku-4-5-20251001'] },
    }),
  });
  assert.equal(globalPref.hasPreference, true);
  assert.deepEqual(globalPref.allowedAgentProviders, ['claude-code', 'codex']);
  assert.deepEqual(globalPref.allowedAgentModels, { 'claude-code': ['claude-haiku-4-5-20251001'] });

  const fromGlobal = readEffectivePool({ sessionMode: 'normal' }, globalPref);
  assert.equal(fromGlobal.restricted, true);
  assert.equal(fromGlobal.source, 'global');
  assert.deepEqual(fromGlobal.allowedAgentProviders, ['claude-code', 'codex']);
  assert.deepEqual(fromGlobal.allowedAgentModels, { 'claude-code': ['claude-haiku-4-5-20251001'] });

  const fromSession = readEffectivePool({
    allowedAgentProviders: ['codex'],
    allowedAgentModels: { codex: ['gpt-6.2-sol'] },
  }, globalPref);
  assert.equal(fromSession.source, 'session');
  assert.deepEqual(fromSession.allowedAgentProviders, ['codex']);
  assert.deepEqual(fromSession.allowedAgentModels, { codex: ['gpt-6.2-sol'] });
});

test('pickModelForProvider selects checked whitelist model when omitted or when parent model is disallowed', () => {
  const allowedAgentModels = {
    'claude-code': ['claude-haiku-4-5-20251001'],
    codex: ['gpt-6.2-sol', 'gpt-6.3-astra'],
  };

  // Omitted model with whitelist whose default is NOT in whitelist -> picks whitelist[0]
  assert.equal(
    pickModelForProvider({
      requestedModel: '',
      parentProviderId: 'guomo',
      parentModel: 'deepseek-v4',
      providerId: 'claude-code',
      providerDefaultModel: 'claude-opus-5-5',
      allowedAgentModels,
    }),
    'claude-haiku-4-5-20251001',
  );

  // Same provider as parent, but parent's model is NOT in whitelist -> picks whitelist[0] (no crash)
  assert.equal(
    pickModelForProvider({
      requestedModel: '',
      parentProviderId: 'claude-code',
      parentModel: 'claude-opus-5-5',
      providerId: 'claude-code',
      providerDefaultModel: 'claude-opus-5-5',
      allowedAgentModels,
    }),
    'claude-haiku-4-5-20251001',
  );

  // Same provider as parent and parent's model IS in whitelist -> keeps parent's model
  assert.equal(
    pickModelForProvider({
      requestedModel: '',
      parentProviderId: 'codex',
      parentModel: 'gpt-6.3-astra',
      providerId: 'codex',
      providerDefaultModel: 'gpt-6.2-sol',
      allowedAgentModels,
    }),
    'gpt-6.3-astra',
  );

  // Provider default IS in whitelist when parent uses different provider -> uses default
  assert.equal(
    pickModelForProvider({
      requestedModel: '',
      parentProviderId: 'guomo',
      parentModel: 'deepseek-v4',
      providerId: 'codex',
      providerDefaultModel: 'gpt-6.3-astra',
      allowedAgentModels,
    }),
    'gpt-6.3-astra',
  );
});

test('resolveSpawnRoute enforces checked pool, fails over within pool, and falls back to main session only when all checked are unavailable', async () => {
  const providers = {
    'claude-code': { id: 'claude-code', defaultModel: 'claude-opus-5-5', enabled: true },
    codex: { id: 'codex', defaultModel: 'gpt-6.3-astra', enabled: true },
    guomo: { id: 'guomo', defaultModel: 'deepseek-v4', enabled: true },
  };
  let available = new Set(['claude-code', 'codex', 'guomo']);
  let blocked = new Set();

  const run = (overrides = {}) => resolveSpawnRoute({
    requestedProviderId: '',
    requestedModel: '',
    explicitProvider: false,
    parentProviderId: 'guomo',
    parentModel: 'deepseek-v4-flash',
    pool: {
      restricted: true,
      allowedAgentProviders: ['claude-code', 'codex'],
      allowedAgentModels: {
        'claude-code': ['claude-haiku-4-5-20251001'],
        codex: ['gpt-6.2-sol'],
      },
    },
    getProvider: (id) => providers[id] || null,
    isDisabled: (p) => !p.enabled,
    isBlocked: (id) => blocked.has(id),
    isAvailable: async (p) => available.has(p.id),
    ...overrides,
  });

  // 1. Only checked provider/model is used even though parent is guomo
  const r1 = await run();
  assert.equal(r1.ok, true);
  assert.equal(r1.providerId, 'claude-code');
  assert.equal(r1.model, 'claude-haiku-4-5-20251001');
  assert.equal(r1.fallbackToParent, false);

  // 2. Explicit unchecked provider is rejected while checked providers are usable
  const r2 = await run({ requestedProviderId: 'guomo', explicitProvider: true });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /不在当前勾选的子 Agent 调度池中/);

  // 3. When first checked provider is blocked/unavailable, fails over to second checked provider + its checked model
  blocked = new Set(['claude-code']);
  const r3 = await run();
  assert.equal(r3.ok, true);
  assert.equal(r3.providerId, 'codex');
  assert.equal(r3.model, 'gpt-6.2-sol');
  assert.equal(r3.fallbackToParent, false);
  assert.equal(r3.switchedFrom, 'claude-code');

  // 4. When ALL checked providers are unavailable, falls back to main session provider + model
  available = new Set(['guomo']);
  blocked = new Set();
  const r4 = await run();
  assert.equal(r4.ok, true);
  assert.equal(r4.providerId, 'guomo');
  assert.equal(r4.model, 'deepseek-v4-flash');
  assert.equal(r4.fallbackToParent, true);

  // 5. Even explicit request for a checked provider falls back to main session if all checked are unavailable
  const r5 = await run({ requestedProviderId: 'claude-code', explicitProvider: true });
  assert.equal(r5.ok, true);
  assert.equal(r5.providerId, 'guomo');
  assert.equal(r5.model, 'deepseek-v4-flash');
  assert.equal(r5.fallbackToParent, true);

  // 6. Both checked pool and main session unavailable -> clear error
  available = new Set();
  const r6 = await run();
  assert.equal(r6.ok, false);
  assert.match(r6.error, /均不可用/);
});

test('session-collaboration assertRoute validates Record<string, string[]> allowedAgentModels and honors fallbackToParent', () => {
  const manager = {
    isProviderAllowedForSession: (pid, allowed) => {
      if (!Array.isArray(allowed) || allowed.length === 0) return { unrestricted: true, allowed: true };
      return { unrestricted: false, allowed: allowed.includes(pid) };
    },
  };
  const scope = {
    branch: [{
      allowedAgentProviders: ['claude-code'],
      allowedAgentModels: { 'claude-code': ['claude-haiku-4-5-20251001'] },
    }],
  };

  assert.equal(isModelAllowedForProvider('claude-code', 'claude-haiku-4-5-20251001', scope.branch[0].allowedAgentModels), true);
  assert.equal(isModelAllowedForProvider('claude-code', 'claude-opus-5-5', scope.branch[0].allowedAgentModels), false);

  assert.doesNotThrow(() => assertRoute(manager, scope, 'claude-code', 'claude-haiku-4-5-20251001'));
  assert.throws(() => assertRoute(manager, scope, 'claude-code', 'claude-opus-5-5'), /子智能体模型不在此会话的允许列表中/);
  assert.throws(() => assertRoute(manager, scope, 'guomo', 'deepseek-v4'), /子智能体服务商不在此会话的允许列表中/);
  assert.doesNotThrow(() => assertRoute(manager, scope, 'guomo', 'deepseek-v4', { fallbackToParent: true }));
});

test('dispatch pool main and renderer patches are applied and idempotent', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes('/* shine-dispatch-pool-we */'));
  assert.ok(mainSrc.includes('/* shine-dispatch-pool-mcp-route */'));
  assert.equal(patchAgentDispatchPoolMainSource(mainSrc).changed, false);

  const renSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(renSrc.includes('/* shine-dispatch-pool-init */'));
  assert.ok(renSrc.includes('/* shine-dispatch-pool-panel */'));
  assert.equal(patchAgentDispatchPoolRendererSource(renSrc).changed, false);
});
