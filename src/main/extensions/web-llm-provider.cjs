'use strict';

/**
 * Syncs configured Web LLM sites into the builtin `web-llm` provider row in `ai_providers`.
 * Kept free of Electron top-level imports so unit tests can run in plain Node.
 */
function syncWebLlmProvider(database, storePath, driver, notify) {
  if (!database || !storePath || !driver) {
    return { enabled: false, availableModels: [], defaultModel: '' };
  }
  const store = driver.readStore(storePath) || {};
  const enabledSites = (Array.isArray(store.sites) ? store.sites : []).filter(site => site && site.enabled !== false);
  const defaultSite = driver.pickDefaultSite(store) || enabledSites[0] || null;
  const availableModels = enabledSites.map(site => site.id).filter(Boolean);
  const defaultModel = defaultSite?.id || availableModels[0] || '';
  const shouldEnable = Boolean(store.enabled && store.riskAcknowledgedAt && enabledSites.length > 0);
  const existing = database.getProvider?.('web-llm');
  if (existing) {
    database.updateProvider?.('web-llm', {
      name: existing.name || '网页大模型',
      command: '',
      adapterType: 'web-llm',
      enabled: shouldEnable,
      availableModels,
      defaultModel
    });
  } else if (shouldEnable || (Array.isArray(store.sites) && store.sites.length > 0)) {
    const basePayload = {
      id: 'web-llm',
      command: '',
      enabled: shouldEnable,
      adapterType: 'web-llm',
      availableModels,
      defaultModel,
      icon: 'globe',
      promptPassMode: 'none',
      sessionIdDetection: 'none'
    };
    try {
      database.createProvider?.({ ...basePayload, name: '网页大模型' });
    } catch {
      database.createProvider?.({ ...basePayload, name: '网页大模型 (Web LLM)' });
    }
    try {
      database.getDb?.()?.prepare?.("UPDATE ai_providers SET is_builtin = 1 WHERE id = 'web-llm'").run();
    } catch {}
  }
  if (typeof notify === 'function') {
    try {
      notify({ enabled: shouldEnable, availableModels, defaultModel });
    } catch {}
  }
  return { enabled: shouldEnable, availableModels, defaultModel };
}

module.exports = { syncWebLlmProvider };
