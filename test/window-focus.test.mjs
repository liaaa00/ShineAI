import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { filterDevMainPids } from '../scripts/launch.mjs';

const require = createRequire(import.meta.url);
const { pickMainWindow, bringWindowToFront } = require('../src/main/extensions/window-focus.cjs');

function makeWindow({
  url = 'file:///D:/AI/ShineAI/out/renderer/index.html',
  visible = true,
  minimized = false,
  destroyed = false,
  alwaysOnTop = false,
  focusThrows = false,
} = {}) {
  const calls = [];
  let topState = alwaysOnTop;
  let visibleState = visible;
  let minimizedState = minimized;
  return {
    calls,
    isDestroyed: () => destroyed,
    isVisible: () => visibleState,
    isMinimized: () => minimizedState,
    isAlwaysOnTop: () => topState,
    restore() {
      minimizedState = false;
      calls.push('restore');
    },
    show() {
      visibleState = true;
      calls.push('show');
    },
    moveTop() {
      calls.push('moveTop');
    },
    setAlwaysOnTop(flag) {
      topState = Boolean(flag);
      calls.push(['setAlwaysOnTop', flag]);
    },
    focus() {
      calls.push('focus');
      if (focusThrows) throw new Error('focus failed');
    },
    webContents: {
      getURL: () => url,
    },
  };
}

test('pickMainWindow skips destroyed windows and startup splash when picking workbench window', () => {
  const destroyed = makeWindow({ destroyed: true });
  const startup = makeWindow({ url: 'file:///D:/AI/ShineAI/out/renderer/startup.html', visible: true });
  const mainVisible = makeWindow({ url: 'file:///D:/AI/ShineAI/out/renderer/index.html', visible: true });
  assert.equal(pickMainWindow([destroyed, startup, mainVisible]), mainVisible);

  const mainHidden = makeWindow({ url: 'file:///D:/AI/ShineAI/out/renderer/index.html', visible: false });
  assert.equal(pickMainWindow([startup, mainHidden]), mainHidden);

  assert.equal(pickMainWindow([destroyed]), null);
  assert.equal(pickMainWindow([]), null);
});

test('bringWindowToFront restores, shows, raises, and toggles alwaysOnTop safely on win32', () => {
  assert.equal(bringWindowToFront(null, 'win32'), false);
  assert.equal(bringWindowToFront(makeWindow({ destroyed: true }), 'win32'), false);

  const win = makeWindow({ visible: false, minimized: true, alwaysOnTop: false });
  assert.equal(bringWindowToFront(win, 'win32'), true);
  assert.deepEqual(win.calls, [
    'restore',
    'show',
    'moveTop',
    ['setAlwaysOnTop', true],
    'focus',
    ['setAlwaysOnTop', false],
  ]);
  assert.equal(win.isAlwaysOnTop(), false);

  const pinned = makeWindow({ alwaysOnTop: true });
  assert.equal(bringWindowToFront(pinned, 'win32'), true);
  assert.deepEqual(pinned.calls, ['moveTop', 'focus']);
  assert.equal(pinned.isAlwaysOnTop(), true);

  const throwing = makeWindow({ alwaysOnTop: false, focusThrows: true });
  assert.throws(() => bringWindowToFront(throwing, 'win32'), /focus failed/);
  assert.equal(throwing.isAlwaysOnTop(), false);

  const mac = makeWindow({ visible: false, minimized: true });
  assert.equal(bringWindowToFront(mac, 'darwin'), true);
  assert.deepEqual(mac.calls, ['restore', 'show', 'moveTop', 'focus']);
});

test('filterDevMainPids matches only ShineAI dev main Electron process for the workspace', () => {
  const rootDir = 'D:\\AI\\ShineAI';
  const devBin = 'D:\\AI\\ShineAI\\.runtime\\electron\\electron.exe';
  const rows = [
    {
      ProcessId: 2748,
      ExecutablePath: devBin,
      CommandLine: 'D:\\AI\\ShineAI\\.runtime\\electron\\electron.exe D:\\AI\\ShineAI',
    },
    {
      ProcessId: 2708,
      ExecutablePath: 'E:\\AI\\ShineAI\\ShineAI.exe',
      CommandLine: '"E:\\AI\\ShineAI\\ShineAI.exe"',
    },
    {
      ProcessId: 30956,
      ExecutablePath: devBin,
      CommandLine: '"D:\\AI\\ShineAI\\.runtime\\electron\\electron.exe" --type=renderer --app-path="D:\\AI\\ShineAI"',
    },
    {
      ProcessId: 27424,
      ExecutablePath: devBin,
      CommandLine: '"D:\\AI\\ShineAI\\.runtime\\electron\\electron.exe" --type=gpu-process',
    },
    {
      ProcessId: 30024,
      ExecutablePath: devBin,
      CommandLine: '"D:\\AI\\ShineAI\\.runtime\\electron\\electron.exe" D:\\AI\\ShineAI\\out\\main\\agent\\AgentMCPServer.js',
    },
    {
      ProcessId: 41000,
      ExecutablePath: 'C:\\Users\\Asus\\AppData\\Local\\Temp\\ShineAI-perf-runtime-abc\\electron.exe',
      CommandLine: 'C:\\Users\\Asus\\AppData\\Local\\Temp\\ShineAI-perf-runtime-abc\\electron.exe D:\\AI\\ShineAI',
    },
  ];
  assert.deepEqual(filterDevMainPids(rows, rootDir, 'win32'), [2748]);
});
