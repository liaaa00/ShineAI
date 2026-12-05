import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';
const directory = fs.mkdtempSync(path.join(process.env.FEIBO_TMP || path.join(root, '.test-data'), 'installer-update-window-'));
const report = { checks: {}, errors: [], scope: 'Real workspace Electron; simulated GitHub responses and install handoff; no real installer executed' };
let app, page;
try {
  ({ app, page } = await openIsolatedDevApp(path.join(directory, 'profile'), { auth: 19512, meeting: 18382 }, { SHINEAI_TEST_LANGUAGE: 'zh-CN', SHINEAI_BROWSER_CDP: '0' }));
  page.on('pageerror', error => report.errors.push(error.message));
  await completeOnboarding(page);
  // Replace only this isolated process's updater handlers; production origin policy stays installed.
  await app.evaluate(async ({ app, ipcMain, BrowserWindow }, { root, directory }) => {
    const load = process.mainModule.require.bind(process.mainModule);
    const { registerInstallerUpdate, CHANNEL } = load(root + '/out/main/extensions/installer-update.cjs');
    const crypto = load('node:crypto');
    const bytes = Buffer.alloc(2 * 1024 * 1024, 77), digest = crypto.createHash('sha256').update(bytes).digest('hex');
    const name = 'ShineAI-99.0.0-windows-x64-setup.exe';
    const base = 'https://github.com/liaaa00/ShineAI/releases/download/v99.0.0/';
    const release = { tag_name: 'v99.0.0', published_at: '2026-12-03T00:00:00Z', body: '测试更新：保留草稿和会话。<script>不执行</script>', assets: [
      { name, size: bytes.length, state: 'uploaded', digest: 'sha256:' + digest, browser_download_url: base + name },
      { name: name + '.sha256', size: 120, state: 'uploaded', browser_download_url: base + name + '.sha256' }
    ] };
    globalThis.__updateFixture = { busy: 1, launches: [], quits: 0, networkFailure: false, noUpdate: false };
    for (const method of ['state', 'check', 'download', 'install']) ipcMain.removeHandler(CHANNEL + method);
    globalThis.__updateFixtureService = registerInstallerUpdate({ app, ipcMain, BrowserWindow,
      version: '1.0.7', packaged: true, platform: 'win32', arch: 'x64', cacheDir: directory + '/cache',
      busy: () => globalThis.__updateFixture.busy,
      launch: async payload => { globalThis.__updateFixture.launches.push(payload); },
      quit: () => { globalThis.__updateFixture.quits++; },
      fetch: async url => {
        if (globalThis.__updateFixture.networkFailure) return new Response('', { status: 503 });
        if (url.includes('api.github.com')) return new Response(JSON.stringify(globalThis.__updateFixture.noUpdate ? [] : [release]));
        if (url.endsWith('.sha256')) return new Response(digest + '  ' + name + '\n');
        let offset = 0;
        return new Response(new ReadableStream({ async pull(controller) {
          await new Promise(resolve => setTimeout(resolve, 70));
          if (offset >= bytes.length) { controller.close(); return; }
          controller.enqueue(bytes.subarray(offset, offset += 128 * 1024));
        } }), { headers: { 'content-length': String(bytes.length) } });
      }
    });
  }, { root, directory });
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByText('全部设置', { exact: true }).click();
  const card = page.locator('[data-installer-update]');
  if (!await card.count()) await page.getByRole('button', { name: '常规', exact: true }).click();
  await card.waitFor();
  await card.getByRole('button', { name: '检查更新', exact: true }).click();
  await card.getByText('发现新版本 99.0.0，可下载完整安装包。', { exact: true }).waitFor();
  await card.locator('summary').click();
  assert.equal(await card.locator('script').count(), 0);
  assert.ok((await card.innerText()).includes('<script>不执行</script>'));
  report.checks.releaseAndPlainTextNotes=true;
  await card.getByRole('button', { name: '下载更新', exact: true }).click();
  await card.locator('progress').waitFor();
  await card.getByRole('button', { name: '退出并安装', exact: true }).waitFor();
  assert.equal(await app.evaluate(() => globalThis.__updateFixture.launches.length), 0);
  report.checks.downloadProgressAndNoAutomaticInstall=true;
  await card.getByRole('button', { name: '退出并安装', exact: true }).click();
  await card.getByText('仍有任务正在执行或排队，请结束任务后再安装。', { exact: true }).waitFor();
  assert.equal(await app.evaluate(() => globalThis.__updateFixture.quits), 0);
  report.checks.runningTasksBlockInstallation=true;
  await app.evaluate(() => { globalThis.__updateFixture.busy=0; });
  await card.getByRole('button', { name: '退出并安装', exact: true }).click();
  await card.getByText('正在退出 ShineAI，安装完成后将重新打开。', { exact: true }).waitFor();
  const handoff = await app.evaluate(() => ({ ...globalThis.__updateFixture }));
  assert.equal(handoff.launches.length,1); assert.equal(handoff.quits,1);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(handoff.launches[0].file)).digest('hex'),handoff.launches[0].checksum);
  report.checks.explicitInstallVerifiedHandoff=true;
  await app.evaluate(() => { globalThis.__updateFixtureService.setState({status:'idle'});globalThis.__updateFixture.networkFailure=true; });
  await card.getByRole('button', { name: '检查更新', exact: true }).click();
  await card.getByText('更新服务请求失败（HTTP 503）', { exact: true }).waitFor();
  report.checks.networkErrorVisible=true;
  await app.evaluate(() => { globalThis.__updateFixture.networkFailure=false;globalThis.__updateFixture.noUpdate=true; });
  await card.getByRole('button', { name: '检查更新', exact: true }).click();
  await card.getByText('当前发布列表中没有更高版本的 Windows 安装包。', { exact: true }).waitFor();
  report.checks.retryAndNoUpdateVisible=true;
  await page.screenshot({ path: path.join(directory, 'updates.png') });
  assert.deepEqual(report.errors, []);
} catch (error) { report.errors.push(error.stack || String(error)); process.exitCode=1; }
finally { if (app) await app.close(); fs.writeFileSync(path.join(directory,'report.json'),JSON.stringify(report,null,2)); console.log(JSON.stringify({...report,directory},null,2)); }
