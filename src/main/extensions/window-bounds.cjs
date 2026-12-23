'use strict';

const fs = require('node:fs');
const path = require('node:path');

const GOLDEN_RATIO = 1.61803398875;
const DEFAULT_WINDOW_WIDTH = 1400;
const DEFAULT_WINDOW_HEIGHT = Math.round(DEFAULT_WINDOW_WIDTH / GOLDEN_RATIO); // 865
const MAX_DEFAULT_WIDTH = 1680;
const MAX_DEFAULT_HEIGHT = Math.round(MAX_DEFAULT_WIDTH / GOLDEN_RATIO); // 1038
const DEFAULT_WIDTH_FILL = 0.82;
const DEFAULT_HEIGHT_FILL = 0.84;
const MIN_WINDOW_WIDTH = 800;
const MIN_WINDOW_HEIGHT = 500;

function isFiniteNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function getValidWorkArea(display) {
  const area = display?.workArea;
  if (
    area &&
    isFiniteNum(area.x) &&
    isFiniteNum(area.y) &&
    isFiniteNum(area.width) &&
    isFiniteNum(area.height) &&
    area.width > 0 &&
    area.height > 0
  ) {
    return area;
  }
  return null;
}

function readSavedWindowState(userDataDir) {
  if (!userDataDir || typeof userDataDir !== 'string') return null;
  try {
    const file = path.join(userDataDir, 'window-state.json');
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size <= 0 || stat.size >= 4096) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function resolveDisplayForBounds(screen, saved) {
  if (!screen) return { primaryArea: null, targetArea: null, hasVisibleSavedPos: false };
  let primaryArea = null;
  try {
    primaryArea = getValidWorkArea(screen.getPrimaryDisplay?.());
  } catch {}

  let allDisplays = [];
  try {
    allDisplays = Array.isArray(screen.getAllDisplays?.()) ? screen.getAllDisplays() : [];
  } catch {}

  if (saved && isFiniteNum(saved.x) && isFiniteNum(saved.y) && isFiniteNum(saved.width) && isFiniteNum(saved.height)) {
    const match = allDisplays.find((d) => {
      const area = getValidWorkArea(d);
      if (!area) return false;
      return (
        saved.x + saved.width > area.x &&
        saved.x < area.x + area.width &&
        saved.y + saved.height > area.y &&
        saved.y < area.y + area.height
      );
    });
    if (match) {
      return { primaryArea, targetArea: getValidWorkArea(match) || primaryArea, hasVisibleSavedPos: true };
    }
  }

  return { primaryArea, targetArea: primaryArea, hasVisibleSavedPos: false };
}

/**
 * Computes a well-proportioned Golden Ratio (1.618:1) default window rectangle
 * that leaves comfortable breathing margin around the display workArea.
 */
function computeGoldenDefaultBounds(
  workArea,
  {
    minWidth = MIN_WINDOW_WIDTH,
    minHeight = MIN_WINDOW_HEIGHT,
    maxWidth = MAX_DEFAULT_WIDTH,
    maxHeight = MAX_DEFAULT_HEIGHT,
  } = {}
) {
  if (!workArea) {
    return { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT };
  }

  const budgetW = Math.min(maxWidth, Math.round(workArea.width * DEFAULT_WIDTH_FILL));
  const budgetH = Math.min(maxHeight, Math.round(workArea.height * DEFAULT_HEIGHT_FILL));

  let width;
  let height;
  if (budgetW / budgetH > GOLDEN_RATIO) {
    height = budgetH;
    width = Math.round(height * GOLDEN_RATIO);
  } else {
    width = budgetW;
    height = Math.round(width / GOLDEN_RATIO);
  }

  const floorW = Math.min(workArea.width, minWidth);
  const floorH = Math.min(workArea.height, minHeight);
  width = Math.min(workArea.width, Math.max(floorW, width));
  height = Math.min(workArea.height, Math.max(floorH, height));

  return { width, height };
}

/**
 * Resolves initial BrowserWindow bounds:
 * - Restores user's saved `window-state.json` when present & valid (clamped cleanly to display workArea).
 * - Defaults to a centered Golden Ratio (1.618:1) window sized comfortably inside the primary display workArea.
 */
function resolveInitialWindowBounds({
  userDataDir,
  screen,
  minWidth = MIN_WINDOW_WIDTH,
  minHeight = MIN_WINDOW_HEIGHT,
} = {}) {
  const saved = readSavedWindowState(userDataDir);
  const hasSavedSize = Boolean(
    saved &&
    isFiniteNum(saved.width) &&
    isFiniteNum(saved.height) &&
    saved.width >= minWidth &&
    saved.height >= minHeight
  );

  const { targetArea, hasVisibleSavedPos } = resolveDisplayForBounds(screen, hasSavedSize ? saved : null);

  let width;
  let height;
  if (hasSavedSize) {
    width = Math.round(saved.width);
    height = Math.round(saved.height);
    if (targetArea) {
      width = Math.min(targetArea.width, Math.max(Math.min(minWidth, targetArea.width), width));
      height = Math.min(targetArea.height, Math.max(Math.min(minHeight, targetArea.height), height));
    }
  } else {
    ({ width, height } = computeGoldenDefaultBounds(targetArea, { minWidth, minHeight }));
  }

  const result = { width, height };
  if (hasSavedSize && hasVisibleSavedPos) {
    result.x = Math.round(saved.x);
    result.y = Math.round(saved.y);
  } else if (targetArea) {
    result.x = Math.round(targetArea.x + Math.max(0, Math.floor((targetArea.width - width) / 2)));
    result.y = Math.round(targetArea.y + Math.max(0, Math.floor((targetArea.height - height) / 2)));
  }

  if (hasSavedSize && saved.maximized === true) {
    result.maximized = true;
  }

  return result;
}

module.exports = {
  GOLDEN_RATIO,
  DEFAULT_WINDOW_WIDTH,
  DEFAULT_WINDOW_HEIGHT,
  MAX_DEFAULT_WIDTH,
  MAX_DEFAULT_HEIGHT,
  MIN_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  computeGoldenDefaultBounds,
  resolveInitialWindowBounds,
};
