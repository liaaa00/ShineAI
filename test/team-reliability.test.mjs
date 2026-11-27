import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
import { patchTeamReliabilityMain, patchTeamReliabilityRenderer } from '../scripts/patch-team-reliability.mjs';
const require = createRequire(import.meta.url);
const { missingReview, assertTeamDeliverable } = require('../src/main/extensions/team-reliability.cjs');
test('lost review state preserves review_pending and never accepts a failed verdict', () => {
  const task = { submissionStatus: 'review_pending' };
  assert.equal(missingReview(task).success, false);
  assert.equal(task.submissionStatus, 'review_pending');
});
test('manual delivery blocks pending work and review, and does not rewrite records', () => {
  for (const task of [{ status: 'pending' }, { status: 'merged_to_integration', submissionStatus: 'review_pending' }, { status: 'completed', submissionStatus: 'changes_requested' }, { status: 'failed' }]) {
    const ctx = { taskList: { getTasks: () => [{ type: 'task', ...task }] } };
    assert.throws(() => assertTeamDeliverable(ctx, { id: 'team' }), /尚未验收/);
  }
  const tasks = [{ type: 'task', status: 'merged_to_integration', submissionStatus: 'accepted' }];
  assert.doesNotThrow(() => assertTeamDeliverable({ taskList: { getTasks: () => tasks } }, { id: 'team' }));
  assert.equal(tasks[0].status, 'merged_to_integration');
});
test('recovered review and finalize entrypoints use gates; UI failures do not claim completed', () => {
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  const renderer = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');
  assert.equal(patchTeamReliabilityMain(main), main);
  assert.equal(patchTeamReliabilityRenderer(renderer), renderer);
  const start = main.indexOf('["submitExternalEvaluation"](a02,a03,a04){');
  const end = main.indexOf('const a07=/^reviewer-', start);
  const prefix = main.slice(start, end);
  const fn = vm.runInNewContext(`({${prefix}return null;}})`, { a7z: null, require: () => ({ missingReview }) }).submitExternalEvaluation;
  const result = fn.call({ buildPendingKey: () => 'key', pendingEvaluations: new Map(), repository: { getTeamTaskById: () => ({ submissionStatus: 'review_pending' }) } }, { id: 'team' }, 'reviewer', { taskId: 't', passed: false });
  assert.equal(result.success, false);
});
