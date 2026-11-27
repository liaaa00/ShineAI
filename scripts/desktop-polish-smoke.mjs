import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

const parent = path.join(root, '.test-data');
fs.mkdirSync(parent, { recursive: true });
const profile = fs.mkdtempSync(path.join(parent, 'desktop-polish-'));
const source = fs.readFileSync(path.join(root, 'out/renderer/assets/index-0LVJEr5c.js'), 'utf8');
const aliases = Object.fromEntries(['useUIStore', 'useSessionStore', 'useButlerStore'].map(name => [name, source.match(new RegExp(`${name} as (\\w+)`))[1]]));
const { app, page } = await openIsolatedDevApp(profile, { auth: 19863, meeting: 18663 }, { SHINEAI_TEST_LANGUAGE: 'zh-CN' });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await completeOnboarding(page);
  const rail = page.locator('[data-tour="activity-bar"]:visible');
  const workbench = rail.locator('button[aria-label="工作台"]');
  const chat = rail.locator('[data-tour="workspace-project"] button');
  const canvas = page.locator('.workbench-canvas:visible');
  await workbench.click();
  await canvas.waitFor();
  const ids = await page.evaluate(async profile => {
    const api = window.shineAI;
    const provider = await api.provider.create({ id: 'polish-fixture', name: 'Polish fixture', adapterType: 'openai-api', enabled: true, command: 'api', apiKey: 'fixture', apiBaseUrl: 'http://127.0.0.1:1/v1', defaultModel: 'fixture' });
    const providerId = provider.provider?.id || provider.data?.id || provider.id;
    return Promise.all(['Polish primary', 'Polish comparison'].map(async name => {
      const item = await api.session.create({ name, providerId, model: 'fixture', workingDirectory: profile, worktreeEnabled: false });
      if (!item.success) throw Error(JSON.stringify(item));
      return item.sessionId ?? item.id;
    }));
  }, profile);
  await page.waitForFunction(async aliases => {
    const m = await import('./assets/index-0LVJEr5c.js');
    await m[aliases.useSessionStore].getState().fetchSessions();
    return m[aliases.useSessionStore].getState().sessions.length >= 2;
  }, aliases);
  assert.equal(await canvas.locator('.wb-group.kind-workflows').count(), 0);
  assert.equal(await canvas.getByText('暂无工作流在跑', { exact: true }).count(), 0);
  await chat.click();
  await page.locator('[data-shine-model-menu]:visible').first().waitFor();
  assert.equal(await page.getByText(/光谱AI/).filter({visible:true}).count(), 0);
  const browser = rail.getByRole('button', { name: '浏览器', exact: true });
  if (!(await browser.count())) {
    await rail.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('button', { name: '浏览器', exact: true }).first().click();
  } else await browser.first().click();
  await page.getByText('about:blank', { exact: true }).first().waitFor();
  assert.equal(await canvas.count(), 0);
  assert.equal(await page.evaluate(async aliases => {
    const m = await import('./assets/index-0LVJEr5c.js');
    return m[aliases.useUIStore].getState().activeWorkspace;
  }, aliases), 'project');
  await page.screenshot({ path: path.join(profile, 'browser-beside-chat.png') });
  // Use a real list action for the split; the store only selects the known main fixture.
  await page.evaluate(async ({ aliases, id }) => {
    const m = await import('./assets/index-0LVJEr5c.js');
    m[aliases.useUIStore].setState({ newSessionEntryActive: false });
    await m[aliases.useSessionStore].getState().openSessionForChat(id);
  }, { aliases, id: ids[0] });
  await page.locator(`[data-tour="session-list"] [data-session-id="${ids[1]}"]`).first().click({ button: 'right' });
  await page.getByRole('button', { name: '并排打开会话', exact: true }).click();
  const close = page.getByRole('button', { name: '关闭副栏', exact: true });
  await close.waitFor();
  assert.equal(await page.evaluate(async aliases => (await import('./assets/index-0LVJEr5c.js'))[aliases.useUIStore].getState().secondarySessionId, aliases), ids[1]);
  await close.click();
  await close.waitFor({ state: 'hidden' });
  await page.evaluate(async aliases => (await import('./assets/index-0LVJEr5c.js'))[aliases.useButlerStore].setState({ status: 'running', detached: false }), aliases);
  const reminder = page.getByRole('button', { name: '小光提醒', exact: true });
  await reminder.click();
  const dialog = page.getByRole('dialog', { name: '小光提醒', exact: true });
  await dialog.waitFor();
  const quickActions = dialog.getByTestId('butler-capability-rail');
  await quickActions.waitFor();
  assert.equal(await quickActions.getByRole('button', { name: '建个工作流', exact: true }).count(), 0);
  assert.equal(await quickActions.locator('img').count(), 0);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html')).setSize(1000, 680));
  const box = await dialog.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1, JSON.stringify({ box, viewport }));
  await page.screenshot({ path: path.join(profile, 'reminder-panel.png') });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ profile, checks: ['workflow-no-canvas-group', 'brand', 'browser-stays-in-chat', 'side-by-side-open-close', 'reminder-panel-fits'] }));
} finally {
  await app.close();
}
