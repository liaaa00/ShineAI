import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { patchCodexShellResult } from '../scripts/patch-codex-shell-result.mjs';
import { patchReadFileImageHint } from '../scripts/patch-read-file-image-hint.mjs';

const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');

test('codex shell completion reads the aggregatedOutput field and always emits a result', () => {
  assert.ok(main.includes('a05["output"]??a05["aggregatedOutput"]'));
  assert.ok(main.includes('||"(no output)"'));
  assert.ok(main.includes('/* shine-codex-shell-output */'));
});

test('read_file binary error points at view_image', () => {
  assert.ok(main.includes('For images use view_image'));
});

test('both main patches are idempotent', () => {
  assert.equal(patchCodexShellResult(), false);
  assert.equal(patchReadFileImageHint(), false);
});
