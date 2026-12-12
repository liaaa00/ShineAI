export const CLI_FETCH_MODEL_ADAPTERS = [
  'cursor-acp',
  'grok-acp',
  'mimo-acp',
  'codex-appserver'
];

export const URL_FETCH_MODEL_ADAPTERS = [
  'openai-api',
  'claude-sdk',
  'codex-appserver',
  'gemini-headless',
  'grok-acp'
];

export function hasNonEmptyText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isCliFetchModelsAdapter(adapterType) {
  return CLI_FETCH_MODEL_ADAPTERS.includes(String(adapterType || '').trim().toLowerCase());
}

/**
 * Determine whether the UI should fetch models from an HTTP URL (`'url'`) or local CLI (`'cli'`).
 * Whenever apiBaseUrl is filled on codex-appserver / grok-acp, prefer fetching from the configured URL.
 */
export function resolveFetchMode(adapterType, { apiBaseUrl } = {}) {
  const normalized = String(adapterType || '').trim().toLowerCase();
  if (normalized === 'cursor-acp' || normalized === 'mimo-acp') return 'cli';
  if (normalized === 'codex-appserver' || normalized === 'grok-acp') {
    return hasNonEmptyText(apiBaseUrl) ? 'url' : 'cli';
  }
  return 'url';
}

export function canProviderFetchModels({ isReadonlyProvider, adapterType }) {
  if (isReadonlyProvider) return false;
  const normalized = String(adapterType || '').trim().toLowerCase();
  return CLI_FETCH_MODEL_ADAPTERS.includes(normalized) || URL_FETCH_MODEL_ADAPTERS.includes(normalized);
}

export function isLocalEndpointUrl(rawUrl) {
  try {
    const host = new URL(String(rawUrl || '').trim()).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Put newly discovered models first in the picker while preserving relative order inside each group.
 */
export function partitionFetchedModels(fetched, existing) {
  const seen = new Set();
  const uniqueFetched = [];
  for (const item of Array.isArray(fetched) ? fetched : []) {
    const id = typeof item === 'string' ? item.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    uniqueFetched.push(id);
  }
  const existingSet = new Set(
    (Array.isArray(existing) ? existing : [])
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean)
  );
  const newModels = [];
  const existingModels = [];
  for (const id of uniqueFetched) {
    if (existingSet.has(id)) existingModels.push(id);
    else newModels.push(id);
  }
  return {
    ordered: [...newModels, ...existingModels],
    newModels,
    existingModels
  };
}

export function addModelsToSelection(currentSelected, modelsToAdd) {
  const next = new Set(currentSelected);
  for (const id of Array.isArray(modelsToAdd) ? modelsToAdd : []) {
    if (typeof id === 'string' && id.trim()) next.add(id.trim());
  }
  return next;
}
