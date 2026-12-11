'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { InstallerUpdater, selectRelease, compareVersions, parseChecksum, busySessions, installScript } = require('../src/main/extensions/installer-update.cjs');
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
  assert.match(script, /WaitForExit\(60000\)/); assert.match(script, /Get-FileHash/); assert.match(script, /User''s folder/); assert.match(script, /--force-run/); assert.doesNotMatch(script, /"\/D=/); assert.doesNotMatch(script, /Stop-Process/);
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
