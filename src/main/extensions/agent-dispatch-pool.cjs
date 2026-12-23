'use strict';

/**
 * Unified runtime policy for the Sub-agent Dispatch Pool ("子 Agent 调度池").
 *
 * Rules:
 * 1. When a dispatch pool is configured (on the session config or globally in app_settings),
 *    subagents MUST use only the checked providers and (when restricted) checked models.
 * 2. When `model` is omitted (or inherited from the parent session while outside the
 *    checked model list), automatically choose an allowed model for the selected provider
 *    rather than silently escaping to an unchecked provider default or failing strictly.
 * 3. When the selected checked provider is unavailable (disabled, CLI/key missing, or
 *    quota-blocked), try other available checked providers in the pool first.
 * 4. ONLY when NONE of the checked providers in the dispatch pool are available, fall back
 *    to the parent (main) session's provider and model so tasks can still make progress.
 */

const { pickFastModelFromList, scoreFastModel } = require('./subagent-roles.cjs');

function uniqueStrings(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function normalizeAllowedModelsMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [key, val] of Object.entries(raw)) {
    const providerKey = String(key || '').trim();
    if (!providerKey || !Array.isArray(val)) continue;
    const models = uniqueStrings(val);
    if (models.length > 0) out[providerKey] = models;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function readGlobalPoolFromAppSettings(appSettings) {
  if (!appSettings || typeof appSettings !== 'object') {
    return { hasPreference: false, allowedAgentProviders: [], allowedAgentModels: null };
  }
  const parseProviders = (raw) => {
    if (Array.isArray(raw)) return uniqueStrings(raw);
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return uniqueStrings(parsed);
        if (parsed && typeof parsed === 'object') {
          return uniqueStrings(parsed.allowedAgentProviders || parsed.providerIds);
        }
      } catch {}
      return [];
    }
    if (raw && typeof raw === 'object') {
      return uniqueStrings(raw.allowedAgentProviders || raw.providerIds);
    }
    return [];
  };
  const parseModels = (raw) => {
    let obj = raw;
    if (typeof raw === 'string') {
      try { obj = JSON.parse(raw); } catch { return null; }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    return normalizeAllowedModelsMap(obj.allowedAgentModels);
  };
  if (Object.prototype.hasOwnProperty.call(appSettings, 'agent-dispatch-pool')) {
    const raw = appSettings['agent-dispatch-pool'];
    const providers = parseProviders(raw);
    const models = parseModels(raw);
    return {
      hasPreference: providers.length > 0,
      allowedAgentProviders: providers,
      allowedAgentModels: models,
    };
  }
  if (Object.prototype.hasOwnProperty.call(appSettings, 'new-session-allowed-agent-providers')) {
    const providers = parseProviders(appSettings['new-session-allowed-agent-providers']);
    return {
      hasPreference: providers.length > 0,
      allowedAgentProviders: providers,
      allowedAgentModels: null,
    };
  }
  return { hasPreference: false, allowedAgentProviders: [], allowedAgentModels: null };
}

/**
 * Returns the effective dispatch pool for a session, falling back live to the global
 * preference whenever the session config has not materialized `allowedAgentProviders`.
 */
function readEffectivePool(sessionConfig, globalPref) {
  const sessionProviders = uniqueStrings(sessionConfig?.allowedAgentProviders);
  if (sessionProviders.length > 0) {
    const models = normalizeAllowedModelsMap(sessionConfig?.allowedAgentModels);
    return {
      restricted: true,
      allowedAgentProviders: sessionProviders,
      allowedAgentModels: models,
      source: 'session',
    };
  }
  const globalProviders = globalPref?.hasPreference ? uniqueStrings(globalPref.allowedAgentProviders) : [];
  if (globalProviders.length > 0) {
    const models = normalizeAllowedModelsMap(globalPref?.allowedAgentModels);
    return {
      restricted: true,
      allowedAgentProviders: globalProviders,
      allowedAgentModels: models,
      source: 'global',
    };
  }
  return {
    restricted: false,
    allowedAgentProviders: [],
    allowedAgentModels: null,
    source: 'none',
  };
}

/**
 * Extracts the restricted model whitelist for `providerId`.
 * Supports the canonical `{ [providerId]: string[] }` map as well as a legacy `string[]`
 * array and optional provider-ID resolution aliases.
 */
function getAllowedModelsForProvider(allowedAgentModels, providerId, resolveProviderId) {
  if (!allowedAgentModels) return [];
  if (Array.isArray(allowedAgentModels)) return uniqueStrings(allowedAgentModels);
  if (typeof allowedAgentModels !== 'object') return [];
  const pid = String(providerId || '').trim();
  if (!pid) return [];
  if (Array.isArray(allowedAgentModels[pid])) {
    return uniqueStrings(allowedAgentModels[pid]);
  }
  if (typeof resolveProviderId === 'function') {
    const resolvedTarget = String(resolveProviderId(pid) || pid).trim();
    for (const [key, val] of Object.entries(allowedAgentModels)) {
      if (!Array.isArray(val)) continue;
      const resolvedKey = String(resolveProviderId(key) || key).trim();
      if (resolvedKey === resolvedTarget) return uniqueStrings(val);
    }
  }
  return [];
}

function isModelAllowedForProvider(providerId, model, allowedAgentModels, resolveProviderId) {
  const trimmedModel = typeof model === 'string' ? model.trim() : '';
  if (!trimmedModel) return true;
  const whitelist = getAllowedModelsForProvider(allowedAgentModels, providerId, resolveProviderId);
  if (whitelist.length === 0) return true;
  return whitelist.includes(trimmedModel);
}

/**
 * Picks the effective model for a subagent on `providerId` when `requestedModel` may be empty.
 * - If `requestedModel` was explicitly specified, returns it as-is for downstream validation.
 * - If `allowedAgentModels` restricts `providerId`, ensures an empty request (or a disallowed
 *   parent model on the same provider) resolves to an allowed model instead of escaping.
 */
function pickModelForProvider({
  requestedModel,
  parentProviderId,
  parentModel,
  providerId,
  providerDefaultModel,
  providerAvailableModels,
  allowedAgentModels,
  modelTier,
  resolveProviderId,
}) {
  const req = typeof requestedModel === 'string' ? requestedModel.trim() : '';
  if (req) return req;

  const pid = String(providerId || '').trim();
  const parentPid = String(parentProviderId || '').trim();
  const pModel = typeof parentModel === 'string' ? parentModel.trim() : '';
  const defModel = typeof providerDefaultModel === 'string' ? providerDefaultModel.trim() : '';
  const whitelist = getAllowedModelsForProvider(allowedAgentModels, pid, resolveProviderId);
  const avail = uniqueStrings(providerAvailableModels);

  // Fast-tier routing for lightweight `explore` / `verify` sub-agents:
  // Strictly searches inside allowed models (whitelist when restricted, else provider's known models).
  if (modelTier === 'fast') {
    const fastPool = whitelist.length > 0 ? whitelist : uniqueStrings([defModel, ...avail]);
    const fastHit = pickFastModelFromList(fastPool);
    if (fastHit) return fastHit;
  }

  if (whitelist.length > 0) {
    if (parentPid && parentPid === pid && pModel && whitelist.includes(pModel)) return pModel;
    if (defModel && whitelist.includes(defModel)) return defModel;
    return whitelist[0];
  }

  if (parentPid && parentPid === pid && pModel) return pModel;
  return undefined;
}

/**
 * Resolves the provider and model for a `spawn_agent` dispatch according to the user's
 * checked dispatch pool, with automatic fallback to the main session model ONLY when
 * every checked provider in the pool is unavailable.
 */
async function resolveSpawnRoute({
  requestedProviderId,
  requestedModel,
  explicitProvider,
  parentProviderId,
  parentModel,
  pool,
  modelTier = 'default',
  resolveProviderId = (id) => String(id || '').trim(),
  getProvider = () => null,
  isDisabled = () => false,
  isBlocked = () => false,
  isAvailable = async () => false,
}) {
  const resolveId = (raw) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    return String(resolveProviderId(trimmed) || trimmed).trim();
  };

  const checkUsable = async (pid) => {
    if (!pid) return { usable: false, provider: null, reason: 'missing' };
    const provider = getProvider(pid);
    if (!provider) return { usable: false, provider: null, reason: 'not_found' };
    if (isDisabled(provider)) return { usable: false, provider, reason: 'disabled' };
    if (isBlocked(pid)) return { usable: false, provider, reason: 'blocked' };
    const available = await isAvailable(provider);
    if (!available) return { usable: false, provider, reason: 'unavailable' };
    return { usable: true, provider, reason: 'ok' };
  };

  const parentPid = resolveId(parentProviderId);
  const cleanParentModel = typeof parentModel === 'string' ? parentModel.trim() : '';
  const cleanReqModel = typeof requestedModel === 'string' ? requestedModel.trim() : '';
  const reqPid = explicitProvider ? resolveId(requestedProviderId) : '';

  const poolProviders = pool?.restricted
    ? uniqueStrings(pool.allowedAgentProviders.map(resolveId))
    : [];

  if (pool?.restricted && poolProviders.length > 0) {
    // 1. If the caller explicitly requested a provider outside the checked pool,
    //    check if any checked provider is usable first; if yes, reject strictly.
    if (explicitProvider && !poolProviders.includes(reqPid)) {
      const checked = await Promise.all(poolProviders.map(async (pid) => ({ pid, st: await checkUsable(pid) })));
      const usablePool = checked.filter(({ st }) => st.usable).map(({ pid, st }) => ({ pid, provider: st.provider }));
      if (usablePool.length > 0) {
        return {
          ok: false,
          error: `Provider "${requestedProviderId || reqPid}" 不在当前勾选的子 Agent 调度池中。允许的服务商: ${poolProviders.join(', ')}。请使用勾选的服务商，或省略 provider 自动路由。`,
        };
      }
      // Every checked provider is unavailable -> fall back to main session model.
      if (parentPid) {
        const parentSt = await checkUsable(parentPid);
        if (parentSt.usable) {
          return {
            ok: true,
            providerId: parentPid,
            model: cleanParentModel || undefined,
            fallbackToParent: true,
            switchedFrom: reqPid || poolProviders[0],
            reason: 'all_checked_unavailable',
          };
        }
      }
      return {
        ok: false,
        error: `调度池中勾选的服务商（${poolProviders.join(', ')}）均不可用，且当前主会话服务商也不可用。请检查服务商配置或勾选其他可用服务商。`,
      };
    }

    // 2. Build ordered candidates strictly within the checked pool.
    const primaryPid = explicitProvider
      ? reqPid
      : (parentPid && poolProviders.includes(parentPid) ? parentPid : poolProviders[0]);
    const ordered = [primaryPid, ...poolProviders.filter((pid) => pid !== primaryPid)];

    const needsFastCrossCompare = modelTier === 'fast' && !explicitProvider && !cleanReqModel;
    if (needsFastCrossCompare) {
      const checked = await Promise.all(ordered.map(async (pid, idx) => ({ pid, idx, st: await checkUsable(pid) })));
      let bestFast = null;
      for (const entry of checked) {
        if (!entry.st.usable) continue;
        const wl = getAllowedModelsForProvider(pool.allowedAgentModels, entry.pid, resolveId);
        const candidates = wl.length > 0
          ? wl
          : uniqueStrings([entry.st.provider?.defaultModel, ...(entry.st.provider?.availableModels || [])]);
        const fastModel = pickFastModelFromList(candidates);
        if (!fastModel) continue;
        const score = scoreFastModel(fastModel) + (entry.idx === 0 ? 5 : 0);
        if (!bestFast || score > bestFast.score) {
          bestFast = { entry, fastModel, score };
        }
      }
      if (bestFast) {
        const isPrimary = bestFast.entry.idx === 0;
        return {
          ok: true,
          providerId: bestFast.entry.pid,
          model: bestFast.fastModel,
          fallbackToParent: false,
          switchedFrom: isPrimary ? undefined : primaryPid,
          reason: isPrimary ? 'pool_primary_fast' : 'pool_fast_tier',
        };
      }
      for (const { pid, idx, st } of checked) {
        if (!st.usable) continue;
        const isPrimary = idx === 0;
        const candidateReqModel = isPrimary ? cleanReqModel : '';
        const resolvedModel = pickModelForProvider({
          requestedModel: candidateReqModel,
          parentProviderId: parentPid,
          parentModel: cleanParentModel,
          providerId: pid,
          providerDefaultModel: st.provider?.defaultModel,
          providerAvailableModels: st.provider?.availableModels,
          allowedAgentModels: pool.allowedAgentModels,
          modelTier,
          resolveProviderId: resolveId,
        });
        return {
          ok: true,
          providerId: pid,
          model: resolvedModel,
          fallbackToParent: false,
          switchedFrom: isPrimary ? undefined : primaryPid,
          reason: isPrimary ? 'pool_primary' : 'pool_alternate',
        };
      }
    } else {
      // Launch probes in parallel for fast failover, but await in priority order so a healthy
      // primary returns immediately without waiting for slow/unreachable fallback providers.
      const probes = ordered.map((pid) => Promise.resolve().then(() => checkUsable(pid)));
      for (let idx = 0; idx < ordered.length; idx++) {
        const pid = ordered[idx];
        const st = await probes[idx];
        if (!st.usable) continue;
        const isPrimary = idx === 0;
        const candidateReqModel = isPrimary ? cleanReqModel : '';
        const resolvedModel = pickModelForProvider({
          requestedModel: candidateReqModel,
          parentProviderId: parentPid,
          parentModel: cleanParentModel,
          providerId: pid,
          providerDefaultModel: st.provider?.defaultModel,
          providerAvailableModels: st.provider?.availableModels,
          allowedAgentModels: pool.allowedAgentModels,
          modelTier,
          resolveProviderId: resolveId,
        });
        return {
          ok: true,
          providerId: pid,
          model: resolvedModel,
          fallbackToParent: false,
          switchedFrom: isPrimary ? undefined : primaryPid,
          reason: isPrimary ? 'pool_primary' : 'pool_alternate',
        };
      }
    }

    // 3. No checked provider in the dispatch pool is usable -> fall back to main session.
    if (parentPid) {
      const parentSt = await checkUsable(parentPid);
      if (parentSt.usable) {
        return {
          ok: true,
          providerId: parentPid,
          model: cleanParentModel || undefined,
          fallbackToParent: true,
          switchedFrom: primaryPid,
          reason: 'all_checked_unavailable',
        };
      }
    }

    return {
      ok: false,
      error: `调度池中勾选的服务商（${poolProviders.join(', ')}）均不可用，且当前主会话服务商${parentPid ? `（${parentPid}）` : ''}也不可用。请检查服务商配置或勾选其他可用服务商。`,
    };
  }

  // Unrestricted (no dispatch pool saved yet):
  return { ok: true, unrestricted: true };
}

module.exports = {
  uniqueStrings,
  normalizeAllowedModelsMap,
  readGlobalPoolFromAppSettings,
  readEffectivePool,
  getAllowedModelsForProvider,
  isModelAllowedForProvider,
  pickModelForProvider,
  resolveSpawnRoute,
};
