'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { InstallerUpdater, selectRelease, selectMirrorRelease, verifyMirrorManifest, resolveMirrorConfig, compareVersions, parseChecksum, busySessions, installScript, launchInstaller, createElectronNetFetch, formatUpdateError, DEFAULT_MIRROR_BASE_URL, DEFAULT_MIRROR_PUBLIC_KEY } = require('../src/main/extensions/installer-update.cjs');
const bytes = Buffer.from('MZ local fake installer; never execute');
const digest = crypto.createHash('sha256').update(bytes).digest('hex');
function release(version = '1.0.8', extra = {}) {
  const name = `ShineAI-${version}-windows-x64-setup.exe`;
  const base = `https://github.com/liaaa00/ShineAI/releases/download/v${version}/`;
  return { draft: false, prerelease: false, published_at: '2026-12-03T00:00:00Z', tag_name: `v${version}`, body: '<script>not executable notes</script>', assets: [
    { name, size: bytes.length, state: 'uploaded', digest: 'sha256:' + digest, browser_download_url: base + name },
    { name: name + '.sha256', size: 140, state: 'uploaded', browser_download_url: base + name + '.sha256' }
  ], ...extra };
}
async function fixture(t, overrides = {}, behavior = {}) {
  const directory = await fs.mkdtemp(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'installer-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const calls = []; let launches = 0, quits = 0;
  const fetch = async (url, options) => {
    calls.push(url); assert.equal(options.redirect, 'manual'); assert.ok(options.signal);
    if (behavior.fetch) return behavior.fetch(url, options);
    if (url.includes('api.github.com')) return new Response(JSON.stringify([release()]));
    if (url.endsWith('.sha256')) return new Response(`${digest}  ${release().assets[0].name}\n`);
    return new Response(behavior.body || bytes, { headers: { 'content-length': String(bytes.length) } });
  };
  const updater = new InstallerUpdater({ version: '1.0.7', packaged: true, platform: 'win32', arch: 'x64', cacheDir: directory,
    mirrorBaseUrl: null,
    fetch, busy: () => 0, launch: async () => { launches++; }, quit: () => { quits++; }, ...overrides });
  return { updater, calls, directory, launches: () => launches, quits: () => quits };
}
test('release selection compares package versions and excludes drafts, missing checksums, foreign URLs', () => {
  assert.equal(compareVersions('1.0.10', '1.0.9'), 1);
  assert.equal(selectRelease([release('1.0.7')], '1.0.7'), null);
  assert.equal(selectRelease([release('1.0.9', { draft: true }), release('1.0.8')], '1.0.7').version, '1.0.8');
  assert.equal(selectRelease([release('1.0.8', { prerelease: true })], '1.0.7'), null);
  assert.equal(selectRelease([release('1.0.8', { prerelease: true, tag_name: 'v1.0.8-local.20261203.r1' })], '1.0.7').version, '1.0.8');
  const missing = release(); missing.assets.pop(); assert.equal(selectRelease([missing], '1.0.7'), null);
  const foreign = release(); foreign.assets[0].browser_download_url = 'https://github.com/other/repo/releases/download/v1/a.exe';
  assert.throws(() => selectRelease([foreign], '1.0.7'), /不属于/);
  assert.throws(() => parseChecksum(digest + '  other.exe', release().assets[0].name), /不匹配/);
});
test('check, verified download and explicit install handoff preserve status and do not install early', async t => {
  const f = await fixture(t); const states = []; f.updater.on('state', s => states.push(s.status));
  assert.equal((await f.updater.check()).success, true); assert.equal(f.updater.getState().status, 'available');
  assert.equal((await f.updater.download()).success, true); assert.equal(f.updater.getState().status, 'downloaded');
  assert.equal(f.updater.getState().installReady, true); assert.equal(f.launches(), 0); assert.equal(f.quits(), 0);
  assert.deepEqual(await fs.readFile(f.updater.downloaded.file), bytes);
  assert.equal((await f.updater.install()).success, true); assert.equal(f.launches(), 1); assert.equal(f.quits(), 1);
  assert.ok(states.includes('verifying')); assert.equal(states.at(-1), 'installing');
});
test('bad hash cleans partial download and offers retry without launching', async t => {
  const f = await fixture(t, {}, { body: Buffer.alloc(bytes.length, 88) });
  await f.updater.check(); const result = await f.updater.download();
  assert.equal(result.success, false); assert.match(result.error, /校验失败/);
  assert.deepEqual(await fs.readdir(f.directory), []); assert.equal(f.launches(), 0);
});
test('tampered downloaded installer is rejected before handoff', async t => {
  const f = await fixture(t); await f.updater.check(); await f.updater.download();
  await fs.writeFile(f.updater.downloaded.file, Buffer.alloc(bytes.length));
  assert.equal((await f.updater.install()).success, false); assert.equal(f.launches(), 0); assert.equal(f.quits(), 0);
  assert.equal(f.updater.getState().installReady, false);
});
test('busy sessions block installation while keeping verified package available', async t => {
  let busy = 1; const f = await fixture(t, { busy: () => busy }); await f.updater.check(); await f.updater.download();
  assert.equal((await f.updater.install()).success, false); assert.equal(f.updater.getState().installReady, true); assert.equal(f.quits(), 0);
  busy = 0; assert.equal((await f.updater.install()).success, true);
});
test('new work starting during verification also blocks installation', async t => {
  let checks = 0; const f = await fixture(t, { busy: () => checks++ > 0 }); await f.updater.check(); await f.updater.download();
  assert.equal((await f.updater.install()).success, false); assert.equal(f.launches(), 0);
});
test('development runtime never installs and unavailable session state fails closed', async t => {
  const f = await fixture(t, { packaged: false }); await f.updater.check(); await f.updater.download();
  assert.equal((await f.updater.install()).success, false); assert.equal(f.launches(), 0);
  assert.throws(() => busySessions({}), /尚未就绪/);
  assert.equal(busySessions({ sessions: new Map([['a', { status: 'running' }], ['b', { status: 'waiting_input' }], ['c', { status: 'idle', inputQueue: ['queued'] }]]) }), 2);
});
test('failed network check returns readable error; insecure redirects are rejected', async t => {
  const f = await fixture(t, {}, { fetch: () => new Response('', { status: 503 }) });
  assert.match((await f.updater.check()).error, /503/);
  const g = await fixture(t, {}, { fetch: () => new Response(null, { status: 302, headers: { location: 'http://example.invalid/update.exe' } }) });
  assert.match((await g.updater.check()).error, /不可信/); assert.equal(g.calls.length, 1);
});
test('overlapping requests are rejected and helper safely quotes install paths', async t => {
  let finish; const f = await fixture(t, {}, { fetch: () => new Promise(resolve => { finish = resolve; }) });
  const first = f.updater.check(); assert.equal((await f.updater.check()).success, false);
  finish(new Response('[]')); await first;
  const script = installScript({ file: "C:\\User's folder\\setup.exe", checksum: digest, executable: 'D:\\应用 目录\\ShineAI.exe', pid: 42, logFile: 'D:\\logs\\update.log' });
  assert.match(script, /WaitForExit\(60000\)/); assert.match(script, /Cryptography\.SHA256/); assert.match(script, /User''s folder/); assert.match(script, /--force-run/); assert.doesNotMatch(script, /"\/D=/); assert.doesNotMatch(script, /Stop-Process/);
});
test('rebuild patches are idempotent and keep legacy cloud APIs disabled', async () => {
  const { patchInstallerRenderer, patchInstallerPreload } = await import('../scripts/patch-installer-update.mjs');
  const renderer = await fs.readFile(path.join(__dirname, '../src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  const preload = await fs.readFile(path.join(__dirname, '../src/preload/index.js'), 'utf8');
  const card = await fs.readFile(path.join(__dirname, '../src/renderer/assets/dev-installer-update.mjs'), 'utf8');
  assert.doesNotMatch(card, /GitHub|liaaa00|state\?\.source/);
  assert.equal(patchInstallerRenderer(renderer), renderer); assert.equal(patchInstallerPreload(preload), preload);
  const { isRemovedChannel } = require('../src/main/security/official-cloud-policy.cjs');
  assert.equal(isRemovedChannel('update:check'), true); assert.equal(isRemovedChannel('dev:installer-update:check'), false);
});
test('formatUpdateError translates fetch/proxy timeouts and createElectronNetFetch supports manual redirects and streaming', async () => {
  const timeoutErr = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
  assert.match(formatUpdateError(timeoutErr), /超时.*代理/);
  assert.match(formatUpdateError(new TypeError('fetch failed')), /无法连接到更新服务器/);
  assert.match(formatUpdateError(new Error('net::ERR_PROXY_CONNECTION_FAILED')), /无法连接到更新服务器/);

  let aborted = 0;
  const fakeNet = {
    request({ url }) {
      const req = new EventEmitter();
      req.setHeader = () => {};
      req.abort = () => { aborted++; };
      req.end = () => {
        if (url.includes('redirect-hop')) {
          req.emit('redirect', 302, 'GET', 'https://release-assets.githubusercontent.com/file.bin');
          return;
        }
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = { 'content-length': '5' };
        res.pause = () => {};
        res.resume = () => {};
        req.emit('response', res);
        res.emit('data', Buffer.from('hello'));
        res.emit('end');
      };
      return req;
    },
  };
  const netFetch = createElectronNetFetch(fakeNet);
  const hop = await netFetch('https://github.com/redirect-hop', { signal: AbortSignal.timeout(5000) });
  assert.equal(hop.status, 302);
  assert.equal(hop.headers.get('location'), 'https://release-assets.githubusercontent.com/file.bin');
  assert.equal(aborted, 1);

  const ok = await netFetch('https://release-assets.githubusercontent.com/file.bin', { signal: AbortSignal.timeout(5000) });
  assert.equal(ok.status, 200);
  const chunks = [];
  for await (const chunk of ok.body) chunks.push(Buffer.from(chunk));
  assert.equal(Buffer.concat(chunks).toString('utf8'), 'hello');

  // Shared proxy 403 rate-limit on api.github.com falls back to directFetch
  let directHits = 0;
  const rateLimitedNet = {
    request() {
      const req = new EventEmitter();
      req.setHeader = () => {};
      req.abort = () => {};
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = 403;
        res.headers = { 'x-ratelimit-remaining': '0' };
        res.pause = () => {};
        res.resume = () => {};
        req.emit('response', res);
        res.emit('end');
      };
      return req;
    },
  };
  const fallbackFetch = createElectronNetFetch(rateLimitedNet, async () => {
    directHits++;
    return new Response('[{"ok":true}]', { status: 200 });
  });
  const apiRes = await fallbackFetch('https://api.github.com/repos/liaaa00/ShineAI/releases', { signal: AbortSignal.timeout(5000) });
  assert.equal(apiRes.status, 200);
  assert.equal(directHits, 1);
});
test('check reuses verified cached installer on restart and installScript launches visible installer wizard', async t => {
  const f = await fixture(t);
  await f.updater.check();
  await f.updater.download();
  const savedFile = f.updater.downloaded.file;

  // Simulate app restart with a fresh InstallerUpdater pointing at the same cacheDir
  const f2 = await fixture(t, { cacheDir: f.directory });
  const res = await f2.updater.check();
  assert.equal(res.success, true);
  assert.equal(f2.updater.getState().status, 'downloaded');
  assert.equal(f2.updater.getState().installReady, true);
  assert.equal(f2.updater.downloaded.file, savedFile);
  assert.equal(f2.calls.length, 1, 'check() must not re-download cached verified installer');

  const script = installScript({ file: savedFile, checksum: digest, executable: 'E:\\AI\\ShineAI\\ShineAI.exe', pid: 123, logFile: 'E:\\logs\\err.log' });
  assert.doesNotMatch(script, /'\/S'/, 'installer should launch visibly instead of hidden silent mode');
  assert.match(script, /Where-Object \{ \$_\.Path -eq 'E:\\AI\\ShineAI\\ShineAI\.exe' \}/);
  assert.match(script, /Start-Process -FilePath 'E:\\AI\\ShineAI\\ShineAI\.exe' -WorkingDirectory 'E:\\AI\\ShineAI' -WindowStyle Normal/, 'installer helper must relaunch ShineAI after successful upgrade');
  assert.match(script, /install-helper\.log/, 'installer helper should write trace diagnostics');
});
test('background checkAndAutoDownload silently fetches, verifies, prunes old cache, respects toggle, and hides network errors', async t => {
  const f = await fixture(t);
  // Seed a stale older download directory to confirm pruning keeps only the active verified package
  const staleDir = path.join(f.directory, 'download-stale-old');
  await fs.mkdir(staleDir, { recursive: true });
  await fs.writeFile(path.join(staleDir, 'ShineAI-1.0.6-windows-x64-setup.exe'), 'old');

  const res = await f.updater.checkAndAutoDownload({ silent: true });
  assert.equal(res.success, true);
  assert.equal(f.updater.getState().status, 'downloaded');
  assert.equal(f.updater.getState().installReady, true);
  assert.equal(f.updater.getState().latestVersion, '1.0.8');
  assert.equal(f.launches(), 0);
  const dirsAfter = (await fs.readdir(f.directory)).filter(name => name.startsWith('download-'));
  assert.equal(dirsAfter.length, 1, 'stale download-* directory must be pruned after verified download');

  // Subsequent offline silent check must NOT clobber the already-ready downloaded update into an error state
  const offlineUpdater = await fixture(t, { cacheDir: f.directory }, { fetch: async () => new Response('', { status: 503 }) });
  // Prime offlineUpdater with ready state from cache via normal check first, then go offline
  let failNetwork = false;
  const flaky = await fixture(t, { cacheDir: f.directory }, {
    fetch: async (url, options) => {
      if (failNetwork) return new Response('', { status: 503 });
      if (url.includes('api.github.com')) return new Response(JSON.stringify([release()]));
      if (url.endsWith('.sha256')) return new Response(`${digest}  ${release().assets[0].name}\n`);
      return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
    }
  });
  await flaky.updater.checkAndAutoDownload({ silent: true });
  assert.equal(flaky.updater.getState().status, 'downloaded');
  failNetwork = true;
  const offlineTick = await flaky.updater.checkAndAutoDownload({ silent: true });
  assert.equal(offlineTick.success, false);
  assert.equal(flaky.updater.getState().status, 'downloaded', 'offline silent check must preserve downloaded state');
  assert.equal(flaky.updater.getState().installReady, true);
  assert.equal(offlineUpdater.updater.getState().status, 'idle');
  await offlineUpdater.updater.checkAndAutoDownload({ silent: true });
  assert.equal(offlineUpdater.updater.getState().status, 'idle', 'offline silent check from idle must stay quietly idle');

  // Disabling auto-update persists across restarts and skips background downloads
  await f.updater.setAutoUpdateEnabled(false);
  assert.equal(f.updater.getState().autoUpdateEnabled, false);
  const restarted = await fixture(t, { cacheDir: f.directory });
  assert.equal(restarted.updater.getState().autoUpdateEnabled, false);
  const skipped = await restarted.updater.checkAndAutoDownload({ silent: true });
  assert.equal(skipped.skipped, 'disabled');
  assert.equal(restarted.calls.length, 0);

  // Unpackaged dev runtime never schedules or runs background downloads
  const dev = await fixture(t, { packaged: false });
  assert.equal(dev.updater.startAutoCheck({ initialDelayMs: 5, intervalMs: 0 }), false);
  const devSkipped = await dev.updater.checkAndAutoDownload({ silent: true });
  assert.equal(devSkipped.skipped, 'unsupported');
  assert.equal(dev.calls.length, 0);

  // Titlebar pill visibility logic
  const { shouldShowTitlebarUpdatePill } = await import('../src/renderer/assets/dev-installer-update.mjs');
  assert.equal(shouldShowTitlebarUpdatePill({ status: 'idle', canInstall: true, installReady: false }), false);
  assert.equal(shouldShowTitlebarUpdatePill({ status: 'downloading', canInstall: true, installReady: false }), false);
  assert.equal(shouldShowTitlebarUpdatePill({ status: 'downloaded', canInstall: false, installReady: true }), false);
  assert.equal(shouldShowTitlebarUpdatePill({ status: 'downloaded', canInstall: true, installReady: true }), true);
  assert.equal(shouldShowTitlebarUpdatePill({ status: 'error', canInstall: true, installReady: true }), true);
  assert.equal(shouldShowTitlebarUpdatePill({ status: 'installing', canInstall: true, installReady: true }), true);
});
test('download automatically resumes via HTTP Range after mid-stream disconnect and preserves verified SHA-256', async t => {
  const splitAt = 14;
  const rangeHeaders = [];
  let downloadCalls = 0;
  const f = await fixture(t, { resumeRetryDelayMs: 0, maxDownloadAttempts: 4 }, {
    fetch: async (url, options) => {
      if (url.includes('api.github.com')) return new Response(JSON.stringify([release()]));
      if (url.endsWith('.sha256')) return new Response(`${digest}  ${release().assets[0].name}\n`);
      downloadCalls++;
      const range = options?.headers?.Range || null;
      rangeHeaders.push(range);
      if (downloadCalls === 1) {
        // First connection delivers only the first 14 bytes then drops abruptly mid-stream!
        let sent = false;
        const partialStream = new ReadableStream({
          pull(controller) {
            if (!sent) {
              sent = true;
              controller.enqueue(bytes.subarray(0, splitAt));
            } else {
              controller.error(new Error('network reset mid-download'));
            }
          }
        });
        return new Response(partialStream, { status: 200, headers: { 'content-length': String(bytes.length) } });
      }
      assert.equal(range, `bytes=${splitAt}-`, 'second attempt must send HTTP Range header from exact written offset');
      const tail = bytes.subarray(splitAt);
      return new Response(tail, {
        status: 206,
        headers: {
          'content-length': String(tail.length),
          'content-range': `bytes ${splitAt}-${bytes.length - 1}/${bytes.length}`,
        },
      });
    },
  });

  const res = await f.updater.checkAndAutoDownload({ silent: true });
  assert.equal(res.success, true);
  assert.equal(downloadCalls, 2);
  assert.deepEqual(rangeHeaders, [null, `bytes=${splitAt}-`]);
  assert.equal(f.updater.getState().status, 'downloaded');
  assert.equal(f.updater.getState().installReady, true);
  assert.deepEqual(await fs.readFile(f.updater.downloaded.file), bytes);
  const logContent = await fs.readFile(path.join(f.directory, 'auto-update.log'), 'utf8');
  assert.match(logContent, /verified download ready: 1\.0\.8/);
});
test('launchInstaller survives parent exit on Windows, verifies checksum, runs installer, and relaunches app', { skip: process.platform !== 'win32' }, async t => {
  const tmpDir = await fs.mkdtemp(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'installer-handoff-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 }).catch(() => {}));
  const cacheDir = path.join(tmpDir, "cache a & b's ! 100%");
  const installDir = path.join(tmpDir, 'App Dir');
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.mkdir(installDir, { recursive: true });

  const setupMarker = path.join(tmpDir, 'setup-ran.txt');
  const relaunchMarker = path.join(tmpDir, 'relaunch-ran.txt');
  const fakeSetup = path.join(cacheDir, 'ShineAI-1.0.99-windows-x64-setup.cmd');
  const fakeApp = path.join(installDir, 'ShineAI.cmd');
  await fs.writeFile(fakeSetup, `@echo off\r\necho ARGS=%* > "${setupMarker}"\r\nexit /b 0\r\n`, 'utf8');
  await fs.writeFile(fakeApp, `@echo off\r\necho RELAUNCHED CWD=%CD% > "${relaunchMarker}"\r\nexit /b 0\r\n`, 'utf8');

  const checksum = crypto.createHash('sha256').update(await fs.readFile(fakeSetup)).digest('hex');
  const logFile = path.join(cacheDir, 'last-install-error.log');
  const modulePath = path.resolve(__dirname, '../src/main/extensions/installer-update.cjs');
  const parentScript = `
    const { launchInstaller } = require(${JSON.stringify(modulePath)});
    launchInstaller({
      file: ${JSON.stringify(fakeSetup)},
      checksum: ${JSON.stringify(checksum)},
      executable: ${JSON.stringify(fakeApp)},
      pid: process.pid,
      logFile: ${JSON.stringify(logFile)},
    }).then(() => setTimeout(() => process.exit(0), 150), err => {
      console.error(err);
      process.exit(1);
    });
  `;
  const parentExit = await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['-e', parentScript], {
      windowsHide: true,
      stdio: 'pipe',
      // Reproduce PowerShell 7 / GitHub Actions runner env where PSModulePath breaks PS 5.1 module autoloading
      env: { ...process.env, PSModulePath: 'C:\\nonexistent\\pwsh7-modules' },
    });
    let stderr = '';
    p.stderr.on('data', chunk => { stderr += chunk; });
    p.once('error', reject);
    p.once('exit', code => resolve({ code, stderr }));
  });
  assert.equal(parentExit.code, 0, `parent process failed: ${parentExit.stderr}`);

  const deadline = Date.now() + 45000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      await fs.access(setupMarker);
      await fs.access(relaunchMarker);
      ready = true;
      break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  const trace = await fs.readFile(path.join(cacheDir, 'install-helper.log'), 'utf8').catch(() => '');
  assert.equal(ready, true, `helper did not finish installer + relaunch in time; trace:\n${trace}`);
  const setupArgs = (await fs.readFile(setupMarker, 'utf8')).trim();
  assert.match(setupArgs, /^ARGS=--force-run \/D=.*App Dir$/);
  const relaunchOut = (await fs.readFile(relaunchMarker, 'utf8')).trim();
  assert.match(relaunchOut, /^RELAUNCHED CWD=.*App Dir$/);
  assert.match(trace, /helper started; waiting for pid=/);
  assert.match(trace, /installer exited with code 0/);
  assert.match(trace, /relaunching /);
});

test('domestic mirror: defaults to 192.144.191.108, verifies Ed25519 signature, streams Range 206, rejects tampering, and falls back to GitHub', async t => {
  // 1. Default mirror config resolves to domestic mirror with embedded Ed25519 public key
  const def = resolveMirrorConfig({});
  assert.equal(def.origin, DEFAULT_MIRROR_BASE_URL);
  assert.equal(def.manifestUrl, `${DEFAULT_MIRROR_BASE_URL}/updates/releases.json`);
  assert.equal(def.publicKey, DEFAULT_MIRROR_PUBLIC_KEY);
  assert.equal(resolveMirrorConfig({ mirrorBaseUrl: null }), null);

  // 2. End-to-end real HTTP test against deploy/remote-relay/server.mjs + update-mirror.mjs
  const { createRelayServer } = await import('../deploy/remote-relay/server.mjs');
  const { createUpdateMirror, signManifestEnvelope } = await import('../deploy/remote-relay/update-mirror.mjs');

  const tmpDir = await fs.mkdtemp(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'mirror-e2e-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {}));

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
  const keyFile = path.join(tmpDir, 'signing.pem');
  await fs.writeFile(keyFile, privPem, 'utf8');

  const payloadBytes = Buffer.from('MZ-SHINEAI-MIRROR-INSTALLER-PAYLOAD-' + 'x'.repeat(2048));
  const payloadSha = crypto.createHash('sha256').update(payloadBytes).digest('hex');
  const assetName = 'ShineAI-1.0.99-windows-x64-setup.exe';
  const tag = 'v1.0.99-local.20261228.r99';

  const mockGithubFetch = async (url, opts) => {
    if (url.includes('api.github.com')) {
      return new Response(JSON.stringify([{
        draft: false,
        prerelease: true,
        published_at: '2026-12-28T08:00:00Z',
        tag_name: tag,
        body: 'Mirror synced notes',
        assets: [
          { name: assetName, size: payloadBytes.length, state: 'uploaded', digest: `sha256:${payloadSha}`, browser_download_url: `https://github.com/liaaa00/ShineAI/releases/download/${tag}/${assetName}` },
          { name: `${assetName}.sha256`, size: 103, state: 'uploaded', browser_download_url: `https://github.com/liaaa00/ShineAI/releases/download/${tag}/${assetName}.sha256` },
        ],
      }]), { status: 200 });
    }
    if (url.endsWith('.sha256')) {
      return new Response(`${payloadSha}  ${assetName}\n`, { status: 200 });
    }
    const range = opts?.headers?.Range;
    if (range) {
      const m = /^bytes=(\d+)-$/.exec(range);
      const start = Number(m[1]);
      const slice = payloadBytes.subarray(start);
      return new Response(slice, {
        status: 206,
        headers: {
          'content-length': String(slice.length),
          'content-range': `bytes ${start}-${payloadBytes.length - 1}/${payloadBytes.length}`,
        },
      });
    }
    return new Response(payloadBytes, { status: 200, headers: { 'content-length': String(payloadBytes.length) } });
  };

  const mirrorDir = path.join(tmpDir, 'updates');
  const mirror = createUpdateMirror({
    enabled: true,
    updatesDir: mirrorDir,
    signingKeyPath: keyFile,
    syncIntervalMs: 0,
    fetchImpl: mockGithubFetch,
    logger: { info() {}, warn() {} },
  });
  const syncRes = await mirror.syncOnce();
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.latestVersion, '1.0.99');

  const relay = createRelayServer({
    port: 0,
    host: '127.0.0.1',
    authMode: 'open',
    updatesMirror: mirror,
    logger: { info() {}, warn() {} },
  });
  const addr = await relay.start();
  t.after(() => relay.close());
  const mirrorOrigin = `http://127.0.0.1:${addr.port}`;

  // Security: path traversal and key access on mirror are blocked
  const badPath1 = await globalThis.fetch(`${mirrorOrigin}/updates/download/${tag}/..%2F..%2Fsigning.pem`);
  assert.equal(badPath1.status, 404);
  const badPath2 = await globalThis.fetch(`${mirrorOrigin}/updates/download/..%2Fkeys/update-signing.pem`);
  assert.equal(badPath2.status, 404);

  // Full Range 206 support check directly on mirror download endpoint
  const partialRes = await globalThis.fetch(`${mirrorOrigin}/updates/download/${tag}/${assetName}`, {
    headers: { Range: 'bytes=100-199' },
  });
  assert.equal(partialRes.status, 206);
  assert.equal(partialRes.headers.get('content-range'), `bytes 100-199/${payloadBytes.length}`);
  assert.deepEqual(Buffer.from(await partialRes.arrayBuffer()), payloadBytes.subarray(100, 200));

  // Client check() + download() via mirror WITHOUT touching GitHub at all
  const clientCache = path.join(tmpDir, 'client-cache');
  const seenUrls = [];
  const trackingFetch = async (url, opts) => {
    seenUrls.push(url);
    if (url.includes('github.com')) throw new Error('Should not call GitHub when mirror succeeds');
    return globalThis.fetch(url, opts);
  };
  const updater = new InstallerUpdater({
    version: '1.0.18',
    packaged: true,
    platform: 'win32',
    arch: 'x64',
    cacheDir: clientCache,
    mirrorBaseUrl: mirrorOrigin,
    mirrorPublicKey: pubPem,
    fetch: trackingFetch,
    busy: () => 0,
    launch: async () => {},
    quit: () => {},
  });
  assert.equal((await updater.check()).success, true);
  assert.equal(updater.getState().status, 'available');
  assert.equal(updater.getState().latestVersion, '1.0.99');
  assert.equal((await updater.download()).success, true);
  assert.equal(updater.getState().status, 'downloaded');
  assert.deepEqual(await fs.readFile(updater.downloaded.file), payloadBytes);
  assert.ok(seenUrls.every((u) => u.startsWith(mirrorOrigin + '/updates/')));

  // Tampered mirror manifest (MITM over plain HTTP) is rejected and falls back cleanly to GitHub!
  const badKeyPair = crypto.generateKeyPairSync('ed25519');
  const wrongPubPem = badKeyPair.publicKey.export({ type: 'spki', format: 'pem' });
  const rawEnvelope = await fs.readFile(path.join(mirrorDir, 'releases.json'), 'utf8');
  assert.throws(() => verifyMirrorManifest(rawEnvelope, wrongPubPem), /签名校验失败/);

  const fallbackUrls = [];
  const fallbackUpdater = new InstallerUpdater({
    version: '1.0.7',
    packaged: true,
    platform: 'win32',
    arch: 'x64',
    cacheDir: path.join(tmpDir, 'fallback-cache'),
    mirrorBaseUrl: mirrorOrigin,
    mirrorPublicKey: wrongPubPem, // forces signature failure on mirror -> must fall back to GitHub
    fetch: async (url, opts) => {
      fallbackUrls.push(url);
      if (url.startsWith(mirrorOrigin)) return globalThis.fetch(url, opts);
      if (url.includes('api.github.com')) return new Response(JSON.stringify([release('1.0.8')]));
      throw new Error('unexpected url: ' + url);
    },
    busy: () => 0,
    launch: async () => {},
    quit: () => {},
  });
  assert.equal((await fallbackUpdater.check()).success, true);
  assert.equal(fallbackUpdater.getState().latestVersion, '1.0.8');
  assert.equal(fallbackUrls.length, 2);
  assert.ok(fallbackUrls[0].startsWith(mirrorOrigin + '/updates/releases.json'));
  assert.ok(fallbackUrls[1].includes('api.github.com'));

  // Untrusted HTTP redirect is STILL rejected even with mirror enabled
  const untrusted = new InstallerUpdater({
    version: '1.0.7',
    packaged: true,
    platform: 'win32',
    arch: 'x64',
    cacheDir: path.join(tmpDir, 'untrusted-cache'),
    mirrorBaseUrl: mirrorOrigin,
    mirrorPublicKey: pubPem,
    fetch: async () => new Response(null, { status: 302, headers: { location: 'http://example.invalid/evil.exe' } }),
    busy: () => 0,
    launch: async () => {},
    quit: () => {},
  });
  const badCheck = await untrusted.check();
  assert.equal(badCheck.success, false);
  assert.match(badCheck.error, /不可信/);

  // Verify signed manifest rejects missing digest
  const unsignedDigestManifest = signManifestEnvelope({
    schemaVersion: 1,
    repo: 'liaaa00/ShineAI',
    generatedAt: new Date().toISOString(),
    releases: [{
      version: '1.0.99',
      tag_name: tag,
      published_at: '2026-12-28T08:00:00Z',
      prerelease: true,
      draft: false,
      body: '',
      assets: [
        { name: assetName, size: 100, state: 'uploaded', download_path: `/updates/download/${tag}/${assetName}` },
        { name: `${assetName}.sha256`, size: 90, state: 'uploaded', download_path: `/updates/download/${tag}/${assetName}.sha256` },
      ],
    }],
  }, privPem);
  const parsedNoDigest = verifyMirrorManifest(unsignedDigestManifest, pubPem);
  assert.equal(selectMirrorRelease(parsedNoDigest, '1.0.18', resolveMirrorConfig({ mirrorBaseUrl: mirrorOrigin, mirrorPublicKey: pubPem })), null);
});

test('mirror authenticated streaming PUT upload + finalize verifies token, SHA-256, and signs manifest', async t => {
  const { createRelayServer } = await import('../deploy/remote-relay/server.mjs');
  const { createUpdateMirror } = await import('../deploy/remote-relay/update-mirror.mjs');

  const tmpDir = await fs.mkdtemp(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'mirror-push-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {}));

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
  const keyFile = path.join(tmpDir, 'signing.pem');
  await fs.writeFile(keyFile, privPem, 'utf8');

  const uploadToken = 'test-secret-upload-token-' + crypto.randomBytes(12).toString('hex');
  const mirror = createUpdateMirror({
    enabled: true,
    autoPull: false,
    updatesDir: path.join(tmpDir, 'updates'),
    signingKeyPath: keyFile,
    uploadToken,
    logger: { info() {}, warn() {} },
  });
  const relay = createRelayServer({
    port: 0,
    host: '127.0.0.1',
    authMode: 'open',
    updatesMirror: mirror,
    logger: { info() {}, warn() {} },
  });
  const addr = await relay.start();
  t.after(() => relay.close());
  const origin = `http://127.0.0.1:${addr.port}`;

  const tag = 'v1.0.88-local.20261228.r88';
  const name = 'ShineAI-1.0.88-windows-x64-setup.exe';
  const data = Buffer.from('MZ-PUSHED-INSTALLER-' + 'z'.repeat(4096));
  const sha = crypto.createHash('sha256').update(data).digest('hex');

  // Unauthenticated PUT must fail 401
  const unauth = await globalThis.fetch(`${origin}/updates/upload/${tag}/${name}`, { method: 'PUT', body: data });
  assert.equal(unauth.status, 401);

  // Authenticated PUT streams payload and returns computed SHA-256
  const putRes = await globalThis.fetch(`${origin}/updates/upload/${tag}/${name}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${uploadToken}`, 'Content-Length': String(data.length) },
    body: data,
  });
  assert.equal(putRes.status, 200);
  const putJson = await putRes.json();
  assert.equal(putJson.sha256, sha);
  assert.equal(putJson.size, data.length);

  // Finalize with wrong SHA-256 must fail 422 and clean up uploaded file
  const badFin = await globalThis.fetch(`${origin}/updates/finalize`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${uploadToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag, name, sha256: '0'.repeat(64) }),
  });
  assert.equal(badFin.status, 422);

  // Re-upload and finalize with true SHA-256 -> publishes Ed25519-signed releases.json
  const putRes2 = await globalThis.fetch(`${origin}/updates/upload/${tag}/${name}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${uploadToken}`, 'Content-Length': String(data.length) },
    body: data,
  });
  assert.equal(putRes2.status, 200);
  const finRes = await globalThis.fetch(`${origin}/updates/finalize`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${uploadToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag, name, sha256: sha, publishedAt: '2026-12-28T09:00:00Z', prerelease: true, notes: 'Pushed from CI' }),
  });
  assert.equal(finRes.status, 200);

  const updater = new InstallerUpdater({
    version: '1.0.18',
    packaged: true,
    platform: 'win32',
    arch: 'x64',
    cacheDir: path.join(tmpDir, 'cache'),
    mirrorBaseUrl: origin,
    mirrorPublicKey: pubPem,
    fetch: globalThis.fetch,
    busy: () => 0,
    launch: async () => {},
    quit: () => {},
  });
  assert.equal((await updater.check()).success, true);
  assert.equal(updater.getState().latestVersion, '1.0.88');
  assert.equal((await updater.download()).success, true);
  assert.deepEqual(await fs.readFile(updater.downloaded.file), data);

  // Parallel out-of-order chunked PUT upload + per-chunk SHA-256 verification + finalize
  const tag2 = 'v1.0.89-local.20261228.r89';
  const name2 = 'ShineAI-1.0.89-windows-x64-setup.exe';
  const data2 = Buffer.from('MZ-CHUNKED-PAYLOAD-' + 'A'.repeat(2000) + 'B'.repeat(2000) + 'C'.repeat(1234));
  const sha2 = crypto.createHash('sha256').update(data2).digest('hex');
  const slices = [
    { offset: 2000, buf: data2.subarray(2000, 4000) },
    { offset: 4000, buf: data2.subarray(4000) },
    { offset: 0, buf: data2.subarray(0, 2000) },
  ];
  // Bad chunk hash rejected with 422
  const badChunk = await globalThis.fetch(`${origin}/updates/chunk/${tag2}/${name2}?offset=0&total=${data2.length}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${uploadToken}`, 'X-Chunk-Sha256': '0'.repeat(64) },
    body: slices[2].buf,
  });
  assert.equal(badChunk.status, 422);
  // Out-of-order parallel chunks assemble exact file
  await Promise.all(slices.map(async (s) => {
    const cSha = crypto.createHash('sha256').update(s.buf).digest('hex');
    const r = await globalThis.fetch(`${origin}/updates/chunk/${tag2}/${name2}?offset=${s.offset}&total=${data2.length}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${uploadToken}`, 'X-Chunk-Sha256': cSha },
      body: s.buf,
    });
    assert.equal(r.status, 200);
  }));
  const fin2 = await globalThis.fetch(`${origin}/updates/finalize`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${uploadToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag: tag2, name: name2, sha256: sha2, publishedAt: '2026-12-28T10:00:00Z', prerelease: true }),
  });
  assert.equal(fin2.status, 200);
  const updater2 = new InstallerUpdater({
    version: '1.0.88',
    packaged: true,
    platform: 'win32',
    arch: 'x64',
    cacheDir: path.join(tmpDir, 'cache2'),
    mirrorBaseUrl: origin,
    mirrorPublicKey: pubPem,
    fetch: globalThis.fetch,
    busy: () => 0,
    launch: async () => {},
    quit: () => {},
  });
  assert.equal((await updater2.check()).success, true);
  assert.equal(updater2.getState().latestVersion, '1.0.89');
  assert.equal((await updater2.download()).success, true);
  assert.deepEqual(await fs.readFile(updater2.downloaded.file), data2);
});
