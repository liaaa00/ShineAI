import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, openTestApp, completeOnboarding } from './electron-test-helper.mjs';

// Real window check for the local CLI status panel. It asserts that reported
// states come from the main-process probe: a provider with an executable that
// exists must read "available", and one pointing at a missing path must read
// "invalid". No CLI is installed, started or downloaded by this test.
const dataDir = path.join(root, '.test-data', 'local-cli-' + Date.now());
const report = { date: new Date().toISOString(), checks: {}, errors: [] };
let app, page;
const fixtureDir = path.join(dataDir, 'fixtures');
fs.mkdirSync(fixtureDir, { recursive: true });
const fakeCli = path.join(fixtureDir, process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude');
fs.writeFileSync(fakeCli, process.platform === 'win32' ? '@echo 3.4.5\r\n' : '#!/bin/sh\necho 3.4.5\n');
if (process.platform !== 'win32') fs.chmodSync(fakeCli, 0o755);

try {
  ({ app, page } = await openTestApp(dataDir));
  page.on('pageerror', error => report.errors.push(error.message));
  await completeOnboarding(page);

  // Seed one usable and one unusable CLI provider through the public bridge.
  const seeded = await page.evaluate(async ({ good, bad }) => {
    const created = [];
    for (const [name, executablePath] of [['Dev CLI present', good], ['Dev CLI absent', bad]]) {
      const result = await window.shineAI.provider.create({
        name, adapterType: 'claude-sdk', command: 'claude', executablePath,
        enabled: false, isBuiltin: false,
      });
      created.push({ name, result });
    }
    return created;
  }, { good: fakeCli, bad: path.join(fixtureDir, 'missing-claude') });
  assert.ok(seeded.every(item => item.result?.success !== false), 'provider fixtures were created');
  report.checks.providersSeeded = true;

  const statuses = await page.evaluate(() => window.shineAI.provider.getLocalCliStatus({ force: true }));
  const byName = new Map();
  const providers = await page.evaluate(() => window.shineAI.provider.getAll());
  for (const provider of providers) {
    const match = statuses.find(item => item.providerId === provider.id);
    if (match) byName.set(provider.name, match);
  }
  const present = byName.get('Dev CLI present');
  const absent = byName.get('Dev CLI absent');
  assert.equal(present?.state, 'available', 'an existing executable must report available');
  assert.equal(present?.resolvedPath, fakeCli);
  assert.equal(present?.source, 'manual');
  assert.equal(absent?.state, 'invalid', 'a missing manual path must report invalid, not missing');
  report.checks.probeDistinguishesAvailableAndInvalid = true;
  report.probe = { present, absent };

  // The panel must be reachable and show the same states as the bridge.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('open-settings-tab', { detail: 'providers' })));
  const panel = page.locator('[data-testid="local-cli-status"]');
  await panel.waitFor({ state: 'visible', timeout: 30000 });
  // Collapsed by default so the provider manager keeps the page; the summary
  // must still carry the probed counts without an expand action.
  // The summary shows "检测中…" until the first probe returns, so wait for the
  // state that actually carries counts instead of sampling the placeholder.
  await page.waitForFunction(() => /\d/.test(document.querySelector('[data-testid="local-cli-summary"]')?.textContent || ''), null, { timeout: 45000 });
  const summary = await page.locator('[data-testid="local-cli-summary"]').textContent();
  assert.ok(/\d/.test(summary || ''), 'the strip reports probed counts');
  report.checks.collapsedByDefault = await panel.getAttribute('data-expanded') === 'false';
  assert.equal(report.checks.collapsedByDefault, true, 'local CLI panel must be collapsed by default');
  await panel.locator('button[aria-expanded="false"]').click();
  assert.equal(await panel.getAttribute('data-expanded'), 'true', 'local CLI panel must expand on click');
  // The panel probes asynchronously; wait for the real states rather than
  // reading the initial "checking" placeholder as a result.
  await page.waitForFunction(() => {
    const nodes = [...document.querySelectorAll('[data-testid="local-cli-row"]')];
    return nodes.length >= 2 && nodes.every(node => node.getAttribute('data-cli-state') !== 'checking');
  }, null, { timeout: 45000 });
  const rows = await page.locator('[data-testid="local-cli-row"]').evaluateAll(nodes => nodes.map(node => ({
    state: node.getAttribute('data-cli-state'),
    text: node.textContent || '',
  })));
  const states = rows.map(row => row.state);
  assert.ok(states.includes('available'), 'the panel renders an available row');
  assert.ok(states.includes('invalid'), 'the panel renders an invalid row');
  assert.ok(rows.some(row => row.text.includes('3.4.5')), 'a probed version is shown');
  report.checks.panelShowsProbedStates = true;
  report.rows = rows;
  await page.screenshot({ path: path.join(root, 'artifacts/local-cli-status.png'), fullPage: false });
  assert.equal(report.errors.length, 0, 'renderer produced no page errors');
} catch (error) {
  report.errors.push(error.message);
  process.exitCode = 1;
} finally {
  if (app) await app.close();
  fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/local-cli-status-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
