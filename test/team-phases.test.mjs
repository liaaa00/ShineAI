import test from 'node:test';
import assert from 'node:assert/strict';
import { teamPhases, isTeamPhaseEvent } from '../src/renderer/assets/dev-team-phases.mjs';
test('phase reads follow state changes rather than every chat event', () => {
  for (const type of ['team:message', 'queue:changed', 'reviewer-pool:changed']) assert.equal(Boolean(isTeamPhaseEvent(type)), false);
  for (const type of ['team:task-updated', 'team:member-status', 'team:finalized', 'integration:merged']) assert.equal(Boolean(isTeamPhaseEvent(type)), true);
});
const instance = { status: 'running', members: [{ roleName: 'worker', status: 'idle' }] };
const task = (status, submissionStatus) => ({ type: 'task', status, submissionStatus });
test('execution, merge and review can overlap without double counting a pending merge', () => {
  const p = teamPhases(instance, [task('in_progress'), task('merging_to_integration', 'review_pending'), task('merged_to_integration', 'review_pending')]);
  assert.equal(p.executing, 1); assert.equal(p.merging, 1); assert.equal(p.reviewing, 1); assert.equal(p.closing, false);
});
test('closeout needs finished recorded tasks, no busy worker, no review or corruption', () => {
  assert.equal(teamPhases(instance, [task('merged_to_integration', 'accepted')]).closing, true);
  assert.equal(teamPhases(instance, []).closing, false);
  assert.equal(teamPhases(instance, [task('pending')]).closing, false);
  assert.equal(teamPhases({ ...instance, members: [{ roleName: 'worker', status: 'running' }] }, [task('completed')]).closing, false);
  assert.equal(teamPhases({ ...instance, integrationStatus: 'corrupted' }, [task('completed')]).closing, false);
  assert.equal(teamPhases({ ...instance, status: 'completed' }, [task('completed')]).closing, false);
});
test('failure, rework and unknown states never imply completion', () => {
  const p = teamPhases(instance, [task('conflict_with_integration'), task('completed', 'changes_requested'), task('new_backend_status')]);
  assert.equal(p.blocked, 2); assert.equal(p.unknown, 1); assert.equal(p.done, 0); assert.equal(p.closing, false);
});
