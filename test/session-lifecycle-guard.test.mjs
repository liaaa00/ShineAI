import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { patchSessionLifecycleMain } from '../scripts/patch-session-lifecycle.mjs';
import { patchFrontendV2Renderer } from '../scripts/patch-frontend-v2.mjs';

const require = createRequire(import.meta.url);
const guardMod = require('../src/main/extensions/session-lifecycle-guard.cjs');

const root = path.resolve(import.meta.dirname, '..');

test('hardenConcurrencyGuard removes local SaaS session cap, blocks anonymous downgrade, and counts only executing sessions', () => {
  const rawGuard = {
    config: { maxSessions: 5, minMemoryMB: 256, maxCpuPercent: 90 },
    activeSessions: 15,
    getMemorySnapshot: () => ({ availableMemMB: 8192, memoryUsagePercent: 35 }),
    updateConfig(next) { this.config = { ...this.config, ...next }; },
    getMaxSessions() { return this.config.maxSessions; },
  };

  const sessions = [];
  for (let i = 0; i < 25; i += 1) {
    sessions.push({ id: `s-run-${i}`, status: 'running', config: {} });
  }
  const fakeSm = { getAllSessions: () => sessions };

  guardMod.hardenConcurrencyGuard(rawGuard, { env: {}, sessionManager: fakeSm });
  assert.equal(rawGuard.getMaxSessions(), -1);
  assert.equal(rawGuard.canCreateSession(), true);
  assert.equal(rawGuard.checkResources().canCreate, true);
  assert.equal(rawGuard.getActiveSessionCount(), 25);

  // Logout / auth-state-changed with null user must NEVER downgrade local edition to anonymous=5
  rawGuard.applyUserPlan(undefined);
  rawGuard.applyUserPlan('anonymous');
  rawGuard.applyUserPlan('free');
  assert.equal(rawGuard.getMaxSessions(), -1);
  assert.equal(rawGuard.checkResources().canCreate, true);

  // Explicit SHINEAI_MAX_SESSIONS env override is respected and counts ONLY `running`/`starting` non-internal sessions
  const cappedGuard = {
    config: { maxSessions: 5, minMemoryMB: 256, maxCpuPercent: 90 },
    activeSessions: 0,
    getMemorySnapshot: () => ({ availableMemMB: 8192, memoryUsagePercent: 35 }),
    updateConfig(next) { this.config = { ...this.config, ...next }; },
    getMaxSessions() { return this.config.maxSessions; },
  };
  const mixedSessions = [
    { id: 's1', status: 'running', config: {} },
    { id: 's2', status: 'starting', config: {} },
    { id: 's3', status: 'waiting_input', config: {} },
    { id: 's4', status: 'idle', config: {} },
    { id: 's5', status: 'completed', config: {} },
    { id: 's6', status: 'terminated', config: {} },
    { id: 's-int', status: 'running', config: { internal: true } },
  ];
  guardMod.hardenConcurrencyGuard(cappedGuard, {
    env: { SHINEAI_MAX_SESSIONS: '2' },
    sessionManager: { getAllSessions: () => mixedSessions },
  });
  assert.equal(cappedGuard.getMaxSessions(), 2);
  assert.equal(cappedGuard.getActiveSessionCount(), 2);
  assert.equal(cappedGuard.canCreateSession(), false);
  assert.equal(cappedGuard.checkResources().canCreate, false);

  // Once s2 settles to waiting_input, slot frees immediately with zero manual unregister drift
  mixedSessions[1].status = 'waiting_input';
  assert.equal(cappedGuard.getActiveSessionCount(), 1);
  assert.equal(cappedGuard.canCreateSession(), true);
  assert.equal(cappedGuard.checkResources().canCreate, true);
});

test('safeIpcTerminateSession archives detached DB-only sessions and survives adapter errors without throwing Session not found', async () => {
  const dbRows = new Map([
    ['detached-1', { id: 'detached-1', status: 'running', config: {} }],
    ['broken-2', { id: 'broken-2', status: 'waiting_input', config: {} }],
  ]);
  const dbUpdates = [];
  const database = {
    getSession: (id) => dbRows.get(id) || null,
    updateSession: (id, patch) => {
      dbUpdates.push({ id, patch });
      const row = dbRows.get(id);
      if (row) Object.assign(row, patch);
    },
  };

  const memMap = new Map([
    ['broken-2', { id: 'broken-2', status: 'waiting_input', config: {} }],
  ]);
  const events = [];
  let invalidated = 0;
  const unregistered = [];
  const stoppedTeams = [];

  const sessionManager = {
    database,
    getSession: (id) => memMap.get(id) || null,
    terminateSession: async (id) => {
      if (id === 'broken-2') throw new Error(`Session ${id} not found`);
    },
    emit: (ev, id, payload) => events.push({ ev, id, payload }),
    invalidateSessionsCache: () => { invalidated += 1; },
  };
  const concurrencyGuard = {
    unregisterSession: (id) => unregistered.push(id),
  };

  // Case A: detached DB-only session (not in memory map)
  const r1 = await guardMod.safeIpcTerminateSession({
    sessionManager,
    database,
    concurrencyGuard,
    stopTeams: (id) => stoppedTeams.push(id),
    sessionId: 'detached-1',
  });
  assert.equal(r1.success, true);
  assert.equal(dbRows.get('detached-1').status, 'terminated');
  assert.ok(events.some((e) => e.ev === 'status-change' && e.id === 'detached-1' && e.payload === 'terminated'));
  assert.ok(unregistered.includes('detached-1'));
  assert.ok(stoppedTeams.includes('detached-1'));

  // Case B: in-memory session whose adapter throws "Session not found"
  const r2 = await guardMod.safeIpcTerminateSession({
    sessionManager,
    database,
    concurrencyGuard,
    stopTeams: (id) => stoppedTeams.push(id),
    sessionId: 'broken-2',
  });
  assert.equal(r2.success, true);
  assert.equal(memMap.get('broken-2').status, 'terminated');
  assert.equal(dbRows.get('broken-2').status, 'terminated');
  assert.ok(events.some((e) => e.ev === 'status-change' && e.id === 'broken-2' && e.payload === 'terminated'));

  // Case C: completely absent session still resolves cleanly (idempotent)
  const r3 = await guardMod.safeIpcTerminateSession({
    sessionManager,
    database,
    concurrencyGuard,
    sessionId: 'missing-3',
  });
  assert.equal(r3.success, true);
  assert.ok(invalidated >= 3);

  // Direct detached termination helper also updates DB without throwing
  dbRows.set('detached-direct', { id: 'detached-direct', status: 'starting', config: {} });
  const r4 = guardMod.terminateDetachedSession(sessionManager, 'detached-direct', { reason: 'user_termination' });
  assert.equal(r4.detached, true);
  assert.equal(dbRows.get('detached-direct').status, 'terminated');
});

test('safeAbortSession reconciles stale DB rows, aborts stuck starting sessions, and survives missing adapter state', async () => {
  const dbRows = new Map([
    ['stale-db', { id: 'stale-db', status: 'running', config: {} }],
    ['stuck-start', { id: 'stuck-start', status: 'starting', config: {} }],
    ['bad-adapter', { id: 'bad-adapter', status: 'running', config: {} }],
  ]);
  const database = {
    getSession: (id) => dbRows.get(id) || null,
    updateSession: (id, patch) => {
      const row = dbRows.get(id);
      if (row) Object.assign(row, patch);
    },
  };

  const memSessions = new Map([
    ['stuck-start', { id: 'stuck-start', status: 'starting', provider: { id: 'codex' }, config: {} }],
    ['bad-adapter', { id: 'bad-adapter', status: 'running', provider: { id: 'claude' }, config: {} }],
  ]);
  const events = [];
  const adapterCalls = [];
  const sessionManager = {
    database,
    sessions: memSessions,
    getSession: (id) => memSessions.get(id) || null,
    resolveAdapter: (provider) => ({
      abortCurrentTurn: async (id) => {
        adapterCalls.push({ op: 'abort', provider: provider.id, id });
        if (id === 'bad-adapter') throw new Error(`Session ${id} not found`);
      },
      terminateSession: async (id, reason) => {
        adapterCalls.push({ op: 'terminate', provider: provider.id, id, reason });
      },
    }),
    emit: (ev, id, payload) => events.push({ ev, id, payload }),
    invalidateSessionsCache: () => {},
  };

  // Case A: stale DB-only running session -> reconciled to interrupted instead of throwing
  const a1 = await guardMod.safeAbortSession(sessionManager, 'stale-db', { database });
  assert.equal(a1.success, true);
  assert.equal(a1.reconciledStale, true);
  assert.equal(dbRows.get('stale-db').status, 'interrupted');
  assert.ok(events.some((e) => e.ev === 'status-change' && e.id === 'stale-db' && e.payload === 'interrupted'));

  // Case B: stuck `starting` session -> aborted and settled to interrupted
  const a2 = await guardMod.safeAbortSession(sessionManager, 'stuck-start', { database });
  assert.equal(a2.success, true);
  assert.equal(memSessions.get('stuck-start').status, 'interrupted');
  assert.equal(dbRows.get('stuck-start').status, 'interrupted');
  assert.ok(adapterCalls.some((c) => c.op === 'terminate' && c.id === 'stuck-start'));

  // Case C: running session whose adapter throws "Session not found" -> settles cleanly to waiting_input
  const a3 = await guardMod.safeAbortSession(sessionManager, 'bad-adapter', { database });
  assert.equal(a3.success, true);
  assert.equal(memSessions.get('bad-adapter').status, 'waiting_input');
  assert.equal(dbRows.get('bad-adapter').status, 'waiting_input');
});

test('resolvePersistedResumedStatus avoids stamping waiting_input as running and cleanupFailedResume clears ghost sessions', async () => {
  const mem = new Map([['r1', { id: 'r1', status: 'waiting_input' }]]);
  const sm = {
    getSession: (id) => mem.get(id) || null,
    terminateSession: async (id) => { mem.delete(id); },
    removeSession: (id) => { mem.delete(id); },
    invalidateSessionsCache: () => {},
  };
  assert.equal(guardMod.resolvePersistedResumedStatus(sm, 'r1', { ready: true, status: 'waiting_input' }), 'waiting_input');
  assert.equal(guardMod.resolvePersistedResumedStatus(sm, 'r-unknown', { ready: true, status: 'starting' }), 'waiting_input');

  mem.set('r-fail', { id: 'r-fail', status: 'starting' });
  let persisted = null;
  const unreg = [];
  await guardMod.cleanupFailedResume({
    sessionManager: sm,
    database: { updateSession: (id, patch) => { persisted = { id, patch }; } },
    concurrencyGuard: { unregisterSession: (id) => unreg.push(id) },
    sessionId: 'r-fail',
  });
  assert.equal(mem.has('r-fail'), false);
  assert.deepEqual(persisted, { id: 'r-fail', patch: { status: 'interrupted' } });
  assert.deepEqual(unreg, ['r-fail']);
});

test('main and renderer session-lifecycle patches are applied and idempotent', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.equal(patchSessionLifecycleMain(mainSrc).changed, false, 'patch-session-lifecycle must be idempotent');
  for (const marker of [
    '/* shine-sl-cg-init */',
    '/* shine-sl-cg-bind */',
    '/* shine-sl-abort */',
    '/* shine-sl-terminate */',
    '/* shine-sl-ipc-terminate */',
    '/* shine-sl-ipc-delete */',
    '/* shine-sl-ipc-batch-delete */',
    '/* shine-sl-ipc-abort */',
    '/* shine-sl-resume-recreate */',
    '/* shine-sl-resume-native */',
  ]) {
    assert.ok(mainSrc.includes(marker), `missing main marker ${marker}`);
  }

  const renSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.equal(patchFrontendV2Renderer(renSrc).changed, false, 'patch-frontend-v2 must be idempotent');
  for (const marker of [
    '/* shine-fe-v2-terminate-keep */',
    '/* shine-fe-v2-sidebar-term-keep */',
    '/* shine-fe-v2-header-term-keep */',
    '/* shine-fe-v2-retain-active-selection */',
  ]) {
    assert.ok(renSrc.includes(marker), `missing renderer marker ${marker}`);
  }
});
