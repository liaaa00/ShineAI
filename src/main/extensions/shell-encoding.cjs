'use strict';

// Windows shell output decoding, UTF-8 environment hygiene, and concise
// self-correcting diagnostics for common Windows CLI traps:
// 1. PowerShell / cmd.exe emitting CP936 (GBK) Chinese stderr decoded as UTF-8 mojibake.
// 2. Microsoft Store `WindowsApps\python.exe` stub returning opaque Exit code 49 / 9009.
// 3. Web-LLM `Bash` (`cmd.exe` on Windows) failing on POSIX `mkdir -p` syntax.

const WINDOWS_APPS_RE = /[\\/]microsoft[\\/]windowsapps[\\/]?$/i;
const PYTHON_CMD_RE = /(?:^|[\s;&|(`])python3?(?:\.exe)?(?:\s|$)/i;
const MKDIR_P_RE = /\bmkdir\s+-[a-z]*p[a-z]*\b/i;
const CMD_SYNTAX_ERR_RE = /命令语法不正确|The syntax of the command is incorrect/i;
const WINDOWS_PKG_CLI_RE = /(?:^|[\s;&|(`])(?:npm|npx|pnpm|yarn|pip3?|uv|playwright)(?:\.(?:cmd|exe|ps1))?(?:\s|$)/i;
const FFMPEG_STATIC_RE = /\bffmpeg-static\b/i;
const HEADLESS_BROWSER_SCRIPT_RE = /\b(?:chrome\.exe|puppeteer\.launch|chromium\.launch|headless\s*:\s*['"]?(?:new|true)|newPage\s*\(|browser\.close\s*\()/i;
const PS_UTF8_PREFIX = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$OutputEncoding=[System.Text.Encoding]::UTF8;';

let strictUtf8Decoder = null;
let gbkDecoder = null;

function getStrictUtf8Decoder() {
  if (!strictUtf8Decoder) {
    strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true });
  }
  return strictUtf8Decoder;
}

function getGbkDecoder() {
  if (gbkDecoder === null) {
    try {
      gbkDecoder = new TextDecoder('gb18030', { fatal: false });
    } catch {
      gbkDecoder = false;
    }
  }
  return gbkDecoder || null;
}

function decodeShellBuffer(input, options = {}) {
  if (input == null) return '';
  if (typeof input === 'string') return input;
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length === 0) return '';
  try {
    return getStrictUtf8Decoder().decode(buf);
  } catch {
    const platform = options.platform || process.platform;
    if (platform === 'win32' || options.allowGbkFallback === true) {
      const dec = getGbkDecoder();
      if (dec) return dec.decode(buf);
    }
    return buf.toString('utf8');
  }
}

function decodeShellChunks(chunks, options = {}) {
  if (!Array.isArray(chunks) || chunks.length === 0) return '';
  const buffers = [];
  for (const item of chunks) {
    if (Buffer.isBuffer(item)) buffers.push(item);
    else if (item instanceof Uint8Array) buffers.push(Buffer.from(item));
    else if (typeof item === 'string' && item.length > 0) buffers.push(Buffer.from(item, 'utf8'));
  }
  if (buffers.length === 0) return '';
  return decodeShellBuffer(Buffer.concat(buffers), options);
}

function prependPowerShellUtf8(command) {
  const text = String(command ?? '');
  if (!text.trim()) return text;
  if (/\[Console\]::OutputEncoding/i.test(text)) return text;
  return `${PS_UTF8_PREFIX}\n${text}`;
}

function normalizeWindowsPathEnv(env, options = {}) {
  if (!env || typeof env !== 'object') return env;
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return env;

  if (!env.PYTHONUTF8) env.PYTHONUTF8 = '1';
  if (!env.PYTHONIOENCODING) env.PYTHONIOENCODING = 'utf-8';
  // Keep Windows npm/npx invocations fast and non-interactive by default (skip audit/fund/update checks & reuse cache).
  if (!env.npm_config_audit) env.npm_config_audit = 'false';
  if (!env.npm_config_fund) env.npm_config_fund = 'false';
  if (!env.npm_config_update_notifier) env.npm_config_update_notifier = 'false';
  if (!env.npm_config_progress) env.npm_config_progress = 'false';
  if (!env.npm_config_prefer_offline) env.npm_config_prefer_offline = 'true';

  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH');
  if (pathKey && typeof env[pathKey] === 'string' && env[pathKey].length > 0) {
    const entries = env[pathKey].split(';').filter((entry) => entry.length > 0);
    const regular = [];
    const storeStubs = [];
    for (const entry of entries) {
      if (WINDOWS_APPS_RE.test(entry.trim())) storeStubs.push(entry);
      else regular.push(entry);
    }
    if (storeStubs.length > 0 && regular.length > 0) {
      env[pathKey] = [...regular, ...storeStubs].join(';');
    }
  }
  return env;
}

function adjustShellTimeoutMs(command, timeoutMs, isBackground = false, options = {}) {
  if (isBackground || typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) return timeoutMs;
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return timeoutMs;
  // On Windows, cold npm/npx startups frequently take 15-25s each (AV scanning + Node CLI boot).
  // Models often pass 30s-60s assuming Linux latency; lift realistic foreground timeouts to 180s
  // while leaving tiny test/probe timeouts (<= 10s) untouched.
  if (timeoutMs > 10000 && timeoutMs < 180000 && WINDOWS_PKG_CLI_RE.test(String(command || ''))) {
    return 180000;
  }
  return timeoutMs;
}

function buildShellErrorHint({
  command = '',
  output = '',
  exitCode = null,
  isError = false,
  timedOut = false,
  platform = process.platform,
  shellKind = '',
} = {}) {
  if (!isError || platform !== 'win32') return '';
  const cmd = String(command || '');
  const text = String(output || '').trim();
  const hints = [];

  const isBareExit49 = /^Exit code 49\s*$/i.test(text);
  const isPythonStubExit = (exitCode === 49 || exitCode === 9009)
    && PYTHON_CMD_RE.test(cmd)
    && (!text || text.length < 220);

  if (isBareExit49 || isPythonStubExit) {
    hints.push('[ShineAI 诊断] 退出码 49/9009 通常表示命中的是 Windows 应用商店的 python 占位别名（Microsoft\\WindowsApps stub），而非真实 Python 解释器。请改用内置可用的 node（Node.js）或 py -3 / 真实 Python 完整路径。');
  }

  if (MKDIR_P_RE.test(cmd) && (shellKind === 'cmd' || CMD_SYNTAX_ERR_RE.test(text))) {
    hints.push('[ShineAI 诊断] 当前为 Windows cmd.exe，不支持 Linux 的 mkdir -p 语法。Write 工具会自动创建父目录，无需先 mkdir；若确需建目录，请使用 Windows 语法（如 mkdir a\\b a\\c，不含 -p）。');
  }

  const isTimedOut = Boolean(timedOut || /command timed out after/i.test(text));
  if (isTimedOut && FFMPEG_STATIC_RE.test(cmd)) {
    hints.push('[ShineAI 诊断] ffmpeg-static 在 postinstall 阶段需从 GitHub Releases 下载约 80MB 二进制，国内网络或无代理环境下常卡死超时。请勿重复直接运行 npm i ffmpeg-static；若只需预览视频/录屏，建议改用浏览器原生 MediaRecorder（canvas.captureStream 导出 WebM）或输出关键帧 PNG，或配置代理 / FFMPEG_BINARIES_URL 镜像后再安装。');
  } else if (isTimedOut && WINDOWS_PKG_CLI_RE.test(cmd)) {
    hints.push('[ShineAI 诊断] Windows 上单次 npm/npx 进程启动较慢（常需 15–25 秒）：检测本地包请直接查 node_modules 或用 npx --no-install；安装多个依赖请合并为单条 npm i pkg1 pkg2（勿多次串行调用 npm），或改用 run_in_background: true。');
  }

  if (isTimedOut && HEADLESS_BROWSER_SCRIPT_RE.test(cmd)) {
    hints.push('[ShineAI 诊断] 无头浏览器（Puppeteer/Playwright/Chrome）脚本超时：若脚本异常退出且未关闭 browser，残留 Chrome 子进程在 Windows 上会继续持有管道句柄，导致 "| head" / "| tail" 一直阻塞至超时。请用 try { ... } finally { await browser.close(); } 包裹并显式 process.exit(0)，且避免将启动浏览器的脚本直接接入 "| head" 管道。');
  }

  return hints.join('\n');
}

function appendShellErrorHint(text, context) {
  const base = String(text ?? '');
  const combinedOutput = context?.output ? `${base}\n${context.output}` : base;
  const hint = buildShellErrorHint({ ...context, output: combinedOutput });
  if (!hint) return base;
  if (base.includes(hint)) return base;
  return base ? `${base}\n${hint}` : hint;
}

module.exports = {
  PS_UTF8_PREFIX,
  decodeShellBuffer,
  decodeShellChunks,
  prependPowerShellUtf8,
  normalizeWindowsPathEnv,
  adjustShellTimeoutMs,
  buildShellErrorHint,
  appendShellErrorHint,
};
