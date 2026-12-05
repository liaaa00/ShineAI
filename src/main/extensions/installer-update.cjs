'use strict';
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const REPO = 'liaaa00/ShineAI';
const RELEASES = `https://api.github.com/repos/${REPO}/releases?per_page=30`;
const MAX_PACKAGE = 4 * 1024 ** 3;
const CHANNEL = 'dev:installer-update:';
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
function installScript({ file, checksum, executable, pid, logFile }) {
  const quote = text => "'" + String(text).replaceAll("'", "''") + "'";
  const directory = path.dirname(executable);
  // A separate process waits for normal app shutdown; it never kills the app.
  return `$ErrorActionPreference = 'Stop'\ntry {\n  $parent = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue\n  if ($parent -and -not $parent.WaitForExit(60000)) { throw 'ShineAI did not exit; installation cancelled.' }\n  if ((Get-FileHash -LiteralPath ${quote(file)} -Algorithm SHA256).Hash.ToLowerInvariant() -ne ${quote(checksum)}) { throw 'Installer checksum mismatch.' }\n  $installer = Start-Process -FilePath ${quote(file)} -ArgumentList @('/S', '--force-run', ${quote('/D=' + directory)}) -Wait -PassThru\n  if ($installer.ExitCode -ne 0) { throw ('Installer failed: ' + $installer.ExitCode) }\n} catch {\n  $_.Exception.Message | Out-File -LiteralPath ${quote(logFile)} -Encoding utf8\n  Add-Type -AssemblyName PresentationFramework\n  [System.Windows.MessageBox]::Show('更新未完成，原会话数据未被更新器修改。请重新打开 ShineAI 后重试。详情：' + ${quote(logFile)}, 'ShineAI 更新') | Out-Null\n  exit 1\n}\n`;
}
async function launchInstaller(payload) {
  const child = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(installScript(payload), 'utf16le').toString('base64')],
    { detached: true, windowsHide: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref();
}
class InstallerUpdater extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.fetch = options.fetch || globalThis.fetch;
    this.state = { status: 'idle', currentVersion: options.version, enabled: true, isForcedUpgrade: false,
      canInstall: !!options.packaged && (options.platform || process.platform) === 'win32' && (options.arch || process.arch) === 'x64',
      source: `GitHub · ${REPO}`, message: '点击检查更新，下载新版完整安装包。', percent: 0 };
    this.selected = null;
    this.operation = null;
    this.downloaded = null;
  }
  getState() { return { ...this.state, installReady: !!this.downloaded }; }
  setState(value) { Object.assign(this.state, value); this.emit('state', this.getState()); }
  async request(url, signal) {
    for (let redirects = 0; redirects < 6; redirects++) {
      const target = new URL(url);
      if (target.protocol !== 'https:' || target.username || target.password || target.port || !['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(target.hostname)) throw Error('更新下载重定向地址不可信');
      const response = await this.fetch(target.href, { signal, redirect: 'manual', headers: { 'User-Agent': 'ShineAI-Updater', 'Accept': target.hostname === 'api.github.com' ? 'application/vnd.github+json' : 'application/octet-stream' } });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) throw Error('下载服务返回了空重定向');
        url = new URL(location, target).href;
        continue;
      }
      if (!response.ok) { await response.body?.cancel(); throw Error(`更新服务请求失败（HTTP ${response.status}）`); }
      return response;
    }
    throw Error('下载服务重定向次数过多');
  }
  async text(url, limit) {
    const response = await this.request(url, AbortSignal.timeout(30000));
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw Error('更新服务响应过大');
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  async perform(action) {
    if (this.operation) return { success: false, error: '更新操作正在进行，请稍候', state: this.getState() };
    this.operation = action;
    try { await action(); return { success: true, state: this.getState() }; }
    catch (error) {
      const message = /timeout|abort/i.test(error.message || '') ? '更新请求超时，请检查网络后重试。' : error.message || '更新失败，请重试。';
      this.setState({ status: 'error', message });
      return { success: false, error: message, state: this.getState() };
    } finally { this.operation = null; }
  }
  check() {
    return this.perform(async () => {
      this.setState({ status: 'checking', message: '正在检查新版本…', percent: 0 });
      if ((this.options.platform || process.platform) !== 'win32' || (this.options.arch || process.arch) !== 'x64') throw Error('当前更新入口仅支持 Windows x64 安装版。');
      const releases = JSON.parse(await this.text(RELEASES, 2 * 1024 ** 2));
      const selected = selectRelease(releases, this.options.version);
      this.selected = selected;
      this.downloaded = null;
      this.setState({ status: selected ? 'available' : 'not-available', latestVersion: selected?.version || null,
        releaseNotes: selected?.notes || '', size: selected?.size || 0, checkedAt: new Date().toISOString(),
        message: selected ? `发现新版本 ${selected.version}，可下载完整安装包。` : '当前发布列表中没有更高版本的 Windows 安装包。' });
    });
  }
  download() {
    return this.perform(async () => {
      if (!this.selected) throw Error('请先检查更新');
      const selected = this.selected;
      this.downloaded = null;
      this.setState({ status: 'downloading', percent: 0, transferred: 0, message: '正在下载安装包…' });
      const checksum = parseChecksum(await this.text(selected.checksumUrl, 2048), selected.name);
      if (selected.digest && checksum !== selected.digest) throw Error('发布资源摘要与校验文件不一致');
      await fsp.mkdir(this.options.cacheDir, { recursive: true });
      const stat = await fsp.statfs(this.options.cacheDir);
      if (stat.bavail * stat.bsize < selected.size + 64 * 1024 ** 2) throw Error('更新缓存所在磁盘空间不足');
      const dir = await fsp.mkdtemp(path.join(this.options.cacheDir, 'download-'));
      const partial = path.join(dir, selected.name + '.part'), file = path.join(dir, selected.name);
      let handle, timer;
      const controller = new AbortController();
      const resetTimeout = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), 30000); timer.unref?.(); };
      try {
        resetTimeout();
        const response = await this.request(selected.url, controller.signal);
        const contentLength = response.headers.get('content-length');
        if (contentLength && Number(contentLength) !== selected.size) { await response.body?.cancel(); throw Error('安装包下载长度与发布信息不一致'); }
        handle = await fsp.open(partial, 'wx');
        const hash = crypto.createHash('sha256'); let received = 0, lastProgress = 0;
        for await (const chunk of response.body) {
          resetTimeout(); received += chunk.length;
          if (received > selected.size) throw Error('下载内容超过预期安装包大小');
          hash.update(chunk);
          let offset = 0;
          while (offset < chunk.length) { const result = await handle.write(chunk, offset, chunk.length - offset); offset += result.bytesWritten; }
          if (Date.now() - lastProgress > 150) {
            lastProgress = Date.now(); this.setState({ transferred: received, percent: received / selected.size * 100 });
          }
        }
        clearTimeout(timer);
        await handle.close(); handle = null;
        if (received !== selected.size || hash.digest('hex') !== checksum) throw Error('安装包完整性校验失败，请重新下载');
        await fsp.rename(partial, file);
        this.downloaded = { file, checksum, size: selected.size };
        this.setState({ status: 'downloaded', percent: 100, transferred: received,
          message: this.state.canInstall ? '下载完成并已校验。任务结束后可退出并安装。' : '下载完成并已校验。开发版不执行安装，请使用安装版完成更新。' });
      } catch (error) {
        controller.abort();
        await handle?.close().catch(() => {});
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        throw error;
      } finally { clearTimeout(timer); }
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
      await (this.options.launch || launchInstaller)({ ...this.downloaded, executable: this.options.executable || process.execPath, pid: process.pid, logFile: path.join(this.options.cacheDir, 'last-install-error.log') });
      this.setState({ status: 'installing', message: '正在退出 ShineAI，安装完成后将重新打开。' });
      this.options.quit();
    });
  }
}
function registerInstallerUpdate({ app, ipcMain, BrowserWindow, ...overrides }) {
  const service = new InstallerUpdater({ version: app.getVersion(), packaged: app.isPackaged,
    cacheDir: path.join(app.getPath('userData'), 'installer-updates'), quit: () => setTimeout(() => app.quit(), 200), ...overrides });
  const methods = { state: () => service.getState(), check: () => service.check(), download: () => service.download(), install: () => service.install() };
  for (const [method, handler] of Object.entries(methods)) ipcMain.handle(CHANNEL + method, handler);
  service.on('state', state => { for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(CHANNEL + 'changed', state); });
  return service;
}
module.exports = { InstallerUpdater, registerInstallerUpdate, selectRelease, compareVersions, parseChecksum, busySessions, installScript, CHANNEL };
