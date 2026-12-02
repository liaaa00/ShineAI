import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = path.join(root, '.runtime/electron/electron.exe');
if (!fs.existsSync(electron)) throw new Error('Project runtime is missing. See README: restore runtime.');
if (!fs.existsSync(path.join(root, 'out/main/bootstrap.cjs'))) throw new Error('Build output missing. Run npm run build first.');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
// 启动减重：实测 Worktree 启动清理一次 wall 19.4s（collect 10.5s），且多数时候 cleaned=0。
// 它只是清理已合并的 worktree，可延后/跳过；需要时手动跑 `npm run clean:worktrees`。
env.SHINEAI_SKIP_WORKTREE_CLEANUP = env.SHINEAI_SKIP_WORKTREE_CLEANUP ?? '1';
const child = spawn(electron, [root], { cwd: root, env, detached: true, stdio: 'ignore', windowsHide: false });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.unref();
console.log('Started ShineAI ' + JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version + '; data directory: ' + path.join(root, '.data'));
