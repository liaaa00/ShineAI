'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createManualMemory,
  updateManualMemory,
  normalizeTags,
  deriveTitle
} = require('../src/main/extensions/memory-manual.cjs');

function createMockService(initial = []) {
  const map = new Map();
  let seq = 1;
  for (const item of initial) {
    map.set(item.id, { ...item });
  }
  let tierReloads = 0;
  const store = {
    loader: {
      loadTiers: () => { tierReloads += 1; }
    },
    get: (id) => map.get(id) || null,
    upsertMemory: (record) => {
      const id = `mem-${seq++}`;
      const now = '2026-12-15T10:00:00.000Z';
      const saved = {
        ...record,
        id,
        createdAt: now,
        updatedAt: now,
        metadata: {
          claim: record.claim,
          trustTier: record.trustTier,
          pinned: Boolean(record.pinned)
        }
      };
      map.set(id, saved);
      return { action: 'inserted', memory: saved };
    },
    update: (id, patch) => {
      const existing = map.get(id);
      if (!existing) return null;
      const updated = {
        ...existing,
        ...patch,
        updatedAt: '2026-12-15T11:00:00.000Z'
      };
      map.set(id, updated);
      return updated;
    }
  };
  return {
    getMemoryStore: () => store,
    getTierReloads: () => tierReloads,
    _map: map
  };
}

test('createManualMemory creates confirmed active memory with derived title and cleaned tags', () => {
  const service = createMockService();
  const res = createManualMemory(service, {
    type: 'feedback',
    description: '回答优先使用简洁中文，改动前先说明方案',
    tags: '风格, #输出，pending-review, 风格'
  }, (m) => ({ ...m, serialized: true }));

  assert.equal(res.success, true);
  assert.equal(res.action, 'inserted');
  assert.equal(res.memory.serialized, true);
  assert.equal(res.memory.type, 'feedback');
  assert.equal(res.memory.confirmed, true);
  assert.equal(res.memory.status, 'active');
  assert.equal(res.memory.archived, false);
  assert.equal(res.memory.name, '回答优先使用简洁中文，改动前先说明方案');
  assert.equal(res.memory.rule, res.memory.name);
  assert.deepEqual(res.memory.tags, ['风格', '输出', 'manual']);
  assert.equal(service.getTierReloads(), 1);
});

test('createManualMemory supports project type with path and pinned flag', () => {
  const service = createMockService();
  const res = createManualMemory(service, {
    type: 'project',
    name: 'ShineAI 本地开发约束',
    description: '修改 src 后执行 npm run build，不要动 archive/official-1.0.6',
    projectPath: 'D:/AI/ShineAI',
    pinned: true
  });

  assert.equal(res.success, true);
  assert.equal(res.memory.type, 'project');
  assert.equal(res.memory.projectPath, 'D:/AI/ShineAI');
  assert.equal(res.memory.path, 'D:/AI/ShineAI');
  assert.equal(res.memory.pinned, true);
  assert.equal(res.memory.trustTier, 'pinned');
});

test('createManualMemory rejects empty, too-short, and credential-bearing content', () => {
  const service = createMockService();
  const empty = createManualMemory(service, { type: 'user', description: '   ' });
  assert.equal(empty.success, false);
  assert.match(empty.error, /请输入/);

  const short = createManualMemory(service, { type: 'user', description: 'a' });
  assert.equal(short.success, false);
  assert.match(short.error, /过短/);

  const secret = createManualMemory(service, {
    type: 'user',
    description: '我的密钥是 api_key: sk-1234567890abcdef123456'
  });
  assert.equal(secret.success, false);
  assert.match(secret.error, /凭据/);
});

test('updateManualMemory edits title, content, tags, and blocks credentials', () => {
  const service = createMockService([{
    id: 'mem-existing',
    type: 'feedback',
    name: '旧规则',
    description: '旧的规则内容',
    tags: ['pending-review', 'old'],
    status: 'pending',
    archived: false,
    confirmed: false,
    metadata: { claim: '旧的规则内容' }
  }]);

  const blocked = updateManualMemory(service, 'mem-existing', {
    description: 'password: SuperSecretPassword123'
  });
  assert.equal(blocked.success, false);
  assert.match(blocked.error, /凭据/);

  const ok = updateManualMemory(service, 'mem-existing', {
    name: '新代码规范',
    description: '每次改动完成后执行 npm run check 验证',
    tags: '工程, 验证',
    pinned: true
  });
  assert.equal(ok.success, true);
  assert.equal(ok.memory.name, '新代码规范');
  assert.equal(ok.memory.rule, '新代码规范');
  assert.equal(ok.memory.description, '每次改动完成后执行 npm run check 验证');
  assert.deepEqual(ok.memory.tags, ['工程', '验证']);
  assert.equal(ok.memory.confirmed, true);
  assert.equal(ok.memory.status, 'active');
  assert.equal(ok.memory.pinned, true);
  assert.equal(ok.memory.metadata.trustTier, 'pinned');
});

test('updateManualMemory returns error for missing memory id', () => {
  const service = createMockService();
  const res = updateManualMemory(service, 'does-not-exist', { description: '有效内容' });
  assert.equal(res.success, false);
  assert.match(res.error, /未找到/);
});

test('normalizeTags and deriveTitle handle edge inputs cleanly', () => {
  assert.deepEqual(normalizeTags('a, b，#c\nd', { includeManual: true }), ['a', 'b', 'c', 'd', 'manual']);
  assert.equal(deriveTitle('', '第一行很短\n第二行很长很长'), '第一行很短');
});
