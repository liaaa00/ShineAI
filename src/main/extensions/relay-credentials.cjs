'use strict';
// Live credentials for the relay-image and relay-video MCP servers.
//
// Background: the bundled MCP servers (`RelayImageMcpServer.js`) read their
// endpoint, key and default model from a small JSON file under
// `~/.claudeops/relay-<kind>-mcp/gateway/live-credentials.json`, falling back to
// the RELAY_* env vars baked into `config.toml`. The main process was calling a
// persist function that did not exist in this build, so the file was never
// written: the MCP server started with no key and every generation failed with an
// auth error even though the settings page showed a saved endpoint and key.
//
// This module is that missing piece. It only writes what the settings actually
// contain, and removes the file when the settings are cleared, so the env
// fallback takes over again instead of leaving stale credentials behind.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const KINDS = {
  image: { dir: 'relay-image-mcp', envBase: 'RELAY_IMAGE_BASE_URL', envKey: 'RELAY_IMAGE_API_KEY', envModel: 'RELAY_IMAGE_DEFAULT_MODEL' },
  video: { dir: 'relay-video-mcp', envBase: 'RELAY_VIDEO_BASE_URL', envKey: 'RELAY_VIDEO_API_KEY', envModel: 'RELAY_VIDEO_DEFAULT_MODEL' },
};

const trim = value => (typeof value === 'string' ? value.trim() : '');

function gatewayDir(kind) {
  return path.join(os.homedir(), '.claudeops', KINDS[kind].dir, 'gateway');
}

function credentialsPath(kind) {
  return path.join(gatewayDir(kind), 'live-credentials.json');
}

// Reads the stored settings for one kind. The shape written by the settings page is
// `{baseUrl|apiBaseUrl, apiKey, model}`; both spellings are accepted because the
// renderer has used each of them.
function pickSettings(settings, kind) {
  const source = settings && typeof settings === 'object' ? settings : {};
  const section = source[kind === 'image' ? 'imageGeneration' : 'videoGeneration'];
  const flat = section && typeof section === 'object' ? section : {};
  return {
    apiBaseUrl: trim(flat.apiBaseUrl) || trim(flat.baseUrl) || trim(source[kind === 'image' ? 'imageBaseUrl' : 'videoBaseUrl']),
    apiKey: trim(flat.apiKey) || trim(source[kind === 'image' ? 'imageApiKey' : 'videoApiKey']),
    model: trim(flat.model) || trim(flat.defaultModel),
  };
}

function write(kind, settings, { clearIfEmpty = true } = {}) {
  const config = KINDS[kind];
  if (!config) return '';
  const picked = pickSettings(settings, kind);
  const file = credentialsPath(kind);
  // Without an endpoint there is nothing useful to hand over: the MCP server must
  // keep using whatever env/config it already has.
  if (!picked.apiBaseUrl) {
    if (clearIfEmpty && fs.existsSync(file)) {
      try { fs.rmSync(file, { force: true }); } catch { /* best effort */ }
    }
    return '';
  }
  const payload = {
    apiBaseUrl: picked.apiBaseUrl,
    apiKey: picked.apiKey,
    model: picked.model,
    updatedAt: new Date().toISOString(),
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Write then rename so a concurrent reader never sees a half-written file.
    const temp = file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(temp, file);
    return file;
  } catch (error) {
    console.warn('[relay-credentials] could not persist ' + kind + ' credentials:', error instanceof Error ? error.message : String(error));
    return '';
  }
}

function read(kind) {
  const config = KINDS[kind];
  if (!config) return null;
  try {
    const raw = fs.readFileSync(credentialsPath(kind), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (!trim(parsed.apiBaseUrl)) return null;
    return {
      apiBaseUrl: trim(parsed.apiBaseUrl),
      apiKey: trim(parsed.apiKey),
      model: trim(parsed.model),
    };
  } catch { return null; }
}

// The env block handed to the MCP server process. Kept next to the file writer so
// the two can never disagree about which values are live.
function toEnv(kind, settings) {
  const config = KINDS[kind];
  if (!config) return {};
  const fromFile = read(kind);
  const picked = fromFile || pickSettings(settings, kind);
  const env = {};
  if (picked.apiBaseUrl) env[config.envBase] = picked.apiBaseUrl;
  if (picked.apiKey) env[config.envKey] = picked.apiKey;
  if (picked.model) env[config.envModel] = picked.model;
  return env;
}

module.exports = { write, read, toEnv, credentialsPath, gatewayDir, pickSettings, KINDS };
