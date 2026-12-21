import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { patchBashTimeoutLimit } from '../scripts/patch-bash-timeout-limit.mjs';
import { patchBashBgScript } from '../scripts/patch-bash-bg-script.mjs';

const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');

test('foreground bash timeout default and cap are 300 seconds everywhere', () => {
  assert.ok(main.includes('if(void 0x0===a0h)return 0x493e0;/* shine-bash-timeout-limit */'));
  assert.ok(main.includes(`return Math['min'](Math["floor"](a0h),0x493e0);`));
  assert.ok(main.includes(`'minimum':0x1,'maximum':0x493e0`));
  assert.ok(main.includes('Foreground commands time out after 300 seconds by default;'));
  assert.ok(main.includes('Foreground default 300000 and maximum 300000;'));
  assert.ok(!main.includes('Foreground commands time out after 120 seconds'));
});

test('bash timeout limit patch is idempotent', () => {
  assert.equal(patchBashTimeoutLimit(), false);
});

test('background bash promotion preserves temp script until child exit', () => {
  assert.ok(main.includes('a0N?.stillRunning||J1e(a0p),!a0l){/* shine-bash-bg-script */'));
  assert.equal(patchBashBgScript(), false);
});
