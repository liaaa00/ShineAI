'use strict';

// Allows switching provider/model on persisted historical or inactive sessions
// (`completed`, `terminated`, `error`, or not yet resumed into RAM after restart)
// instead of failing with "会话不存在" / "当前状态无法切换".

const INACTIVE_SWITCHABLE_STATUSES = new Set(['completed', 'terminated', 'error']);

function switchInactiveSessionProvider(host, sessionId, newProviderId, options = {}, activeSession = null) {
  const requestedModel = typeof options?.model === 'string' && options.model.trim() ? options.model.trim() : '';
  const db = typeof host?.getDatabase === 'function' ? host.getDatabase() : null;
  const persisted = activeSession || db?.getSession?.(sessionId) || null;
  if (!persisted) {
    return { success: false, switchType: 'same_adapter', error: '会话不存在' };
  }

  const targetProvider = typeof host?.resolveProvider === 'function' ? host.resolveProvider(newProviderId) : null;
  if (!targetProvider) {
    return { success: false, switchType: 'same_adapter', error: '目标 Provider 不存在' };
  }

  const prevProviderId = persisted.providerId || persisted.config?.providerId || '';
  const prevAdapter = activeSession?.provider?.adapterType || db?.getProvider?.(prevProviderId)?.adapterType || null;
  const switchType = prevAdapter && prevAdapter !== targetProvider.adapterType ? 'cross_adapter' : 'same_adapter';
  const resolvedModel = requestedModel || targetProvider.defaultModel || '';
  const prevConfig = persisted.config && typeof persisted.config === 'object' ? persisted.config : {};
  const nextConfig = {
    ...prevConfig,
    providerId: newProviderId,
    ...(resolvedModel ? { model: resolvedModel, builtinModelId: resolvedModel } : { builtinModelId: '' }),
  };

  if (activeSession) {
    activeSession.provider = targetProvider;
    activeSession.config = nextConfig;
  }

  db?.updateSession?.(sessionId, { providerId: newProviderId, config: nextConfig });

  try {
    host?.emit?.('session-init-data', sessionId, {
      model: resolvedModel,
      providerId: newProviderId,
      providerKeyId: nextConfig.providerKeyId,
      providerKeyHint: nextConfig.providerKeyHint,
      providerKeyBaseUrl: nextConfig.providerKeyBaseUrl,
    });
  } catch {}

  try {
    host?.invalidateSessionsCache?.(true);
  } catch {}

  return {
    success: true,
    switchType,
    model: resolvedModel,
    persistedOnly: !activeSession,
  };
}

function classifyProviderHealth(success, latencyMs) {
  if (!success) return 'red';
  return Number.isFinite(latencyMs) && latencyMs < 3000 ? 'green' : 'yellow';
}

module.exports = {
  INACTIVE_SWITCHABLE_STATUSES,
  switchInactiveSessionProvider,
  classifyProviderHealth,
};
