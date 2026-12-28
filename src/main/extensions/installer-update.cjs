'use strict';
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { spawn } = require('node:child_process');
const REPO = 'liaaa00/ShineAI';
const RELEASES = `https://api.github.com/repos/${REPO}/releases?per_page=30`;
const DEFAULT_MIRROR_BASE_URL = 'http://192.144.191.108:18765';
const DEFAULT_MIRROR_PUBLIC_KEY = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAW+Z87TmNKtavlYANYOJnb5JBQXiI9MM2s3nFCJQAVjA=',
  '-----END PUBLIC KEY-----',
].join('\n');
const MIRROR_CHECK_TIMEOUT_MS = 12 * 1000;
const GITHUB_ALLOWED_HOSTS = new Set(['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const MAX_PACKAGE = 4 * 1024 ** 3;
const CHANNEL = 'dev:installer-update:';
const PREFS_FILE = 'update-prefs.json';
const AUTO_LOG_FILE = 'auto-update.log';
const DEFAULT_INITIAL_CHECK_DELAY_MS = 18 * 1000;
const DEFAULT_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const DEFAULT_RETRY_AFTER_FAILURE_MS = 10 * 60 * 1000;
const DEFAULT_CHUNK_TIMEOUT_MS = 60 * 1000;
const DEFAULT_MAX_DOWNLOAD_ATTEMPTS = 8;
const DEFAULT_RESUME_DELAY_MS = 2500;
function versionParts(value) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value || '')) return null;
  const parts = value.split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}
function compareVersions(a, b) {
  const aa = versionParts(a), bb = versionParts(b);
  if (!aa || !bb) throw Error('版本号无效');
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] > bb[i] ? 1 : -1;
  return 0;
}
function resolveMirrorConfig(options = {}) {
  const hasExplicit = Object.prototype.hasOwnProperty.call(options, 'mirrorBaseUrl');
  const raw = hasExplicit
    ? options.mirrorBaseUrl
    : (process.env.SHINEAI_UPDATE_MIRROR_URL !== undefined ? process.env.SHINEAI_UPDATE_MIRROR_URL : DEFAULT_MIRROR_BASE_URL);
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /^(?:off|none|false|0|disabled)$/i.test(trimmed)) return null;
  let parsed;
  try { parsed = new URL(trimmed); } catch { return null; }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  const basePath = parsed.pathname.replace(/\/+$/, '');
  const publicKey = options.mirrorPublicKey || process.env.SHINEAI_UPDATE_MIRROR_PUBKEY || DEFAULT_MIRROR_PUBLIC_KEY;
  if (!publicKey || typeof publicKey !== 'string') return null;
  return {
    origin: parsed.origin,
    hostname: parsed.hostname,
    basePath,
    manifestUrl: `${parsed.origin}${basePath}/updates/releases.json`,
    downloadPrefix: `${basePath}/updates/download/`,
    publicKey,
  };
}
function isTrustedRequestTarget(target, mirror) {
  if (mirror && target.origin === mirror.origin && !target.username && !target.password) {
    if (target.pathname.startsWith(`${mirror.basePath}/updates/`)) return true;
  }
  return target.protocol === 'https:'
    && !target.username
    && !target.password
    && !target.port
    && GITHUB_ALLOWED_HOSTS.has(target.hostname);
}
function verifyMirrorManifest(rawText, publicKey) {
  let envelope;
  try { envelope = JSON.parse(String(rawText || '')); }
  catch { throw Error('更新镜像返回的清单格式无效'); }
  if (
    !envelope
    || envelope.version !== 1
    || envelope.algorithm !== 'ed25519'
    || typeof envelope.payload !== 'string'
    || typeof envelope.signature !== 'string'
    || !envelope.signature.trim()
  ) {
    throw Error('更新镜像清单缺少有效签名封装');
  }
  let verified = false;
  try {
    verified = crypto.verify(
      null,
      Buffer.from(envelope.payload, 'utf8'),
      publicKey,
      Buffer.from(envelope.signature, 'base64')
    );
  } catch {
    verified = false;
  }
  if (!verified) throw Error('更新镜像签名校验失败');
  let manifest;
  try { manifest = JSON.parse(envelope.payload); }
  catch { throw Error('更新镜像清单正文解析失败'); }
  if (!manifest || manifest.repo !== REPO || !Array.isArray(manifest.releases)) {
    throw Error('更新镜像清单不属于本项目发布仓库');
  }
  return manifest;
}
function mirrorAssetUrl(downloadPath, mirror, tag, filename) {
  const raw = String(downloadPath || '');
  const expected = `/updates/download/${tag}/${filename}`;
  if (raw !== expected || raw.includes('..') || raw.includes('?') || raw.includes('#')) {
    throw Error('更新镜像文件路径无效');
  }
  return `${mirror.origin}${mirror.basePath}${raw}`;
}
function selectMirrorRelease(manifest, currentVersion, mirror) {
  if (!manifest || !Array.isArray(manifest.releases)) throw Error('更新镜像返回了无效的版本列表');
  const candidates = [];
  for (const release of manifest.releases) {
    if (release.draft || !release.published_at || !Array.isArray(release.assets)) continue;
    const tag = String(release.tag_name || '').trim();
    if (!/^v\d+\.\d+\.\d+(?:-[A-Za-z0-9._-]+)?$/.test(tag)) continue;
    if (release.prerelease && !/^v\d+\.\d+\.\d+-local\./.test(tag)) continue;
    for (const asset of release.assets) {
      const match = /^ShineAI-(\d+\.\d+\.\d+)-windows-x64-setup\.exe$/.exec(asset.name || '');
      if (!match || !versionParts(match[1]) || compareVersions(match[1], currentVersion) <= 0) continue;
      const checksum = release.assets.find(item => item.name === asset.name + '.sha256');
      // On the HTTP mirror, an Ed25519-signed SHA-256 digest is strictly mandatory.
      if (!/^sha256:[a-f0-9]{64}$/i.test(asset.digest || '')) continue;
      if (!checksum || asset.state !== 'uploaded' || checksum.state !== 'uploaded' || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_PACKAGE || checksum.size > 2048) continue;
      const url = mirrorAssetUrl(asset.download_path, mirror, tag, asset.name);
      const checksumUrl = mirrorAssetUrl(checksum.download_path, mirror, tag, checksum.name);
      candidates.push({
        version: match[1],
        name: asset.name,
        size: asset.size,
        url,
        checksumUrl,
        digest: asset.digest.slice(7).toLowerCase(),
        notes: typeof release.body === 'string' ? release.body.slice(0, 12000) : '',
        publishedAt: release.published_at,
        tag,
        via: 'mirror',
      });
    }
  }
  return candidates.sort((a, b) => compareVersions(b.version, a.version) || String(b.publishedAt).localeCompare(String(a.publishedAt)))[0] || null;
}
function assetUrl(value, name) {
  const url = new URL(value);
  const prefix = `/${REPO}/releases/download/`;
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.port || url.search || url.hash || !url.pathname.startsWith(prefix)) throw Error('更新地址不属于本项目发布仓库');
  const parts = url.pathname.slice(prefix.length).split('/');
  if (parts.length !== 2 || decodeURIComponent(parts[1]) !== name) throw Error('更新文件地址无效');
  return url.href;
}
function selectRelease(releases, currentVersion) {
  if (!Array.isArray(releases)) throw Error('发布服务返回了无效的版本列表');
  const candidates = [];
  for (const release of releases) {
    if (release.draft || !release.published_at || !Array.isArray(release.assets)) continue;
    // The project's existing CI publishes explicitly labelled local prereleases.
    if (release.prerelease && !/^v\d+\.\d+\.\d+-local\./.test(release.tag_name || '')) continue;
    for (const asset of release.assets) {
      const match = /^ShineAI-(\d+\.\d+\.\d+)-windows-x64-setup\.exe$/.exec(asset.name || '');
      if (!match || !versionParts(match[1]) || compareVersions(match[1], currentVersion) <= 0) continue;
      const checksum = release.assets.find(item => item.name === asset.name + '.sha256');
      if (!checksum || asset.state !== 'uploaded' || checksum.state !== 'uploaded' || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_PACKAGE || checksum.size > 2048) continue;
      const url = assetUrl(asset.browser_download_url, asset.name);
      const checksumUrl = assetUrl(checksum.browser_download_url, checksum.name);
      if (new URL(url).pathname.split('/').slice(0, -1).join('/') !== new URL(checksumUrl).pathname.split('/').slice(0, -1).join('/')) throw Error('安装包和校验文件来自不同版本');
      candidates.push({ version: match[1], name: asset.name, size: asset.size, url, checksumUrl,
        digest: /^sha256:[a-f0-9]{64}$/i.test(asset.digest || '') ? asset.digest.slice(7).toLowerCase() : null,
        notes: typeof release.body === 'string' ? release.body.slice(0, 12000) : '',
        publishedAt: release.published_at, tag: release.tag_name });
    }
  }
  return candidates.sort((a, b) => compareVersions(b.version, a.version) || String(b.publishedAt).localeCompare(String(a.publishedAt)))[0] || null;
}
function parseChecksum(text, filename) {
  const match = /^([a-f0-9]{64})[ \t]+\*?([^\r\n]+)\r?\n?$/i.exec(text);
  if (!match || match[2] !== filename) throw Error('校验文件格式或安装包名称不匹配');
  return match[1].toLowerCase();
}
async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function busySessions(manager = globalThis.__shineaiSessionManager) {
  if (!manager?.sessions?.values) throw Error('会话状态尚未就绪，请稍后再安装');
  return [...manager.sessions.values()].filter(session => {
    if (['running', 'starting', 'stopping', 'busy', 'waiting_approval', 'waiting_confirmation'].includes(session.status)) return true;
    const hasQueue = value => ['inputQueue', 'pendingMessages', 'runningInputQueue', 'scheduledMessages', 'delayedInputQueue'].some(key => (value?.[key]?.length || 0) > 0);
    if (hasQueue(session)) return true;
    const adapter = manager.resolveAdapter?.(session.provider);
    return hasQueue(adapter?.sessions?.get(session.id)) || (adapter?.inputStreams?.get(session.id)?.queue?.length || 0) > 0;
  }).length;
}
async function findCachedInstaller(cacheDir, selected, expectedChecksum) {
  if (!cacheDir || !selected?.name || !selected?.size || !expectedChecksum) return null;
  let entries;
  try { entries = await fsp.readdir(cacheDir, { withFileTypes: true }); } catch { return null; }
  const dirs = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('download-')) continue;
    const candidate = path.join(cacheDir, entry.name, selected.name);
    try {
      const info = await fsp.lstat(candidate);
      if (info.isFile() && !info.isSymbolicLink() && info.size === selected.size) {
        dirs.push({ candidate, mtimeMs: info.mtimeMs });
      }
    } catch {}
  }
  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { candidate } of dirs) {
    try {
      if (await hashFile(candidate) === expectedChecksum) {
        return { file: candidate, checksum: expectedChecksum, size: selected.size };
      }
    } catch {}
  }
  return null;
}
function readAutoUpdatePref(cacheDir) {
  if (!cacheDir) return true;
  try {
    const raw = fs.readFileSync(path.join(cacheDir, PREFS_FILE), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.autoUpdateEnabled === 'boolean') return parsed.autoUpdateEnabled;
  } catch {}
  return true;
}
async function writeAutoUpdatePref(cacheDir, enabled) {
  if (!cacheDir) return;
  await fsp.mkdir(cacheDir, { recursive: true });
  const target = path.join(cacheDir, PREFS_FILE);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify({ autoUpdateEnabled: Boolean(enabled) }, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, target);
}
function appendAutoLog(cacheDir, message) {
  if (!cacheDir) return;
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const file = path.join(cacheDir, AUTO_LOG_FILE);
    try {
      const st = fs.statSync(file);
      if (st.size > 256 * 1024) fs.writeFileSync(file, '', 'utf8');
    } catch {}
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${message}\n`, 'utf8');
  } catch {}
}
function isRetryableDownloadError(error) {
  const msg = String(error?.message || '');
  if (/不可信|校验失败|大小|长度与发布信息不一致|磁盘空间不足|重定向次数过多|不属于|格式或安装包名称不匹配|摘要与校验文件不一致/.test(msg)) {
    return false;
  }
  return true;
}
function parseContentRange(header, expectedStart, expectedTotal) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(String(header || '').trim());
  if (!match) return false;
  const start = Number(match[1]), end = Number(match[2]), total = Number(match[3]);
  return start === expectedStart && end === expectedTotal - 1 && total === expectedTotal;
}
async function pruneStaleCachedInstallers(cacheDir, keepFile = null) {
  if (!cacheDir) return 0;
  let entries;
  try { entries = await fsp.readdir(cacheDir, { withFileTypes: true }); } catch { return 0; }
  const keepDir = keepFile ? path.resolve(path.dirname(keepFile)).toLowerCase() : null;
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('download-')) continue;
    const fullDir = path.resolve(cacheDir, entry.name);
    if (keepDir && fullDir.toLowerCase() === keepDir) continue;
    try {
      await fsp.rm(fullDir, { recursive: true, force: true });
      removed += 1;
    } catch {}
  }
  return removed;
}
function installScript({ file, checksum, executable, pid, logFile }) {
  const quote = text => "'" + String(text).replaceAll("'", "''") + "'";
  const directory = path.dirname(executable);
  const traceFile = path.join(path.dirname(logFile), 'install-helper.log');
  // A separate process waits for normal app shutdown (main + helper processes);
  // it never kills the app, launches the visible installer UI so progress is clear,
  // and relaunches the installed executable after a successful upgrade.
  return `$ErrorActionPreference = 'Stop'\n$traceFile = ${quote(traceFile)}\nfunction Write-Trace($msg) { try { Add-Content -LiteralPath $traceFile -Value ('[' + (Get-Date).ToString('o') + '] ' + $msg) -Encoding utf8 } catch {} }\nWrite-Trace ('helper started; waiting for pid=' + ${Number(pid)})\ntry {\n  $parent = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue\n  if ($parent -and -not $parent.WaitForExit(60000)) { throw 'ShineAI did not exit; installation cancelled.' }\n  $exeName = [System.IO.Path]::GetFileNameWithoutExtension(${quote(executable)})\n  $deadline = (Get-Date).AddSeconds(15)\n  while ((Get-Date) -lt $deadline) {\n    $others = @(Get-Process -Name $exeName -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq ${quote(executable)} })\n    if ($others.Count -eq 0) { break }\n    Start-Sleep -Milliseconds 300\n  }\n  Write-Trace 'parent exited; verifying installer sha256'\n  $sha = [System.Security.Cryptography.SHA256]::Create()\n  $fs = [System.IO.File]::OpenRead(${quote(file)})\n  try { $actualHash = [System.BitConverter]::ToString($sha.ComputeHash($fs)).Replace('-', '').ToLowerInvariant() } finally { $fs.Dispose(); $sha.Dispose() }\n  if ($actualHash -ne ${quote(checksum)}) { throw 'Installer checksum mismatch.' }\n  Write-Trace ('launching installer: ' + ${quote(file)})\n  $installer = Start-Process -FilePath ${quote(file)} -ArgumentList @('--force-run', ${quote('/D=' + directory)}) -WindowStyle Normal -Wait -PassThru\n  Write-Trace ('installer exited with code ' + $installer.ExitCode)\n  if ($installer.ExitCode -ne 0) { throw ('Installer failed: ' + $installer.ExitCode) }\n  Start-Sleep -Milliseconds 400\n  $running = @(Get-Process -Name $exeName -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq ${quote(executable)} })\n  if ($running.Count -eq 0 -and (Test-Path -LiteralPath ${quote(executable)})) {\n    Write-Trace ('relaunching ' + ${quote(executable)})\n    Start-Process -FilePath ${quote(executable)} -WorkingDirectory ${quote(directory)} -WindowStyle Normal | Out-Null\n  }\n} catch {\n  Write-Trace ('error: ' + $_.Exception.Message)\n  $_.Exception.Message | Out-File -LiteralPath ${quote(logFile)} -Encoding utf8\n  Add-Type -AssemblyName PresentationFramework\n  [System.Windows.MessageBox]::Show('更新未完成或已取消，原会话数据未被更新器修改。请重新打开 ShineAI 后重试。详情：' + ${quote(logFile)}, 'ShineAI 更新') | Out-Null\n  exit 1\n}\n`;
}
async function launchInstaller(payload) {
  const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const cmdExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  const helperDir = path.dirname(payload.logFile);
  await fsp.mkdir(helperDir, { recursive: true });
  const scriptFile = path.join(helperDir, 'install-helper.ps1');
  // Write UTF-8 with BOM so Windows PowerShell 5.1 reads Chinese messages cleanly.
  await fsp.writeFile(scriptFile, '\uFEFF' + installScript(payload), 'utf8');
  // Spawning powershell.exe directly with `detached: true` on Windows sets
  // DETACHED_PROCESS (no console), causing PowerShell 5.1 ConsoleHost to exit 0
  // immediately without running a single line. Launching via `cmd.exe /d /v:on /c
  // start "" /b` gives PowerShell a hidden console (CREATE_NO_WINDOW) while
  // letting it outlive Electron's shutdown, and delayed `!VAR!` expansion safely
  // preserves paths containing spaces, `&`, `'`, `!`, or `%`.
  // Strip inherited PSModulePath (e.g. from PowerShell 7 / pwsh on CI or dev machines)
  // so Windows PowerShell 5.1 always resolves its own built-in system modules cleanly.
  const childEnv = { ...process.env, SHINEAI_PS_EXE: psExe, SHINEAI_UPDATER_SCRIPT: scriptFile };
  for (const key of Object.keys(childEnv)) {
    if (key.toLowerCase() === 'psmodulepath') delete childEnv[key];
  }
  const child = spawn(
    cmdExe,
    [
      '/d', '/v:on', '/c',
      'start', '""', '/b',
      '"!SHINEAI_PS_EXE!"',
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-File', '"!SHINEAI_UPDATER_SCRIPT!"',
    ],
    {
      detached: false,
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: 'ignore',
      env: childEnv,
    },
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('启动更新助手超时，请重试。')), 10000);
    timer.unref?.();
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('exit', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`启动更新助手失败（退出码 ${code}）。`));
    });
  });
}
function formatUpdateError(error) {
  const raw = String(error?.message || '');
  const causeMsg = String(error?.cause?.message || '');
  const code = String(error?.code || error?.cause?.code || '');
  const combined = `${raw} ${causeMsg} ${code}`;
  if (/timeout|abort|ERR_TIMED_OUT|UND_ERR_CONNECT_TIMEOUT/i.test(combined)) {
    return '连接更新服务超时，请检查网络或系统代理后重试。';
  }
  if (/fetch failed|ERR_CONNECTION|ERR_PROXY|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_TUNNEL_CONNECTION_FAILED|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN/i.test(combined)) {
    return '无法连接到更新服务器，请检查网络连接或系统代理设置后重试。';
  }
  return raw || '更新失败，请重试。';
}
// Use Electron's Chromium network stack (`net.request`) so updater downloads
// automatically follow Windows/macOS system proxy and PAC rules while keeping
// manual redirect inspection intact.
function createElectronNetFetch(electronNet, directFetch = globalThis.fetch, mirrorOrigin = '') {
  function rawElectronFetch(url, { signal, headers } = {}) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let stream = null;
      const req = electronNet.request({ method: 'GET', url, redirect: 'manual' });
      for (const [key, value] of Object.entries(headers || {})) req.setHeader(key, value);
      const cleanupAbort = () => { if (signal) signal.removeEventListener('abort', onAbort); };
      const onAbort = () => {
        const abortErr = new Error('Request aborted');
        try { req.abort(); } catch {}
        if (!settled) {
          settled = true;
          cleanupAbort();
          reject(abortErr);
        } else if (stream && !stream.destroyed) {
          cleanupAbort();
          stream.destroy(abortErr);
        }
      };
      if (signal) {
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      req.on('redirect', (statusCode, _method, redirectUrl) => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        try { req.abort(); } catch {}
        const responseHeaders = new Headers();
        if (redirectUrl) responseHeaders.set('location', redirectUrl);
        resolve({ status: statusCode, ok: false, headers: responseHeaders, body: { cancel: async () => {} } });
      });
      req.on('response', res => {
        if (settled) return;
        settled = true;
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers || {})) {
          responseHeaders.set(key, Array.isArray(value) ? value.join(', ') : String(value));
        }
        stream = new Readable({
          read() { try { res.resume(); } catch {} },
        });
        res.on('data', chunk => {
          if (!stream.push(chunk)) { try { res.pause(); } catch {} }
        });
        res.on('end', () => { cleanupAbort(); stream.push(null); });
        res.on('error', err => { cleanupAbort(); stream.destroy(err); });
        stream.cancel = async () => {
          cleanupAbort();
          try { req.abort(); } catch {}
          if (!stream.destroyed) stream.destroy();
        };
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          headers: responseHeaders,
          body: stream,
        });
      });
      req.on('error', err => {
        cleanupAbort();
        if (!settled) {
          settled = true;
          reject(err);
        } else if (stream && !stream.destroyed) {
          stream.destroy(err);
        }
      });
      req.end();
    });
  }
  return async function electronNetFetch(url, options = {}) {
    const parsed = (() => { try { return new URL(url); } catch { return null; } })();
    const isGithubApi = parsed?.hostname === 'api.github.com';
    const isMirror = Boolean(mirrorOrigin && parsed && parsed.origin === mirrorOrigin);
    try {
      const response = await rawElectronFetch(url, options);
      // Shared proxy exit IPs frequently hit GitHub's 60/hr unauthenticated API limit;
      // and misconfigured system proxies can reject direct domestic mirror IPs with 502/503/504.
      // Fall back to direct fetch (user's own network) in both cases.
      const shouldDirectFallback = (isGithubApi && (response.status === 403 || response.status === 429))
        || (isMirror && (response.status === 502 || response.status === 503 || response.status === 504));
      if (shouldDirectFallback && typeof directFetch === 'function') {
        try {
          const direct = await directFetch(url, options);
          if (direct.ok) {
            await response.body?.cancel().catch(() => {});
            return direct;
          }
          await direct.body?.cancel().catch(() => {});
        } catch {}
      }
      return response;
    } catch (error) {
      if ((isGithubApi || isMirror) && typeof directFetch === 'function' && !options.signal?.aborted) {
        try { return await directFetch(url, options); } catch {}
      }
      throw error;
    }
  };
}
function resolveDefaultFetch(explicitFetch, explicitNet, mirrorOrigin = '') {
  if (typeof explicitFetch === 'function') return explicitFetch;
  let electronNet = explicitNet;
  if (!electronNet && process.versions?.electron) {
    try { electronNet = require('electron')?.net; } catch {}
  }
  if (electronNet && typeof electronNet.request === 'function') {
    return createElectronNetFetch(electronNet, globalThis.fetch, mirrorOrigin);
  }
  return globalThis.fetch;
}
class InstallerUpdater extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.mirror = resolveMirrorConfig(options);
    this.fetch = resolveDefaultFetch(options.fetch, options.net, this.mirror?.origin || '');
    const autoUpdateEnabled = typeof options.autoUpdateEnabled === 'boolean'
      ? options.autoUpdateEnabled
      : readAutoUpdatePref(options.cacheDir);
    this.state = { status: 'idle', currentVersion: options.version, enabled: true, isForcedUpgrade: false,
      autoUpdateEnabled,
      canInstall: !!options.packaged && (options.platform || process.platform) === 'win32' && (options.arch || process.arch) === 'x64',
      source: `GitHub · ${REPO}`, message: '点击检查更新，下载新版完整安装包。', percent: 0 };
    this.selected = null;
    this.operation = null;
    this.downloaded = null;
    this._initialTimer = null;
    this._intervalTimer = null;
    this._retryTimer = null;
  }
  getState() { return { ...this.state, installReady: !!this.downloaded }; }
  setState(value) { Object.assign(this.state, value); this.emit('state', this.getState()); }
  async setAutoUpdateEnabled(enabled) {
    const next = Boolean(enabled);
    await writeAutoUpdatePref(this.options.cacheDir, next);
    this.setState({ autoUpdateEnabled: next });
    if (next && this.state.canInstall && !this.operation && !this.downloaded && this.state.status !== 'installing') {
      void this.checkAndAutoDownload({ silent: true });
    }
    return { success: true, state: this.getState() };
  }
  startAutoCheck({ initialDelayMs = DEFAULT_INITIAL_CHECK_DELAY_MS, intervalMs = DEFAULT_CHECK_INTERVAL_MS, retryDelayMs = DEFAULT_RETRY_AFTER_FAILURE_MS } = {}) {
    this.stopAutoCheck();
    if (!this.state.canInstall) return false;
    const scheduleRetry = () => {
      if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }
      if (!this.state.autoUpdateEnabled || !(Number(retryDelayMs) > 0)) return;
      this._retryTimer = setTimeout(() => {
        this._retryTimer = null;
        run();
      }, Number(retryDelayMs));
      this._retryTimer.unref?.();
    };
    const run = () => {
      if (!this.state.autoUpdateEnabled || this.operation) return;
      void this.checkAndAutoDownload({ silent: true }).then((res) => {
        if (res && !res.success && !res.skipped) scheduleRetry();
      }).catch(() => scheduleRetry());
    };
    this._initialTimer = setTimeout(run, Math.max(0, Number(initialDelayMs) || 0));
    this._initialTimer.unref?.();
    if (Number(intervalMs) > 0) {
      this._intervalTimer = setInterval(run, Number(intervalMs));
      this._intervalTimer.unref?.();
    }
    return true;
  }
  stopAutoCheck() {
    if (this._initialTimer) { clearTimeout(this._initialTimer); this._initialTimer = null; }
    if (this._intervalTimer) { clearInterval(this._intervalTimer); this._intervalTimer = null; }
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }
  }
  async checkAndAutoDownload({ silent = true } = {}) {
    if (!this.state.autoUpdateEnabled) return { success: true, skipped: 'disabled', state: this.getState() };
    if (!this.state.canInstall) return { success: true, skipped: 'unsupported', state: this.getState() };
    if (this.operation || ['verifying', 'installing'].includes(this.state.status)) {
      return { success: true, skipped: 'busy', state: this.getState() };
    }
    const prevState = { ...this.state };
    const prevSelected = this.selected;
    const prevDownloaded = this.downloaded;
    let checkRes;
    if (silent) {
      this.operation = 'silent-check';
      appendAutoLog(this.options.cacheDir, `silent check started (current=${this.options.version})`);
      try {
        const { selected } = await this.fetchLatestCandidate({ silent: true });
        if (!selected) {
          this.selected = null;
          this.downloaded = null;
          await pruneStaleCachedInstallers(this.options.cacheDir, null);
          appendAutoLog(this.options.cacheDir, 'no newer Windows x64 release found');
          this.setState({ status: 'not-available', latestVersion: null, releaseNotes: '', size: 0, percent: 0,
            checkedAt: new Date().toISOString(), message: '当前已是最新版本。' });
          return { success: true, state: this.getState() };
        }
        // Already downloaded and verified this exact version -> keep ready without re-downloading.
        if (prevDownloaded && prevSelected?.version === selected.version && prevSelected?.name === selected.name) {
          this.selected = selected;
          this.downloaded = prevDownloaded;
          this.setState({ checkedAt: new Date().toISOString(), releaseNotes: selected.notes || prevState.releaseNotes || '' });
          return { success: true, state: this.getState() };
        }
        this.selected = selected;
        const cached = selected?.digest ? await findCachedInstaller(this.options.cacheDir, selected, selected.digest) : null;
        if (cached) {
          this.downloaded = cached;
          await pruneStaleCachedInstallers(this.options.cacheDir, cached.file);
          appendAutoLog(this.options.cacheDir, `reused verified cached installer for ${selected.version}`);
          this.setState({ status: 'downloaded', latestVersion: selected.version, releaseNotes: selected.notes || '',
            size: selected.size || 0, percent: 100, transferred: selected.size || 0, checkedAt: new Date().toISOString(),
            message: `新版本 ${selected.version} 已下载并校验完成，可重启以更新。` });
          return { success: true, state: this.getState() };
        }
        appendAutoLog(this.options.cacheDir, `found ${selected.version} (${selected.size} bytes), starting background download`);
        this.setState({ status: 'available', latestVersion: selected.version, releaseNotes: selected.notes || '',
          size: selected.size || 0, percent: 0, checkedAt: new Date().toISOString(),
          message: `发现新版本 ${selected.version}，正在后台下载…` });
      } catch (err) {
        appendAutoLog(this.options.cacheDir, `silent check failed: ${formatUpdateError(err)} (${err?.message || ''})`);
        // Silent background check failures stay completely unobtrusive and preserve any ready update.
        this.selected = prevSelected;
        this.downloaded = prevDownloaded;
        return { success: false, silent: true, state: this.getState() };
      } finally {
        this.operation = null;
      }
      if (!this.state.autoUpdateEnabled) return { success: true, state: this.getState() };
      const dlRes = await this.download({ silent: true, previousReady: prevDownloaded ? { state: prevState, selected: prevSelected, downloaded: prevDownloaded } : null });
      return dlRes;
    }
    checkRes = await this.check();
    if (!checkRes.success) return checkRes;
    if (this.state.status === 'available' && this.state.autoUpdateEnabled) {
      return this.download();
    }
    return checkRes;
  }
  async fetchLatestCandidate({ silent = false } = {}) {
    if (this.mirror) {
      try {
        const raw = await this.text(this.mirror.manifestUrl, 2 * 1024 ** 2, MIRROR_CHECK_TIMEOUT_MS);
        const manifest = verifyMirrorManifest(raw, this.mirror.publicKey);
        const selected = selectMirrorRelease(manifest, this.options.version, this.mirror);
        if (selected || manifest.releases.length > 0) {
          if (silent) appendAutoLog(this.options.cacheDir, `mirror check ok (latest=${selected?.version || 'up-to-date'})`);
          return { selected, via: 'mirror' };
        }
      } catch (err) {
        if (silent) appendAutoLog(this.options.cacheDir, `mirror check fallback to GitHub: ${err?.message || err}`);
      }
    }
    const releases = JSON.parse(await this.text(RELEASES, 2 * 1024 ** 2));
    const selected = selectRelease(releases, this.options.version);
    return { selected, via: 'github' };
  }
  async request(url, signal, extraHeaders = null) {
    for (let redirects = 0; redirects < 6; redirects++) {
      const target = new URL(url);
      if (!isTrustedRequestTarget(target, this.mirror)) throw Error('更新下载重定向地址不可信');
      const headers = {
        'User-Agent': 'ShineAI-Updater',
        'Accept': target.hostname === 'api.github.com'
          ? 'application/vnd.github+json'
          : (target.pathname.endsWith('.json') ? 'application/json' : 'application/octet-stream'),
        ...(extraHeaders && target.hostname !== 'api.github.com' ? extraHeaders : {}),
      };
      const response = await this.fetch(target.href, { signal, redirect: 'manual', headers });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) throw Error('下载服务返回了空重定向');
        url = new URL(location, target).href;
        continue;
      }
      if (!response.ok) {
        const rateLimited = target.hostname === 'api.github.com' && (response.status === 403 || response.status === 429) && response.headers?.get?.('x-ratelimit-remaining') === '0';
        await response.body?.cancel();
        if (rateLimited) throw Error('GitHub 更新接口限流（共享代理 IP 常见），请稍后重试或切换代理节点。');
        throw Error(`更新服务请求失败（HTTP ${response.status}）`);
      }
      return response;
    }
    throw Error('下载服务重定向次数过多');
  }
  async text(url, limit, timeoutMs = 30000) {
    const response = await this.request(url, AbortSignal.timeout(timeoutMs));
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw Error('更新服务响应过大');
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  async perform(action, { onError = null } = {}) {
    if (this.operation) return { success: false, error: '更新操作正在进行，请稍候', state: this.getState() };
    this.operation = action;
    try { await action(); return { success: true, state: this.getState() }; }
    catch (error) {
      const message = formatUpdateError(error);
      if (typeof onError === 'function') {
        onError(error, message);
      } else {
        this.setState({ status: 'error', message });
      }
      return { success: false, error: message, state: this.getState() };
    } finally { this.operation = null; }
  }
  check() {
    return this.perform(async () => {
      this.setState({ status: 'checking', message: '正在检查新版本…', percent: 0 });
      if ((this.options.platform || process.platform) !== 'win32' || (this.options.arch || process.arch) !== 'x64') throw Error('当前更新入口仅支持 Windows x64 安装版。');
      const { selected } = await this.fetchLatestCandidate({ silent: false });
      this.selected = selected;
      const cached = selected?.digest ? await findCachedInstaller(this.options.cacheDir, selected, selected.digest) : null;
      this.downloaded = cached;
      if (cached) {
        await pruneStaleCachedInstallers(this.options.cacheDir, cached.file);
        this.setState({ status: 'downloaded', latestVersion: selected.version, releaseNotes: selected.notes || '',
          size: selected.size || 0, percent: 100, transferred: selected.size || 0, checkedAt: new Date().toISOString(),
          message: this.state.canInstall ? `发现新版本 ${selected.version}，已找到本地校验通过的安装包，可直接退出并安装。` : `发现新版本 ${selected.version}，本地安装包已就绪。开发版不执行安装。` });
        return;
      }
      if (!selected) {
        await pruneStaleCachedInstallers(this.options.cacheDir, null);
      }
      this.setState({ status: selected ? 'available' : 'not-available', latestVersion: selected?.version || null,
        releaseNotes: selected?.notes || '', size: selected?.size || 0, checkedAt: new Date().toISOString(),
        message: selected ? `发现新版本 ${selected.version}，可下载完整安装包。` : '当前发布列表中没有更高版本的 Windows 安装包。' });
    });
  }
  download({ silent = false, previousReady = null } = {}) {
    return this.perform(async () => {
      if (!this.selected) throw Error('请先检查更新');
      const selected = this.selected;
      this.downloaded = null;
      this.setState({ status: 'downloading', percent: 0, transferred: 0, message: silent ? `正在后台下载新版本 ${selected.version}…` : '正在下载安装包…' });
      const checksum = parseChecksum(await this.text(selected.checksumUrl, 2048), selected.name);
      if (selected.digest && checksum !== selected.digest) throw Error('发布资源摘要与校验文件不一致');
      const cached = await findCachedInstaller(this.options.cacheDir, selected, checksum);
      if (cached) {
        this.downloaded = cached;
        await pruneStaleCachedInstallers(this.options.cacheDir, cached.file);
        if (silent) appendAutoLog(this.options.cacheDir, `reused verified cached installer for ${selected.version}`);
        this.setState({ status: 'downloaded', percent: 100, transferred: selected.size,
          message: this.state.canInstall ? `新版本 ${selected.version} 已下载并校验完成，可重启以更新。` : '已复用本地校验通过的安装包。开发版不执行安装，请使用安装版完成更新。' });
        return;
      }
      await fsp.mkdir(this.options.cacheDir, { recursive: true });
      const partialDir = path.join(this.options.cacheDir, 'partial');
      const partial = path.join(partialDir, `${selected.name}.${checksum.slice(0, 12)}.part`);
      let existingBytes = 0;
      try {
        const info = await fsp.lstat(partial);
        if (info.isFile() && !info.isSymbolicLink() && info.size > 0 && info.size <= selected.size) {
          existingBytes = info.size;
        } else {
          await fsp.rm(partial, { force: true }).catch(() => {});
        }
      } catch {}
      const remainingNeed = Math.max(0, selected.size - existingBytes);
      const stat = await fsp.statfs(this.options.cacheDir);
      if (stat.bavail * stat.bsize < remainingNeed + 64 * 1024 ** 2) throw Error('更新缓存所在磁盘空间不足');
      await fsp.mkdir(partialDir, { recursive: true });

      const maxAttempts = Math.max(1, Number(this.options.maxDownloadAttempts) || DEFAULT_MAX_DOWNLOAD_ATTEMPTS);
      const chunkTimeoutMs = Math.max(1000, Number(this.options.chunkTimeoutMs) || DEFAULT_CHUNK_TIMEOUT_MS);
      const baseRetryDelayMs = Math.max(0, this.options.resumeRetryDelayMs ?? DEFAULT_RESUME_DELAY_MS);
      let received = existingBytes;
      if (received > 0) {
        this.setState({ transferred: received, percent: received / selected.size * 100 });
      }

      for (let attempt = 1; attempt <= maxAttempts && received < selected.size; attempt++) {
        let handle = null, timer = null;
        const controller = new AbortController();
        const resetTimeout = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), chunkTimeoutMs); timer.unref?.(); };
        try {
          resetTimeout();
          const wantResume = received > 0;
          const response = await this.request(
            selected.url,
            controller.signal,
            wantResume ? { Range: `bytes=${received}-` } : null
          );
          let writeOffset = 0;
          if (wantResume && response.status === 206) {
            if (!parseContentRange(response.headers.get('content-range'), received, selected.size)) {
              await response.body?.cancel();
              throw Error('安装包续传范围与发布信息不一致');
            }
            writeOffset = received;
            handle = await fsp.open(partial, 'r+');
          } else {
            const contentLength = response.headers.get('content-length');
            if (contentLength && Number(contentLength) !== selected.size) {
              await response.body?.cancel();
              throw Error('安装包下载长度与发布信息不一致');
            }
            received = 0;
            writeOffset = 0;
            handle = await fsp.open(partial, 'w');
          }
          let lastProgress = 0;
          for await (const chunk of response.body) {
            resetTimeout();
            if (received + chunk.length > selected.size) throw Error('下载内容超过预期安装包大小');
            let chunkOffset = 0;
            while (chunkOffset < chunk.length) {
              const result = await handle.write(chunk, chunkOffset, chunk.length - chunkOffset, writeOffset);
              chunkOffset += result.bytesWritten;
              writeOffset += result.bytesWritten;
            }
            received = writeOffset;
            if (Date.now() - lastProgress > 150) {
              lastProgress = Date.now();
              this.setState({ transferred: received, percent: received / selected.size * 100 });
            }
          }
          clearTimeout(timer);
          await handle.close(); handle = null;
          if (received < selected.size) {
            throw Error(`下载连接提前断开（已接收 ${received}/${selected.size} 字节）`);
          }
        } catch (error) {
          controller.abort();
          await handle?.close().catch(() => {});
          if (silent) appendAutoLog(this.options.cacheDir, `download attempt ${attempt}/${maxAttempts} interrupted at ${received}/${selected.size}: ${error?.message || ''}`);
          if (!isRetryableDownloadError(error) || attempt >= maxAttempts) {
            if (!isRetryableDownloadError(error)) {
              await fsp.rm(partialDir, { recursive: true, force: true }).catch(() => {});
            }
            throw error;
          }
          const delay = Math.min(15000, baseRetryDelayMs * attempt);
          if (delay > 0) await new Promise(resolve => { const t = setTimeout(resolve, delay); t.unref?.(); });
        } finally {
          clearTimeout(timer);
        }
      }

      if (received !== selected.size || await hashFile(partial) !== checksum) {
        await fsp.rm(partialDir, { recursive: true, force: true }).catch(() => {});
        throw Error('安装包完整性校验失败，请重新下载');
      }
      const dir = await fsp.mkdtemp(path.join(this.options.cacheDir, 'download-'));
      const file = path.join(dir, selected.name);
      try {
        await fsp.rename(partial, file);
      } catch (err) {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        throw err;
      }
      await fsp.rm(partialDir, { recursive: true, force: true }).catch(() => {});
      this.downloaded = { file, checksum, size: selected.size };
      await pruneStaleCachedInstallers(this.options.cacheDir, file);
      if (silent) appendAutoLog(this.options.cacheDir, `verified download ready: ${selected.version} -> ${file}`);
      this.setState({ status: 'downloaded', percent: 100, transferred: received,
        message: this.state.canInstall ? `新版本 ${selected.version} 已下载并校验完成，可重启以更新。` : '下载完成并已校验。开发版不执行安装，请使用安装版完成更新。' });
    }, {
      onError: silent ? (_err, msg) => {
        appendAutoLog(this.options.cacheDir, `silent download paused: ${msg}`);
        if (previousReady?.downloaded) {
          this.selected = previousReady.selected;
          this.downloaded = previousReady.downloaded;
          this.setState({ ...previousReady.state, autoUpdateEnabled: this.state.autoUpdateEnabled });
        } else if (this.selected) {
          this.setState({ status: 'available', message: `发现新版本 ${this.selected.version}，可继续下载完整安装包。` });
        } else {
          this.setState({ status: 'idle', percent: 0, transferred: 0, message: '点击检查更新，下载新版完整安装包。' });
        }
      } : null,
    });
  }
  install() {
    return this.perform(async () => {
      if (!this.state.canInstall) throw Error('开发版或当前平台不执行安装，请使用 Windows x64 安装版。');
      if (!this.downloaded) throw Error('请先下载并校验安装包');
      const busy = this.options.busy || busySessions;
      if (await busy()) throw Error('仍有任务正在执行或排队，请结束任务后再安装。');
      this.setState({ status: 'verifying', message: '正在重新校验安装包…' });
      const info = await fsp.lstat(this.downloaded.file);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== this.downloaded.size || await hashFile(this.downloaded.file) !== this.downloaded.checksum) {
        this.downloaded = null; throw Error('安装包已被修改，请重新下载');
      }
      if (await busy()) throw Error('有新任务开始执行，请稍后再安装。');
      appendAutoLog(this.options.cacheDir, `install handoff started for ${this.state.latestVersion || 'unknown'} (pid=${process.pid})`);
      await (this.options.launch || launchInstaller)({ ...this.downloaded, executable: this.options.executable || process.execPath, pid: process.pid, logFile: path.join(this.options.cacheDir, 'last-install-error.log') });
      appendAutoLog(this.options.cacheDir, 'install helper spawned; quitting ShineAI');
      this.setState({ status: 'installing', message: '正在退出 ShineAI，安装完成后将重新打开。' });
      this.options.quit();
    });
  }
}
function registerInstallerUpdate({ app, ipcMain, BrowserWindow, ...overrides }) {
  const service = new InstallerUpdater({ version: app.getVersion(), packaged: app.isPackaged,
    cacheDir: path.join(app.getPath('userData'), 'installer-updates'), quit: () => setTimeout(() => app.quit(), 200), ...overrides });
  const methods = {
    state: () => service.getState(),
    check: () => service.check(),
    download: () => service.download(),
    install: () => service.install(),
    'set-auto': (_event, payload) => {
      const enabled = typeof payload === 'boolean' ? payload : Boolean(payload?.enabled);
      return service.setAutoUpdateEnabled(enabled);
    },
  };
  for (const [method, handler] of Object.entries(methods)) ipcMain.handle(CHANNEL + method, handler);
  service.on('state', state => { for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(CHANNEL + 'changed', state); });
  const shouldSchedule = service.state.canInstall
    && process.env.SHINEAI_DISABLE_AUTO_UPDATE !== '1'
    && overrides.autoSchedule !== false;
  if (shouldSchedule) {
    const start = () => service.startAutoCheck({
      initialDelayMs: overrides.initialDelayMs ?? DEFAULT_INITIAL_CHECK_DELAY_MS,
      intervalMs: overrides.intervalMs ?? DEFAULT_CHECK_INTERVAL_MS,
    });
    if (typeof app.whenReady === 'function') {
      app.whenReady().then(start).catch(() => {});
    } else {
      start();
    }
    if (typeof app.once === 'function') {
      app.once('before-quit', () => service.stopAutoCheck());
    }
  }
  return service;
}
module.exports = { InstallerUpdater, registerInstallerUpdate, selectRelease, selectMirrorRelease, verifyMirrorManifest, resolveMirrorConfig, compareVersions, parseChecksum, busySessions, installScript, launchInstaller, findCachedInstaller, pruneStaleCachedInstallers, createElectronNetFetch, formatUpdateError, CHANNEL, DEFAULT_MIRROR_BASE_URL, DEFAULT_MIRROR_PUBLIC_KEY, DEFAULT_INITIAL_CHECK_DELAY_MS, DEFAULT_CHECK_INTERVAL_MS };
