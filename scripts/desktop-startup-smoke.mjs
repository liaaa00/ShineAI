import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, openIsolatedDevApp, completeOnboarding, waitForStartupHandoff } from './electron-test-helper.mjs';

const parent = process.env.FEIBO_TMP || path.join(root, '.test-data');
fs.mkdirSync(parent, { recursive: true });
const profile = fs.mkdtempSync(path.join(parent, 'desktop-startup-'));
const ports = { auth: 19853, meeting: 18653 };
let app;
try {
  let page;
  ({ app, page } = await openIsolatedDevApp(profile, ports));
  await completeOnboarding(page);
  await app.close();
  app = undefined;

  const started = performance.now();
  const startedAt = Date.now();
  ({ app, page } = await openIsolatedDevApp(profile, ports, { SHINEAI_TEST_WINDOW_TIMING: '1' }));
  await waitForStartupHandoff(page);
  const composer = page.locator('[data-shine-composer] [data-shine-composer-editor]:visible').first();
  await composer.fill('startup smoke draft');
  assert.equal(await composer.evaluate(el => el.value ?? el.textContent ?? ''), 'startup smoke draft');
  const launchToEditableMs = Math.round(performance.now() - started);
  const windowState = await app.evaluate(({ app, BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/renderer/index.html'));
    const { sandbox, contextIsolation, nodeIntegration } = main.webContents.getLastWebPreferences();
    return { profile: app.getPath('userData'), visible: main.isVisible(), sandbox, contextIsolation, nodeIntegration };
  });
  assert.deepEqual(windowState, { profile, visible: true, sandbox: true, contextIsolation: true, nodeIntegration: false });
  const shownAt = await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('/renderer/index.html'));
    return globalThis.__testWindowShown.get(main.id);
  });
  const launchToWindowMs = shownAt - startedAt;
  assert.ok(launchToWindowMs >= 0 && launchToWindowMs <= launchToEditableMs + 2, 'main window visibility timestamp');
  const startup = await page.evaluate(() => window.development.startup.get());
  assert.equal(startup.config.enabled, false, 'opening is opt-in on an untouched profile');
  const report = { launchToEditableMs, launchToWindowMs, windowToEditableMs: launchToEditableMs - launchToWindowMs, scope: 'Isolated established profile including a Playwright fill', checks: { editable: true, openingOptIn: true, sandbox: true } };
  fs.writeFileSync(path.join(profile, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ...report, profile }, null, 2));
} finally {
  if (app) await app.close();
}
