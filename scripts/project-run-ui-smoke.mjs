import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, openTestApp, completeOnboarding } from './electron-test-helper.mjs';

// Verifies the canvas-level UI: with the experiment off no ▶ appears, with it on
// a project frame gets one, and the panel lists the saved command. Seeding a
// project frame goes through the real work-group bridge.
const dataDir = path.join(root, '.test-data', 'project-run-ui-' + Date.now());
const projectDir = path.join(dataDir, 'ui-project');
const report = { date: new Date().toISOString(), checks: {}, errors: [] };
let app, page;

fs.mkdirSync(projectDir, { recursive: true });
fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({
  name: 'ui-fixture', version: '0.0.0', scripts: { dev: 'node -e "console.log(1)"' },
}, null, 2));

try {
  ({ app, page } = await openTestApp(dataDir));
  page.on('pageerror', error => report.errors.push(error.message));
  await completeOnboarding(page);

  // Off by default: no run button may be rendered anywhere.
  const beforeToggle = await page.locator('[data-testid="project-run-button"]').count();
  assert.equal(beforeToggle, 0, 'no run button while the experiment is off');
  report.checks.offByDefault = true;

  // Turn the experiment on through the same settings bridge the toggle uses.
  await page.evaluate(() => window.shineAI.settings.update('projectRunEnabled', true));
  await page.reload();
  // The second load reuses the same profile, so onboarding is already done; only
  // the startup handoff needs to release.
  await page.waitForFunction(() => window.shineAI?.provider && document.querySelector('#root')?.children.length > 0, undefined, { timeout: 60000 });
  await page.waitForTimeout(3000);

  // Create a project work group for this directory so the canvas renders a
  // project frame for it.
  const created = await page.evaluate(async dir => {
    const result = await window.shineAI.workGroups.create({ name: 'UI fixture project', kind: 'project', projectKey: dir });
    return result;
  }, projectDir);
  report.group = created;
  report.checks.projectGroupCreated = created?.ok === true;

  const enabled = await page.evaluate(() => window.shineAI.settings.getAll().then(all => all.projectRunEnabled === true));
  report.checks.settingPersisted = enabled === true;

  // Seed one config so the panel has content.
  await page.evaluate(async dir => {
    const scan = await window.projectRunBridge.scan({ dir });
    const candidate = scan.candidates[0];
    if (candidate) await window.projectRunBridge.save({ dir, name: candidate.name, command: candidate.command });
  }, projectDir);

  // A project frame is derived from the saved canvas layout plus a node whose
  // project resolves to this directory. Persist a project group through the
  // same settings key the workbench reads; the group frame then renders the run
  // button for the resolved directory.
  const key = projectDir.replace(/\\/g, '/');
  const layout = {
    version: 1,
    nodes: {}, groups: [{
      id: `project:${key}`, kind: 'project', title: 'UI fixture project', projectKey: key,
      x: 40, y: 40, w: 620, h: 380, userTouched: false, collapsed: false,
    }], edges: [], inboxes: [],
    // A note inside the project frame is what keeps the frame visible on an
    // otherwise empty canvas; the real app gets this node from a session.
    ideas: [{ id: 'note-1', text: 'Project run smoke note', x: 80, y: 90, w: 240, h: 120, createdAt: Date.now(), groupId: `project:${key}`, tag: 'note' }],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  await page.evaluate(async value => window.shineAI.settings.update('workbenchCanvasLayout', value), layout);

  // A canvas node in the same directory is what makes the project frame visible.
  const goal = await page.evaluate(async dir => {
    try {
      return await window.shineAI.goals.create({
        objective: 'Project run smoke fixture',
        title: 'Run fixture goal',
        workingDirectory: dir,
        rulePreset: 'hands_off',
      });
    } catch (error) { return { error: String(error?.message || error) }; }
  }, projectDir);
  report.goal = goal && { ok: goal.ok, error: goal.error, id: goal?.data?.id || goal?.id };

  await page.reload();
  await page.waitForFunction(() => window.shineAI?.provider && document.querySelector('#root')?.children.length > 0, undefined, { timeout: 60000 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('shineai:open-workspace', { detail: 'workbench' })));
  await page.waitForTimeout(5000);
  const canvasText = (await page.locator('body').innerText()).slice(0, 800);
  report.canvasText = canvasText;
  const buttons = await page.locator('[data-testid="project-run-button"]').count();
  report.checks.runButtonRendered = buttons > 0;
  if (buttons > 0) {
    await page.locator('[data-testid="project-run-button"]').first().click();
    await page.locator('[data-testid="project-run-panel"]').waitFor({ state: 'visible', timeout: 10000 });
    const rows = await page.locator('[data-testid="project-run-row"]').count();
    report.checks.panelListsSavedCommand = rows > 0;
    await page.screenshot({ path: path.join(root, 'artifacts/project-run-panel.png') });
  }

  assert.equal(report.errors.length, 0, 'renderer produced no page errors');
} catch (error) {
  report.errors.push(error.message);
  process.exitCode = 1;
} finally {
  if (app) await app.close();
  fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/project-run-ui-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
