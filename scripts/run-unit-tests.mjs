import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Pass explicit files: Node 20 accepts a directory, whereas Node 24 does not.
const files = fs.readdirSync(path.join(root, 'test')).filter(name => /\.test\.(?:cjs|mjs)$/.test(name)).sort();
if (!files.length) throw Error('No unit test files found');
// The restored SQLite binary targets Electron ABI 149. Only the suites that
// load it need the matching runtime. The remaining tests use system Node.
const native = files.filter(name => name === 'performance113.test.mjs' || /^resident-(groups|proactive|runner|store|watcher)\.test\.mjs$/.test(name));
const portable = files.filter(name => !native.includes(name));
const electron = process.env.SHINEAI_TEST_ELECTRON || path.join(root, '.runtime', 'electron',
  process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : process.platform === 'win32' ? 'electron.exe' : 'electron');
function run(executable, suites, env) {
  if (!suites.length) return 0;
  // Cap Windows file-level parallelism so process startup doesn't swamp the
  // short subprocess deadlines exercised by the responsiveness tests.
  const args = ['--test'];
  if (process.platform === 'win32') args.push('--test-concurrency=3');
  args.push(...suites.map(name => path.join(root, 'test', name)));
  const result = spawnSync(executable, args, { cwd: root, stdio: 'inherit', env });
  if (result.error) throw result.error;
  return result.status ?? 1;
}
const portableStatus = run(process.execPath, portable, process.env);
let nativeStatus = 0;
if (native.length) {
  if (!fs.existsSync(electron)) throw Error('Matching Electron is required for SQLite tests. Restore the project runtime or set SHINEAI_TEST_ELECTRON.');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const probe = (executable, timeout = 15000) => spawnSync(executable, ['-p', 'process.versions.modules'], {
    cwd: root, env, encoding: 'utf8', timeout
  });
  const describe = result => [result.error?.code || `exit ${result.status}`, result.stderr?.trim().slice(-500)].filter(Boolean).join(' — ');
  let executable = electron;
  let temporaryRuntime;
  try {
    let abi = probe(executable, 30000);
    if (abi.error?.code === 'ETIMEDOUT') {
      console.warn(`Workspace Electron ABI probe timed out after 30s (${executable}). Retrying once.`);
      abi = probe(executable, 30000);
    }
    if (process.platform === 'win32' && !process.env.SHINEAI_TEST_ELECTRON && (abi.error || abi.status !== 0)) {
      // A workspace runtime can exit before it reads its ICU data. Use the same
      // verified distribution in a fresh directory, as for an isolated desktop run.
      temporaryRuntime = fs.mkdtempSync(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'shineai-native-'));
      console.warn(`Workspace Electron ABI probe failed (${describe(abi)}). Restoring the pinned runtime for native tests.`);
      const restored = spawnSync('python', [path.join(root, 'scripts', 'restore-runtime.py'), '--output', temporaryRuntime], {
        cwd: root, stdio: 'inherit', timeout: 120000
      });
      if (restored.error) throw restored.error;
      if (restored.status !== 0) throw Error(`Pinned Electron restoration exited with ${restored.status}`);
      executable = path.join(temporaryRuntime, 'electron.exe');
      abi = probe(executable, 45000);
      if (abi.error?.code === 'ETIMEDOUT') {
        console.warn('Restored Electron ABI probe timed out after 45s. Retrying once.');
        abi = probe(executable, 45000);
      }
    }
    if (abi.error || abi.status !== 0) throw Error(`Electron ABI probe failed for ${executable}: ${describe(abi)}`);
    if (abi.stdout.trim() !== '149') throw Error(`SQLite tests require Electron ABI 149. Received ${abi.stdout.trim()}.`);
    nativeStatus = run(executable, native, env);
  } finally {
    if (temporaryRuntime) {
      try {
        fs.rmSync(temporaryRuntime, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
      } catch (err) {
        console.warn(`Cleanup warning for temporary runtime ${temporaryRuntime}: ${err?.message || err}`);
      }
    }
  }
}
process.exitCode = portableStatus || nativeStatus;
