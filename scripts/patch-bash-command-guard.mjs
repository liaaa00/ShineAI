import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 1. Replace the overly greedy whole-command host-kill regexes in built-in `bash` (`X1e.execute`)
//    with segment-aware `bash-command-guard.cjs` so killing a child PID followed by
//    `cd "c:/Users/.../ShineAI/scratch/..."` is no longer falsely blocked.
// 2. Strengthen the built-in `bash` tool description to discourage multi-minute `for ... sleep`
//    polling loops and buffering pipes (`| tail`, `| rg`) that hide progress on timeout.

const MARKER_GUARD = '/* shine-bash-command-guard */';
const MARKER_HINT = '/* shine-bash-polling-hint */';

const FROM_GUARD =
  '!function(a0h){const gaR=gaQ,a0i=a0h["toLowerCase"]()["replace"](/\\s+/g,\'\\x20\');if(/taskkill\\s.*\\/(im|pid)\\s+.*(?:shineai|electron)/i["test"](a0h))throw new Error("🚫 命令被拦截：禁止 kill ShineAI/Electron 宿主进程。这会导致应用闪退，所有运行中的会话和工作流都会丢失。");if(/(?:kill|pkill|killall)\\s.*(?:shineai|electron)/i["test"](a0h))throw new Error("🚫 命令被拦截：禁止 kill ShineAI/Electron 宿主进程。");if(/\\brm\\s+-[a-z]*r[a-z]*f[a-z]*\\s+\\/\\s*$/[\'test\'](a0i)||/\\bformat\\s+[a-z]:\\s*/i["test"](a0i))throw new Error("🚫 命令被拦截：禁止执行可能破坏整个文件系统的命令。");if(/\\b(?:shutdown|reboot)\\b/["test"](a0i))throw new Error("🚫 命令被拦截：禁止执行关机/重启命令。");}(a04);';
const TO_GUARD = `${MARKER_GUARD}require("./extensions/bash-command-guard.cjs").assertSafeBashCommand(a04);`;

const FROM_HINT = 'Output is truncated to 30000 characters. ")+(a03?';
const TO_HINT =
  'Output is truncated to 30000 characters. Never write multi-minute for/while sleep polling loops in bash (use run_in_background: true and wait for the completion notification, or keep status checks under 30s). Avoid piping long-running commands through buffering filters like | tail or | rg that hide progress if a timeout occurs. ")+' +
  `${MARKER_HINT}(a03?`;

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  if (source.indexOf(from) === -1 || source.indexOf(from) !== source.lastIndexOf(from)) {
    throw new Error(`Bash command guard anchor changed: ${label}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchBashCommandGuardSource(source) {
  let next = source;
  let changed = false;

  for (const [from, to, marker, label] of [
    [FROM_GUARD, TO_GUARD, MARKER_GUARD, 'X1e.execute host-kill guard'],
    [FROM_HINT, TO_HINT, MARKER_HINT, 'bash tool polling/buffering guidance'],
  ]) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchBashCommandGuard() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainPath = path.join(root, 'src/main/index.js');
  const res = patchBashCommandGuardSource(fs.readFileSync(mainPath, 'utf8'));
  if (res.changed) fs.writeFileSync(mainPath, res.source);
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchBashCommandGuard() ? 'patched bash command guard' : 'already patched');
}
