'use strict';
const fs = require('node:fs');
const path = require('node:path');
function port(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1024 || number > 65535) throw new Error('Invalid development port');
  return number;
}
function readPackageVersion(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {}
  return '1.0.15';
}
function createConfig(root, env = process.env, runtime = {}) {
  // Installed applications must never write their profile into Program Files.
  const defaultData = runtime.isPackaged
    ? path.join(runtime.appData, 'ShineAI', 'Desktop')
    : path.join(root, '.data');
  const version = readPackageVersion(root);
  return Object.freeze({
    root: path.resolve(root),
    userData: path.resolve(env.SHINEAI_DEV_USER_DATA_DIR || defaultData),
    resources: path.join(root, 'resources'),
    localAuthPort: port(env.SHINEAI_LOCAL_AUTH_PORT, 19211),
    meetingPort: port(env.SHINEAI_MEETING_GATEWAY_PORT, 17981),
    version,
    title: runtime.isPackaged ? `ShineAI ${version}` : `ShineAI ${version} · 开发版`,
  });
}
module.exports = { createConfig, port, readPackageVersion };
