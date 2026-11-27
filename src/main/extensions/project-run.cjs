'use strict';
// Project run buttons, implemented as a readable module rather than by importing
// the upstream obfuscated chunk. Command detection reads the project directory
// and nothing else: it never executes a scanned script to decide whether it can
// run, and it never writes outside the app settings key `projectRunConfigs`.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const SETTINGS_KEY = 'projectRunConfigs';
const MAX_PER_PROJECT = 30;
const MAX_NAME = 60;
const MAX_COMMAND = 2000;
const CSPROJ_DEPTH = 2;
const MAX_DIR_LISTINGS = 40;
const DEFAULT_SCAN_CONCURRENCY = 6;
const SKIP_DIRS = new Set(['node_modules', 'bin', 'obj', 'dist', 'out', 'build', 'release', 'packages', 'vendor', 'target', 'coverage', '.git', '.svn', '.hg']);
const SCRIPT_DIRS = ['scripts', 'script', 'tools'];

// A worktree path collapses onto its repository so a run button is shared by
// every checkout of the same project.
function projectRunKey(dir) {
  return String(dir || '')
    .trim()
    .replace(/[\\/]\.shineai-worktrees(?:[\\/].*)?$/i, '')
    .replace(/[\\/]\.spectrai-worktrees(?:[\\/].*)?$/i, '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
}

function sanitizeStore(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const [rawKey, list] of Object.entries(source)) {
    if (!Array.isArray(list)) continue;
    const key = projectRunKey(rawKey);
    if (!key) continue;
    const items = list
      .filter(item => item && typeof item.command === 'string' && item.command.trim())
      .slice(0, MAX_PER_PROJECT)
      .map(item => ({
        id: typeof item.id === 'string' && item.id ? item.id : newId(),
        name: String(item.name || item.command).trim().slice(0, MAX_NAME),
        command: item.command.trim().slice(0, MAX_COMMAND),
      }));
    if (items.length) out[key] = items;
  }
  return out;
}

function newId() {
  return 'run-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

function configsFor(store, dir) {
  return (store || {})[projectRunKey(dir)] || [];
}

// Saving is an upsert keyed by id, falling back to the command text so a
// re-scan does not create a duplicate button for the same command.
function upsertRunConfig(store, dir, input) {
  const command = String(input?.command ?? '').trim().slice(0, MAX_COMMAND);
  if (!command) return { error: 'empty' };
  const name = (String(input?.name ?? '').trim() || command).slice(0, MAX_NAME);
  const key = projectRunKey(dir);
  if (!key) return { error: 'empty' };
  const list = (store || {})[key] || [];
  const hit = list.find(item => (input?.id ? item.id === input.id : item.command === command));
  if (!hit && list.length >= MAX_PER_PROJECT) return { error: 'full' };
  const config = { id: hit?.id || newId(), name, command };
  const next = hit ? list.map(item => (item.id === hit.id ? config : item)) : [...list, config];
  return { store: { ...store, [key]: next }, config };
}

function removeRunConfig(store, dir, id) {
  const key = projectRunKey(dir);
  const next = ((store || {})[key] || []).filter(item => item.id !== id);
  const { [key]: _drop, ...rest } = store || {};
  return next.length ? { ...rest, [key]: next } : rest;
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

function listDirectory(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).map(entry => ({
      name: entry.name,
      type: entry.isDirectory() ? 'directory' : 'file',
    }));
  } catch { return []; }
}

function readTextFile(file) {
  try {
    const stat = fs.statSync(file);
    // Scanning only needs manifests; refuse anything that is not a small text file.
    if (!stat.isFile() || stat.size > 512 * 1024) return null;
    return fs.readFileSync(file, 'utf8');
  } catch { return null; }
}

async function listDirectoryAsync(dir) {
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    return entries.map(entry => ({
      name: entry.name,
      type: entry.isDirectory() ? 'directory' : 'file',
    }));
  } catch { return []; }
}

async function readTextFileAsync(file) {
  try {
    const stat = await fsp.stat(file);
    if (!stat.isFile() || stat.size > 512 * 1024) return null;
    return await fsp.readFile(file, 'utf8');
  } catch { return null; }
}

async function mapWithConcurrency(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const cap = Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : DEFAULT_SCAN_CONCURRENCY);
  const results = new Array(list.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < list.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(list[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(cap, list.length) }, runWorker));
  return results;
}

function launchProfiles(raw) {
  const json = (() => {
    try { return JSON.parse(String(raw || '').replace(/^\uFEFF/, '')); } catch { return null; }
  })();
  return Object.entries(json?.profiles || {})
    .filter(([, profile]) => profile?.commandName === 'Project')
    .map(([name]) => name);
}

// Candidate discovery mirrors the official scanner: solution files, runnable
// .NET projects (with launch profiles), package.json scripts, and loose scripts
// in the project root or a conventional scripts directory.
function detectRunCandidates(root, options = {}) {
  const read = options.read || readTextFile;
  const list = options.list || listDirectory;
  const sep = options.sep || (process.platform === 'win32' ? '\\' : '/');
  const join = (...parts) => parts.filter(Boolean).join('/');
  const abs = relative => (relative ? path.join(root, relative) : root);
  const native = relative => (sep === '\\' ? relative.replace(/\//g, '\\') : relative);
  const out = [];
  const add = (name, command) => {
    if (!out.some(candidate => candidate.command === command)) out.push({ name, command: command.slice(0, MAX_COMMAND) });
  };
  const files = entries => (entries || []).filter(entry => entry.type === 'file').map(entry => entry.name);
  const rootEntries = list(root) || [];

  for (const file of files(rootEntries)) {
    if (/\.slnx?$/i.test(file)) add('build · ' + file.replace(/\.slnx?$/i, ''), `dotnet build "${file}"`);
  }

  const csprojs = [];
  let listings = 0;
  const walk = (relative, entries, depth) => {
    for (const file of files(entries)) if (/\.csproj$/i.test(file)) csprojs.push(join(relative, file));
    if (depth >= CSPROJ_DEPTH) return;
    for (const entry of entries || []) {
      if (entry.type !== 'directory') continue;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name.toLowerCase())) continue;
      if (listings >= MAX_DIR_LISTINGS) continue;
      listings += 1;
      walk(join(relative, entry.name), list(abs(join(relative, entry.name))), depth + 1);
    }
  };
  walk('', rootEntries, 0);

  for (const project of csprojs) {
    const projectName = project.split('/').pop().replace(/\.csproj$/i, '');
    // Test projects are not the thing a user wants a run button for.
    if (/tests?$/i.test(projectName)) continue;
    const dir = project.includes('/') ? project.slice(0, project.lastIndexOf('/')) : '';
    const profiles = launchProfiles(read(abs(join(dir, 'Properties/launchSettings.json'))));
    const body = read(abs(project));
    const runnable = profiles.length > 0 || /Sdk="Microsoft\.NET\.Sdk\.(Web|Worker|BlazorWebAssembly)"|<OutputType>\s*(Win)?Exe\s*</i.test(String(body || ''));
    if (!runnable) continue;
    const target = `dotnet run --project "${native(project)}"`;
    if (!profiles.length) add(projectName, target);
    for (const profile of profiles) add(`${projectName} · ${profile}`, `${target} --launch-profile "${profile}"`);
  }

  const rootFiles = files(rootEntries);
  if (rootFiles.includes('package.json')) {
    const pkg = (() => {
      try { return JSON.parse(String(read(abs('package.json')) || '').replace(/^\uFEFF/, '')); } catch { return null; }
    })();
    const manager = rootFiles.includes('pnpm-lock.yaml') ? 'pnpm'
      : rootFiles.includes('yarn.lock') ? 'yarn'
        : rootFiles.some(name => name.startsWith('bun.lock')) ? 'bun'
          : 'npm';
    for (const [name, value] of Object.entries(pkg?.scripts || {})) {
      if (typeof value === 'string') add(name, `${manager} run ${name}`);
    }
  }

  const scriptDirs = rootEntries
    .filter(entry => entry.type === 'directory' && SCRIPT_DIRS.includes(entry.name.toLowerCase()))
    .map(entry => entry.name);
  for (const relative of ['', ...scriptDirs]) {
    const entries = relative ? list(abs(relative)) : rootEntries;
    for (const file of files(entries)) {
      const target = native(join(relative, file));
      if (/\.ps1$/i.test(file)) add(file, `powershell -NoProfile -ExecutionPolicy Bypass -File "${target}"`);
      else if (/\.(bat|cmd)$/i.test(file)) add(file, `"${target}"`);
      else if (/\.sh$/i.test(file)) add(file, `bash "${target}"`);
    }
  }
  return out;
}

// Asynchronous counterpart used by IPC handlers so slow disks or large
// workspaces do not block the Electron main-process event loop.
async function detectRunCandidatesAsync(root, options = {}) {
  const read = options.read || readTextFileAsync;
  const list = options.list || listDirectoryAsync;
  const concurrency = Math.max(1, Number.isFinite(options.concurrency) ? Math.floor(options.concurrency) : DEFAULT_SCAN_CONCURRENCY);
  const sep = options.sep || (process.platform === 'win32' ? '\\' : '/');
  const join = (...parts) => parts.filter(Boolean).join('/');
  const abs = relative => (relative ? path.join(root, relative) : root);
  const native = relative => (sep === '\\' ? relative.replace(/\//g, '\\') : relative);
  const out = [];
  const add = (name, command) => {
    if (!out.some(candidate => candidate.command === command)) out.push({ name, command: command.slice(0, MAX_COMMAND) });
  };
  const files = entries => (entries || []).filter(entry => entry.type === 'file').map(entry => entry.name);
  const rootEntries = (await list(root)) || [];

  for (const file of files(rootEntries)) {
    if (/\.slnx?$/i.test(file)) add('build · ' + file.replace(/\.slnx?$/i, ''), `dotnet build "${file}"`);
  }

  const csprojs = [];
  let listings = 0;
  const collectLevel = async (items) => {
    const nextJobs = [];
    for (const { relative, entries, depth } of items) {
      for (const file of files(entries)) if (/\.csproj$/i.test(file)) csprojs.push(join(relative, file));
      if (depth >= CSPROJ_DEPTH) continue;
      for (const entry of entries || []) {
        if (entry.type !== 'directory') continue;
        if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        if (listings >= MAX_DIR_LISTINGS) continue;
        listings += 1;
        nextJobs.push({ relative: join(relative, entry.name), depth: depth + 1 });
      }
    }
    if (!nextJobs.length) return;
    const loaded = await mapWithConcurrency(nextJobs, concurrency, async job => ({
      relative: job.relative,
      depth: job.depth,
      entries: (await list(abs(job.relative))) || [],
    }));
    await collectLevel(loaded);
  };
  await collectLevel([{ relative: '', entries: rootEntries, depth: 0 }]);

  const runnableCandidates = csprojs.filter(project => {
    const projectName = project.split('/').pop().replace(/\.csproj$/i, '');
    return !/tests?$/i.test(projectName);
  });
  const csprojDetails = await mapWithConcurrency(runnableCandidates, concurrency, async project => {
    const projectName = project.split('/').pop().replace(/\.csproj$/i, '');
    const dir = project.includes('/') ? project.slice(0, project.lastIndexOf('/')) : '';
    const [launchRaw, body] = await Promise.all([
      read(abs(join(dir, 'Properties/launchSettings.json'))),
      read(abs(project)),
    ]);
    return { project, projectName, profiles: launchProfiles(launchRaw), body };
  });
  for (const { project, projectName, profiles, body } of csprojDetails) {
    const runnable = profiles.length > 0 || /Sdk="Microsoft\.NET\.Sdk\.(Web|Worker|BlazorWebAssembly)"|<OutputType>\s*(Win)?Exe\s*</i.test(String(body || ''));
    if (!runnable) continue;
    const target = `dotnet run --project "${native(project)}"`;
    if (!profiles.length) add(projectName, target);
    for (const profile of profiles) add(`${projectName} · ${profile}`, `${target} --launch-profile "${profile}"`);
  }

  const rootFiles = files(rootEntries);
  if (rootFiles.includes('package.json')) {
    const rawPkg = await read(abs('package.json'));
    const pkg = (() => {
      try { return JSON.parse(String(rawPkg || '').replace(/^\uFEFF/, '')); } catch { return null; }
    })();
    const manager = rootFiles.includes('pnpm-lock.yaml') ? 'pnpm'
      : rootFiles.includes('yarn.lock') ? 'yarn'
        : rootFiles.some(name => name.startsWith('bun.lock')) ? 'bun'
          : 'npm';
    for (const [name, value] of Object.entries(pkg?.scripts || {})) {
      if (typeof value === 'string') add(name, `${manager} run ${name}`);
    }
  }

  const scriptDirs = rootEntries
    .filter(entry => entry.type === 'directory' && SCRIPT_DIRS.includes(entry.name.toLowerCase()))
    .map(entry => entry.name);
  const scriptDirListings = await mapWithConcurrency(scriptDirs, concurrency, async relative => ({
    relative,
    entries: (await list(abs(relative))) || [],
  }));
  for (const { relative, entries } of [{ relative: '', entries: rootEntries }, ...scriptDirListings]) {
    for (const file of files(entries)) {
      const target = native(join(relative, file));
      if (/\.ps1$/i.test(file)) add(file, `powershell -NoProfile -ExecutionPolicy Bypass -File "${target}"`);
      else if (/\.(bat|cmd)$/i.test(file)) add(file, `"${target}"`);
      else if (/\.sh$/i.test(file)) add(file, `bash "${target}"`);
    }
  }
  return out;
}

function resolveProjectDir(raw, fallbacks = []) {
  const candidates = [raw, ...fallbacks].map(value => (typeof value === 'string' ? value.trim() : '')).filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate;
    } catch { /* try the next candidate */ }
  }
  return null;
}

async function resolveProjectDirAsync(raw, fallbacks = []) {
  const candidates = [raw, ...fallbacks].map(value => (typeof value === 'string' ? value.trim() : '')).filter(Boolean);
  for (const candidate of candidates) {
    try {
      if ((await fsp.stat(candidate)).isDirectory()) return candidate;
    } catch { /* try the next candidate */ }
  }
  return null;
}

// Each shell family needs its own "run this command and exit" argument form.
// Passing cmd's `/d /s /c` to PowerShell (the usual default on Windows) makes it
// fail immediately, so the family is chosen from the resolved shell path.
function shellArgsForCommand(command, shellPath) {
  const trimmed = String(command || '').trim();
  if (!trimmed) return [];
  const base = String(shellPath || '').replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.exe$/, '');
  if (process.platform === 'win32') {
    if (base === 'bash' || base === 'wsl') return ['-lc', trimmed];
    if (base === 'pwsh' || base === 'powershell') return ['-NoProfile', '-Command', trimmed];
    // cmd is the only shell that understands /d /s /c.
    return ['/d', '/s', '/c', `"${trimmed}"`];
  }
  if (base === 'fish') return ['-lc', trimmed];
  return ['-c', trimmed];
}

function register({ database }) {
  const electron = require('electron');
  const readSettings = () => {
    try { return database?.getAppSettings?.() || {}; } catch { return {}; }
  };
  const handle = (channel, action) => electron.ipcMain.handle(channel, async (event, ...args) => {
    try { return await action(event, ...args); }
    catch (error) { return { success: false, error: error instanceof Error ? error.message : String(error) }; }
  });

  handle('project-run:list', (_event, dir) => ({ success: true, configs: configsFor(sanitizeStore(readSettings()[SETTINGS_KEY]), dir) }));

  handle('project-run:scan', async (_event, payload) => {
    const dir = await resolveProjectDirAsync(payload?.dir, Array.isArray(payload?.fallbacks) ? payload.fallbacks : []);
    if (!dir) return { success: false, error: 'project-directory-unavailable', candidates: [] };
    const existing = new Set(configsFor(sanitizeStore(readSettings()[SETTINGS_KEY]), dir).map(item => item.command));
    const candidates = (await detectRunCandidatesAsync(dir)).filter(candidate => !existing.has(candidate.command));
    return { success: true, dir, candidates };
  });

  handle('project-run:save', async (_event, payload) => {
    const dir = await resolveProjectDirAsync(payload?.dir, Array.isArray(payload?.fallbacks) ? payload.fallbacks : []);
    if (!dir) return { success: false, error: 'project-directory-unavailable' };
    const store = sanitizeStore(readSettings()[SETTINGS_KEY]);
    const result = upsertRunConfig(store, dir, payload);
    if (result.error) return { success: false, error: result.error };
    database.updateAppSetting(SETTINGS_KEY, result.store);
    return { success: true, config: result.config, key: projectRunKey(dir) };
  });

  handle('project-run:remove', async (_event, payload) => {
    const dir = await resolveProjectDirAsync(payload?.dir, Array.isArray(payload?.fallbacks) ? payload.fallbacks : []);
    if (!dir) return { success: false, error: 'project-directory-unavailable' };
    const store = removeRunConfig(sanitizeStore(readSettings()[SETTINGS_KEY]), dir, String(payload?.id || ''));
    database.updateAppSetting(SETTINGS_KEY, store);
    return { success: true };
  });
}

module.exports = {
  register,
  SETTINGS_KEY,
  MAX_PER_PROJECT,
  MAX_NAME,
  MAX_COMMAND,
  projectRunKey,
  sanitizeStore,
  configsFor,
  upsertRunConfig,
  removeRunConfig,
  detectRunCandidates,
  detectRunCandidatesAsync,
  launchProfiles,
  resolveProjectDir,
  resolveProjectDirAsync,
  shellArgsForCommand,
};
