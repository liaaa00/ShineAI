const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeProviderDefaults, filterVisibleProviders, isHiddenBuiltinProvider } = require('../src/main/extensions/provider-defaults.cjs');
test('fresh local defaults enable bundled Claude Code and Codex CLI, keep official cloud off, and preserve subsequent choices', () => {
  const settings = {}, changes = [];
  const db = { getAppSettings: () => settings, updateProvider: (id, patch) => changes.push([id, patch]), updateAppSetting: (key, value) => settings[key] = value };
  initializeProviderDefaults(db, null, () => false, () => undefined);
  assert.deepEqual(changes, [['claudeops-builtin', { enabled: false }], ['claude-code', { enabled: true }], ['codex', { enabled: true }]]);
  initializeProviderDefaults(db, null, () => true, () => 'gpt-6-astra');
  assert.equal(changes.length, 3);
});
test('fresh local defaults pick up configured Codex model when present', () => {
  const settings = {}, changes = [];
  const db = { getAppSettings: () => settings, updateProvider: (id, patch) => changes.push([id, patch]), updateAppSetting: (key, value) => settings[key] = value };
  initializeProviderDefaults(db, null, () => true, () => 'gpt-6-astra');
  assert.deepEqual(changes, [['claudeops-builtin', { enabled: false }], ['claude-code', { enabled: true }], ['codex', { enabled: true, defaultModel: 'gpt-6-astra' }]]);
});
test('real hosted login keeps hosted provider configuration', () => {
  let updates = 0;
  const db = { getAppSettings: () => ({}), updateProvider: () => updates++, updateAppSetting: () => {} };
  initializeProviderDefaults(db, { getUserInfo: () => ({ id:'real-user' }) }, () => true);
  assert.equal(updates, 0);
});
test('filterVisibleProviders removes built-in gemini-cli while preserving custom Gemini providers', () => {
  const list = [
    { id: 'claude-code', isBuiltin: true },
    { id: 'gemini-cli', isBuiltin: true },
    { id: 'custom-gemini', isBuiltin: false, name: 'My Gemini API' },
    { id: 'codex', isBuiltin: true },
  ];
  assert.equal(isHiddenBuiltinProvider(list[1]), true);
  assert.equal(isHiddenBuiltinProvider(list[2]), false);
  assert.deepEqual(filterVisibleProviders(list).map(p => p.id), ['claude-code', 'custom-gemini', 'codex']);
});
