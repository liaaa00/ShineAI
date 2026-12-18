import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { patchPlanDock } from '../scripts/patch-plan-dock.mjs';
import { patchEditFileGuidance } from '../scripts/patch-edit-file-guidance.mjs';

const bundle = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');
const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');

test('task plan renders in the bottom dock instead of the update_plan position', () => {
  assert.ok(bundle.includes('/* shine-plan-dock */'));
  assert.ok(bundle.includes('/* shine-plan-dock: inline removed */'));
  assert.ok(!bundle.includes('agentTurn.anchor === group2'));
});

test('edit_file description tells the model to re-read before retrying', () => {
  assert.ok(main.includes('Always read the file, or copy from the snapshot the error returns'));
});

test('plan dock and edit guidance patches are idempotent', () => {
  assert.equal(patchPlanDock(), false);
  assert.equal(patchEditFileGuidance(), false);
});
