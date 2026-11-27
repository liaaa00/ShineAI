import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const projectRun = require('../src/main/extensions/project-run.cjs');

function tempProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(dir, relative, content) {
  const file = path.join(dir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

test('a worktree path collapses onto its repository', () => {
  assert.equal(projectRun.projectRunKey('D:\\work\\app'), 'D:/work/app');
  assert.equal(projectRun.projectRunKey('D:\\work\\app\\'), 'D:/work/app');
  assert.equal(
    projectRun.projectRunKey('D:\\work\\app\\.shineai-worktrees\\feature-x\\src'),
    'D:/work/app'
  );
  assert.equal(projectRun.projectRunKey('  /home/me/app/.spectrai-worktrees/a  '), '/home/me/app');
});

test('npm scripts become candidates using the detected package manager', t => {
  const dir = tempProject(t);
  write(dir, 'package.json', JSON.stringify({ name: 'demo', scripts: { dev: 'vite', build: 'vite build', test: 'node --test' } }));
  const candidates = projectRun.detectRunCandidates(dir, { sep: '/' });
  const commands = candidates.map(item => item.command).sort();
  assert.deepEqual(commands, ['npm run build', 'npm run dev', 'npm run test']);
});

test('pnpm and yarn lockfiles switch the package manager', t => {
  const pnpm = tempProject(t);
  write(pnpm, 'package.json', JSON.stringify({ scripts: { start: 'node .' } }));
  write(pnpm, 'pnpm-lock.yaml', '');
  assert.equal(projectRun.detectRunCandidates(pnpm, { sep: '/' })[0].command, 'pnpm run start');

  const yarn = tempProject(t);
  write(yarn, 'package.json', JSON.stringify({ scripts: { start: 'node .' } }));
  write(yarn, 'yarn.lock', '');
  assert.equal(projectRun.detectRunCandidates(yarn, { sep: '/' })[0].command, 'yarn run start');
});

test('scripts in the root and scripts directories are offered', t => {
  const dir = tempProject(t);
  write(dir, 'run.ps1', 'Write-Host hi');
  write(dir, 'scripts/build.sh', 'echo hi');
  write(dir, 'tools/setup.cmd', 'echo hi');
  const names = projectRun.detectRunCandidates(dir, { sep: '/' }).map(item => item.name).sort();
  assert.deepEqual(names, ['build.sh', 'run.ps1', 'setup.cmd']);
});

test('.NET solution files produce a build candidate without reading the project', t => {
  const dir = tempProject(t);
  write(dir, 'App.sln', '');
  const candidates = projectRun.detectRunCandidates(dir, { sep: '/' });
  assert.deepEqual(candidates.map(item => item.command), ['dotnet build "App.sln"']);
});

test('a runnable .NET project exposes its launch profiles; a library does not', t => {
  const dir = tempProject(t);
  write(dir, 'src/WebApi/WebApi.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>');
  write(dir, 'src/WebApi/Properties/launchSettings.json', JSON.stringify({ profiles: { http: { commandName: 'Project' }, IIS: { commandName: 'IISExpress' } } }));
  write(dir, 'src/ClassLib/ClassLib.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  const commands = projectRun.detectRunCandidates(dir, { sep: '/' }).map(item => item.command);
  assert.ok(commands.includes('dotnet run --project "src/WebApi/WebApi.csproj" --launch-profile "http"'));
  assert.ok(!commands.some(command => command.includes('IISExpress')));
  assert.ok(!commands.some(command => command.includes('ClassLib')));
});

test('test projects and skipped directories are not scanned', t => {
  const dir = tempProject(t);
  write(dir, 'App.Tests/App.Tests.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>');
  write(dir, 'node_modules/dep/package.json', JSON.stringify({ scripts: { evil: 'rm -rf /' } }));
  const candidates = projectRun.detectRunCandidates(dir, { sep: '/' });
  assert.deepEqual(candidates, []);
});

test('upsert is keyed by id, then by command, and rejects empty input', () => {
  const dir = 'D:/work/app';
  const empty = projectRun.upsertRunConfig({}, dir, { command: '   ' });
  assert.deepEqual(empty, { error: 'empty' });

  const first = projectRun.upsertRunConfig({}, dir, { name: 'dev', command: 'npm run dev' });
  assert.equal(first.store['D:/work/app'].length, 1);
  assert.equal(first.config.name, 'dev');

  // Same command again must update in place, not duplicate.
  const again = projectRun.upsertRunConfig(first.store, dir, { name: 'renamed', command: 'npm run dev' });
  assert.equal(again.store['D:/work/app'].length, 1);
  assert.equal(again.store['D:/work/app'][0].name, 'renamed');
  assert.equal(again.config.id, first.config.id);
});

test('a name falls back to the command and is clipped', () => {
  const result = projectRun.upsertRunConfig({}, 'D:/p', { command: 'x'.repeat(3000) });
  assert.equal(result.config.command.length, projectRun.MAX_COMMAND);
  assert.equal(result.config.name.length, projectRun.MAX_NAME);
});

test('the per-project cap is enforced', () => {
  let store = {};
  for (let i = 0; i < projectRun.MAX_PER_PROJECT; i += 1) {
    store = projectRun.upsertRunConfig(store, 'D:/p', { command: `command-${i}` }).store;
  }
  const overflow = projectRun.upsertRunConfig(store, 'D:/p', { command: 'one-too-many' });
  assert.deepEqual(overflow, { error: 'full' });
});

test('remove drops the last config and its empty bucket', () => {
  const saved = projectRun.upsertRunConfig({}, 'D:/p', { command: 'npm run dev' });
  const removed = projectRun.removeRunConfig(saved.store, 'D:/p', saved.config.id);
  assert.deepEqual(removed, {});
});

test('a corrupt settings value is ignored rather than trusted', () => {
  assert.deepEqual(projectRun.sanitizeStore(null), {});
  assert.deepEqual(projectRun.sanitizeStore({ 'D:/p': 'not-an-array' }), {});
  const cleaned = projectRun.sanitizeStore({ 'D:/p': [{ command: 42 }, { command: 'npm run build', name: 'build' }] });
  assert.equal(cleaned['D:/p'].length, 1);
  assert.equal(cleaned['D:/p'][0].command, 'npm run build');
});

test('a directory that does not exist is rejected before any scan', () => {
  const missing = path.join(os.tmpdir(), 'shine-definitely-missing-' + Date.now());
  assert.equal(projectRun.resolveProjectDir(missing), null);
  // A file is not a project directory.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-run-file-'));
  try {
    const file = write(dir, 'a.txt', 'x');
    assert.equal(projectRun.resolveProjectDir(file), null);
    assert.equal(projectRun.resolveProjectDir('', [dir]), dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('async scanner matches sync detection and respects concurrency cap without blocking timers', async t => {
  const dir = tempProject(t);
  write(dir, 'App.sln', '');
  write(dir, 'package.json', JSON.stringify({ scripts: { dev: 'vite', test: 'node --test' } }));
  write(dir, 'pnpm-lock.yaml', '');
  write(dir, 'scripts/deploy.sh', 'echo hi');
  for (let i = 0; i < 8; i += 1) {
    write(dir, `services/svc-${i}/Svc${i}.csproj`, '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>');
  }

  const syncCandidates = projectRun.detectRunCandidates(dir, { sep: '/' });
  const asyncCandidates = await projectRun.detectRunCandidatesAsync(dir, { sep: '/', concurrency: 3 });
  assert.deepEqual(asyncCandidates, syncCandidates);

  // Verify bounded concurrency and event-loop responsiveness while listing/reading asynchronously.
  let inFlight = 0;
  let peak = 0;
  let timerTicks = 0;
  const tickTimer = setInterval(() => { timerTicks += 1; }, 5);
  try {
    const delayedList = async target => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise(resolve => setTimeout(resolve, 12));
      try {
        return fs.readdirSync(target, { withFileTypes: true }).map(entry => ({
          name: entry.name,
          type: entry.isDirectory() ? 'directory' : 'file',
        }));
      } catch {
        return [];
      } finally {
        inFlight -= 1;
      }
    };
    const res = await projectRun.detectRunCandidatesAsync(dir, { sep: '/', concurrency: 2, list: delayedList });
    assert.deepEqual(res, syncCandidates);
    assert.ok(peak <= 2, `expected peak concurrency <= 2, got ${peak}`);
    assert.ok(timerTicks > 0, 'event loop timer should tick during async scan');
  } finally {
    clearInterval(tickTimer);
  }

  assert.equal(await projectRun.resolveProjectDirAsync('', [dir]), dir);
  assert.equal(await projectRun.resolveProjectDirAsync(path.join(dir, 'nonexistent')), null);
});
