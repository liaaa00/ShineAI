import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { registerAppearance, defaults } = require('../src/main/extensions/appearance.cjs');

const NEW = ['appearance:get', 'appearance:save', 'appearance:import', 'appearance:discard'];
const OLD = ['dev:appearance:get', 'dev:appearance:save', 'dev:appearance:import', 'dev:appearance:discard'];
const SET_BACKGROUND = 'surface-window:set-background';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'appearance-channels-'));
const handlers = new Map();
const duplicates = [];
const ipcMain = {
  handle(channel, handler) {
    if (handlers.has(channel)) duplicates.push(channel);
    handlers.set(channel, handler);
  }
};
const noop = () => {};
const app = { on: noop, whenReady: () => Promise.resolve() };
const BrowserWindow = { getAllWindows: () => [], fromWebContents: () => null };
const dialog = { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) };
const protocol = { registerSchemesAsPrivileged: noop, handle: noop };

const report = {
  date: new Date().toISOString(),
  channels: {},
  checks: {},
  errors: [],
  scope: 'Pure module: the real appearance.cjs registered against a stubbed ipcMain/app/BrowserWindow/dialog/protocol. No Electron, no window, no renderer, no user data (temp dir under the OS temp folder).'
};

// The event shape ipcMain.handle sees; the module only reads event.sender for dialogs,
// and this smoke cancels every dialog, so a bare object is enough.
const event = { sender: null };
const settle = (channel, ...args) => handlers.get(channel)(event, ...args);

try {
  registerAppearance({ app, ipcMain, protocol, dialog, BrowserWindow, config: { userData: data } });
  // whenReady() resolves on the microtask queue; let the protocol registration land so
  // a stub failure is reported instead of surfacing after the report is written.
  await new Promise((resolve) => setImmediate(resolve));
  report.channels.registered = [...handlers.keys()].sort();

  // 1. All four正式 names and all four transition names exist — no channel rename breakage.
  for (const channel of [...NEW, ...OLD, SET_BACKGROUND])
    assert.ok(handlers.has(channel), 'missing channel: ' + channel);
  assert.equal(duplicates.length, 0, 'channel registered twice: ' + duplicates.join(', '));
  assert.equal(handlers.size, NEW.length + OLD.length + 1, 'unexpected channel count: ' + [...handlers.keys()].join(', '));
  report.checks.dualNamesRegisteredOnceEach = true;

  // 2. Each pair is literally the same handler instance, so the two names cannot drift.
  for (const name of NEW)
    assert.equal(handlers.get(name), handlers.get('dev:' + name), `${name} must reuse the dev: handler instance`);
  report.checks.newNamesShareImplementation = true;

  // 3. Same inputs produce the same answers through either name.
  const getNew = await settle('appearance:get');
  const getOld = await settle('dev:appearance:get');
  assert.deepEqual(getNew, getOld);
  assert.equal(getNew.success, true);
  assert.deepEqual(getNew.config, defaults());

  const input = { ...defaults(), enabled: true };
  const saveNew = await settle('appearance:save', input);
  const saveOld = await settle('dev:appearance:save', input);
  assert.deepEqual(saveNew, saveOld);
  assert.equal(saveNew.success, true);
  assert.equal((await settle('appearance:get')).config.enabled, true, 'save must persist through the queue');

  const importNew = await settle('appearance:import');
  const importOld = await settle('dev:appearance:import');
  assert.deepEqual(importNew, importOld);
  assert.equal(importNew.canceled, true, 'a canceled dialog is not an error');

  const discardNew = await settle('appearance:discard', 'not-a-media-id');
  const discardOld = await settle('dev:appearance:discard', 'not-a-media-id');
  assert.deepEqual(discardNew, discardOld);
  assert.equal(discardNew.success, false, 'an invalid id must fail through both names');
  report.checks.sameBehaviourThroughBothNames = true;

  // 4. set-background never claims success while nothing consumes the description.
  const applied = await settle(SET_BACKGROUND, { url: 'shineai-media://background/x.png', fit: 'cover' });
  assert.equal(applied.success, true);
  assert.equal(applied.applied, false, 'no consumer means nothing was applied');
  assert.equal(applied.reason, 'no-consumer', 'the refusal must say why: ' + JSON.stringify(applied));
  for (const invalid of [undefined, null, [], 'background', 42])
    assert.deepEqual(await settle(SET_BACKGROUND, invalid), { success: false, error: '背景描述无效' });
  report.checks.setBackgroundReportsNoConsumer = true;
} catch (error) {
  report.errors.push(error.stack || String(error));
  process.exitCode = 1;
} finally {
  fs.rmSync(data, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, 'artifacts/appearance-channels'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/appearance-channels/report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
