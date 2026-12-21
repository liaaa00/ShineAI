import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { patchPlanFlow } from '../scripts/patch-plan-flow.mjs';
import { patchEditFileGuidance } from '../scripts/patch-edit-file-guidance.mjs';

const bundle = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../src/renderer/assets/dev-chat-workbuddy.css', import.meta.url), 'utf8');
const progress = fs.readFileSync(new URL('../src/renderer/assets/dev-task-progress.mjs', import.meta.url), 'utf8');
const progressCss = fs.readFileSync(new URL('../src/renderer/assets/dev-task-progress.css', import.meta.url), 'utf8');
const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');

test('task plan renders in the conversation flow instead of a fixed dock', () => {
  assert.ok(bundle.includes('/* shine-plan-flow */'));
  assert.ok(!bundle.includes('/* shine-plan-dock */'));
  assert.ok(!bundle.includes('agentTurn.anchor === group2'));
  assert.match(css, /\.shine-plan-flow\s*\{[^}]*justify-content:\s*center/);
  assert.match(css, /\.shine-plan-flow \.sa-plan\s*\{[^}]*width:\s*min\(100%,\s*760px\)/);
});

test('bottom status strip above composer is disabled while native status views remain', () => {
  assert.ok(!progress.includes('shine-task-badge'));
  assert.ok(!progress.includes('shine-task-summary'));
  assert.match(progress, /const visible = false;/);
  assert.match(progress, /function TaskProgress\(\)\s*\{\s*return null;\s*\}/);
  assert.ok(!progressCss.includes('.shine-task-progress'));
  assert.ok(!progressCss.includes('.shine-task-badge-rows'));
  assert.ok(progressCss.includes('[data-testid="input-flow-recovery"]'));
});

test('edit_file description tells the model to re-read before retrying', () => {
  assert.ok(main.includes('Always read the file, or copy from the snapshot the error returns'));
});

test('plan flow and edit guidance patches are idempotent', () => {
  assert.equal(patchPlanFlow(), false);
  assert.equal(patchEditFileGuidance(), false);
});
