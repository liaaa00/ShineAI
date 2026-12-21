import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  normalizeDirMatchKey,
  resolveDirMenuWorkDir,
  matchesDirPath,
  collectDirSessions,
} from '../src/renderer/assets/dev-dir-menu-matching.mjs';
import { patchDirMenuCleanupSource } from '../scripts/patch-dir-menu-cleanup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('matchesDirPath matches Windows paths regardless of case, slashes, or trailing slash', () => {
  const lowerKey = 'c:/users/asus/downloads/sub2api_支付宝收款码接入包_脱敏复核修正版_20261016';
  const mixedFwd = 'c:/Users/Asus/Downloads/Sub2API_支付宝收款码接入包_脱敏复核修正版_20261016';
  const mixedBack = 'C:\\Users\\Asus\\Downloads\\Sub2API_支付宝收款码接入包_脱敏复核修正版_20261016\\';

  assert.equal(normalizeDirMatchKey(mixedBack), lowerKey);
  assert.equal(matchesDirPath(lowerKey, mixedFwd), true);
  assert.equal(matchesDirPath(lowerKey, mixedBack), true);
  assert.equal(matchesDirPath(mixedBack, mixedFwd), true);
  assert.equal(matchesDirPath(lowerKey, 'c:/Users/Asus/Downloads/OtherProject'), false);
});

test('resolveDirMenuWorkDir preserves original-case subtitle over lowercased group key', () => {
  assert.equal(
    resolveDirMenuWorkDir({
      type: 'directory',
      key: 'c:/users/asus/downloads/sub2api',
      subtitle: 'c:/Users/Asus/Downloads/Sub2API',
    }),
    'c:/Users/Asus/Downloads/Sub2API',
  );
  assert.equal(
    resolveDirMenuWorkDir({
      type: 'scratch',
      key: 'c:/users/asus/shineai/scratch',
      subtitle: 'c:/Users/Asus/ShineAI/scratch',
    }),
    'c:/Users/Asus/ShineAI/scratch',
  );
  assert.equal(
    resolveDirMenuWorkDir({ type: 'workspace', key: 'ws-1', subtitle: 'repo-a · repo-b' }),
    undefined,
  );
});

test('collectDirSessions matches done statuses, worktree roots, scratch subdirs, and excludes child sessions', () => {
  const targetDir = 'c:/users/asus/downloads/sub2api_project';
  const sessions = [
    { id: 's1', status: 'completed', config: { workingDirectory: 'c:/Users/Asus/Downloads/Sub2API_Project' } },
    { id: 's2', status: 'terminated', config: { workingDirectory: 'C:\\Users\\Asus\\Downloads\\Sub2API_Project' } },
    { id: 's3', status: 'error', config: { workingDirectory: 'c:/Users/Asus/Downloads/Sub2API_Project/.shineai-worktrees/wt1', worktreeSourceRepo: 'c:/Users/Asus/Downloads/Sub2API_Project' } },
    { id: 's4', status: 'waiting_input', config: { workingDirectory: 'c:/Users/Asus/Downloads/Sub2API_Project' } },
    { id: 's5', status: 'completed', config: { workingDirectory: 'c:/Users/Asus/Downloads/Sub2API_Project', parentSessionId: 's1' } },
    { id: 's6', status: 'completed', config: { workingDirectory: 'c:/Users/Asus/Downloads/Other' } },
  ];

  const isTopLevel = (s) => !s.config?.parentSessionId;
  const done = collectDirSessions(sessions, targetDir, { doneOnly: true, isTopLevel });
  assert.deepEqual(done.map((s) => s.id), ['s1', 's2', 's3']);

  const all = collectDirSessions(sessions, targetDir, { doneOnly: false, isTopLevel });
  assert.deepEqual(all.map((s) => s.id), ['s1', 's2', 's3', 's4']);

  const isScratch = (p) => normalizeDirMatchKey(p).includes('/shineai/scratch');
  const scratchSessions = [
    { id: 'sc1', status: 'completed', config: { workingDirectory: 'c:/Users/Asus/ShineAI/scratch/20261219-1' } },
    { id: 'sc2', status: 'running', config: { workingDirectory: 'c:/Users/Asus/ShineAI/scratch/20261219-2' } },
  ];
  const scratchDone = collectDirSessions(scratchSessions, 'c:/Users/Asus/ShineAI/scratch', { doneOnly: true, isScratch });
  assert.deepEqual(scratchDone.map((s) => s.id), ['sc1']);
});

test('renderer bundle has DirContextMenu cleanup patch applied idempotently', () => {
  const renderer = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(renderer.includes('dev-dir-menu-matching.mjs'));
  assert.ok(renderer.includes('/* shine-dir-menu-clean */'));
  assert.ok(renderer.includes('dirMenu.noDoneSessions'));
  const rerun = patchDirMenuCleanupSource(renderer);
  assert.equal(rerun.changed, false);
});
