import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepMs(ms) {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function normalizePath(value, platform = process.platform) {
  const cleaned = String(value || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

/**
 * Filters OS process rows down to live ShineAI dev Electron main processes for rootDir.
 */
export function filterDevMainPids(processes, rootDir = root, platform = process.platform) {
  const binRel = platform === 'darwin'
    ? '.runtime/electron/Electron.app/Contents/MacOS/Electron'
    : platform === 'win32'
      ? '.runtime/electron/electron.exe'
      : '.runtime/electron/electron';
  const expectedBin = normalizePath(path.join(rootDir, binRel), platform);
  const normRoot = normalizePath(rootDir, platform);
  if (!expectedBin || !normRoot) return [];

  const rootPattern = new RegExp(`(?:^|[\\s"'])${normRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[\\s"'/])`);
  const pids = new Set();

  for (const entry of Array.isArray(processes) ? processes : []) {
    const pid = Number(entry?.ProcessId ?? entry?.pid);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;

    const exe = normalizePath(entry?.ExecutablePath ?? entry?.executablePath, platform);
    if (exe !== expectedBin) continue;

    const cmd = String(entry?.CommandLine ?? entry?.commandLine ?? '');
    if (!cmd || /--type=/.test(cmd) || /[\\/]out[\\/]main[\\/]/.test(cmd)) continue;

    const normCmd = platform === 'win32'
      ? cmd.replace(/\\/g, '/').toLowerCase()
      : cmd.replace(/\\/g, '/');
    if (!rootPattern.test(normCmd)) continue;

    pids.add(pid);
  }
  return [...pids];
}

export function findRunningDevPids(rootDir = root) {
  if (process.platform !== 'win32') return [];
  try {
    const res = spawnSync('powershell', [
      '-NoProfile',
      '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Select-Object ProcessId, ExecutablePath, CommandLine | ConvertTo-Json -Compress",
    ], { encoding: 'utf8', timeout: 25000 });
    if (res.error || res.status !== 0) return [];
    const raw = String(res.stdout || '').trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return filterDevMainPids(list, rootDir, 'win32');
  } catch {
    return [];
  }
}

export function stopDevPids(pids) {
  const targets = (Array.isArray(pids) ? pids : []).filter(pid => Number.isInteger(pid) && pid > 0);
  if (!targets.length) return;
  for (const pid of targets) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
    } else {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && targets.some(pid => isProcessAlive(pid))) {
    sleepMs(100);
  }
}

export function main() {
  const electron = path.join(root, '.runtime/electron/electron.exe');
  if (!fs.existsSync(electron)) throw new Error('Project runtime is missing. See README: restore runtime.');
  if (!fs.existsSync(path.join(root, 'out/main/bootstrap.cjs'))) throw new Error('Build output missing. Run npm run build first.');

  const restart = process.argv.includes('--restart');
  const existingPids = findRunningDevPids(root);
  if (restart && existingPids.length > 0) {
    console.log(`Stopping existing ShineAI dev instance (PID ${existingPids.join(', ')})...`);
    stopDevPids(existingPids);
  }

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // 启动减重：实测 Worktree 启动清理一次 wall 19.4s（collect 10.5s），且多数时候 cleaned=0。
  // 它只是清理已合并的 worktree，可延后/跳过；需要时手动跑 `npm run clean:worktrees`。
  env.SHINEAI_SKIP_WORKTREE_CLEANUP = env.SHINEAI_SKIP_WORKTREE_CLEANUP ?? '1';
  const child = spawn(electron, [root], { cwd: root, env, detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.unref();

  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  if (!restart && existingPids.length > 0) {
    console.log(`ShineAI ${version} dev is already running (PID ${existingPids.join(', ')}); sent focus signal to existing window. To restart cleanly, run: node scripts/launch.mjs --restart`);
  } else {
    console.log(`Started ShineAI ${version}; data directory: ${path.join(root, '.data')}`);
  }
}

const isDirectRun = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) main();
