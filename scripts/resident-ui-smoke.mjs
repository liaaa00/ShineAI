import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, openTestApp, completeOnboarding } from './electron-test-helper.mjs';

// Real-window check for the resident-expert settings panel: the sub-tab exists,
// attaching an expert through the UI creates a row, the conversation and routine
// tabs operate on real data, and the empty state is explicit rather than blank.
const dataDir = path.join(root, '.test-data', 'resident-ui-' + Date.now());
const report = { date: new Date().toISOString(), checks: {}, errors: [] };
let app, page;

try {
  ({ app, page } = await openTestApp(dataDir));
  page.on('pageerror', error => report.errors.push(error.message));
  await completeOnboarding(page);

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('open-settings-tab', { detail: 'resident' })));
  const panel = page.locator('[data-testid="resident-panel"]');
  await panel.waitFor({ state: 'visible', timeout: 30000 });
  report.checks.panelVisible = true;
  report.checks.emptyStateShown = await page.getByText(/还没有常驻专家/).first().isVisible();

  // Attach through the real form.
  await page.getByRole('button', { name: /添加专家|Attach expert/ }).click();
  const form = page.locator('[data-testid="resident-attach-form"]');
  await form.waitFor({ state: 'visible', timeout: 10000 });
  await form.locator('input').first().fill('架构顾问');
  await form.getByRole('button', { name: /^添加$|^Attach$/ }).click();
  await page.locator('[data-testid="resident-timeline"]').waitFor({ state: 'visible', timeout: 20000 });
  report.checks.attachCreatesExpert = await page.getByText('架构顾问').first().isVisible();

  const listed = await page.evaluate(() => window.residentApi.list());
  report.checks.expertPersisted = (listed?.data?.agents || []).length === 1;

  // Send a question; only the user's turn is stored, no answer is invented.
  await page.locator('[data-testid="resident-timeline"] textarea').fill('这个模块该怎么拆？');
  await page.getByRole('button', { name: /^发送$|^Send$/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="resident-event"]').length > 0, null, { timeout: 20000 });
  const events = await page.evaluate(() => [...document.querySelectorAll('[data-testid="resident-event"]')].map(node => ({
    kind: node.getAttribute('data-kind'),
    text: node.textContent || '',
  })));
  report.checks.userTurnShown = events.some(item => item.text.includes('这个模块该怎么拆'));
  report.checks.noFabricatedReply = await page.evaluate(async () => {
    const list = await window.residentApi.list();
    const instanceId = list.data.agents[0].agent_instance_id;
    const timeline = await window.residentApi.timeline(instanceId, { limit: 20 });
    // Any assistant turn must be backed by a real session message.
    return (timeline.data.events || []).every(event => event.role !== 'assistant' || !!event.session_id);
  });

  // Routines tab.
  await page.getByRole('button', { name: /例行任务|Routines/ }).click();
  const routines = page.locator('[data-testid="resident-routines"]');
  await routines.waitFor({ state: 'visible', timeout: 10000 });
  await routines.locator('input').first().fill('每日巡检');
  await routines.locator('textarea').fill('检查今天的构建是否通过');
  await routines.getByRole('button', { name: /^添加$|^Add$/ }).click();
  await page.waitForTimeout(1500);
  report.checks.routineCreatedInUi = await routines.getByText('每日巡检').first().isVisible();

  // Usage tab reports the absence of usage rather than a fabricated number.
  await page.getByRole('button', { name: /用量|Usage/ }).click();
  const cost = page.locator('[data-testid="resident-cost"]');
  await cost.waitFor({ state: 'visible', timeout: 10000 });
  report.checks.costHasNoFakeMoney = !/¥|\$|USD|CNY/.test(await cost.textContent() || '');

  await page.getByRole('button', { name: /对话|^Chat$/ }).click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(root, 'artifacts/resident-chat.png') });

  // Alerts tab reflects the real gate state.
  await page.getByRole('button', { name: /^提醒$|^Alerts$/ }).click();
  const alerts = page.locator('[data-testid="resident-alerts"]');
  await alerts.waitFor({ state: 'visible', timeout: 15000 });
  report.checks.alertsTabShown = true;
  report.checks.alertsTodayShown = /\d+\s*\/\s*\d+/.test(await page.locator('[data-testid="resident-alerts-today"]').textContent() || '');
  await page.screenshot({ path: path.join(root, 'artifacts/resident-alerts.png') });
  assert.equal(report.errors.length, 0, 'renderer produced no page errors');
} catch (error) {
  report.errors.push(error.message);
  process.exitCode = 1;
} finally {
  if (app) await app.close();
  fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/resident-ui-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
