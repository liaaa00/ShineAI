'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeSkillCommand,
  isBuiltinSkill,
  findMatchingInstalledSkill,
  findDuplicateUserSkills,
  cleanupDuplicateSkills,
} = require('../src/main/extensions/skill-dedupe.cjs');
const { installRegistrySkill } = require('../src/main/extensions/market-install.cjs');
const { installRepositorySkill } = require('../src/main/extensions/public-skill-install.cjs');
const { skillRecord, skillEnabled } = require('../src/main/extensions/execution-policy.cjs');

const root = path.resolve(__dirname, '..');

test('skill-dedupe normalizes commands, prioritizes builtin matches, and cleans up duplicates safely', () => {
  assert.equal(normalizeSkillCommand(' /Review '), 'review');
  assert.equal(isBuiltinSkill({ source: 'builtin' }), true);
  assert.equal(isBuiltinSkill({ origin: 'builtin' }), true);
  assert.equal(isBuiltinSkill({ source: 'marketplace' }), false);

  const rows = [
    { id: 'builtin-code-review', name: '代码审查', slashCommand: 'code-review', source: 'builtin', isEnabled: true },
    { id: 'shineai-code-review-copy', name: '代码审查副本', slashCommand: '/code-review', source: 'marketplace', isEnabled: true },
    { id: 'skillsh-user-dupe-1', name: 'My Helper 1', slashCommand: 'helper', source: 'marketplace', isEnabled: true },
    { id: 'skillsh-user-dupe-2', name: 'My Helper 2', slashCommand: 'helper', source: 'marketplace', isEnabled: true },
    { id: 'custom-unique', name: 'Unique Tool', slashCommand: 'unique-tool', source: 'custom', isEnabled: true },
  ];

  // Prioritizes builtin over duplicate user copy
  const matched = findMatchingInstalledSkill(rows, { id: 'market-code-review', slashCommand: 'code-review' });
  assert.equal(matched.id, 'builtin-code-review');

  const dupes = findDuplicateUserSkills(rows);
  assert.deepEqual(dupes.map((s) => s.id), ['shineai-code-review-copy', 'skillsh-user-dupe-2']);

  const deleted = [];
  const database = {
    getAllSkills: () => rows.filter((s) => !deleted.includes(s.id)),
    deleteSkill: (id) => {
      deleted.push(id);
      return true;
    },
  };

  const cleanup = cleanupDuplicateSkills(database);
  assert.equal(cleanup.removed, 2);
  assert.deepEqual(cleanup.removedIds, ['shineai-code-review-copy', 'skillsh-user-dupe-2']);
  assert.deepEqual(database.getAllSkills().map((s) => s.id), ['builtin-code-review', 'skillsh-user-dupe-1', 'custom-unique']);
});

test('installRegistrySkill and installRepositorySkill short-circuit without duplicating builtins', async () => {
  const builtin = { id: 'dir:find-skills', name: 'Find Skills', slashCommand: 'find-skills', source: 'builtin', isEnabled: false };
  const database = {
    getAllSkills: () => [builtin],
    getSkill: (id) => (id === builtin.id ? builtin : undefined),
    createSkill: () => assert.fail('must not create duplicate skill'),
    updateSkill: () => assert.fail('must not overwrite builtin skill'),
  };

  const regResult = await installRegistrySkill(
    { id: 'claude-official-find-skills', name: 'Find Skills', slashCommand: 'find-skills', contentUrl: 'https://example.invalid/never.md' },
    { database, fetchFile: async () => assert.fail('must not download when builtin matches'), parseBody: (x) => x },
  );
  assert.equal(regResult.success, true);
  assert.equal(regResult.alreadyInstalled, true);
  assert.equal(regResult.matchedBuiltin, true);
  assert.equal(regResult.skill.id, builtin.id);

  const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'shineai-dedupe-repo-'));
  try {
    const repoResult = await installRepositorySkill({
      source: 'vercel-labs/skills',
      skillId: 'find-skills',
      detail: { detailPath: 'skills/find-skills/SKILL.md', detailBranch: 'main' },
      tree: [{ type: 'blob', path: 'skills/find-skills/SKILL.md' }],
      skillsRoot: tmpRoot,
      fetchFile: async () => assert.fail('must not download repo files when builtin matches'),
      parseSkill: () => assert.fail('must not parse when deduped'),
      database,
    });
    assert.equal(repoResult.alreadyInstalled, true);
    assert.equal(repoResult.matchedBuiltin, true);
    assert.equal(repoResult.files, 0);
  } finally {
    await fs.promises.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('disabled dir: builtin skill lookup stays disabled via execution-policy skillRecord', () => {
  const disabledRow = { id: 'dir:retro', name: 'Retro', slashCommand: 'retro', source: 'builtin', isEnabled: false };
  const db = {
    getSkill: (id) => (id === 'dir:retro' ? disabledRow : undefined),
    getAllSkills: () => [disabledRow],
    getSkillByCommand: () => undefined, // simulates SQL WHERE is_enabled = 1 omitting disabled skills
  };
  const found = skillRecord(db, 'retro');
  assert.equal(found?.id, 'dir:retro');
  assert.equal(skillEnabled(db, 'retro'), false);
});

test('main/index.js syncDirSkillsToDB, b9, and x9 metadata fixes are intact', () => {
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes("'source':isBuiltinDir?\"builtin\":\"local\""), '.builtin dir skills use source=builtin');
  assert.ok(mainSrc.includes('...isBuiltinDir&&"local"===a05["source"]?{\'source\':"builtin"}:{}'), 'misclassified dir skills self-heal to builtin');
  assert.ok(mainSrc.includes('require("./extensions/execution-policy.cjs").skillRecord(a03,a06["slashCommand"])'), 'b9 reads disabled builtins via skillRecord');
  assert.ok(mainSrc.includes('["replace"](/^v+/i,\'\')'), 'b9 strips leading v from version');
  assert.ok(mainSrc.includes('dev:skills:cleanup-duplicates'), 'cleanup duplicates IPC registered');

  const x9Start = mainSrc.indexOf("{'id':\"shineai-translate-en\"");
  const x9Slice = mainSrc.slice(x9Start, x9Start + 3500);
  assert.ok(!x9Slice.includes('代码审查（中文增强版）'), 'corrupted x9 names replaced');
  assert.ok(!x9Slice.includes('请生成以下迁移的技术方案'), 'corrupted x9 prompts replaced');
  assert.ok(!x9Slice.includes('ģʽ'), 'x9 encoding mojibake removed');
  assert.ok(x9Slice.includes('翻译为英文') && x9Slice.includes('翻译为中文') && x9Slice.includes('代码重构'));
});

test('renderer Skills UI consolidates builtin-skills, removes Model Service:, and surfaces dedupe controls', () => {
  const rendererSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  const commonSubtabsStart = rendererSrc.indexOf('const COMMON_VISIBLE_SUBTABS =');
  const commonSubtabsSlice = rendererSrc.slice(commonSubtabsStart, commonSubtabsStart + 250);
  assert.ok(!commonSubtabsSlice.includes('"builtin-skills"'), 'builtin-skills removed from COMMON_VISIBLE_SUBTABS');

  const catExtensionsStart = rendererSrc.indexOf('id: "cat-extensions"');
  const catExtensionsSlice = rendererSrc.slice(catExtensionsStart, catExtensionsStart + 500);
  assert.ok(!catExtensionsSlice.includes('"builtin-skills"'), 'builtin-skills removed from cat-extensions nav');

  assert.ok(!rendererSrc.includes('children: "Model Service:"'), 'raw Model Service: label replaced in Skill UI');
  assert.ok(rendererSrc.includes('cleanup-duplicate-skills-btn'), 'cleanup duplicate button present');
  assert.ok(rendererSrc.includes('skills-tab-builtin'), 'unified Built-in tab present');
  assert.ok(rendererSrc.includes('market-skill-builtin-badge'), 'Built-in market badge present');
});
