'use strict';

const CLI_FETCH_ONLY_ADAPTERS = new Set(['cursor-acp', 'mimo-acp']);
const CLI_OR_URL_ADAPTERS = new Set(['codex-appserver', 'grok-acp']);
const GOOGLE_GEMINI_HOST = 'generativelanguage.googleapis.com';

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeAdapterType(adapterType) {
  return String(adapterType || '').trim().toLowerCase();
}

function isGeminiAdapter(adapterType) {
  return normalizeAdapterType(adapterType) === 'gemini-headless';
}

function isAnthropicTarget(urlOrEndpoint, adapterType) {
  const normalizedAdapter = normalizeAdapterType(adapterType);
  const lower = String(urlOrEndpoint || '').toLowerCase();
  return normalizedAdapter === 'claude-sdk' || lower.includes('anthropic') || lower.includes('claude');
}

function isGoogleGeminiHost(urlOrEndpoint) {
  try {
    return new URL(String(urlOrEndpoint || '').trim()).hostname.toLowerCase() === GOOGLE_GEMINI_HOST;
  } catch {
    return String(urlOrEndpoint || '').toLowerCase().includes(GOOGLE_GEMINI_HOST);
  }
}

function isLocalHostUrl(rawUrl) {
  try {
    const host = new URL(String(rawUrl || '').trim()).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Determine whether model fetching should execute a local CLI command instead of HTTP /models.
 * When a user configures a custom/relay API Base URL on codex-appserver or grok-acp, HTTP URL fetch
 * takes precedence so newly added or relayed models are not shadowed by stale local CLI catalogs.
 */
function shouldRunCliFetch({ apiBaseUrl, adapterType } = {}) {
  const adapter = normalizeAdapterType(adapterType);
  if (CLI_FETCH_ONLY_ADAPTERS.has(adapter)) return true;
  if (CLI_OR_URL_ADAPTERS.has(adapter)) return !hasText(apiBaseUrl);
  return false;
}

function normalizeBaseUrl(rawUrl) {
  const url = new URL(String(rawUrl || '').trim());
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Invalid API Base URL. Please include http:// or https://');
  }
  url.search = '';
  url.hash = '';
  url.username = '';
  url.password = '';
  return url.toString().replace(/\/+$/, '');
}

/**
 * Build candidate /models endpoints for OpenAI, Anthropic, and Gemini APIs.
 * Supports bare origins, explicit version segments (v1, v1beta, v1alpha), and /openai compat paths.
 */
function buildModelsEndpoints(baseUrl, adapterType) {
  const parsed = new URL(baseUrl);
  const segments = parsed.pathname.split('/').filter(Boolean).map(s => s.toLowerCase());
  const candidates = [];
  const push = (value) => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };

  if (segments[segments.length - 1] === 'models') {
    push(baseUrl);
    return candidates;
  }

  const hasVersionSegment = segments.some(seg => /^v\d+(?:alpha|beta)?$/i.test(seg));
  if (hasVersionSegment) {
    push(`${baseUrl}/models`);
    return candidates;
  }

  const googleHost = isGoogleGeminiHost(baseUrl);
  const gemini = isGeminiAdapter(adapterType) || googleHost;
  const openAiCompat = segments.includes('openai');

  if (gemini && !openAiCompat) {
    if (googleHost) {
      push(`${baseUrl}/v1beta/models`);
      push(`${baseUrl}/v1/models`);
      push(`${baseUrl}/models`);
    } else {
      push(`${baseUrl}/v1/models`);
      push(`${baseUrl}/v1beta/models`);
      push(`${baseUrl}/models`);
    }
    return candidates;
  }

  push(`${baseUrl}/v1/models`);
  push(`${baseUrl}/models`);
  return candidates;
}

/**
 * Build per-endpoint auth headers without sending conflicting Bearer headers to native Google API keys.
 */
function buildModelFetchHeaders(urlOrEndpoint, apiKey, adapterType) {
  const headers = { Accept: 'application/json' };
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key) return headers;

  const googleHost = isGoogleGeminiHost(urlOrEndpoint);
  let openAiCompatPath = false;
  try {
    openAiCompatPath = new URL(urlOrEndpoint).pathname.toLowerCase().includes('/openai');
  } catch {}

  if (googleHost && !openAiCompatPath) {
    if (/^ya29\./i.test(key)) {
      headers.Authorization = `Bearer ${key}`;
    } else {
      headers['x-goog-api-key'] = key;
    }
    return headers;
  }

  headers.Authorization = `Bearer ${key}`;
  if (isAnthropicTarget(urlOrEndpoint, adapterType)) {
    headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
  }
  if (isGeminiAdapter(adapterType) && !openAiCompatPath) {
    headers['x-goog-api-key'] = key;
  }
  return headers;
}

/**
 * Extract unique model IDs from OpenAI (`{ data }`), Gemini (`{ models }`), or array payloads.
 */
function parseModelsPayload(payload, { endpoint } = {}) {
  const items = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.models)
      ? payload.models
      : Array.isArray(payload)
        ? payload
        : [];
  const googleHost = endpoint ? isGoogleGeminiHost(endpoint) : false;
  const seen = new Set();
  const out = [];

  for (const item of items) {
    let rawId = '';
    let fromGeminiName = false;
    if (typeof item === 'string') {
      rawId = item;
    } else if (item && typeof item === 'object') {
      if (typeof item.id === 'string' && item.id.trim()) {
        rawId = item.id;
      } else if (typeof item.slug === 'string' && item.slug.trim()) {
        rawId = item.slug;
      } else if (typeof item.name === 'string' && item.name.trim()) {
        rawId = item.name;
        fromGeminiName = true;
      }
    }
    let id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id) continue;
    if ((fromGeminiName || googleHost) && id.startsWith('models/')) {
      id = id.slice('models/'.length).trim();
    }
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function appendPageToken(endpoint, pageToken) {
  const url = new URL(endpoint);
  url.searchParams.set('pageToken', pageToken);
  return url.toString();
}

function formatHttpStatusError(status, detail) {
  const suffix = detail ? `: ${detail}` : '';
  if (status === 401) return `Authentication failed (401). Check API Key${suffix}`;
  if (status === 403) return `Permission denied (403)${suffix}`;
  if (status === 404) return `Models endpoint not found (404)${suffix}`;
  if (status === 429) return `Rate limited (429)${suffix}`;
  return `Request failed (${status})${suffix}`;
}

async function readErrorDetail(response, apiKey, redact) {
  let detail = '';
  try {
    const json = await response.json();
    detail = typeof json?.error === 'string'
      ? json.error
      : json?.error?.message
        ? json.error.message
        : json?.message
          ? json.message
          : JSON.stringify(json);
  } catch {
    try {
      detail = await response.text();
    } catch {
      detail = '';
    }
  }
  return redact(String(detail || '').slice(0, 500), apiKey);
}

/**
 * Fetch available model IDs from a single endpoint, following nextPageToken when present (e.g. Gemini).
 */
async function fetchModelsEndpoint({
  endpoint,
  headers,
  apiKey = '',
  dispatcher,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  maxPages = 5,
  redact = (s) => s,
  formatError = (err) => err?.message || String(err)
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const merged = [];
  const seen = new Set();

  try {
    let nextUrl = endpoint;
    for (let page = 0; page < maxPages && nextUrl; page += 1) {
      const response = await fetchImpl(nextUrl, {
        method: 'GET',
        headers,
        signal: controller.signal,
        ...(dispatcher ? { dispatcher } : {})
      });
      if (!response.ok) {
        const detail = await readErrorDetail(response, apiKey, redact);
        throw new Error(formatHttpStatusError(response.status, detail));
      }
      const payload = await response.json();
      for (const id of parseModelsPayload(payload, { endpoint })) {
        if (!seen.has(id)) {
          seen.add(id);
          merged.push(id);
        }
      }
      const token = typeof payload?.nextPageToken === 'string' ? payload.nextPageToken.trim() : '';
      nextUrl = token ? appendPageToken(endpoint, token) : '';
    }
    return merged;
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)} seconds`);
    }
    const msg = redact(formatError(error), apiKey);
    if (msg.includes('ECONNREFUSED')) throw new Error('Connection refused. Check API Base URL');
    if (msg.includes('ENOTFOUND') || msg.includes('getaddrinfo')) throw new Error('Domain lookup failed. Check API Base URL');
    throw new Error(msg || 'Network request failed');
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  buildModelFetchHeaders,
  buildModelsEndpoints,
  fetchModelsEndpoint,
  hasText,
  isGeminiAdapter,
  isGoogleGeminiHost,
  isLocalHostUrl,
  normalizeBaseUrl,
  parseModelsPayload,
  shouldRunCliFetch
};
