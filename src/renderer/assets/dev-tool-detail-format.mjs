// Structured formatting for expanded tool input & error results.
// Replaces raw JSON `\n` dumps and solid red error walls with scannable
// summary banners, patch/diff lines, and neutral readable detail bodies.

const MAX_PATCH_LINES = 260;
const MAX_FIELD_CHARS = 6000;
const MAX_BODY_LINES = 320;

function trimLine(s) {
  return String(s ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function classifyPatchLine(line) {
  if (/^\*\*\*\s+(?:Begin|End|Update|Add|Delete|Move)\b/.test(line) || /^(?:---|\+\+\+)\s+/.test(line)) {
    return 'meta';
  }
  if (/^@@/.test(line)) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'ctx';
}

function isPatchText(value) {
  if (typeof value !== 'string' || !value.includes('\n')) return false;
  return /\*\*\*\s+(?:Begin Patch|Update File|Add File|Delete File)/.test(value)
    || (/^@@\s/m.test(value) && (/^\+/m.test(value) || /^-/m.test(value)));
}

/**
 * Turn raw tool input object into a clean, structured display model:
 * - `{ kind: 'patch', lines, truncated }` for apply_patch / unified diff payloads
 * - `{ kind: 'fields', fields }` for structured multi-field/multi-line inputs
 * - `{ kind: 'text', text }` for compact scalar inputs
 */
export function formatReadableToolInput(toolInput) {
  if (!toolInput || typeof toolInput !== 'object') {
    return { kind: 'text', text: String(toolInput ?? '') };
  }

  const patchCandidate = typeof toolInput.input === 'string'
    ? toolInput.input
    : (typeof toolInput.patch === 'string' ? toolInput.patch : (typeof toolInput.diff === 'string' ? toolInput.diff : ''));

  if (patchCandidate && isPatchText(patchCandidate)) {
    const rawLines = trimLine(patchCandidate).split('\n');
    const truncated = rawLines.length > MAX_PATCH_LINES ? rawLines.length - MAX_PATCH_LINES : 0;
    const lines = rawLines.slice(0, MAX_PATCH_LINES).map((text) => ({
      type: classifyPatchLine(text),
      text,
    }));
    return { kind: 'patch', lines, truncated };
  }

  if (typeof toolInput.command === 'string' && toolInput.command.trim()) {
    return { kind: 'text', text: trimLine(toolInput.command).trim() };
  }
  if (Array.isArray(toolInput.command) && toolInput.command.length > 0) {
    return { kind: 'text', text: toolInput.command.map((x) => String(x ?? '').trim()).filter(Boolean).join(' ') };
  }

  const entries = Object.entries(toolInput).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (entries.length === 0) return { kind: 'text', text: '' };
  if (entries.length === 1 && typeof entries[0][1] === 'string' && !entries[0][1].includes('\n') && entries[0][1].length <= 240) {
    const [k, v] = entries[0];
    if (k === 'file_path' || k === 'filePath' || k === 'path') {
      return { kind: 'text', text: v };
    }
    return { kind: 'text', text: `${k}: ${v}` };
  }

  const fields = entries.slice(0, 12).map(([key, rawVal]) => {
    let text;
    if (typeof rawVal === 'string') {
      text = trimLine(rawVal);
    } else {
      try {
        text = JSON.stringify(rawVal, null, 2);
      } catch {
        text = String(rawVal);
      }
    }
    let truncatedChars = 0;
    if (text.length > MAX_FIELD_CHARS) {
      truncatedChars = text.length - MAX_FIELD_CHARS;
      text = text.slice(0, MAX_FIELD_CHARS);
    }
    const multiline = text.includes('\n') || text.length > 100;
    return { key, value: text, multiline, truncatedChars };
  });

  return { kind: 'fields', fields, omittedKeys: Math.max(0, entries.length - 12) };
}

function formatMsShort(msRaw) {
  const ms = Number(msRaw);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  if (ms > 60000) {
    const secs = Math.round(ms / 1000);
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return rem > 0 ? `${mins}m${rem}s` : `${mins}m`;
  }
  if (ms >= 1000) return `${Math.round(ms / 1000)}s`;
  return `${Math.round(ms)}ms`;
}

/**
 * Parse a hard tool error output into:
 * - `headline`: concise 1-line primary cause for the top error banner
 * - `badges`: compact metadata chips (timeout, signal, exit code, mismatch)
 * - `body`: calm neutral detail body (stripped of redundant echoed command headers if desired)
 */
export function parseToolErrorDisplay(resultText, isHardError, { zh = true, hasCommandContext = false } = {}) {
  const raw = trimLine(resultText ?? '')
    .replace(/<\/?tool_use_error>/gi, '')
    .trim();

  if (!isHardError || !raw) {
    return { isError: false, headline: '', badges: [], body: raw, truncatedLines: 0 };
  }

  const normalized = raw.replace(/^Tool execution error:\s*/i, '').trim();
  const lines = normalized.split('\n');
  const badges = [];

  const timeoutMatch = normalized.match(/(?:timed out after|Timeout:)\s*(\d+)\s*ms/i);
  if (timeoutMatch) {
    const dur = formatMsShort(timeoutMatch[1]);
    if (dur) badges.push(zh ? `超时 ${dur}` : `Timeout ${dur}`);
  }
  const signalMatch = normalized.match(/^Signal:\s*([A-Z0-9_+-]+)/m);
  if (signalMatch) badges.push(signalMatch[1]);

  const exitMatch = normalized.match(/(?:Exit code|exit code|exited with code)[:\s]+(\d+)/i);
  if (exitMatch) badges.push(`Exit ${exitMatch[1]}`);

  const hunkMatch = normalized.match(/^Patch hunk #(\d+) failed/i);
  if (hunkMatch) badges.push(zh ? `Hunk #${hunkMatch[1]}` : `Hunk #${hunkMatch[1]}`);

  // Pick the sharpest 1-line error cause rather than echoed Command/Cwd metadata.
  let headline = '';
  const explicitErrLine = lines.find((l) => /^Error:\s*\S/i.test(l.trim()));
  if (explicitErrLine) {
    headline = explicitErrLine.trim().replace(/^Error:\s*/i, '').trim();
  } else {
    const meaningful = lines.find((l) => {
      const t = l.trim();
      if (!t) return false;
      if (/^(?:Command|Cwd|Shell|Timeout|Signal|STDOUT|STDERR):/i.test(t)) return false;
      return true;
    });
    headline = (meaningful || lines[0] || '').trim();
  }

  if (/^command timed out after\s+(\d+)\s*ms/i.test(headline)) {
    const ms = headline.match(/(\d+)\s*ms/i)?.[1];
    const dur = formatMsShort(ms);
    headline = zh
      ? `命令执行超时（已超过 ${dur || `${ms}ms`}）`
      : `Command timed out after ${dur || `${ms}ms`}`;
  } else if (/^Command aborted$/i.test(headline)) {
    headline = zh ? '命令已中止' : 'Command aborted';
  }

  if (headline.length > 180) {
    headline = `${headline.slice(0, 177)}…`;
  }

  // Strip redundant echoed Command/Cwd/Shell block when the card already renders CommandContext above.
  let bodyLines = lines;
  if (hasCommandContext && /^Command:/i.test(lines[0]?.trim() || '')) {
    const startIdx = lines.findIndex((l) => /^(?:Error:|STDOUT:|STDERR:|Exit code:|Patch hunk)/i.test(l.trim()));
    if (startIdx > 0) {
      bodyLines = lines.slice(startIdx);
    }
  }

  // Avoid repeating the headline as a lonely single-line body.
  const filteredBody = bodyLines.filter((l, idx) => !(idx === 0 && bodyLines.length === 1 && (l.trim() === normalized || l.trim().replace(/^Error:\s*/i, '') === headline)));
  const truncatedLines = filteredBody.length > MAX_BODY_LINES ? filteredBody.length - MAX_BODY_LINES : 0;
  const body = filteredBody.slice(0, MAX_BODY_LINES).join('\n').trim();

  return {
    isError: true,
    headline,
    badges: badges.slice(0, 4),
    body: body === headline ? '' : body,
    truncatedLines,
  };
}

/**
 * Consistent compact elapsed time format shared across turn summary and footer.
 */
export function formatUnifiedElapsed(seconds, zh = true) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  if (s < 60) return zh ? `${s} 秒` : `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) {
    if (zh) return rem > 0 ? `${m} 分 ${rem} 秒` : `${m} 分`;
    return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
  }
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (zh) return remM > 0 ? `${h} 小时 ${remM} 分` : `${h} 小时`;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

/**
 * React UI renderer factory for ToolUseBlock details (keeps index bundle clean).
 */
export function createToolDetailUI({ jsxRuntimeExports }) {
  const { jsx, jsxs } = jsxRuntimeExports;

  function FormattedToolInput({ input, fallbackText }) {
    const parsed = formatReadableToolInput(input);
    if (parsed.kind === 'patch') {
      return jsxs('div', {
        className: 'shine-tool-patch-view',
        'data-shine-tool-patch': 'true',
        children: [
          parsed.lines.map((ln, idx) => jsx('div', {
            className: `shine-tool-patch-line is-${ln.type}`,
            children: ln.text || ' ',
          }, idx)),
          parsed.truncated > 0 && jsx('div', {
            className: 'shine-tool-patch-more',
            children: `… 其余 ${parsed.truncated} 行已省略`,
          }),
        ],
      });
    }
    if (parsed.kind === 'fields') {
      return jsxs('div', {
        className: 'shine-tool-fields',
        children: [
          parsed.fields.map((f) => jsxs('div', {
            className: `shine-tool-field ${f.multiline ? 'is-multiline' : ''}`,
            children: [
              jsx('span', { className: 'shine-tool-field-key', children: f.key }),
              f.multiline
                ? jsx('pre', { className: 'shine-tool-field-pre', children: f.truncatedChars > 0 ? `${f.value}\n… (省略 ${f.truncatedChars} 字符)` : f.value })
                : jsx('span', { className: 'shine-tool-field-val', children: f.value }),
            ],
          }, f.key)),
          parsed.omittedKeys > 0 && jsx('div', {
            className: 'shine-tool-patch-more',
            children: `… 另有 ${parsed.omittedKeys} 个字段`,
          }),
        ],
      });
    }
    return jsx('pre', {
      className: 'text-text-secondary whitespace-pre-wrap break-all',
      children: parsed.text || fallbackText || '',
    });
  }

  function FormattedToolResult({ text, isHardError, hasCommandContext = false, zh = true }) {
    const info = parseToolErrorDisplay(text, isHardError, { zh, hasCommandContext });
    if (!info.isError) {
      return jsx('pre', {
        className: 'whitespace-pre-wrap break-all text-text-secondary',
        children: info.body,
      });
    }
    return jsxs('div', {
      className: 'shine-tool-error-view',
      'data-shine-tool-error-card': 'true',
      children: [
        jsxs('div', {
          className: 'shine-tool-error-banner',
          children: [
            jsx('span', { className: 'shine-tool-error-dot', 'aria-hidden': true }),
            jsx('span', { className: 'shine-tool-error-headline', children: info.headline }),
            info.badges.length > 0 && jsx('span', {
              className: 'shine-tool-error-badges',
              children: info.badges.map((b, i) => jsx('span', { className: 'shine-tool-error-badge', children: b }, i)),
            }),
          ],
        }),
        info.body && jsx('pre', {
          className: 'shine-tool-error-body whitespace-pre-wrap break-all',
          children: info.truncatedLines > 0
            ? `${info.body}\n… (${zh ? `已省略 ${info.truncatedLines} 行` : `${info.truncatedLines} lines omitted`})`
            : info.body,
        }),
      ],
    });
  }

  return { FormattedToolInput, FormattedToolResult };
}
