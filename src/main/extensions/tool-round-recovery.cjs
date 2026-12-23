'use strict';

const path = require('node:path');
const { DoomLoopGuard } = require('./doom-loop-guard.cjs');
const { parseToolArgumentsJson } = require('./tool-json-repair.cjs');

const BASH_TOOL_NAMES = new Set(['bash', 'shell', 'run_command', 'localshellcall']);
const FILE_MUTATION_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'create_file',
  'shineai_write_file',
  'shineai_edit_file',
  'shineai_create_file',
]);
const BROWSER_RECOVERY_SUBTOOLS = new Set([
  'browser_new_tab',
  'browser_close_tab',
  'browser_navigate',
  'browser_reload',
  'browser_set_viewport',
]);
const SCRIPT_RUNNERS = new Set(['node', 'python', 'python3', 'py', 'tsx', 'ts-node', 'bash', 'sh', 'pwsh', 'powershell', 'deno', 'bun']);
const SUBCOMMAND_BINS = new Set(['npm', 'pnpm', 'yarn', 'npx', 'git', 'docker', 'cargo', 'go', 'pip', 'pip3', 'uv']);
const SETUP_ONLY_BINS = new Set(['cd', 'export', 'set', 'unset', 'mkdir', 'pushd', 'popd', 'true', 'sleep', 'echo']);
const MAX_UNPAUSE_RESETS_PER_KEY = 2;

function errorSummary(value) {
  return String(value ?? '').split(/\r?\n/)[0]
    .replace(/(bearer\s+|(?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s&,;]+/gi, '$1[已隐藏]')
    .replace(/\bsk-[A-Za-z0-9_-]+/g, '[已隐藏]').slice(0, 160) || '工具未返回错误详情';
}

function stripLeakedToolCallMarkup(text) {
  if (typeof text !== 'string' || !text) return '';
  let cleaned = text
    .replace(/<tool_call\b[^>]*>[\s\S]*?(?:<\/tool_call>|$)/gi, '')
    .replace(/<function_calls\b[^>]*>[\s\S]*?(?:<\/function_calls>|$)/gi, '')
    .replace(/<invoke\b[^>]*>[\s\S]*?(?:<\/invoke>|$)/gi, '')
    .replace(/<arg_key\b[^>]*>[\s\S]*?(?:<\/arg_value>|$)/gi, '')
    .replace(/<\/(?:tool_call|function_calls|invoke|arg_key|arg_value)>/gi, '');
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  return cleaned;
}

function isPermanentConfigUnavailableError(text) {
  const s = String(text || '');
  if (!s) return false;
  return (
    /(?:生视频|生图|视频通道|生图通道|视频密钥|生图密钥|relay[-_ ]?(?:video|image))[\s\S]{0,40}未配置/i.test(s) ||
    /(?:请勿再次调用|请勿重复调用|请勿重复探测|本会话内[\s\S]{0,20}不可用)/i.test(s) ||
    /405\s+Not\s+Allowed|不支持该接口[\s\S]{0,30}\/(?:videos|images)|(?:生视频|生图)接口不可用/i.test(s)
  );
}

function tokenizeSimpleShell(segment) {
  const tokens = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(segment)) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3] ?? '');
    if (tokens.length >= 16) break;
  }
  return tokens;
}

function normalizeBinName(token) {
  const cleaned = String(token || '').trim().replace(/^["']|["']$/g, '');
  if (!cleaned) return '';
  const base = path.posix.basename(cleaned.replace(/\\/g, '/')).toLowerCase();
  return base.replace(/\.(?:exe|cmd|bat|ps1)$/i, '');
}

function normalizeBashCommandIdentity(toolName, rawArgs) {
  let parsed = null;
  if (rawArgs && typeof rawArgs === 'object') {
    parsed = rawArgs;
  } else if (typeof rawArgs === 'string' && rawArgs.trim()) {
    try {
      parsed = parseToolArgumentsJson(rawArgs);
    } catch {
      parsed = null;
    }
  }
  const rawCmd = typeof parsed?.command === 'string'
    ? parsed.command
    : typeof parsed?.cmd === 'string'
      ? parsed.cmd
      : '';
  const trimmed = rawCmd.trim();
  if (!trimmed) {
    return { trackKey: toolName, displayName: toolName };
  }

  // Split chained segments (`&&`, `;`, `||`) and skip pure setup steps like `cd dir` or `mkdir -p`.
  const segments = trimmed.split(/\s*(?:&&|\|\||;)\s*/).map((s) => s.trim()).filter(Boolean);
  let chosen = '';
  for (const seg of segments) {
    const leftPipe = seg.split(/\s*\|\s*/)[0].trim();
    if (!leftPipe) continue;
    const tokens = tokenizeSimpleShell(leftPipe);
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx += 1;
    // Unwrap `timeout [flags] <duration> <cmd...>` and `env ...`
    while (idx < tokens.length) {
      const b = normalizeBinName(tokens[idx]);
      if (b === 'timeout') {
        idx += 1;
        while (idx < tokens.length && tokens[idx].startsWith('-')) {
          if (/^-[ks]$/.test(tokens[idx])) idx += 2;
          else idx += 1;
        }
        if (idx < tokens.length && /^\d+(?:\.\d+)?[smhd]?$/i.test(tokens[idx])) idx += 1;
        continue;
      }
      if (b === 'env' || b === 'nice' || b === 'nohup' || b === 'time') {
        idx += 1;
        while (idx < tokens.length && (tokens[idx].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]))) idx += 1;
        continue;
      }
      break;
    }
    const rest = tokens.slice(idx);
    if (!rest.length) continue;
    const bin = normalizeBinName(rest[0]);
    if (!bin) continue;
    if (!chosen) chosen = rest;
    if (!SETUP_ONLY_BINS.has(bin)) {
      chosen = rest;
      break;
    }
  }

  if (!Array.isArray(chosen) || chosen.length === 0) {
    return { trackKey: toolName, displayName: toolName };
  }

  const bin = normalizeBinName(chosen[0]);
  if (!bin) return { trackKey: toolName, displayName: toolName };

  if (SCRIPT_RUNNERS.has(bin)) {
    const args = chosen.slice(1);
    let scriptTarget = '';
    for (let i = 0; i < args.length; i += 1) {
      const tok = args[i];
      if (tok === '-e' || tok === '-c' || tok === '-p' || tok === '-Command' || tok === '-') {
        scriptTarget = 'inline';
        break;
      }
      if (tok === '-m' && args[i + 1]) {
        scriptTarget = `mod:${args[i + 1].toLowerCase()}`;
        break;
      }
      if (tok.startsWith('-')) continue;
      if (tok.startsWith('<') || tok.startsWith('>') || tok === '2>&1') continue;
      scriptTarget = tok.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase().slice(0, 64);
      break;
    }
    const suffix = scriptTarget || 'exec';
    return {
      trackKey: `bash:${bin}:${suffix}`,
      displayName: scriptTarget && scriptTarget !== 'exec' ? `${toolName}(${bin} ${scriptTarget})` : `${toolName}(${bin})`,
    };
  }

  if (SUBCOMMAND_BINS.has(bin)) {
    const args = chosen.slice(1).filter((t) => !t.startsWith('-'));
    const sub1 = (args[0] || '').toLowerCase().slice(0, 32);
    const sub2 = sub1 === 'run' && args[1] ? args[1].toLowerCase().slice(0, 32) : '';
    const sub = sub2 ? `${sub1}:${sub2}` : sub1;
    return {
      trackKey: sub ? `bash:${bin}:${sub}` : `bash:${bin}`,
      displayName: sub ? `${toolName}(${bin} ${sub.replace(':', ' ')})` : `${toolName}(${bin})`,
    };
  }

  return {
    trackKey: `bash:${bin}`,
    displayName: `${toolName}(${bin})`,
  };
}

function resolveRecoveryIdentity(loop, toolName, rawArgs) {
  const base = loop.resolveToolFailureIdentity(toolName, rawArgs);
  const name = String(toolName || '').trim();
  if (base && base.trackKey === name && BASH_TOOL_NAMES.has(name.toLowerCase())) {
    return normalizeBashCommandIdentity(name, rawArgs);
  }
  return base;
}

function extractMcpSubTool(trackKey, rawArgs) {
  if (typeof trackKey === 'string' && trackKey.includes('\0')) {
    const parts = trackKey.split('\0');
    return parts[parts.length - 1] || '';
  }
  if (typeof rawArgs === 'string' && rawArgs.includes('tool_name')) {
    try {
      const parsed = parseToolArgumentsJson(rawArgs);
      if (typeof parsed?.tool_name === 'string') return parsed.tool_name.trim();
      if (typeof parsed?.arguments?.tool_name === 'string') return parsed.arguments.tool_name.trim();
    } catch {}
  }
  return '';
}

function isTimeoutFailureError(text) {
  const s = String(text || '');
  if (!s) return false;
  return /\b(?:timed?\s*out|timeout|etimedout|deadline exceeded)\b|超时/i.test(s);
}

function isLenientTimeoutKey(trackKey) {
  const k = String(trackKey || '').toLowerCase();
  return k === 'bash' || k.startsWith('bash:') || k.includes('browser_');
}

// One instance per runLoop, one observation per completed batch of tool calls.
class ToolRoundRecovery {
  counts = new Map();
  paused = new Set();
  pausedErrors = new Map();
  pausedHitCounts = new Map();
  timeoutOnlyStreak = new Map();
  unpauseCounts = new Map();
  softPaused = new Set();
  softPauseMessages = new Map();
  softRejectedStreak = 0;
  hardRounds = 0;
  lastError = '';
  doomLoop = new DoomLoopGuard();

  _unpauseMatching(predicate) {
    const cleared = [];
    for (const key of [...this.paused]) {
      if (!predicate(key)) continue;
      const used = this.unpauseCounts.get(key) || 0;
      if (used >= MAX_UNPAUSE_RESETS_PER_KEY) continue;
      this.paused.delete(key);
      this.counts.delete(key);
      this.pausedHitCounts.delete(key);
      this.timeoutOnlyStreak.delete(key);
      this.unpauseCounts.set(key, used + 1);
      cleared.push(key);
    }
    if (cleared.length > 0 && this.doomLoop) {
      const isBashCallKey = (ck) => {
        const prefix = String(ck || '').split('::')[0].toLowerCase();
        return BASH_TOOL_NAMES.has(prefix);
      };
      for (const ck of [...this.doomLoop.blockedCallKeys]) {
        if (
          cleared.some((pk) => isBashCallKey(ck) && (pk === 'bash' || pk.startsWith('bash:'))) ||
          cleared.some((pk) => pk.includes('browser_') && ck.includes('browser_'))
        ) {
          this.doomLoop.blockedCallKeys.delete(ck);
          this.doomLoop.warnedCallRounds.delete(ck);
          this.doomLoop.preBlockHitsByKey?.delete(ck);
        }
      }
    }
    return cleared.length;
  }

  observe(loop, results) {
    const failed = new Set(), succeeded = new Set();
    const roundTimeoutOnly = new Map();
    let rejectedPausedFatal = false;
    let rejectedPausedKey = '';
    let rejectedSoftPaused = false;
    let hadFileMutation = false;
    let hadBrowserRecovery = false;

    const nonPausedResults = [];
    for (const item of results) {
      if (!item) continue;
      const rawArgs = item.toolCall?.function?.arguments ?? '';
      const { trackKey, displayName } = resolveRecoveryIdentity(loop, item.toolName, rawArgs);
      if (this.softPaused.has(trackKey)) {
        rejectedSoftPaused = true;
        continue;
      }
      if (this.paused.has(trackKey)) {
        const hits = (this.pausedHitCounts.get(trackKey) || 0) + 1;
        this.pausedHitCounts.set(trackKey, hits);
        rejectedPausedKey = trackKey;
        // First hit on a paused tool gives the model one grace turn to see the rejection
        // notice and pivot to another tool/command/fix; only a repeated hit terminates.
        if (hits >= 2) rejectedPausedFatal = true;
        continue;
      }
      nonPausedResults.push(item);
      if (!item.isError) {
        succeeded.add(trackKey);
        const lowerName = String(item.toolName || '').trim().toLowerCase();
        if (FILE_MUTATION_TOOLS.has(lowerName)) hadFileMutation = true;
        const subTool = extractMcpSubTool(trackKey, rawArgs);
        if (BROWSER_RECOVERY_SUBTOOLS.has(subTool) || BROWSER_RECOVERY_SUBTOOLS.has(lowerName)) {
          hadBrowserRecovery = true;
        }
        continue;
      }
      if (loop.isSoftToolFailure(item.toolResult)) continue;
      if (isPermanentConfigUnavailableError(item.toolResult)) {
        this.softPaused.add(trackKey);
        this.softPauseMessages.set(
          trackKey,
          `工具 "${displayName}" 当前通道未配置或接口不可用（如 404/405/未配置密钥），本会话内不可用。请勿重复调用或再次探测，若任务可通过代码渲染动画/本地脚本完成请直接改用代码方案继续。`
        );
        this.lastError = `${errorSummary(displayName)}：${errorSummary(item.toolResult)}`;
        continue;
      }
      failed.add(trackKey);
      const isTimeout = isTimeoutFailureError(item.toolResult);
      const prevRoundTo = roundTimeoutOnly.has(trackKey) ? roundTimeoutOnly.get(trackKey) : true;
      roundTimeoutOnly.set(trackKey, prevRoundTo && isTimeout);
      const summary = `${errorSummary(displayName)}：${errorSummary(item.toolResult)}`;
      this.lastError = summary;
      this.pausedErrors.set(trackKey, summary);
    }

    for (const key of succeeded) {
      this.counts.delete(key);
      this.timeoutOnlyStreak.delete(key);
    }
    for (const key of failed) {
      if (succeeded.has(key)) continue;
      const count = (this.counts.get(key) ?? 0) + 1;
      this.counts.set(key, count);
      const prevAllTimeout = this.timeoutOnlyStreak.has(key) ? this.timeoutOnlyStreak.get(key) : true;
      const allTimeout = prevAllTimeout && Boolean(roundTimeoutOnly.get(key));
      this.timeoutOnlyStreak.set(key, allTimeout);
      const pauseLimit = allTimeout && isLenientTimeoutKey(key) ? 5 : 3;
      if (count >= pauseLimit) this.paused.add(key);
    }

    // Genuine recovery actions (editing code or recreating/reloading a browser tab) lift
    // previous pauses so the model can actually verify its fix instead of getting hard-killed.
    if (hadFileMutation) {
      this._unpauseMatching((key) =>
        key === 'bash' ||
        key.startsWith('bash:') ||
        key.includes('browser_screenshot') ||
        key.includes('browser_get_diagnostics')
      );
    }
    if (hadBrowserRecovery) {
      this._unpauseMatching((key) => key.includes('browser_'));
    }

    this.hardRounds = succeeded.size || !failed.size ? 0 : this.hardRounds + 1;
    this.softRejectedStreak = !succeeded.size && rejectedSoftPaused && !failed.size ? this.softRejectedStreak + 1 : 0;

    const doom = this.doomLoop.observeBatch(nonPausedResults, {
      isSoftToolFailure: (text) => loop.isSoftToolFailure(text) || isPermanentConfigUnavailableError(text),
      resolveDisplayName: (name, rawArgs) => resolveRecoveryIdentity(loop, name, rawArgs).displayName,
    });
    if (doom.hints.size > 0) {
      for (const item of results) {
        const callId = item?.toolCall?.id;
        if (callId && doom.hints.has(callId)) {
          item._doomHint = doom.hints.get(callId);
        }
      }
    }
    if (doom.shouldStop) {
      if (doom.reason) this.lastError = doom.reason;
      return true;
    }

    if (!succeeded.size && rejectedPausedFatal) {
      if (rejectedPausedKey && this.pausedErrors.has(rejectedPausedKey)) {
        this.lastError = this.pausedErrors.get(rejectedPausedKey);
      }
      return true;
    }
    if (!succeeded.size && this.softRejectedStreak >= 3) {
      return true;
    }
    return !succeeded.size && this.hardRounds >= 10;
  }

  blocked(loop, name, args) {
    const { trackKey } = resolveRecoveryIdentity(loop, name, args);
    if (this.softPaused.size > 0 && this.softPaused.has(trackKey)) return true;
    if (this.paused.size > 0 && this.paused.has(trackKey)) return true;
    return Boolean(this.doomLoop.getPreBlockReason(name, args));
  }

  preBlockReason(loop, name, args) {
    const { trackKey, displayName } = resolveRecoveryIdentity(loop, name, args);
    if (this.softPaused.size > 0 && this.softPaused.has(trackKey)) {
      return this.softPauseMessages.get(trackKey) || `Tool "${displayName}" is not configured for this session. Do not retry it.`;
    }
    if (this.paused.size > 0 && this.paused.has(trackKey)) {
      return `Tool "${displayName}" is paused after consecutive failures. Choose a different tool/command, or edit the target file / recreate the browser tab before retrying.`;
    }
    return this.doomLoop.getPreBlockReason(name, args);
  }

  async finish(loop) {
    const stopped = () => loop.aborted || loop.userInitiatedAbort;
    if (stopped()) return;
    const notice = `工具执行受阻，已停止自动重试。最近的错误：${this.lastError || '未提供详情'}。`;
    let text = '';
    try {
      const system = loop.systemPromptBuilder.buildAsMessage();
      const instruction = [
        system.content,
        loop.turnSystemInstruction,
        '工具执行已暂停。仅根据已有上下文用自然语言文字回答用户，区分已完成和未完成的操作，不要调用任何工具，也不要在正文中输出 <tool_call> 或任何工具调用 XML/代码。',
      ].filter(Boolean).join('\n\n');
      loop.setState('calling_api');
      // No tool listeners and no result dispatch: even an unsolicited call cannot execute.
      const response = await loop.apiClient.chatCompletionStream(
        [{ ...system, content: instruction }, ...loop.contextManager.getCompressedMessages({ freezePrefix: loop.turnPrefixFrozen })],
        []
      );
      if (stopped()) return;
      loop.recordRoundUsage(response);
      if (!response.toolCalls?.length) {
        text = stripLeakedToolCallMarkup(String(response.content || ''));
      }
    } catch { /* The local notice remains usable when the provider cannot reply. */ }
    if (stopped()) return;
    const content = text ? `${text}\n\n${notice}` : notice;
    loop.contextManager.addMessage({ role: 'assistant', content });
    loop.setState('turn_complete');
    loop.emit('turn_complete', loop.buildTurnCompletePayload({ content }));
  }
}

module.exports = {
  ToolRoundRecovery,
  normalizeBashCommandIdentity,
  resolveRecoveryIdentity,
  stripLeakedToolCallMarkup,
  isPermanentConfigUnavailableError,
  isTimeoutFailureError,
};
