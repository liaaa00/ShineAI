import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, openTestApp, completeOnboarding } from './electron-test-helper.mjs';

// Real-window check for project run buttons. A temporary project with a
// package.json is scanned, a button is saved, and the command is actually typed
// into a real terminal tab so the exit code is observed rather than assumed.
const dataDir = path.join(root, '.test-data', 'project-run-' + Date.now());
const projectDir = path.join(dataDir, 'project');
const report = { date: new Date().toISOString(), checks: {}, errors: [] };
let app, page;

fs.mkdirSync(projectDir, { recursive: true });
fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({
  name: 'run-fixture',
  version: '0.0.0',
  scripts: { hello: 'node -e "console.log(\'run-ok\')"' },
}, null, 2));

try {
  ({ app, page } = await openTestApp(dataDir));
  page.on('pageerror', error => report.errors.push(error.message));
  await completeOnboarding(page);

  // The bridge must exist before the UI can do anything.
  report.checks.bridgeExposed = await page.evaluate(() => typeof window.projectRunBridge?.scan === 'function');

  // Save a config through the same path the UI uses.
  const saved = await page.evaluate(async dir => {
    const scan = await window.projectRunBridge.scan({ dir });
    const candidate = scan.candidates.find(item => item.name === 'hello');
    const save = await window.projectRunBridge.save({ dir, name: candidate.name, command: candidate.command });
    return { scan, save };
  }, projectDir);
  assert.equal(saved.scan.success, true, 'scan succeeded');
  assert.ok(saved.scan.candidates.some(item => item.command === 'npm run hello'), 'scan found the npm script');
  assert.equal(saved.save.success, true, 'the config was saved');
  report.checks.scanFindsNpmScript = true;

  // Re-scanning must not offer the already-saved command again.
  const second = await page.evaluate(dir => window.projectRunBridge.scan({ dir }), projectDir);
  assert.ok(!second.candidates.some(item => item.command === 'npm run hello'), 'saved commands are not re-offered');
  report.checks.savedCommandsAreFiltered = true;

  const listed = await page.evaluate(dir => window.projectRunBridge.list(dir), projectDir);
  assert.equal(listed.configs.length, 1);
  assert.equal(listed.configs[0].command, 'npm run hello');
  report.checks.listReturnsSavedConfig = true;

  // Drive the terminal through the public bridge instead of internal stores.
  const runResult = await page.evaluate(async ({ dir, command }) => {
    const output = [];
    const dispose = window.shineAI.pty.onOutput((ptyId, data) => output.push(data));
    const created = await window.shineAI.pty.create({ cwd: dir, command });
    if (!created || created.error) { dispose(); return { error: created?.error || 'create failed' }; }
    const id = created.id;
    const exited = new Promise(resolve => {
      const off = window.shineAI.pty.onExit((ptyId, code) => { if (ptyId === id) { off(); resolve(code); } });
    });
    const code = await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve('timeout'), 90000))]);
    dispose();
    const finalOutput = await window.shineAI.pty.getOutput(id).catch(() => '');
    await window.shineAI.pty.kill(id).catch(() => undefined);
    return { id, code, output: output.join(''), finalOutput };
  }, { dir: projectDir, command: 'npm run hello' });
  report.run = { code: runResult.code, tail: (runResult.output || runResult.finalOutput || '').slice(-500) };
  assert.equal(runResult.code, 0, 'the terminal reported exit code 0');
  assert.match(String(runResult.output || runResult.finalOutput || ''), /run-ok/, 'the command actually produced its output');
  report.checks.commandRanInRealTerminal = true;

  // Delete the config and confirm it is gone.
  const removed = await page.evaluate(async ({ dir, id }) => {
    const result = await window.projectRunBridge.remove({ dir, id });
    const after = await window.projectRunBridge.list(dir);
    return { result, after };
  }, { dir: projectDir, id: listed.configs[0].id });
  assert.equal(removed.result.success, true);
  assert.equal(removed.after.configs.length, 0);
  report.checks.configRemoved = true;

  // A directory that does not exist must be refused, not scanned.
  const missing = await page.evaluate(() => window.projectRunBridge.scan({ dir: 'Z:\\definitely-not-here-' + Date.now() }));
  assert.equal(missing.success, false);
  report.checks.missingDirectoryRefused = true;

  assert.equal(report.errors.length, 0, 'renderer produced no page errors');
} catch (error) {
  report.errors.push(error.message);
  process.exitCode = 1;
} finally {
  if (app) await app.close();
  fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/project-run-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
