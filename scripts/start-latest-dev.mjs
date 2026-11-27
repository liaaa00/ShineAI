import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const preview = path.join(root, '.test-data', 'desktop-preview-3731b177df');
const profile = path.join(preview, 'profile');
const launcher = path.join(preview, 'start-latest.cjs');
const ready = path.join(preview, 'latest-window.json');
const stderr = path.join(preview, 'latest-start.stderr.log');
const electronPathHint = path.join(root, '.test-data', 'clean-electron-runtime.txt');
const env = Object.fromEntries(Object.entries(process.env).map(([key, value]) => [key.toUpperCase(), value]));
env.PATH = `${path.dirname(process.execPath)}${path.delimiter}${env.PATH ?? ''}`;

function findDevelopmentProcesses() {
  const query = `Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction Stop | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress`;
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${query}`], {
    env, encoding: 'utf8', windowsHide: true, timeout: 30000,
  }).trim().replace(/^\uFEFF/, '');
  return (output ? [JSON.parse(output)].flat() : []).filter(({ CommandLine }) => {
    const command = CommandLine?.replaceAll('/', '\\').toLowerCase() ?? '';
    const project = root.toLowerCase();
    return !command.includes('--type=') && (
      command.includes(`${project}\\.test-data\\`) ||
      command.includes(`${project}\\out\\`) ||
      command.endsWith(` ${project}`) || command.endsWith(` "${project}"`)
    );
  }).map(({ ProcessId }) => ProcessId);
}

function isRunning(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

function findElectron() {
  const bundled = path.join(root, '.runtime', 'electron', 'electron.exe');
  // A clean copy of the pinned runtime is kept outside the workspace on this
  // machine because the workspace copy inherits a Windows Low Integrity label.
  const hint = fs.existsSync(electronPathHint) ? fs.readFileSync(electronPathHint, 'utf8').trim() : '';
  const clean = path.isAbsolute(hint) ? path.join(hint, 'electron.exe') : '';
  if (clean && fs.existsSync(clean)) return clean;
  if (fs.existsSync(bundled)) return bundled;
  throw new Error('找不到项目的 Electron 运行时，请按 README 恢复运行时。');
}

function writeLauncher() {
  const home = path.join(preview, 'home');
  const appData = path.join(home, 'app-data');
  fs.mkdirSync(appData, { recursive: true });
  fs.writeFileSync(launcher, `const { app } = require('electron');
const fs = require('node:fs');
app.setAsDefaultProtocolClient = () => false;
app.setPath('home', ${JSON.stringify(home)});
app.setPath('appData', ${JSON.stringify(appData)});
app.on('browser-window-created', (_event, window) => {
  function recordReady() {
    if (window.isDestroyed() || !window.isVisible() || window.webContents.isLoadingMainFrame()) return;
    if (!new URL(window.webContents.getURL() || 'about:blank').pathname.endsWith('/out/renderer/index.html')) return;
    fs.writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ pid: process.pid, profile: app.getPath('userData'), title: window.getTitle() }));
  }
  window.on('show', recordReady);
  window.webContents.on('did-stop-loading', recordReady);
});
require(${JSON.stringify(path.join(root, 'out', 'main', 'bootstrap.cjs'))});
`);
}

async function start() {
  const electron = findElectron();
  const pending = findDevelopmentProcesses();
  if (pending.length) {
    console.log('开发版正在运行。请正常退出开发版，脚本会继续构建并启动。');
    while (pending.some(isRunning)) await delay(750);
  }
  if (findDevelopmentProcesses().length) throw new Error('检测到另一个开发版窗口，请退出后重新运行。');

  console.log('正在使用当前工作区代码构建 ShineAI…');
  const build = spawnSync(env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', 'npm run build'], {
    cwd: root, env, stdio: 'inherit',
  });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`构建失败（退出码 ${build.status ?? build.signal}）。`);

  writeLauncher();
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CHROME_CRASHPAD_PIPE_NAME;
  Object.assign(env, {
    SHINEAI_DEV_USER_DATA_DIR: profile,
    SHINEAI_LOCAL_AUTH_PORT: '19871',
    SHINEAI_MEETING_GATEWAY_PORT: '18871',
    SHINEAI_SKIP_WORKTREE_CLEANUP: '1',
  });
  const stdoutFd = fs.openSync(path.join(preview, 'latest-start.stdout.log'), 'w');
  const stderrFd = fs.openSync(stderr, 'w');
  let child;
  try {
    child = spawn(electron, [launcher], { cwd: root, env, detached: true, stdio: ['ignore', stdoutFd, stderrFd] });
    await once(child, 'spawn');
    child.unref();
  } finally {
    fs.closeSync(stdoutFd);
    fs.closeSync(stderrFd);
  }
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline && child.exitCode === null) {
    if (fs.existsSync(ready)) {
      let windowInfo;
      try { windowInfo = JSON.parse(fs.readFileSync(ready, 'utf8')); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      if (windowInfo?.pid === child.pid && windowInfo.profile === profile) {
        console.log(`已打开 ${windowInfo.title}（PID ${child.pid}）。`);
        return;
      }
    }
    await delay(300);
  }
  throw new Error(`未确认开发版窗口已打开（PID ${child.pid}，退出码 ${child.exitCode ?? '运行中'}）。日志 ${stderr}`);
}

const key = createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 20);
const lock = net.createServer(socket => socket.destroy());
try {
  lock.listen(`\\\\.\\pipe\\shineai-start-latest-${key}`);
  await once(lock, 'listening');
  await start();
} catch (error) {
  if (error.code === 'EADDRINUSE' && !lock.listening) {
    console.log('已有一个开发版启动脚本正在运行。');
  } else {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  if (lock.listening) lock.close();
}
