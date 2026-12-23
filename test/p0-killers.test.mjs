import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { patchP0KillersMain, patchP0KillersRenderer } from '../scripts/patch-p0-killers.mjs';

const require = createRequire(import.meta.url);
const diag = require('../src/main/extensions/post-edit-diagnostics.cjs');
const shadow = require('../src/main/extensions/shadow-checkpoint.cjs');
const repoMap = require('../src/main/extensions/repo-map.cjs');
const tolerantEdit = require('../src/main/extensions/tolerant-edit.cjs');

test('P0 killers patches are applied and idempotent across main and renderer', () => {
  const mainSrc = fs.readFileSync(path.resolve('src/main/index.js'), 'utf8');
  const renSrc = fs.readFileSync(path.resolve('src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.equal(patchP0KillersMain(mainSrc).changed, false, 'main patch must be idempotent');
  assert.equal(patchP0KillersRenderer(renSrc).changed, false, 'renderer patch must be idempotent');
  assert.match(mainSrc, /shine-p0-edit-diag/);
  assert.match(mainSrc, /shine-p0-write-diag/);
  assert.match(mainSrc, /shine-p0-shadow-cp/);
  assert.match(mainSrc, /shine-cp-v2-context/);
  assert.match(mainSrc, /shine-p0-repomap-def/);
  assert.match(renSrc, /shine-p0-checkpoints-ui/);
});

test('P0-1 post-edit-diagnostics catches JS/JSON/HTML/SVG/CSS/TS syntax errors cleanly, skips clean and ignored files', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-diag-test-'));
  try {
    // Clean files -> empty string
    const okJs = path.join(ws, 'ok.js');
    const okJson = path.join(ws, 'ok.json');
    const okHtml = path.join(ws, 'ok.html');
    fs.writeFileSync(okJs, 'export function hi(x) { return x + 1; }\n', 'utf8');
    fs.writeFileSync(okJson, '{"ok": true, "n": 1}\n', 'utf8');
    fs.writeFileSync(okHtml, '<!doctype html><html><body><script>const a = 1 + 2;</script></body></html>', 'utf8');
    assert.equal(await diag.runPostEditDiagnostics([okJs, okJson, okHtml], { workspaceRoot: ws }), '');

    // Broken JS
    const badJs = path.join(ws, 'bad.js');
    fs.writeFileSync(badJs, 'function broken(a, b {\n  return a + b;\n}\n', 'utf8');
    const jsDiag = await diag.runPostEditDiagnostics(badJs, { workspaceRoot: ws });
    assert.match(jsDiag, /file write SUCCEEDED/);
    assert.match(jsDiag, /bad\.js/);
    assert.match(jsDiag, /SyntaxError|Unexpected/i);

    // Broken JSON
    const badJson = path.join(ws, 'bad.json');
    fs.writeFileSync(badJson, '{\n  "a": 1,\n  "b": \n}\n', 'utf8');
    const jsonDiag = await diag.runPostEditDiagnostics(badJson, { workspaceRoot: ws });
    assert.match(jsonDiag, /bad\.json/);

    // Broken inline HTML <script>
    const badHtml = path.join(ws, 'anim.html');
    fs.writeFileSync(badHtml, '<html>\n<body>\n<script>\nfunction draw() {\n  const x = [1, 2;\n}\n</script>\n</body>\n</html>', 'utf8');
    const htmlDiag = await diag.runPostEditDiagnostics(badHtml, { workspaceRoot: ws });
    assert.match(htmlDiag, /anim\.html/);
    assert.match(htmlDiag, /inline <script>/);

    // Broken SVG & CSS
    const badSvg = path.join(ws, 'icon.svg');
    fs.writeFileSync(badSvg, '<svg><g><rect /></svg>', 'utf8');
    assert.match(await diag.runPostEditDiagnostics(badSvg, { workspaceRoot: ws }), /Mismatched SVG tag/);

    const badCss = path.join(ws, 'style.css');
    fs.writeFileSync(badCss, '.btn {\n  color: red;\n', 'utf8');
    assert.match(await diag.runPostEditDiagnostics(badCss, { workspaceRoot: ws }), /Unclosed CSS block/);

    // Ignored vendor paths (OpenCode #16353 guard)
    const nmDir = path.join(ws, 'node_modules', 'pkg');
    fs.mkdirSync(nmDir, { recursive: true });
    const nmBad = path.join(nmDir, 'broken.js');
    fs.writeFileSync(nmBad, 'function {{{', 'utf8');
    assert.equal(await diag.runPostEditDiagnostics(nmBad, { workspaceRoot: ws }), '');

    // apply_patch appends post-edit diagnostics without failing the patch
    const pathGuard = {
      getAllowedRoots: () => [ws],
      async assertPathAllowed(p) { return path.resolve(ws, p); },
    };
    const patchRes = await tolerantEdit.executeApplyPatch(pathGuard, {
      patch: [
        '*** Begin Patch',
        '*** Add File: patched_broken.js',
        '+function oops( { return 1; }',
        '*** End Patch',
      ].join('\n'),
    });
    assert.match(patchRes, /Patch applied successfully/);
    assert.match(patchRes, /Post-Edit Diagnostics/);
    assert.match(patchRes, /patched_broken\.js/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('P0-2 shadow-checkpoint snapshots, diffs, and restores with undoable safety backup without polluting user .git', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-cp-test-'));
  const ws = path.join(tmpBase, 'project');
  const cpDataDir = path.join(tmpBase, 'userdata');
  fs.mkdirSync(ws, { recursive: true });

  try {
    // Initialize a REAL user git repo in ws to verify shadow checkpoints NEVER touch it
    execFileSync('git', ['init'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'User'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'user@example.com'], { cwd: ws, stdio: 'ignore' });
    fs.writeFileSync(path.join(ws, 'app.js'), 'const v = 1;\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'keep.txt'), 'original\n', 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'user initial'], { cwd: ws, stdio: 'ignore' });
    const userHeadBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ws, encoding: 'utf8' }).trim();

    // Also place an ignored node_modules file that MUST never be touched
    fs.mkdirSync(path.join(ws, 'node_modules', 'dep'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n', 'utf8');

    // Capture Checkpoint 1
    const cp1Res = await shadow.createCheckpoint({
      sessionId: 'sess-a',
      workspaceRoot: ws,
      label: 'Before AI edit',
      userDataDir: cpDataDir,
    });
    assert.equal(cp1Res.ok, true, cp1Res.error);
    const cp1Id = cp1Res.checkpoint.id;

    // Mutate workspace: modify app.js, delete keep.txt, add nested/new.js
    fs.writeFileSync(path.join(ws, 'app.js'), 'const v = 999;\n', 'utf8');
    fs.unlinkSync(path.join(ws, 'keep.txt'));
    fs.mkdirSync(path.join(ws, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'nested', 'new.js'), 'export const fresh = true;\n', 'utf8');

    // Diff checkpoint (including per-file numstat details)
    const diffRes = await shadow.diffCheckpoint({ workspaceRoot: ws, checkpointId: cp1Id, userDataDir: cpDataDir });
    assert.equal(diffRes.ok, true);
    assert.ok(diffRes.modified.includes('app.js'));
    assert.ok(diffRes.deleted.includes('keep.txt'));
    assert.ok(diffRes.added.includes('nested/new.js'));
    assert.ok(Array.isArray(diffRes.fileDetails) && diffRes.fileDetails.length === 3);
    assert.ok(diffRes.fileDetails.some((f) => f.path === 'app.js' && f.status === 'M' && f.additions === 1 && f.deletions === 1));
    assert.ok(diffRes.fileDetails.some((f) => f.path === 'nested/new.js' && f.status === 'A' && f.additions === 1));
    assert.ok(diffRes.totalAdditions >= 2);
    assert.ok(diffRes.totalDeletions >= 2);

    // Restore to Checkpoint 1 (with safety backup!)
    const restoreRes = await shadow.restoreCheckpoint({
      sessionId: 'sess-a',
      workspaceRoot: ws,
      checkpointId: cp1Id,
      createSafetyBackup: true,
      userDataDir: cpDataDir,
    });
    assert.equal(restoreRes.ok, true, restoreRes.error);
    assert.ok(restoreRes.safetyCheckpointId, 'must create undoable safety backup before restoring');
    assert.equal(fs.readFileSync(path.join(ws, 'app.js'), 'utf8'), 'const v = 1;\n');
    assert.equal(fs.readFileSync(path.join(ws, 'keep.txt'), 'utf8'), 'original\n');
    assert.equal(fs.existsSync(path.join(ws, 'nested', 'new.js')), false, 'post-checkpoint file must be cleaned up');
    assert.equal(fs.existsSync(path.join(ws, 'nested')), false, 'empty post-checkpoint dir must be pruned');
    assert.equal(fs.existsSync(path.join(ws, 'node_modules', 'dep', 'index.js')), true, 'node_modules must stay untouched');

    // Undo the rollback by restoring the safety backup!
    const undoRes = await shadow.restoreCheckpoint({
      sessionId: 'sess-a',
      workspaceRoot: ws,
      checkpointId: restoreRes.safetyCheckpointId,
      createSafetyBackup: false,
      userDataDir: cpDataDir,
    });
    assert.equal(undoRes.ok, true);
    assert.equal(fs.readFileSync(path.join(ws, 'app.js'), 'utf8'), 'const v = 999;\n');
    assert.equal(fs.readFileSync(path.join(ws, 'nested', 'new.js'), 'utf8'), 'export const fresh = true;\n');

    // User's real .git history MUST remain 100% untouched!
    const userHeadAfter = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ws, encoding: 'utf8' }).trim();
    assert.equal(userHeadAfter, userHeadBefore, 'shadow checkpoints must NEVER alter user .git HEAD');

    // Refuses homedir & skips read-only tool batches
    assert.equal(shadow.normalizeWorkspaceRoot(os.homedir()), '');
    const skipped = await shadow.captureBeforeMutation({
      sessionId: 'sess-ro',
      workspaceRoot: ws,
      turnKey: '1',
      toolNames: ['read_file', 'repo_map', 'grep'],
    });
    assert.equal(skipped, null);

    // Target file extraction & file-aware Chinese label generation
    const extracted = shadow.extractTargetFilesFromToolCalls([
      {
        name: 'apply_patch',
        arguments: JSON.stringify({
          patch: '*** Begin Patch\n*** Update File: src/textures.js\n*** Update File: src/particles.js\n*** Add File: src/ocean.js\n*** End Patch',
        }),
      },
    ], ws);
    assert.deepEqual(extracted, ['src/textures.js', 'src/particles.js', 'src/ocean.js']);
    assert.equal(
      shadow.buildAutoCheckpointLabel({ toolNames: ['apply_patch'], targetFiles: extracted }),
      '修改 textures.js、particles.js 等 3 个文件前'
    );
    assert.equal(
      shadow.buildAutoCheckpointLabel({ toolNames: ['write_file'], targetFiles: ['index.html'] }),
      '写入 index.html 前'
    );

    // No-op deduplication + deleteCheckpoint + clearCheckpoints (preserving manual backups)
    const manualRes = await shadow.createCheckpoint({
      sessionId: 'sess-clean',
      workspaceRoot: ws,
      label: '稳定版本',
      kind: 'manual',
      userDataDir: cpDataDir,
    });
    assert.equal(manualRes.ok, true);

    fs.writeFileSync(path.join(ws, 'app.js'), 'const v = 1000;\n', 'utf8');
    const auto1 = await shadow.createCheckpoint({
      sessionId: 'sess-clean',
      workspaceRoot: ws,
      toolName: 'apply_patch',
      kind: 'auto',
      label: '修改 app.js 前',
      targetFiles: ['app.js'],
      skipIfUnchanged: true,
      userDataDir: cpDataDir,
    });
    assert.equal(auto1.ok, true);
    assert.notEqual(auto1.deduplicated, true);

    // Calling again with zero file changes deduplicates cleanly instead of creating a duplicate entry!
    const autoDup = await shadow.createCheckpoint({
      sessionId: 'sess-clean',
      workspaceRoot: ws,
      toolName: 'apply_patch',
      kind: 'auto',
      label: '修改 app.js 前',
      targetFiles: ['app.js'],
      skipIfUnchanged: true,
      userDataDir: cpDataDir,
    });
    assert.equal(autoDup.ok, true);
    assert.equal(autoDup.deduplicated, true);
    assert.equal(autoDup.checkpoint.id, auto1.checkpoint.id);

    // Delete single entry & clear auto entries while keeping manual backups
    fs.writeFileSync(path.join(ws, 'app.js'), 'const v = 1001;\n', 'utf8');
    const auto2 = await shadow.createCheckpoint({
      sessionId: 'sess-clean',
      workspaceRoot: ws,
      toolName: 'edit_file',
      kind: 'auto',
      label: '修改 app.js 前',
      skipIfUnchanged: true,
      userDataDir: cpDataDir,
    });
    assert.equal(auto2.ok, true);

    const delRes = await shadow.deleteCheckpoint({ workspaceRoot: ws, checkpointId: auto2.checkpoint.id, userDataDir: cpDataDir });
    assert.equal(delRes.ok, true);
    assert.equal(delRes.removedCount, 1);

    const clearRes = await shadow.clearCheckpoints({
      sessionId: 'sess-clean',
      workspaceRoot: ws,
      keepManual: true,
      userDataDir: cpDataDir,
    });
    assert.equal(clearRes.ok, true);
    assert.equal(clearRes.removedCount, 1);
    const listedClean = await shadow.listCheckpoints({ sessionId: 'sess-clean', workspaceRoot: ws, userDataDir: cpDataDir });
    assert.equal(listedClean.ok, true);
    assert.equal(listedClean.workspaceName, 'project');
    assert.equal(listedClean.checkpoints.length, 1);
    assert.equal(listedClean.checkpoints[0].id, manualRes.checkpoint.id);
    assert.equal(listedClean.checkpoints[0].kind, 'manual');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('P0-3 repo-map extracts multi-language symbols, ranks by import centrality and focus_files, and honors pathGuard', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-repomap-test-'));
  try {
    fs.mkdirSync(path.join(ws, 'src', 'core'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'src', 'features'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'node_modules', 'ignored'), { recursive: true });

    fs.writeFileSync(path.join(ws, 'package.json'), '{"name":"demo"}', 'utf8');
    fs.writeFileSync(path.join(ws, 'src', 'core', 'engine.ts'), [
      'export interface EngineConfig { retries: number; }',
      'export class CoreEngine { run() {} }',
      'export function createEngine(cfg: EngineConfig) { return new CoreEngine(); }',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(ws, 'src', 'features', 'a.ts'), 'import { createEngine } from "../core/engine";\nexport function runA() { return createEngine({ retries: 1 }); }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'src', 'features', 'b.ts'), 'import { createEngine } from "../core/engine";\nexport function runB() { return createEngine({ retries: 2 }); }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'src', 'features', 'c.ts'), 'import { createEngine } from "../core/engine";\nexport function runC() { return createEngine({ retries: 3 }); }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'src', 'worker.py'), 'class JobRunner:\n    pass\ndef start_worker():\n    pass\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'node_modules', 'ignored', 'skip.js'), 'export function shouldNotAppear() {}\n', 'utf8');

    const map = await repoMap.generateRepoMap(ws);
    assert.equal(map.totalFiles, 5);
    assert.match(map.text, /CoreEngine/);
    assert.match(map.text, /createEngine/);
    assert.match(map.text, /EngineConfig/);
    assert.match(map.text, /JobRunner/);
    assert.match(map.text, /start_worker/);
    assert.doesNotMatch(map.text, /shouldNotAppear/, 'node_modules must be excluded');

    // Centrality: src/core/engine.ts (imported by 3 files) must rank ABOVE leaf features/a.ts!
    const enginePos = map.text.indexOf('src/core/engine.ts');
    const featPos = map.text.indexOf('src/features/a.ts');
    assert.ok(enginePos > 0 && featPos > 0 && enginePos < featPos, 'heavily imported core/engine.ts must rank ahead of leaf modules');

    // Focus boost: focusing worker.py pushes it to the very top!
    const focused = await repoMap.generateRepoMap(ws, { focusFiles: ['src/worker.py'] });
    assert.ok(focused.text.indexOf('src/worker.py') < focused.text.indexOf('src/core/engine.ts'));

    // executeRepoMap enforces pathGuard for subdir
    const pathGuard = {
      getAllowedRoots: () => [ws],
      async assertPathAllowed(p) {
        const resolved = path.isAbsolute(p) ? path.resolve(p) : path.resolve(ws, p);
        const rel = path.relative(ws, resolved);
        if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('outside workspace');
        return resolved;
      },
    };
    const subOut = await repoMap.executeRepoMap(pathGuard, { subdir: 'src/core' });
    assert.match(subOut, /CoreEngine/);
    assert.doesNotMatch(subOut, /JobRunner/);
    await assert.rejects(() => repoMap.executeRepoMap(pathGuard, { subdir: '..' }), /outside workspace/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
