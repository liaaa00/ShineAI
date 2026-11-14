import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const registryModule = require('../src/main/extensions/extension-registry.cjs');
const { installTurnSnapshots } = require('../src/main/extensions/turn-snapshot.cjs');
const report = {
  date: new Date().toISOString(),
  checks: {},
  errors: [],
  scope: 'The real src/main/extensions/extension-registry.cjs driven by stub factories, plus the real turn-snapshot.cjs install path against a stub service/manager. No Electron, no SDK, no model calls, no Git; only artifacts/extension-registry/report.json is written.'
};
// console.warn is part of the contract (a registration without a disposer is
// warned about), so the smoke captures it instead of letting it leak.
let warnings = [];
const realWarn = console.warn;
function captureWarnings(fn) {
  warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  try { return fn(); } finally { console.warn = realWarn; }
}
const names = summary => summary.disposed.slice();
try {
  // 1. Same key twice is idempotent: the factory runs once and the very same
  // handle comes back, so a second installer cannot patch twice.
  const reg = registryModule.createRegistry();
  let builds = 0;
  const factory = () => { builds++; return () => { builds -= 100; }; };
  const first = reg.register('demo', factory);
  const second = reg.register('demo', factory);
  assert.equal(first, second, 'the second register must return the existing handle');
  assert.equal(builds, 1, 'the factory must run exactly once');
  assert.equal(reg.has('demo'), true);
  assert.deepEqual(reg.list(), ['demo']);
  report.checks.idempotentByKey = true;

  // 2. The disposer is reachable and runs exactly once; a second disposeAll has
  // nothing left to do (it never re-runs a disposer).
  let disposed = 0;
  const other = registryModule.createRegistry();
  other.register('once', () => () => { disposed++; });
  assert.equal(typeof other.list().length, 'number');
  const firstPass = other.disposeAll();
  assert.deepEqual(names(firstPass), ['once']);
  assert.equal(disposed, 1);
  const secondPass = other.disposeAll();
  assert.deepEqual(names(secondPass), [], 'a second disposeAll must dispose nothing');
  assert.equal(disposed, 1, 'a disposer must not run twice');
  assert.equal(other.has('once'), false);
  report.checks.disposerRunsOnce = true;

  // 3. disposeAll unwinds in reverse registration order (last patch first).
  const order = [];
  const lifo = registryModule.createRegistry();
  for (const key of ['a', 'b', 'c']) lifo.register(key, () => () => { order.push(key); });
  assert.deepEqual(lifo.list(), ['a', 'b', 'c']);
  lifo.disposeAll();
  assert.deepEqual(order, ['c', 'b', 'a']);
  report.checks.disposeAllIsLifo = true;

  // 4. A registration without a disposer is accepted, warned about at once, and
  // reported as a warning instead of aborting the rest of disposeAll.
  const loose = registryModule.createRegistry();
  const looseDisposed = [];
  captureWarnings(() => {
    loose.register('no-disposer', () => ({ instance: 'idle' }));
    loose.register('fine', () => () => { looseDisposed.push('fine'); });
  });
  assert.equal(warnings.length, 1, 'exactly one warning for the missing disposer: ' + warnings.join(' | '));
  assert.match(warnings[0], /no-disposer registered without a disposer/);
  const looseSummary = captureWarnings(() => loose.disposeAll());
  assert.deepEqual(looseSummary.disposed, ['fine'], 'the well-behaved registration is still disposed');
  assert.deepEqual(looseSummary.warnings.map(item => item.key), ['no-disposer']);
  assert.deepEqual(looseDisposed, ['fine']);
  assert.deepEqual(looseSummary.errors, []);
  assert.equal(loose.has('no-disposer'), false, 'the entry is dropped even without a disposer');
  report.checks.missingDisposerWarns = true;

  // 5. A factory that throws registers nothing and does not damage the ledger.
  const throwing = registryModule.createRegistry();
  const kept = [];
  throwing.register('kept', () => () => { kept.push('kept'); });
  assert.throws(() => throwing.register('boom', () => { throw new Error('factory exploded'); }), /factory exploded/);
  assert.equal(throwing.has('boom'), false, 'a failed factory must leave no entry behind');
  assert.equal(throwing.has('kept'), true, 'other registrations survive');
  const retried = captureWarnings(() => throwing.register('boom', () => ({ fine: true })));
  assert.equal(retried.value.fine, true, 'the failed key stays registrable');
  assert.match(warnings.join(' '), /boom registered without a disposer/, 'the retried entry has no disposer, so register warns');
  const throwingSummary = throwing.disposeAll();
  assert.deepEqual(throwingSummary.warnings.map(item => item.key), ['boom']);
  assert.deepEqual(kept, ['kept']);
  report.checks.factoryThrowIsolated = true;

  // 6. One throwing disposer is reported and deleted; the remaining ones still run.
  const broken = registryModule.createRegistry();
  const ran = [];
  broken.register('outer', () => () => { ran.push('outer'); });
  broken.register('bad', () => () => { throw new Error('disposer exploded'); });
  broken.register('inner', () => () => { ran.push('inner'); });
  const brokenSummary = broken.disposeAll();
  assert.deepEqual(ran, ['inner', 'outer'], 'both healthy disposers must run, in LIFO order');
  assert.deepEqual(brokenSummary.errors.map(item => item.key), ['bad']);
  assert.match(String(brokenSummary.errors[0].error.message), /disposer exploded/);
  assert.deepEqual(brokenSummary.disposed, ['inner', 'outer']);
  assert.equal(broken.has('bad'), false, 'a throwing disposer is not retried later');
  assert.deepEqual(names(broken.disposeAll()), []);
  report.checks.disposerThrowIsolated = true;

  // 7. dispose(key) is scoped: it removes one entry and the rest are untouched.
  const scoped = registryModule.createRegistry();
  const scopedRan = [];
  scoped.register('one', () => () => { scopedRan.push('one'); });
  scoped.register('two', () => () => { scopedRan.push('two'); });
  assert.deepEqual(scoped.dispose('one'), { key: 'one', disposed: true });
  assert.deepEqual(scopedRan, ['one']);
  assert.deepEqual(scoped.list(), ['two']);
  assert.deepEqual(scoped.dispose('missing'), { key: 'missing', disposed: false });
  scoped.disposeAll();
  assert.deepEqual(scopedRan, ['one', 'two']);
  report.checks.disposeIsScoped = true;

  // 8. Bad arguments are rejected instead of polluting the ledger.
  const strict = registryModule.createRegistry();
  for (const key of [undefined, null, 1, true, 1n]) assert.throws(() => strict.register(key, () => () => {}), TypeError);
  assert.throws(() => strict.register('no-factory'), TypeError);
  assert.throws(() => strict.register('not-callable', {}), TypeError);
  assert.deepEqual(strict.list(), []);
  report.checks.argumentValidation = true;

  // 9. turn-snapshot.cjs is really wired to the registry: the hand-written
  // WeakSet guard is gone and the install path is the registry's.
  const snapshotSource = fs.readFileSync(path.join(root, 'src/main/extensions/turn-snapshot.cjs'), 'utf8');
  // Comments may mention the old guard; only real code counts.
  const snapshotCode = snapshotSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/new\s+WeakSet/.test(snapshotCode), 'turn-snapshot.cjs must not keep its own WeakSet');
  assert.ok(snapshotSource.includes("require('./extension-registry.cjs')"), 'turn-snapshot.cjs must load the registry');
  const calls = [];
  const service = {
    recordSnapshot() { calls.push('recordSnapshot'); },
    captureSnapshot() { calls.push('captureSnapshot'); },
    cancelSnapshotCapture() {},
    resolveSnapshotCommit() {}
  };
  const baseRecord = service.recordSnapshot;
  const manager = {
    listeners: {},
    on(event, handler) { this.listeners[event] = handler; },
    off(event, handler) { if (this.listeners[event] === handler) delete this.listeners[event]; }
  };
  const handle = installTurnSnapshots(service, manager);
  const patchedRecord = service.recordSnapshot;
  assert.notEqual(patchedRecord, baseRecord, 'install must patch recordSnapshot');
  assert.equal(typeof service.prepareTurn, 'function');
  assert.equal(typeof manager.listeners['conversation-message'], 'function');
  // A second install for the same service must not patch on top of itself.
  installTurnSnapshots(service, manager);
  assert.equal(service.recordSnapshot, patchedRecord, 'a second install must not re-patch the service');
  assert.equal(registryModule.has(service), true);
  assert.equal(handle.dispose instanceof Function, true);
  const wiredSummary = registryModule.disposeAll();
  assert.deepEqual(wiredSummary.disposed, [registryModule.describe(service)]);
  assert.equal(service.recordSnapshot, baseRecord, 'dispose must restore the original method');
  assert.equal('prepareTurn' in service, false, 'dispose must remove the injected method');
  assert.equal(manager.listeners['conversation-message'], undefined, 'dispose must remove the listener');
  // And the service can be installed again after being disposed.
  installTurnSnapshots(service, manager);
  assert.notEqual(service.recordSnapshot, baseRecord);
  registryModule.disposeAll();
  assert.equal(service.recordSnapshot, baseRecord);
  report.checks.turnSnapshotWired = true;
} catch (error) {
  report.errors.push(error.stack || String(error));
  process.exitCode = 1;
} finally {
  console.warn = realWarn;
  fs.mkdirSync(path.join(root, 'artifacts/extension-registry'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts/extension-registry/report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
