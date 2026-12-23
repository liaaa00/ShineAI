'use strict';

// Universal semantic Doom-Loop Guard for ShineAI's AgentLoop (OpenCode / Cline pattern).
//
// Tracks round-level tool execution history (so parallel calls within one round don't
// double-count) and catches 3 non-convergent loop modes:
// 1. Identical-call loop: same (tool, canonicalArgs) repeating across >=3 rounds with
//    error OR identical/no-op output (no intervening write to the target).
// 2. Same-file edit thrash: edit_file / apply_patch failing >=3 consecutive rounds on
//    the same file even with slightly tweaked old_string.
// 3. 2-step oscillation (A -> B -> A -> B -> A -> B) across 6 rounds with no progress.
//
// Respects permission denials (`isSoftToolFailure` / "denied") so user rejections never
// falsely trip the automatic breaker.

const path = require('node:path');
const { parseToolArgumentsJson } = require('./tool-json-repair.cjs');

const MAX_ROUND_HISTORY = 16;
const EDIT_TOOLS = new Set(['edit_file', 'apply_patch', 'shineai_edit_file']);
const READ_TOOLS = new Set(['read_file', 'grep', 'glob', 'view_image']);
const WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'shineai_write_file',
  'shineai_edit_file',
  'shineai_create_file',
  'bash',
]);

function stableStringify(val) {
  if (val === null || val === undefined) return String(val);
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(stableStringify).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${stableStringify(val[k])}`).join(',') + '}';
}

function parseArgsSafe(rawArgs) {
  if (rawArgs && typeof rawArgs === 'object') return rawArgs;
  if (typeof rawArgs !== 'string' || !rawArgs.trim()) return null;
  try {
    return parseToolArgumentsJson(rawArgs);
  } catch {
    return null;
  }
}

function canonicalArgsKey(toolName, rawArgs) {
  const name = String(toolName || '').trim();
  const parsed = parseArgsSafe(rawArgs);
  if (parsed && typeof parsed === 'object') {
    const normalized = { ...parsed };
    if (typeof normalized.command === 'string') {
      normalized.command = normalized.command.trim().replace(/\s+/g, ' ');
    }
    const rawPath = normalized.file_path ?? normalized.filePath ?? normalized.path;
    if (typeof rawPath === 'string' && rawPath.trim()) {
      normalized.__path = process.platform === 'win32'
        ? rawPath.trim().replace(/\\/g, '/').toLowerCase()
        : rawPath.trim();
    }
    return `${name}::${stableStringify(normalized)}`;
  }
  return `${name}::${String(rawArgs || '').trim().replace(/\s+/g, ' ')}`;
}

function extractTargetFile(rawArgs) {
  const parsed = parseArgsSafe(rawArgs);
  let raw = parsed?.file_path ?? parsed?.filePath ?? parsed?.path ?? '';
  if (!raw && typeof parsed?.patch === 'string') {
    const m = parsed.patch.match(/^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s*(.+)$/m);
    if (m?.[1]) raw = m[1].trim();
  }
  if (!raw && typeof rawArgs === 'string') {
    const m = rawArgs.match(/\*\*\*\s+(?:Add|Update|Delete)\s+File:\s*([^\r\n\\"]+)/);
    if (m?.[1]) raw = m[1].trim();
  }
  if (typeof raw !== 'string' || !raw.trim()) return '';
  return process.platform === 'win32'
    ? raw.trim().replace(/\\/g, '/').toLowerCase()
    : raw.trim();
}

function normalizeResultDigest(text) {
  const s = String(text || '').trim();
  if (!s) return '<empty>';
  const compact = s
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<ts>')
    .replace(/\b\d+\s*ms\b/gi, '<ms>')
    .replace(/\s+/g, ' ');
  return compact.length <= 240
    ? compact
    : `${compact.slice(0, 140)}|${compact.length}|${compact.slice(-80)}`;
}

function isPermissionDenialText(text) {
  const lower = String(text || '').trim().toLowerCase();
  if (!lower) return false;
  return (
    lower === 'denied' ||
    lower.includes('user denied permission') ||
    lower.includes('permission denied by user') ||
    lower.includes('approval rejected') ||
    lower.includes('用户拒绝')
  );
}

class DoomLoopGuard {
  constructor(options = {}) {
    this.identicalWarnAt = Number.isFinite(options.identicalWarnAt) ? options.identicalWarnAt : 3;
    this.identicalBreakAt = Number.isFinite(options.identicalBreakAt) ? options.identicalBreakAt : 4;
    this.editThrashWarnAt = Number.isFinite(options.editThrashWarnAt) ? options.editThrashWarnAt : 3;
    this.editThrashBreakAt = Number.isFinite(options.editThrashBreakAt) ? options.editThrashBreakAt : 5;
    this.roundIndex = 0;
    this.rounds = []; // Array of { roundIndex, entries: [...] }
    this.warnedCallRounds = new Map(); // callKey -> count of distinct rounds warned
    this.blockedCallKeys = new Set();
    this.preBlockHitsByKey = new Map();
    this.editFailStreakByFile = new Map();
    this.oscillationWarns = 0;
  }

  getPreBlockReason(toolName, rawArgs) {
    const key = canonicalArgsKey(toolName, rawArgs);
    if (!this.blockedCallKeys.has(key)) return null;
    return `[DOOM-LOOP GUARD] Blocked repeated identical call to "${toolName}" — this exact invocation already failed or produced no progress across multiple rounds. Change your parameters, inspect the actual file/error first, or take a different approach.`;
  }

  observeBatch(results, options = {}) {
    const isSoftFailure = typeof options.isSoftToolFailure === 'function'
      ? options.isSoftToolFailure
      : () => false;
    const resolveDisplayName = typeof options.resolveDisplayName === 'function'
      ? options.resolveDisplayName
      : (name) => name;

    const hints = new Map();
    let shouldStop = false;
    let reason = '';
    const roundEntries = [];
    const seenKeysThisRound = new Set();
    const editFailedFilesThisRound = new Set();
    const succeededWriteFilesThisRound = new Set();

    for (const item of results || []) {
      if (!item) continue;
      const toolName = String(item.toolName || '').trim();
      const rawArgs = item.toolCall?.function?.arguments ?? item.toolCall?.arguments ?? '';
      const resultText = String(item.toolResult ?? '');
      const isError = Boolean(item.isError);
      const callId = item.toolCall?.id || '';

      if (isError && resultText.startsWith('[DOOM-LOOP GUARD] Blocked repeated identical call')) {
        const key = canonicalArgsKey(toolName, rawArgs);
        const hits = (this.preBlockHitsByKey.get(key) || 0) + 1;
        this.preBlockHitsByKey.set(key, hits);
        if (hits >= 2) {
          shouldStop = true;
          reason = `检测到死循环：工具 "${resolveDisplayName(toolName, rawArgs) || toolName}" 在被拦截后仍反复使用相同参数重试`;
        }
        continue;
      }

      if (isError && (isPermissionDenialText(resultText) || isSoftFailure(resultText))) {
        continue;
      }

      const callKey = canonicalArgsKey(toolName, rawArgs);
      const targetFile = extractTargetFile(rawArgs);
      const resultDigest = normalizeResultDigest(resultText);

      if (!isError && WRITE_TOOLS.has(toolName) && targetFile) {
        succeededWriteFilesThisRound.add(targetFile);
      }

      const displayName = resolveDisplayName(toolName, rawArgs) || toolName;
      roundEntries.push({ toolName, displayName, callKey, targetFile, isError, resultDigest, callId });
    }

    if (roundEntries.length === 0) {
      return { hints, shouldStop, reason };
    }

    this.roundIndex += 1;
    this.rounds.push({ roundIndex: this.roundIndex, entries: roundEntries });
    if (this.rounds.length > MAX_ROUND_HISTORY) this.rounds.shift();

    // Clear stale blocks for files that were successfully mutated this round.
    for (const file of succeededWriteFilesThisRound) {
      this.editFailStreakByFile.delete(file);
      for (const k of [...this.blockedCallKeys]) {
        if (k.includes(file)) this.blockedCallKeys.delete(k);
      }
      for (const k of [...this.warnedCallRounds.keys()]) {
        if (k.includes(file)) this.warnedCallRounds.delete(k);
      }
      for (const k of [...this.preBlockHitsByKey.keys()]) {
        if (k.includes(file)) this.preBlockHitsByKey.delete(k);
      }
    }

    // Pattern 1: Identical call repeating across rounds (error OR identical no-op result).
    for (const entry of roundEntries) {
      if (seenKeysThisRound.has(entry.callKey)) continue;
      seenKeysThisRound.add(entry.callKey);

      const recentRounds = this.rounds.slice(-6);
      let matchedRounds = 0;
      for (let i = recentRounds.length - 1; i >= 0; i -= 1) {
        const r = recentRounds[i];
        const hasMatch = r.entries.some(
          (e) =>
            e.callKey === entry.callKey &&
            e.isError === entry.isError &&
            (entry.isError || e.resultDigest === entry.resultDigest)
        );
        if (hasMatch) {
          matchedRounds += 1;
          continue;
        }
        const hadInterveningWrite = r.entries.some(
          (e) =>
            !e.isError &&
            WRITE_TOOLS.has(e.toolName) &&
            (!entry.targetFile || e.targetFile === entry.targetFile || e.toolName === 'bash')
        );
        if (hadInterveningWrite) break;
      }

      if (matchedRounds >= this.identicalWarnAt) {
        const prevWarns = (this.warnedCallRounds.get(entry.callKey) || 0) + 1;
        this.warnedCallRounds.set(entry.callKey, prevWarns);
        if (matchedRounds >= this.identicalBreakAt || prevWarns >= 1) {
          this.blockedCallKeys.add(entry.callKey);
        }
        const actionTip = READ_TOOLS.has(entry.toolName)
          ? 'You already have this exact content in context — stop re-reading and proceed directly to editing or answering.'
          : EDIT_TOOLS.has(entry.toolName)
            ? 'Stop repeating the same edit arguments. Re-read the exact target lines with read_file, or use apply_patch / write_file.'
            : 'Stop repeating the exact same arguments. Inspect why it failed and change your command or strategy.';
        if (entry.callId) {
          hints.set(
            entry.callId,
            `\n\n[SYSTEM DOOM-LOOP GUARD] Detected ${matchedRounds} rounds of identical "${entry.toolName}" calls with no new progress. ${actionTip}`
          );
        }
        if (prevWarns >= 2 && (entry.isError || matchedRounds >= this.identicalBreakAt)) {
          shouldStop = true;
          reason = `检测到死循环：工具 "${entry.displayName || entry.toolName}" 使用相同参数连续 ${matchedRounds} 轮无进展`;
        }
      }

      if (EDIT_TOOLS.has(entry.toolName) && entry.targetFile && entry.isError && !succeededWriteFilesThisRound.has(entry.targetFile)) {
        editFailedFilesThisRound.add(entry.targetFile);
      }
    }

    // Pattern 2: Same-file edit thrash across rounds (even with slightly tweaked old_string).
    for (const file of editFailedFilesThisRound) {
      const streak = (this.editFailStreakByFile.get(file) || 0) + 1;
      this.editFailStreakByFile.set(file, streak);
      const entry = roundEntries.find((e) => EDIT_TOOLS.has(e.toolName) && e.targetFile === file && e.isError);
      if (streak >= this.editThrashWarnAt && entry?.callId && !hints.has(entry.callId)) {
        const base = path.basename(file);
        hints.set(
          entry.callId,
          `\n\n[SYSTEM DOOM-LOOP GUARD] "${entry.toolName}" has failed ${streak} consecutive rounds on "${base}". Do NOT guess old_string again — call read_file on the exact line range first, or switch to apply_patch / write_file.`
        );
      }
      if (streak >= this.editThrashBreakAt) {
        shouldStop = true;
        reason = `检测到编辑死循环：对文件 ${path.basename(file)} 连续 ${streak} 轮修改失败`;
      }
    }

    // Pattern 3: 2-step oscillation (A -> B -> A -> B -> A -> B) across last 6 single-op rounds.
    if (this.rounds.length >= 6) {
      const tail = this.rounds.slice(-6);
      if (tail.every((r) => r.entries.length === 1)) {
        const e = tail.map((r) => r.entries[0]);
        const isOsc =
          e[0].callKey === e[2].callKey &&
          e[2].callKey === e[4].callKey &&
          e[1].callKey === e[3].callKey &&
          e[3].callKey === e[5].callKey &&
          e[0].callKey !== e[1].callKey &&
          (e[4].isError || e[5].isError || (e[0].resultDigest === e[4].resultDigest && e[1].resultDigest === e[5].resultDigest));
        if (isOsc) {
          this.oscillationWarns += 1;
          this.blockedCallKeys.add(e[4].callKey);
          this.blockedCallKeys.add(e[5].callKey);
          const lastEntry = e[5];
          if (lastEntry.callId) {
            hints.set(
              lastEntry.callId,
              `\n\n[SYSTEM DOOM-LOOP GUARD] Detected alternating loop (${e[4].toolName} <-> ${e[5].toolName}) repeated 3 times with no progress. Break the loop immediately and change strategy.`
            );
          }
          if (this.oscillationWarns >= 2) {
            shouldStop = true;
            reason = `检测到交替死循环：${e[4].toolName} 与 ${e[5].toolName} 反复震荡无进展`;
          }
        }
      }
    }

    return { hints, shouldStop, reason };
  }
}

module.exports = {
  DoomLoopGuard,
  canonicalArgsKey,
  extractTargetFile,
  normalizeResultDigest,
};
