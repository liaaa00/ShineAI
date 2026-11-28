'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveChatTarget,
  resolveReadInputPath,
  clearResolverCache,
} = require('../src/main/extensions/chat-file-resolver.cjs');

function makeGuard(sessionMap = {}, blacklistFn = () => null, dbRows = {}) {
  return {
    readSession: (id) => sessionMap[id],
    readWorkspaceRoots: () => [],
    checkBlacklist: blacklistFn,
    deps: {
      database: {
        getDb: () => ({
          prepare: () => ({
            all: (sid) => dbRows[sid] || [],
          }),
        }),
      },
    },
  };
}

test('resolves bare filenames, nested suffixes, deferred build/dot directories, and stripped repo/git prefixes', (t) => {
  clearResolverCache();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-proj-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const repoName = path.basename(root);
  const compFile = path.join(root, 'src', 'components', 'LoginCard.tsx');
  const outHtml = path.join(root, 'out', '2026-11-28', '初音未来_20261128.html');
  const workflowYml = path.join(root, '.github', 'workflows', 'package-desktop.yml');
  fs.mkdirSync(path.dirname(compFile), { recursive: true });
  fs.mkdirSync(path.dirname(outHtml), { recursive: true });
  fs.mkdirSync(path.dirname(workflowYml), { recursive: true });
  fs.writeFileSync(compFile, 'export const LoginCard = 1;\n');
  fs.writeFileSync(outHtml, '<!doctype html><title>Miku</title>\n');
  fs.writeFileSync(workflowYml, 'name: Package\n');

  const guard = makeGuard({
    s1: { id: 's1', workingDirectory: root, config: { workingDirectory: root } },
  });
  const context = { sessionId: 's1', workingDirectory: root };

  // 1. Markdown bare filename that was previously pre-joined to <root>/LoginCard.tsx
  const rBare = resolveChatTarget({
    input: path.join(root, 'LoginCard.tsx'),
    rawPath: 'LoginCard.tsx',
    context,
    guard,
  });
  assert.equal(rBare.path, compFile);
  assert.equal(rBare.mapped, true);

  // 2. Partial subpath suffix
  const rSuffix = resolveChatTarget({
    input: path.join(root, 'components/LoginCard.tsx'),
    rawPath: 'components/LoginCard.tsx',
    context,
    guard,
  });
  assert.equal(rSuffix.path, compFile);

  // 3. Deferred output directory & Chinese bare filename
  const rOut = resolveChatTarget({
    input: path.join(root, '初音未来_20261128.html'),
    rawPath: '初音未来_20261128.html',
    context,
    guard,
  });
  assert.equal(rOut.path, outHtml);

  // 4. Hidden .github directory file
  const rDot = resolveChatTarget({
    input: path.join(root, 'package-desktop.yml'),
    rawPath: 'package-desktop.yml',
    context,
    guard,
  });
  assert.equal(rDot.path, workflowYml);

  // 5. Repo-name-prefixed and git-diff a/ b/ prefixed relative paths
  for (const rawPath of [
    `${repoName}/src/components/LoginCard.tsx`,
    'a/src/components/LoginCard.tsx',
    'b/src/components/LoginCard.tsx',
    '/src/components/LoginCard.tsx',
    '.../components/LoginCard.tsx',
    '…/2026-11-28/初音未来_20261128.html',
  ]) {
    const res = resolveChatTarget({
      input: path.join(root, rawPath.replace(/^\/+/, '')),
      rawPath,
      context,
      guard,
    });
    assert.equal(
      res.path,
      rawPath.includes('初音未来') ? outHtml : compFile,
      `failed to map ${rawPath}`
    );
  }

  // 6. Relative path passed directly to read/show/preview helpers
  assert.equal(resolveReadInputPath('src/components/LoginCard.tsx', context, guard), compFile);
});

test('recovers files recorded in session tool calls or fileChange history even outside workspace', (t) => {
  clearResolverCache();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-wd-'));
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-ext-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(external, { recursive: true, force: true });
  });

  const generated = path.join(external, 'sub', '最终报告_20261128.html');
  fs.mkdirSync(path.dirname(generated), { recursive: true });
  fs.writeFileSync(generated, '<h1>Report</h1>');

  const guard = makeGuard(
    { s2: { id: 's2', config: { workingDirectory: root } } },
    () => null,
    {
      s2: [
        {
          file_change: null,
          tool_input: JSON.stringify({ file_path: generated }),
          content: null,
        },
      ],
    }
  );

  const res = resolveChatTarget({
    input: path.join(root, '最终报告_20261128.html'),
    rawPath: '最终报告_20261128.html',
    context: { sessionId: 's2', workingDirectory: root },
    guard,
  });
  assert.equal(res.path, generated);
  assert.equal(res.mapped, true);
});

test('never substitutes a wrong directory relative path or an explicit missing absolute path', (t) => {
  clearResolverCache();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-strict-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const existing = path.join(root, 'social-multi-upload', 'SKILL.md');
  fs.mkdirSync(path.dirname(existing), { recursive: true });
  fs.writeFileSync(existing, '# Skill\n');

  const guard = makeGuard({ s3: { id: 's3', config: { workingDirectory: root } } });
  const context = { sessionId: 's3', workingDirectory: root };

  // Wrong parent directory must NOT jump to social-multi-upload/SKILL.md
  const wrongRel = resolveChatTarget({
    input: path.join(root, 'missing', 'SKILL.md'),
    rawPath: 'missing/SKILL.md',
    context,
    guard,
  });
  assert.equal(wrongRel.path, path.join(root, 'missing', 'SKILL.md'));
  assert.equal(wrongRel.mapped, false);

  // Explicit missing absolute path must NOT substitute workspace SKILL.md
  const missingAbs = path.join(os.tmpdir(), 'non-existent-dir-' + Date.now(), 'SKILL.md');
  const absRes = resolveChatTarget({
    input: missingAbs,
    rawPath: missingAbs,
    context,
    guard,
  });
  assert.equal(absRes.path, path.normalize(missingAbs));
});

test('marks duplicate bare filenames as ambiguous with ordered candidates unless disambiguated by session history', (t) => {
  clearResolverCache();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-dup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const first = path.join(root, 'src', 'index.ts');
  const second = path.join(root, 'packages', 'ui', 'index.ts');
  fs.mkdirSync(path.dirname(first), { recursive: true });
  fs.mkdirSync(path.dirname(second), { recursive: true });
  fs.writeFileSync(first, 'export const a = 1;\n');
  fs.writeFileSync(second, 'export const b = 2;\n');

  const guardNoHistory = makeGuard({ s4: { id: 's4', config: { workingDirectory: root } } });
  const amb = resolveChatTarget({
    // Simulate renderer pre-guessing `first` via local index while still passing bare `rawPath`.
    input: first,
    rawPath: 'index.ts',
    context: { sessionId: 's4', workingDirectory: root },
    guard: guardNoHistory,
  });
  assert.equal(amb.ambiguous, true);
  assert.equal(amb.candidates.length, 2);
  assert.deepEqual(amb.candidates.map(c => c.rel), ['src/index.ts', 'packages/ui/index.ts']);

  // Once the session touched packages/ui/index.ts, bare `index.ts` resolves directly without ambiguity even if `input` pointed to `first`.
  const guardWithHistory = makeGuard(
    { s5: { id: 's5', config: { workingDirectory: root } } },
    () => null,
    { s5: [{ file_change: JSON.stringify({ filePath: second }), tool_input: null, content: null }] }
  );
  const exact = resolveChatTarget({
    input: first,
    rawPath: 'index.ts',
    context: { sessionId: 's5', workingDirectory: root },
    guard: guardWithHistory,
  });
  assert.equal(exact.path, second);
  assert.equal(Boolean(exact.ambiguous), false);
});

