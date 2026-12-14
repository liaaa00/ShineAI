import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  isSeededPonytailPrompt,
  removeSeededPonytailPrompt,
} = require('../src/main/extensions/custom-prompt-cleanup.cjs');

test('isSeededPonytailPrompt matches only the legacy seeded template and leaves custom prompts alone', () => {
  const seeded = '# Ponytail (default: full)\nYou are a lazy senior developer. Lazy means efficient, not careless.\n- Fewest files, shortest working diff.';
  assert.equal(isSeededPonytailPrompt(seeded), true);
  assert.equal(isSeededPonytailPrompt('请始终使用中文回复并保留完整分镜节奏。'), false);
  assert.equal(isSeededPonytailPrompt('# Ponytail custom note'), false);
  assert.equal(isSeededPonytailPrompt(null), false);
});

test('removeSeededPonytailPrompt deletes only the global legacy seed row and preserves user prompts', () => {
  const rows = [
    {
      id: 1,
      scope: 'global',
      content: '# Ponytail (default: full)\nYou are a lazy senior developer. Lazy means efficient.\n- Fewest files, shortest working diff.',
    },
    {
      id: 2,
      scope: 'global',
      content: '请用专业分镜师视角完整保留人物反应镜与节奏铺垫。',
    },
    {
      id: 3,
      scope: 'workspace',
      content: '# Ponytail (default: full)\nYou are a lazy senior developer.\nFewest files, shortest working diff.',
    },
  ];
  const deletedIds = [];
  const db = {
    prepare(sql) {
      if (sql.includes('sqlite_master')) return { get: () => ({ name: 'custom_system_prompts' }) };
      if (sql.includes('SELECT id, content FROM custom_system_prompts')) {
        return { all: () => rows.filter(r => r.scope === 'global') };
      }
      if (sql.includes('DELETE FROM custom_system_prompts')) {
        return { run: id => deletedIds.push(id) };
      }
      throw new Error('Unexpected SQL: ' + sql);
    },
  };
  const result = removeSeededPonytailPrompt(db);
  assert.equal(result.removed, 1);
  assert.deepEqual(deletedIds, [1]);
});

test('main bundle no longer seeds Ponytail in migration 0x8a and wires cleanup in migration 0xb3', () => {
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  assert.equal(main.includes('You are a lazy senior developer'), false);
  assert.equal(main.includes('Fewest files, shortest working diff'), false);
  assert.ok(main.includes("version':0xb3") || main.includes("'version':0xb3"));
  assert.ok(main.includes('custom-prompt-cleanup.cjs'));
});
