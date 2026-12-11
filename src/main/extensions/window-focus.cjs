'use strict';

/**
 * Checks whether a BrowserWindow is currently showing the splash startup screen.
 */
function isStartupWindow(win) {
  try {
    const rawUrl = typeof win?.webContents?.getURL === 'function' ? String(win.webContents.getURL() || '') : '';
    if (!rawUrl) return false;
    try {
      return new URL(rawUrl).pathname.endsWith('/startup.html');
    } catch {
      return rawUrl.split(/[?#]/)[0].endsWith('/startup.html');
    }
  } catch {
    return false;
  }
}

/**
 * Selects the primary workbench window from live BrowserWindow instances,
 * preferring visible non-startup windows and falling back to hidden/tray ones.
 */
function pickMainWindow(windows) {
  const list = Array.isArray(windows) ? windows : [];
  const alive = list.filter(w => w && !(typeof w.isDestroyed === 'function' && w.isDestroyed()));
  if (!alive.length) return null;

  const visibleMain = alive.find(w => !isStartupWindow(w) && typeof w.isVisible === 'function' && w.isVisible());
  if (visibleMain) return visibleMain;

  const hiddenMain = alive.find(w => !isStartupWindow(w));
  if (hiddenMain) return hiddenMain;

  return alive[0] || null;
}

/**
 * Restores, reveals, raises, and focuses a BrowserWindow reliably across platforms.
 * On Windows, temporarily toggles always-on-top around focus() to overcome foreground lock.
 */
function bringWindowToFront(win, platform = process.platform) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
    return false;
  }
  if (typeof win.isMinimized === 'function' && win.isMinimized()) {
    win.restore();
  }
  if (typeof win.isVisible === 'function' && !win.isVisible()) {
    win.show();
  }
  if (typeof win.moveTop === 'function') {
    win.moveTop();
  }
  if (platform === 'win32' && typeof win.setAlwaysOnTop === 'function') {
    const wasTop = typeof win.isAlwaysOnTop === 'function' ? Boolean(win.isAlwaysOnTop()) : false;
    if (!wasTop) {
      win.setAlwaysOnTop(true);
      try {
        if (typeof win.focus === 'function') win.focus();
      } finally {
        win.setAlwaysOnTop(false);
      }
    } else if (typeof win.focus === 'function') {
      win.focus();
    }
  } else if (typeof win.focus === 'function') {
    win.focus();
  }
  return true;
}

module.exports = {
  isStartupWindow,
  pickMainWindow,
  bringWindowToFront,
};
