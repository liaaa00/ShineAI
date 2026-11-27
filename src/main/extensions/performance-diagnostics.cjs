'use strict';
// A local, bounded diagnostic sink. The IPC policy validates both frame URLs.
const fs = require('node:fs');
const path = require('node:path');
const tags = new Set(['longtask', 'input-delay']);
function validateSample(sample) {
  if (!sample || !tags.has(sample.tag) || !Number.isFinite(sample.durationMs) || sample.durationMs < 0 || sample.durationMs > 3600000) return null;
  return {tag: sample.tag, durationMs: Math.round(sample.durationMs), visibility: sample.visibility === 'visible' ? 'visible' : 'hidden'};
}
function createPerformanceSink({directory, now = Date.now, append = fs.appendFileSync, limitBytes = 262144}) {
  const last = new Map();
  const file = path.join(directory, 'renderer-performance.jsonl');
  let bytes = 0;
  try { bytes = fs.statSync(file).size; } catch {}
  return sample => {
    const value = validateSample(sample);
    if (!value || value.visibility !== 'visible') return false;
    const time = now();
    if (time - (last.get(value.tag) ?? -Infinity) < 5000 || bytes >= limitBytes) return false;
    last.set(value.tag, time);
    const line = JSON.stringify({at: new Date(time).toISOString(), ...value}) + '\n';
    if (bytes + Buffer.byteLength(line) > limitBytes) return false;
    try { fs.mkdirSync(directory, {recursive: true}); append(file, line, 'utf8'); bytes += Buffer.byteLength(line); return true; }
    catch { return false; }
  };
}
function registerPerformanceDiagnostics(ipcMain, userData) {
  const report = createPerformanceSink({directory: path.join(userData, 'logs')});
  ipcMain.handle('dev:performance:report', (_event, sample) => ({recorded: report(sample)}));
}
module.exports = {validateSample, createPerformanceSink, registerPerformanceDiagnostics};
