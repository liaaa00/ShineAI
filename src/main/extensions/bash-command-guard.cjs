'use strict';

// Segment-aware safety guard for ShineAI's built-in `bash` tool (`X1e.execute`).
// Replaces the overly greedy whole-command regexes `/taskkill\s.*\/(im|pid)\s+.*(?:shineai|electron)/i`
// and `/(?:kill|pkill|killall)\s.*(?:shineai|electron)/i`, which falsely matched unrelated
// chained commands referencing workspace paths like `c:/Users/.../ShineAI/scratch/...`.

const HOST_KILL_ERROR =
  '🚫 命令被拦截：禁止 kill ShineAI/Electron 宿主进程。这会导致应用闪退，所有运行中的会话和工作流都会丢失。';
const DESTRUCTIVE_FS_ERROR = '🚫 命令被拦截：禁止执行可能破坏整个文件系统的命令。';
const POWER_ERROR = '🚫 命令被拦截：禁止执行关机/重启命令。';

// Split a shell command into top-level subcommands along unquoted separators
// (`;`, `&&`, `||`, `|`, `\n`, `\r`, and background `&` excluding fd redirects like `2>&1`).
function splitShellSegments(command) {
  const text = String(command || '');
  const segments = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  const pushCurrent = () => {
    const trimmed = cur.trim();
    if (trimmed) segments.push(trimmed);
    cur = '';
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      cur += ch;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        const nextCh = text[i + 1] || '';
        // Only treat backslash as escape for `\"` or `\\` inside double quotes when not
        // closing a Windows path like `"C:\dir\" ; cmd` (backslash before quote followed by separator/EOL).
        if (nextCh === '\\') {
          cur += '\\\\';
          i += 1;
          continue;
        }
        if (nextCh === '"') {
          const after = text[i + 2] || '';
          const looksLikeWindowsPath = /[a-zA-Z]:\\|\\\\/.test(cur);
          if (looksLikeWindowsPath && (!after || /[\s;&|\r\n]/.test(after))) {
            cur += ch;
            continue;
          }
          escaped = true;
          cur += ch;
          continue;
        }
      } else if (ch === '"') {
        inDouble = false;
      }
      cur += ch;
      continue;
    }
    if (ch === '\\') {
      const nextCh = text[i + 1] || '';
      // Never let a Windows path's trailing backslash swallow a command separator (`;`, `&`, `|`, newline).
      if (nextCh && !/[;&|\r\n]/.test(nextCh)) {
        escaped = true;
      }
      cur += ch;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      cur += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      cur += ch;
      continue;
    }

    if (ch === ';' || ch === '\n' || ch === '\r') {
      pushCurrent();
      continue;
    }
    if (ch === '|') {
      if (text[i + 1] === '|') i += 1;
      pushCurrent();
      continue;
    }
    if (ch === '&') {
      if (text[i + 1] === '&') {
        i += 1;
        pushCurrent();
        continue;
      }
      const prev = i > 0 ? text[i - 1] : '';
      const next = text[i + 1] || '';
      // Preserve fd redirections like `2>&1`, `>&2`, `<&0`, `&>`.
      if (prev === '>' || prev === '<' || next === '>') {
        cur += ch;
        continue;
      }
      pushCurrent();
      continue;
    }

    cur += ch;
  }
  pushCurrent();
  return segments;
}

function tokenizeSegment(segment) {
  const tokens = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  const flush = () => {
    if (cur.length > 0) {
      tokens.push(cur);
      cur = '';
    }
  };

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else cur += ch;
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && (segment[i + 1] === '"' || segment[i + 1] === '\\')) {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (/\s/.test(ch)) {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return tokens;
}

function defaultHostPids() {
  const pids = new Set();
  if (Number.isInteger(process.pid) && process.pid > 0) pids.add(process.pid);
  if (Number.isInteger(process.ppid) && process.ppid > 0) pids.add(process.ppid);
  return pids;
}

function normalizeHostPidSet(hostPids) {
  if (!hostPids) return defaultHostPids();
  const out = new Set();
  for (const v of hostPids) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0) out.add(n);
  }
  return out;
}

function looksLikeHostTargetName(token) {
  const raw = String(token || '').trim().replace(/^["']|["']$/g, '');
  if (!raw) return false;
  const lower = raw.toLowerCase();
  if (!lower.includes('shineai') && !lower.includes('electron')) return false;
  // Allow targeting a specific child script inside `ShineAI/scratch/...` (e.g. `pkill -f ".../ShineAI/scratch/xxx/render.mjs"`),
  // as long as the basename itself is not ShineAI/Electron.
  const normalized = lower.replace(/\\/g, '/');
  const basename = normalized.split('/').pop() || normalized;
  if (normalized.includes('shineai/scratch/') && !/(?:shineai|electron)/.test(basename)) {
    return false;
  }
  return true;
}

function findCommandTokenIndex(tokens) {
  // Skip leading env assignments (`FOO=bar`), `sudo`, `env`, `nohup`, `command`, `time`.
  const wrappers = new Set(['sudo', 'env', 'nohup', 'command', 'time', 'exec']);
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      i += 1;
      continue;
    }
    const base = t.replace(/\\/g, '/').split('/').pop().toLowerCase();
    if (wrappers.has(base)) {
      i += 1;
      continue;
    }
    return i;
  }
  return -1;
}

const POWER_COMMANDS = new Set([
  'shutdown', 'shutdown.exe', 'reboot', 'reboot.exe', 'halt', 'halt.exe',
  'poweroff', 'poweroff.exe', 'restart-computer', 'stop-computer',
]);

function checkSegment(segment, hostPids) {
  const normalized = segment.toLowerCase().replace(/\s+/g, ' ');
  if (/\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+\/\s*$/.test(normalized) || /(?:^|\s)format(?:\.com)?\s+[a-z]:(?:\s|$)/i.test(normalized)) {
    throw new Error(DESTRUCTIVE_FS_ERROR);
  }

  const tokens = tokenizeSegment(segment);
  const cmdIdx = findCommandTokenIndex(tokens);
  if (cmdIdx === -1) return;

  const cmdBase = tokens[cmdIdx].replace(/\\/g, '/').split('/').pop().toLowerCase();
  const args = tokens.slice(cmdIdx + 1);

  if (POWER_COMMANDS.has(cmdBase)) {
    throw new Error(POWER_ERROR);
  }

  if (cmdBase === 'taskkill' || cmdBase === 'taskkill.exe') {
    for (let i = 0; i < args.length; i++) {
      const flag = args[i].toLowerCase();
      if (flag === '/im' || flag === '//im' || flag === '-im') {
        const target = args[i + 1] || '';
        if (/(?:shineai|electron)/i.test(target)) throw new Error(HOST_KILL_ERROR);
        i += 1;
      } else if (/^(?:\/|\/\/|-)im[:=]/i.test(flag)) {
        const target = args[i].slice(args[i].search(/[:=]/) + 1);
        if (/(?:shineai|electron)/i.test(target)) throw new Error(HOST_KILL_ERROR);
      } else if (flag === '/pid' || flag === '//pid' || flag === '-pid') {
        const pid = Number(args[i + 1]);
        if (Number.isInteger(pid) && hostPids.has(pid)) throw new Error(HOST_KILL_ERROR);
        i += 1;
      } else if (/^(?:\/|\/\/|-)pid[:=]/i.test(flag)) {
        const pid = Number(args[i].slice(args[i].search(/[:=]/) + 1));
        if (Number.isInteger(pid) && hostPids.has(pid)) throw new Error(HOST_KILL_ERROR);
      }
    }
    return;
  }

  if (cmdBase === 'pkill' || cmdBase === 'killall' || cmdBase === 'pkill.exe' || cmdBase === 'killall.exe') {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '-s' || arg === '--signal' || arg === '-u' || arg === '-U' || arg === '-g' || arg === '-P') {
        i += 1;
        continue;
      }
      if (arg.startsWith('-')) continue;
      if (looksLikeHostTargetName(arg)) throw new Error(HOST_KILL_ERROR);
    }
    return;
  }

  if (cmdBase === 'kill' || cmdBase === 'kill.exe') {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '-s' || arg === '-n') {
        i += 1;
        continue;
      }
      if (arg.startsWith('-')) continue;
      if (/^\d+$/.test(arg)) {
        if (hostPids.has(Number(arg))) throw new Error(HOST_KILL_ERROR);
      } else if (/(?:shineai|electron)/i.test(arg)) {
        // E.g. command substitution like `kill $(pgrep electron)` inside the kill segment.
        throw new Error(HOST_KILL_ERROR);
      }
    }
    return;
  }

  if (cmdBase === 'stop-process' || cmdBase === 'spps' || cmdBase === 'powershell' || cmdBase === 'powershell.exe' || cmdBase === 'pwsh' || cmdBase === 'pwsh.exe') {
    if (cmdBase === 'stop-process' || cmdBase === 'spps') {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        const lower = a.toLowerCase();
        if (lower === '-name' || lower === '-processname') {
          const target = args[i + 1] || '';
          if (/(?:shineai|electron)/i.test(target)) throw new Error(HOST_KILL_ERROR);
          i += 1;
          continue;
        }
        if (lower === '-id') {
          const pid = Number(args[i + 1]);
          if (Number.isInteger(pid) && hostPids.has(pid)) throw new Error(HOST_KILL_ERROR);
          i += 1;
          continue;
        }
        if (a.startsWith('-')) continue;
        // Positional argument: Stop-Process 10616 or spps shineai
        for (const part of a.split(',')) {
          const trimmed = part.trim();
          if (/^\d+$/.test(trimmed)) {
            if (hostPids.has(Number(trimmed))) throw new Error(HOST_KILL_ERROR);
          } else if (/(?:shineai|electron)/i.test(trimmed)) {
            throw new Error(HOST_KILL_ERROR);
          }
        }
      }
      return;
    }
    if (/(?:stop-process|spps)\b/i.test(segment)) {
      if (/(?:-(?:name|processname)\s+|(?:stop-process|spps)\s+)['"]?[^'"\s;]*(?:shineai|electron)/i.test(segment)) {
        throw new Error(HOST_KILL_ERROR);
      }
      const idMatches = segment.matchAll(/(?:-id\s+|(?:stop-process|spps)\s+)(\d+)/gi);
      for (const m of idMatches) {
        if (hostPids.has(Number(m[1]))) throw new Error(HOST_KILL_ERROR);
      }
    }
  }
}

function assertSafeBashCommand(command, options = {}) {
  if (typeof command !== 'string' || !command.trim()) return;
  const hostPids = normalizeHostPidSet(options.hostPids);
  for (const segment of splitShellSegments(command)) {
    checkSegment(segment, hostPids);
  }
}

module.exports = {
  HOST_KILL_ERROR,
  DESTRUCTIVE_FS_ERROR,
  POWER_ERROR,
  splitShellSegments,
  assertSafeBashCommand,
};
