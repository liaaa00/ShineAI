import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { patchWindowBoundsMain } from '../scripts/patch-window-bounds.mjs';

const require = createRequire(import.meta.url);
const {
  GOLDEN_RATIO,
  DEFAULT_WINDOW_WIDTH,
  DEFAULT_WINDOW_HEIGHT,
  resolveInitialWindowBounds,
} = require('../src/main/extensions/window-bounds.cjs');
const { createStartupCoordinator } = require('../src/main/extensions/startup-window.cjs');

function makeScreen(workArea, extraDisplays = []) {
  const primary = { workArea };
  const all = [primary, ...extraDisplays.map((w) => ({ workArea: w }))];
  return {
    getPrimaryDisplay: () => primary,
    getAllDisplays: () => all,
  };
}

test('fallback default window dimensions follow the Golden Ratio (1.618:1)', () => {
  assert.equal(DEFAULT_WINDOW_WIDTH, 1400);
  assert.equal(DEFAULT_WINDOW_HEIGHT, 865);
  assert.ok(Math.abs(DEFAULT_WINDOW_WIDTH / DEFAULT_WINDOW_HEIGHT - GOLDEN_RATIO) < 0.01);
});

test('fresh profile opens centered in Golden Ratio with comfortable margins across screen sizes', () => {
  const cases = [
    // 16" 2560x1600 @ 150% DPI (1707x1019 DIP) -> comfortably framed, NOT full-screen
    { workArea: { x: 0, y: 0, width: 1707, height: 1019 }, expectW: 1385, expectH: 856 },
    // 1080p @ 100% (1920x1040 DIP)
    { workArea: { x: 0, y: 0, width: 1920, height: 1040 }, expectW: 1414, expectH: 874 },
    // 4K / ultrawide -> capped cleanly at flagship 1680x1038 Golden Ratio
    { workArea: { x: 0, y: 0, width: 3840, height: 2160 }, expectW: 1680, expectH: 1038 },
    // 13" MacBook 1440x900 (1440x860 DIP)
    { workArea: { x: 0, y: 0, width: 1440, height: 860 }, expectW: 1168, expectH: 722 },
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-wb-golden-'));
  try {
    for (const c of cases) {
      const bounds = resolveInitialWindowBounds({ userDataDir: dir, screen: makeScreen(c.workArea) });
      assert.equal(bounds.width, c.expectW);
      assert.equal(bounds.height, c.expectH);
      assert.ok(Math.abs(bounds.width / bounds.height - GOLDEN_RATIO) < 0.01, `expected Golden Ratio for ${c.workArea.width}x${c.workArea.height}`);
      assert.ok(bounds.x > 0 && bounds.y > 0, 'window must have centered breathing margins');
      assert.equal(bounds.x, Math.floor((c.workArea.width - bounds.width) / 2));
      assert.equal(bounds.y, Math.floor((c.workArea.height - bounds.height) / 2));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('saved window-state.json is preserved when user resizes, and stale off-screen coordinates are recentered', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-wb-saved-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'window-state.json'),
      JSON.stringify({ x: 120, y: 80, width: 1480, height: 920, maximized: false }),
      'utf8'
    );
    const screen = makeScreen({ x: 0, y: 0, width: 2560, height: 1400 });
    const restored = resolveInitialWindowBounds({ userDataDir: dir, screen });
    assert.deepEqual(restored, { width: 1480, height: 920, x: 120, y: 80 });

    fs.writeFileSync(
      path.join(dir, 'window-state.json'),
      JSON.stringify({ x: 4000, y: 200, width: 1600, height: 900, maximized: true }),
      'utf8'
    );
    const recentered = resolveInitialWindowBounds({ userDataDir: dir, screen });
    assert.equal(recentered.width, 1600);
    assert.equal(recentered.height, 900);
    assert.equal(recentered.x, Math.floor((2560 - 1600) / 2));
    assert.equal(recentered.y, Math.floor((1400 - 900) / 2));
    assert.equal(recentered.maximized, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startup-window coordinator shares the Golden Ratio default sizing', () => {
  const { EventEmitter } = require('node:events');
  const app = new EventEmitter();
  class FakeWin extends EventEmitter {
    constructor(prefs) { super(); this.preferences = prefs; this.webContents = new EventEmitter(); this.webContents.setWindowOpenHandler = () => {}; }
    isDestroyed() { return false; }
    loadFile() { return Promise.resolve(); }
    destroy() {}
  }
  const coord = createStartupCoordinator({
    app,
    BrowserWindow: FakeWin,
    screen: makeScreen({ x: 0, y: 0, width: 1707, height: 1019 }),
    config: { userData: 'nonexistent-dir-window-bounds-test' },
  });
  const win = coord.create();
  assert.equal(win.preferences.width, 1385);
  assert.equal(win.preferences.height, 856);
  app.emit('before-quit');
});

test('patch-window-bounds is applied to src/main/index.js and idempotent', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.ok(mainSrc.includes('/* shine-default-window-bounds */'), 'main bundle missing window-bounds marker');
  assert.equal(patchWindowBoundsMain(mainSrc).changed, false, 'patch-window-bounds must be idempotent');
});
