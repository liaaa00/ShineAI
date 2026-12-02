import fs from 'node:fs';
import path from 'node:path';

// Reproduce the staging step of scripts/package-windows.mjs exactly, without
// recursive deletes: the environment's safe-delete guard blocks bulk rmSync on
// generated directories, and staging is deterministic anyway.
const root = path.resolve(import.meta.dirname, '..');
const stage = path.join(root, 'artifacts', 'installer-stage');
const electron = path.join(root, '.runtime/electron');
const metadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

if (fs.existsSync(stage)) {
  const parked = stage + '.parked-' + Date.now();
  fs.renameSync(stage, parked);
  console.log('Parked previous stage at', path.basename(parked));
}
fs.mkdirSync(stage, { recursive: true });
fs.cpSync(electron, stage, { recursive: true });
fs.renameSync(path.join(stage, 'electron.exe'), path.join(stage, 'ShineAI.exe'));
// Electron's built-in default app must not ship; move it out of the stage.
const defaultApp = path.join(stage, 'resources/default_app.asar');
if (fs.existsSync(defaultApp)) fs.renameSync(defaultApp, path.join(root, 'artifacts/default_app.asar.parked'));

const appRoot = path.join(stage, 'resources/app');
fs.mkdirSync(appRoot, { recursive: true });
for (const dir of ['out', 'node_modules', 'resources']) {
  fs.cpSync(path.join(root, dir), path.join(appRoot, dir), {
    recursive: true,
    // Keep the SDK so an externally configured Copilot remains possible.
    filter: source => !/^node_modules\/@github\/copilot(?:$|-(?:win32|darwin|linux)-)/.test(path.relative(root, source).replaceAll('\\', '/')),
  });
}
for (const dir of ['out', 'resources']) {
  if (!fs.statSync(path.join(root, dir)).isDirectory()) throw new Error('Missing ' + dir);
}
// Published dependencies can contain package-maintainer environment files.
// They must not ship, so move them out of the stage instead of deleting: the
// environment's safe-delete guard blocks bulk rmSync on generated trees.
const excluded = path.join(root, 'artifacts/stage-excluded');
fs.mkdirSync(excluded, { recursive: true });
let moved = 0;
function moveEnvironmentFiles(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) { moveEnvironmentFiles(file); continue; }
    if (!/^(?:\.env(?:\..+)?|\.npmrc)$/i.test(entry.name)) continue;
    const target = path.join(excluded, `${moved++}-${entry.name}`);
    fs.renameSync(file, target);
  }
}
moveEnvironmentFiles(appRoot);
console.log('Excluded environment files:', moved);
fs.writeFileSync(path.join(appRoot, 'package.json'), JSON.stringify({
  name: metadata.name, productName: 'ShineAI', version: metadata.version,
  private: true, main: metadata.main, description: metadata.description,
}, null, 2) + '\n');
console.log('Staged:', fs.readdirSync(appRoot).sort().join(','));
