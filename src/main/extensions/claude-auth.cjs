'use strict';

const OFFICIAL_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const MODEL_OVERRIDE_ENV_KEYS = Object.freeze([
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
]);

function isCustomAnthropicEndpoint(value) {
  if (!value) return false;
  try {
    return new URL(value).hostname.toLowerCase() !== 'api.anthropic.com';
  } catch {
    return false;
  }
}

// Only explicit provider credentials own authentication. Native Claude login
// remains available when ShineAI has no configured API key.
function configureAuthentication(config, options) {
  const key = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
  if (!key) return options;

  const base = typeof config.apiBaseUrl === 'string' ? config.apiBaseUrl.trim() : '';
  const model = typeof config.model === 'string' ? config.model.trim() : '';
  const overrides = config.envOverrides && typeof config.envOverrides === 'object' ? config.envOverrides : {};

  const nextEnv = { ...options.env, ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: '' };
  const nextSettingsEnv = { ...options.settings?.env, ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: '' };

  // SDK settings are CLI flag settings: they outrank user/project/local files.
  // Clearing only the child process env is insufficient because Claude reloads
  // ~/.claude/settings.json after spawn. Do not edit the user's global configuration.
  if (base) {
    nextEnv.ANTHROPIC_BASE_URL = base;
    nextSettingsEnv.ANTHROPIC_BASE_URL = base;
  } else {
    // Explicit official API key without custom baseUrl: prevent ~/.claude/settings.json
    // or inherited process.env from hijacking requests to a third-party relay.
    delete nextEnv.ANTHROPIC_BASE_URL;
    nextSettingsEnv.ANTHROPIC_BASE_URL = OFFICIAL_ANTHROPIC_BASE_URL;
  }

  // Isolate model env defaults from ~/.claude/settings.json so another provider's
  // ANTHROPIC_DEFAULT_HAIKU_MODEL / ANTHROPIC_MODEL cannot cause 400/404 errors here.
  const customEndpoint = isCustomAnthropicEndpoint(base);
  for (const envKey of MODEL_OVERRIDE_ENV_KEYS) {
    if (Object.prototype.hasOwnProperty.call(overrides, envKey)) continue;
    if (customEndpoint && model) {
      nextEnv[envKey] = model;
      nextSettingsEnv[envKey] = model;
    } else if (envKey === 'ANTHROPIC_MODEL' && model) {
      nextEnv[envKey] = model;
      nextSettingsEnv[envKey] = model;
    } else {
      delete nextEnv[envKey];
      nextSettingsEnv[envKey] = '';
    }
  }

  options.env = nextEnv;
  options.settings = {
    ...options.settings,
    env: nextSettingsEnv,
  };
  return options;
}

module.exports = {
  OFFICIAL_ANTHROPIC_BASE_URL,
  MODEL_OVERRIDE_ENV_KEYS,
  isCustomAnthropicEndpoint,
  configureAuthentication,
};
