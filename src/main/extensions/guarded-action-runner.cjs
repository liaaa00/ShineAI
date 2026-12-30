'use strict';

// Deterministic Guarded Sequence Runner (inspired by HarnessMM / EDG-GDR).
//
// Lets the model declare a short, strictly literal multi-step tool sequence
// (<= 5 steps) with deterministic guards (prevOk, prevExitCode,
// stdoutIncludes, stdoutExcludes) so already-decided follow-up actions run
// locally without extra LLM round-trips.
//
// Safety invariants (fail-closed):
// - Literal arguments only: zero cross-step templating or variable guessing.
// - Strict tool allowlist: no recursive run_guarded_sequence, no subagents,
//   no ask_user_question, no arbitrary unregistered tools.
// - Unknown guard keys or malformed step shapes are rejected immediately.
// - Every inner step runs through the host adapter's normal permission,
//   directory-access, preToolUse hook, path-lock, and turn-snapshot gates.
// - Any guard mismatch, step failure (unless explicitly guarded), permission
//   denial, or abort signal immediately stops execution and hands exact
//   collected receipts back to the model.

const TOOL_NAME = 'run_guarded_sequence';
const MAX_STEPS = 5;
const DEFAULT_MAX_STEP_OUTPUT_CHARS = 4000;
const DEFAULT_TOTAL_OUTPUT_BUDGET = 14000;
const MAX_LABEL_CHARS = 80;

const OPENAI_ALLOWED_TOOLS = Object.freeze([
  'read_file',
  'glob',
  'grep',
  'write_file',
  'edit_file',
  'apply_patch',
  'bash',
]);

const OPENAI_MUTATING_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'bash',
]);

const WEB_LLM_ALLOWED_TOOLS = Object.freeze([
  'Read',
  'LS',
  'Grep',
  'Write',
  'Edit',
  'Bash',
]);

const ALLOWED_GUARD_KEYS = new Set([
  'prevOk',
  'prevExitCode',
  'stdoutIncludes',
  'stdoutExcludes',
]);

const SELF_ALIASES = new Set([
  'run_guarded_sequence',
  'runguardedsequence',
  'guarded_sequence',
]);

const OPENAI_TOOL_SCHEMA = Object.freeze({
  name: TOOL_NAME,
  description:
    'Execute 1-5 deterministic tool steps in sequence without extra model round-trips when all step arguments are already known literals. ' +
    'Allowed inner tools: read_file, glob, grep, write_file, edit_file, apply_patch, bash (foreground only). ' +
    'Steps 2..N support an optional deterministic guard: { prevOk?: boolean, prevExitCode?: integer, stdoutIncludes?: string, stdoutExcludes?: string }. ' +
    'If guard is omitted on step 2..N, it defaults to { prevOk: true }. If only stdoutIncludes/stdoutExcludes is set without prevOk or prevExitCode, prevOk: true is also required. ' +
    'No variable interpolation is performed between steps; every inner step still goes through normal permissions and file-access checks. ' +
    'Execution stops immediately on any guard miss, failure, permission denial, or abort and returns exact receipts for all executed steps.',
  parameters: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_STEPS,
        description: 'Ordered list of 1 to 5 concrete literal tool steps.',
        items: {
          type: 'object',
          properties: {
            tool: {
              type: 'string',
              enum: [...OPENAI_ALLOWED_TOOLS],
              description: 'Inner tool name from the deterministic allowlist.',
            },
            args: {
              type: 'object',
              description: 'Literal JSON arguments object passed verbatim to the inner tool.',
            },
            label: {
              type: 'string',
              description: 'Optional short human-readable label for this step.',
            },
            guard: {
              type: 'object',
              description: 'Optional deterministic guard evaluated against the immediately preceding step (allowed only on steps 2..N).',
              properties: {
                prevOk: {
                  type: 'boolean',
                  description: 'Require previous step succeeded (true) or failed (false).',
                },
                prevExitCode: {
                  type: 'integer',
                  description: 'Require previous bash step exited with this exact integer exit code.',
                },
                stdoutIncludes: {
                  type: 'string',
                  description: 'Require previous step observable output contains this exact literal substring.',
                },
                stdoutExcludes: {
                  type: 'string',
                  description: 'Require previous step observable output does NOT contain this literal substring.',
                },
              },
              additionalProperties: false,
            },
          },
          required: ['tool', 'args'],
          additionalProperties: false,
        },
      },
    },
    required: ['steps'],
    additionalProperties: false,
  },
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isBashToolName(toolName) {
  const lower = String(toolName || '').trim().toLowerCase();
  return lower === 'bash';
}

function isSelfToolName(toolName) {
  const normalized = String(toolName || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return SELF_ALIASES.has(normalized);
}

function normalizeLabel(label) {
  if (typeof label !== 'string') return '';
  const compact = label.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  return compact.length > MAX_LABEL_CHARS ? compact.slice(0, MAX_LABEL_CHARS - 1) + '…' : compact;
}

/**
 * Validate raw guard object on step `index`. Fail closed on unknown keys or
 * wrong types so misspelled guards never silently pass.
 */
function validateGuard(rawGuard, index) {
  if (rawGuard === undefined || rawGuard === null) {
    return { ok: true, guard: index === 0 ? null : { prevOk: true } };
  }
  if (index === 0) {
    return { ok: false, error: 'Step 1 cannot specify a guard because there is no preceding step.' };
  }
  if (!isPlainObject(rawGuard)) {
    return { ok: false, error: `Step ${index + 1} guard must be a JSON object.` };
  }
  const keys = Object.keys(rawGuard);
  for (const key of keys) {
    if (!ALLOWED_GUARD_KEYS.has(key)) {
      return {
        ok: false,
        error: `Step ${index + 1} uses unsupported guard key "${key}". Allowed keys: ${Array.from(ALLOWED_GUARD_KEYS).join(', ')}.`,
      };
    }
  }
  if (keys.length === 0) {
    return { ok: true, guard: { prevOk: true } };
  }

  const guard = {};
  if (Object.prototype.hasOwnProperty.call(rawGuard, 'prevOk')) {
    if (typeof rawGuard.prevOk !== 'boolean') {
      return { ok: false, error: `Step ${index + 1} guard.prevOk must be a boolean.` };
    }
    guard.prevOk = rawGuard.prevOk;
  }
  if (Object.prototype.hasOwnProperty.call(rawGuard, 'prevExitCode')) {
    if (typeof rawGuard.prevExitCode !== 'number' || !Number.isInteger(rawGuard.prevExitCode)) {
      return { ok: false, error: `Step ${index + 1} guard.prevExitCode must be an integer.` };
    }
    guard.prevExitCode = rawGuard.prevExitCode;
  }
  if (Object.prototype.hasOwnProperty.call(rawGuard, 'stdoutIncludes')) {
    if (typeof rawGuard.stdoutIncludes !== 'string' || rawGuard.stdoutIncludes.length === 0) {
      return { ok: false, error: `Step ${index + 1} guard.stdoutIncludes must be a non-empty string.` };
    }
    guard.stdoutIncludes = rawGuard.stdoutIncludes;
  }
  if (Object.prototype.hasOwnProperty.call(rawGuard, 'stdoutExcludes')) {
    if (typeof rawGuard.stdoutExcludes !== 'string' || rawGuard.stdoutExcludes.length === 0) {
      return { ok: false, error: `Step ${index + 1} guard.stdoutExcludes must be a non-empty string.` };
    }
    guard.stdoutExcludes = rawGuard.stdoutExcludes;
  }

  // When only stdout predicates are provided without an explicit prevOk or
  // prevExitCode, require prevOk: true fail-closed so an error message
  // echoing text cannot accidentally satisfy a success-only substring check.
  if (
    !Object.prototype.hasOwnProperty.call(guard, 'prevOk')
    && !Object.prototype.hasOwnProperty.call(guard, 'prevExitCode')
  ) {
    guard.prevOk = true;
  }

  return { ok: true, guard };
}

/**
 * Validate and normalize `run_guarded_sequence` arguments.
 */
function validateSequenceArgs(rawArgs, options = {}) {
  const allowedList = Array.isArray(options.allowedTools) && options.allowedTools.length > 0
    ? options.allowedTools
    : OPENAI_ALLOWED_TOOLS;
  const allowedSet = new Set(allowedList);
  const canonicalize = typeof options.canonicalize === 'function'
    ? options.canonicalize
    : (name) => String(name || '').trim();
  const maxSteps = Number.isInteger(options.maxSteps) && options.maxSteps > 0
    ? Math.min(options.maxSteps, MAX_STEPS)
    : MAX_STEPS;

  if (!isPlainObject(rawArgs)) {
    return { ok: false, error: 'run_guarded_sequence requires a JSON object with a "steps" array.' };
  }
  if (!Array.isArray(rawArgs.steps)) {
    return { ok: false, error: 'run_guarded_sequence requires "steps" to be an array.' };
  }
  if (rawArgs.steps.length === 0) {
    return { ok: false, error: 'run_guarded_sequence requires at least 1 step.' };
  }
  if (rawArgs.steps.length > maxSteps) {
    return { ok: false, error: `run_guarded_sequence supports at most ${maxSteps} steps (received ${rawArgs.steps.length}).` };
  }

  const normalizedSteps = [];
  for (let i = 0; i < rawArgs.steps.length; i += 1) {
    const rawStep = rawArgs.steps[i];
    if (!isPlainObject(rawStep)) {
      return { ok: false, error: `Step ${i + 1} must be a JSON object.` };
    }
    const rawToolName = rawStep.tool ?? rawStep.name;
    if (typeof rawToolName !== 'string' || !rawToolName.trim()) {
      return { ok: false, error: `Step ${i + 1} is missing a valid "tool" name.` };
    }
    if (isSelfToolName(rawToolName)) {
      return { ok: false, error: `Step ${i + 1}: nested ${TOOL_NAME} is not allowed.` };
    }
    const tool = canonicalize(rawToolName);
    if (!tool || !allowedSet.has(tool)) {
      return {
        ok: false,
        error: `Step ${i + 1}: tool "${rawToolName}" is not allowed in ${TOOL_NAME}. Allowed tools: ${allowedList.join(', ')}.`,
      };
    }

    const rawStepArgs = rawStep.args !== undefined
      ? rawStep.args
      : (rawStep.input !== undefined ? rawStep.input : rawStep.arguments);
    if (rawStepArgs !== undefined && !isPlainObject(rawStepArgs)) {
      return { ok: false, error: `Step ${i + 1} (${tool}) args must be a plain JSON object.` };
    }
    const args = rawStepArgs ? { ...rawStepArgs } : {};
    if (isBashToolName(tool) && (args.run_in_background === true || args.runInBackground === true)) {
      return {
        ok: false,
        error: `Step ${i + 1} (${tool}): background commands are not allowed inside ${TOOL_NAME}; invoke bash directly instead.`,
      };
    }

    const guardCheck = validateGuard(rawStep.guard, i);
    if (!guardCheck.ok) {
      return { ok: false, error: guardCheck.error };
    }

    normalizedSteps.push({
      index: i,
      tool,
      args,
      label: normalizeLabel(rawStep.label),
      guard: guardCheck.guard,
    });
  }

  return { ok: true, steps: normalizedSteps };
}

/**
 * Parse an integer exit code from explicit metadata or known bash tool output
 * formats (`Exit code: N` from OpenAiApiAdapter or `（退出码 N）` from WebLlm).
 */
function extractExitCode(rawOutput, explicitExitCode) {
  if (typeof explicitExitCode === 'number' && Number.isInteger(explicitExitCode)) {
    return explicitExitCode;
  }
  const text = typeof rawOutput === 'string' ? rawOutput : '';
  if (!text) return null;
  const openAiMatch = text.match(/^Exit code:\s*(-?\d+)\b/m);
  if (openAiMatch) {
    const code = Number.parseInt(openAiMatch[1], 10);
    if (Number.isInteger(code)) return code;
  }
  const webLlmMatch = text.match(/（退出码\s*(-?\d+)）\s*(?:\n\[ShineAI[^\n]*[\s\S]*)?$/);
  if (webLlmMatch) {
    const code = Number.parseInt(webLlmMatch[1], 10);
    if (Number.isInteger(code)) return code;
  }
  return null;
}

/**
 * Extract the observable output body used by stdoutIncludes / stdoutExcludes.
 * For OpenAI bashTool output, strips the `Command:` / `Working directory:` /
 * `Exit code:` metadata header so guards never falsely match the echoed
 * command line itself. For WebLlm bash output, strips the trailing status
 * line (`（退出码 N）`) and appended shell hint.
 */
function extractObservableOutput(toolName, rawOutput) {
  const text = typeof rawOutput === 'string' ? rawOutput : '';
  if (!text) return '';
  if (!isBashToolName(toolName)) return text;

  const hasOpenAiHeader = /^Command:\s/m.test(text) && /^Exit code:\s/m.test(text);
  if (hasOpenAiHeader) {
    const sections = [];
    const stdoutMatch = text.match(/(?:^|\n)STDOUT:\r?\n([\s\S]*?)(?=\r?\n\r?\nSTDERR:\r?\n|\r?\n\[ShineAI 命令提示\]|$)/);
    if (stdoutMatch && stdoutMatch[1]) sections.push(stdoutMatch[1].trimEnd());
    const stderrMatch = text.match(/(?:^|\n)STDERR:\r?\n([\s\S]*?)(?=\r?\n\[ShineAI 命令提示\]|$)/);
    if (stderrMatch && stderrMatch[1]) sections.push(stderrMatch[1].trimEnd());
    return sections.join('\n');
  }

  // WebLlm toolBash format: <output>\n（退出码 N）[\n[ShineAI ...]]
  let cleaned = text.replace(/\r?\n\[ShineAI [^\n]*[\s\S]*$/, '');
  cleaned = cleaned.replace(/\r?\n（(?:退出码\s*-?\d+|已被用户中止|超时[^）]*)）\s*$/, '');
  if (cleaned.trim() === '（无输出）') return '';
  return cleaned;
}

function formatGuardSummary(guard) {
  if (!guard || !isPlainObject(guard)) return 'none';
  const parts = [];
  if (Object.prototype.hasOwnProperty.call(guard, 'prevOk')) parts.push(`prevOk=${guard.prevOk}`);
  if (Object.prototype.hasOwnProperty.call(guard, 'prevExitCode')) parts.push(`prevExitCode=${guard.prevExitCode}`);
  if (Object.prototype.hasOwnProperty.call(guard, 'stdoutIncludes')) parts.push(`stdoutIncludes=${JSON.stringify(guard.stdoutIncludes)}`);
  if (Object.prototype.hasOwnProperty.call(guard, 'stdoutExcludes')) parts.push(`stdoutExcludes=${JSON.stringify(guard.stdoutExcludes)}`);
  return parts.join(', ') || 'none';
}

/**
 * Deterministic guard evaluator against the immediately preceding step result.
 */
function evaluateGuard(guard, prevResult) {
  if (!guard) return { passed: true, reason: '' };
  if (!prevResult) {
    return { passed: false, reason: 'no preceding step result available' };
  }

  if (Object.prototype.hasOwnProperty.call(guard, 'prevOk')) {
    if (Boolean(prevResult.ok) !== guard.prevOk) {
      return {
        passed: false,
        reason: `expected prevOk=${guard.prevOk}, got ok=${Boolean(prevResult.ok)}`,
      };
    }
  }

  if (Object.prototype.hasOwnProperty.call(guard, 'prevExitCode')) {
    if (prevResult.exitCode === null || prevResult.exitCode === undefined) {
      return {
        passed: false,
        reason: `expected prevExitCode=${guard.prevExitCode}, but previous step (${prevResult.tool}) did not produce an exit code`,
      };
    }
    if (prevResult.exitCode !== guard.prevExitCode) {
      return {
        passed: false,
        reason: `expected prevExitCode=${guard.prevExitCode}, got ${prevResult.exitCode}`,
      };
    }
  }

  const observable = typeof prevResult.observableOutput === 'string'
    ? prevResult.observableOutput
    : extractObservableOutput(prevResult.tool, prevResult.output);

  if (Object.prototype.hasOwnProperty.call(guard, 'stdoutIncludes')) {
    if (!observable.includes(guard.stdoutIncludes)) {
      return {
        passed: false,
        reason: `previous output did not include ${JSON.stringify(guard.stdoutIncludes)}`,
      };
    }
  }

  if (Object.prototype.hasOwnProperty.call(guard, 'stdoutExcludes')) {
    if (observable.includes(guard.stdoutExcludes)) {
      return {
        passed: false,
        reason: `previous output included forbidden text ${JSON.stringify(guard.stdoutExcludes)}`,
      };
    }
  }

  return { passed: true, reason: '' };
}

function clipText(text, maxChars) {
  const str = String(text ?? '');
  if (str.length <= maxChars) return str;
  const keep = Math.max(200, maxChars - 60);
  const head = Math.floor(keep * 0.7);
  const tail = keep - head;
  return `${str.slice(0, head)}\n… (truncated ${str.length - keep} chars) …\n${str.slice(str.length - tail)}`;
}

function summarizeStepTarget(step) {
  const args = step?.args || {};
  if (typeof args.file_path === 'string' && args.file_path.trim()) return args.file_path.trim();
  if (typeof args.filePath === 'string' && args.filePath.trim()) return args.filePath.trim();
  if (typeof args.path === 'string' && args.path.trim()) return args.path.trim();
  if (typeof args.pattern === 'string' && args.pattern.trim()) return args.pattern.trim();
  if (typeof args.command === 'string' && args.command.trim()) {
    const oneLine = args.command.replace(/\s+/g, ' ').trim();
    return oneLine.length > 72 ? oneLine.slice(0, 71) + '…' : oneLine;
  }
  return '';
}

function formatSequenceReport(summary, options = {}) {
  const totalBudget = Math.max(
    2000,
    Number.isFinite(options.totalBudget) ? Math.floor(options.totalBudget) : DEFAULT_TOTAL_OUTPUT_BUDGET,
  );
  const maxPerStep = Math.max(
    500,
    Number.isFinite(options.maxOutputPerStep) ? Math.floor(options.maxOutputPerStep) : DEFAULT_MAX_STEP_OUTPUT_CHARS,
  );
  const executed = summary.results || [];
  const perStepLimit = Math.min(
    maxPerStep,
    Math.max(800, Math.floor((totalBudget - 800) / Math.max(1, executed.length))),
  );

  const lines = [
    `[Guarded Sequence: ${summary.executedCount}/${summary.totalSteps} executed · status=${summary.stopReason}]`,
  ];
  if (summary.stopDetail) {
    lines.push(`Stop detail: ${summary.stopDetail}`);
  }

  for (const item of executed) {
    const target = summarizeStepTarget(item);
    const labelPart = item.label ? ` (${item.label})` : '';
    const targetPart = target ? ` ${target}` : '';
    const exitPart = item.exitCode !== null && item.exitCode !== undefined ? `, exit=${item.exitCode}` : '';
    const stateTag = item.denied ? 'DENIED' : (item.ok ? 'OK' : 'FAILED');
    lines.push('');
    lines.push(`--- Step ${item.index + 1}/${summary.totalSteps}: ${item.tool}${targetPart}${labelPart} [${stateTag}${exitPart}] ---`);
    lines.push(clipText(item.output || '(no output)', perStepLimit));
  }

  if (summary.skippedSteps && summary.skippedSteps.length > 0) {
    lines.push('');
    const skippedDesc = summary.skippedSteps
      .map((s) => `Step ${s.index + 1} (${s.tool}${s.label ? `: ${s.label}` : ''})`)
      .join(', ');
    lines.push(`Skipped steps (not executed): ${skippedDesc}`);
  }

  if (summary.stopReason !== 'completed_all') {
    lines.push('Handoff: sequence stopped deterministically; inspect the receipts above and decide the next action.');
  }

  return lines.join('\n');
}

function isAbortError(error, signal) {
  if (signal?.aborted) return true;
  if (!error) return false;
  if (error.name === 'AbortError') return true;
  return /\babort(?:ed)?\b/i.test(String(error.message || ''));
}

/**
 * Execute a validated sequence of literal steps sequentially with fail-closed
 * guard evaluation, abort checks, and structured receipts.
 */
async function runGuardedSequence({
  steps,
  executeStep,
  signal,
  maxOutputPerStep = DEFAULT_MAX_STEP_OUTPUT_CHARS,
  totalBudget = DEFAULT_TOTAL_OUTPUT_BUDGET,
  onStepStart,
  onStepFinish,
}) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('runGuardedSequence requires a non-empty validated steps array.');
  }
  if (typeof executeStep !== 'function') {
    throw new Error('runGuardedSequence requires an executeStep function.');
  }

  const results = [];
  let stopReason = 'completed_all';
  let stopDetail = '';
  let stoppedAtIndex = -1;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];

    if (signal?.aborted) {
      stopReason = 'aborted';
      stopDetail = `Aborted before step ${i + 1} (${step.tool}).`;
      stoppedAtIndex = i;
      break;
    }

    if (i > 0) {
      const prev = results[i - 1];
      const check = evaluateGuard(step.guard, prev);
      if (!check.passed) {
        stopReason = 'guard_not_met';
        stopDetail = `Step ${i + 1} (${step.tool}) guard [${formatGuardSummary(step.guard)}] not met: ${check.reason}.`;
        stoppedAtIndex = i;
        break;
      }
    }

    if (typeof onStepStart === 'function') {
      try { onStepStart(step, i, steps.length); } catch { /* ignore observer errors */ }
    }

    let rawOutcome;
    let thrownError = null;
    try {
      rawOutcome = await executeStep(step, i);
    } catch (error) {
      thrownError = error;
    }

    if (thrownError && isAbortError(thrownError, signal)) {
      stopReason = 'aborted';
      stopDetail = `Step ${i + 1} (${step.tool}) was aborted.`;
      stoppedAtIndex = i;
      break;
    }

    let output = '';
    let isError = false;
    let denied = false;
    let explicitExitCode = null;

    if (thrownError) {
      isError = true;
      output = thrownError instanceof Error ? thrownError.message : String(thrownError);
      denied = Boolean(thrownError.denied);
    } else if (typeof rawOutcome === 'string') {
      output = rawOutcome;
    } else if (rawOutcome && typeof rawOutcome === 'object') {
      output = typeof rawOutcome.content === 'string'
        ? rawOutcome.content
        : (typeof rawOutcome.output === 'string' ? rawOutcome.output : String(rawOutcome.content ?? rawOutcome.output ?? ''));
      isError = Boolean(rawOutcome.isError);
      denied = Boolean(rawOutcome.denied);
      if (typeof rawOutcome.exitCode === 'number' && Number.isInteger(rawOutcome.exitCode)) {
        explicitExitCode = rawOutcome.exitCode;
      }
    } else {
      output = String(rawOutcome ?? '');
    }

    const exitCode = isBashToolName(step.tool) ? extractExitCode(output, explicitExitCode) : null;
    if (isBashToolName(step.tool) && exitCode !== null && exitCode !== 0) {
      isError = true;
    }
    const ok = !isError && !denied;
    const observableOutput = extractObservableOutput(step.tool, output);

    const stepResult = {
      index: i,
      tool: step.tool,
      args: step.args,
      label: step.label || '',
      ok,
      isError: !ok,
      denied,
      exitCode,
      output,
      observableOutput,
    };
    results.push(stepResult);

    if (typeof onStepFinish === 'function') {
      try { onStepFinish(stepResult, i, steps.length); } catch { /* ignore observer errors */ }
    }

    if (signal?.aborted) {
      stopReason = 'aborted';
      stopDetail = `Aborted after step ${i + 1} (${step.tool}).`;
      stoppedAtIndex = i + 1;
      break;
    }

    if (denied) {
      stopReason = 'permission_denied';
      stopDetail = `Step ${i + 1} (${step.tool}) was denied: ${clipText(output, 240)}`;
      stoppedAtIndex = i + 1;
      break;
    }

    // If this step failed and either there are no more steps OR the next step
    // did NOT explicitly expect a failure (via prevOk:false or non-zero prevExitCode),
    // stop immediately with step_failed instead of waiting for an implicit guard miss.
    if (!ok) {
      const nextStep = steps[i + 1];
      const nextExpectsFailure = Boolean(
        nextStep?.guard && (
          nextStep.guard.prevOk === false
          || (Number.isInteger(nextStep.guard.prevExitCode) && nextStep.guard.prevExitCode !== 0)
        )
      );
      if (!nextExpectsFailure) {
        stopReason = 'step_failed';
        stopDetail = `Step ${i + 1} (${step.tool}) failed${exitCode !== null ? ` (exit code ${exitCode})` : ''}.`;
        stoppedAtIndex = i + 1;
        break;
      }
    }
  }

  const skippedSteps = stoppedAtIndex >= 0 && stoppedAtIndex < steps.length
    ? steps.slice(stoppedAtIndex).map((s) => ({ index: s.index, tool: s.tool, label: s.label }))
    : [];

  const summary = {
    totalSteps: steps.length,
    executedCount: results.length,
    stopReason,
    stopDetail,
    results,
    skippedSteps,
  };
  summary.report = formatSequenceReport(summary, { maxOutputPerStep, totalBudget });
  return summary;
}

/**
 * Register `run_guarded_sequence` on an OpenAiApiAdapter session.
 * Respects `disableAllTools` and `disallowedTools`, enforces per-step
 * `PermissionGuard` + `ToolExecutor` (preToolUse hook, path/global locks,
 * turn-snapshot baseline), invalidates `readLedger` after edits/writes, and
 * tracks `session.turnHadSideEffects`.
 */
function registerOpenAiGuardedSequenceTool(adapter, sessionId, session) {
  const registry = session?.toolRegistry;
  const executor = session?.toolExecutor;
  if (!registry || !executor) return false;
  if (registry.disableAllTools) return false;
  if (typeof registry.isToolAllowed === 'function' && !registry.isToolAllowed(TOOL_NAME)) {
    return false;
  }

  registry.registerTools([OPENAI_TOOL_SCHEMA]);

  executor.registerHandler(TOOL_NAME, async (rawArgs, ctx = {}) => {
    const validated = validateSequenceArgs(rawArgs, {
      allowedTools: OPENAI_ALLOWED_TOOLS,
    });
    if (!validated.ok) {
      throw new Error(validated.error);
    }

    const permissionGuard = session.permissionGuard;
    const agentLoop = session.agentLoop;
    const signal = ctx?.signal;
    const parentToolUseId = ctx?.toolUseId || `seq-${Date.now()}`;

    const summary = await runGuardedSequence({
      steps: validated.steps,
      signal,
      executeStep: async (step, idx) => {
        if (signal?.aborted || agentLoop?.aborted) {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }

        const innerTool = step.tool;
        const innerArgs = step.args;

        // 1. Check session tool allowlist / disallowedTools
        const disallowedByRegistry = typeof registry.isToolAllowed === 'function' && !registry.isToolAllowed(innerTool);
        const disallowedByGuard = typeof permissionGuard?.isDisallowed === 'function' && permissionGuard.isDisallowed(innerTool);
        if (disallowedByRegistry || disallowedByGuard) {
          return {
            content: `Tool "${innerTool}" is disallowed in this session.`,
            isError: true,
            denied: true,
          };
        }

        // 2. Enforce PermissionGuard (confirm mode when autoAccept === false)
        if (permissionGuard && typeof permissionGuard.requiresPermission === 'function' && permissionGuard.requiresPermission(innerTool)) {
          let permResult;
          if (agentLoop && typeof agentLoop.requestToolPermission === 'function') {
            permResult = await agentLoop.requestToolPermission(innerTool, innerArgs);
          } else if (typeof permissionGuard.requestPermission === 'function') {
            permResult = await permissionGuard.requestPermission(innerTool, innerArgs);
          } else {
            permResult = { allowed: false, denyReason: 'No permission handler available' };
          }
          if (signal?.aborted || agentLoop?.aborted) {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          }
          if (!permResult?.allowed) {
            return {
              content: `User denied permission for ${innerTool}: ${permResult?.denyReason || 'No reason provided'}`,
              isError: true,
              denied: true,
            };
          }
          if (agentLoop && typeof agentLoop.setState === 'function') {
            agentLoop.setState('executing_tools');
          }
        }

        // 3. Track side effects before any mutating inner tool runs
        if (OPENAI_MUTATING_TOOLS.has(innerTool)) {
          session.turnHadSideEffects = true;
        }

        // 4. Execute through ToolExecutor.execute (triggers turn-snapshot,
        //    preToolUse hook fail-closed, and proper per-path/global locks).
        const innerToolUseId = `${parentToolUseId}#${idx + 1}`;
        try {
          const out = await executor.execute(innerTool, innerArgs, {
            toolUseId: innerToolUseId,
            sessionId: ctx?.sessionId || sessionId,
            signal,
            onOutput: ctx?.onOutput,
            onToolImages: ctx?.onToolImages,
          });
          const text = typeof out === 'string' ? out : String(out ?? '');
          // Keep AgentLoop readLedger fresh when inner steps edit/write files.
          if ((innerTool === 'edit_file' || innerTool === 'write_file') && agentLoop?.readLedger?.apply) {
            try {
              agentLoop.readLedger.apply(innerTool, innerArgs, innerToolUseId, text, false, () => false);
            } catch { /* non-fatal */ }
          }
          return { content: text, isError: false };
        } catch (error) {
          if (isAbortError(error, signal) || agentLoop?.aborted) {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          }
          const msg = error instanceof Error ? error.message : String(error);
          const blockedByHook = /blocked by pre_tool_use hook|denied by user|requires user confirmation/i.test(msg);
          return {
            content: msg,
            isError: true,
            denied: blockedByHook,
          };
        }
      },
    });

    if (summary.stopReason === 'aborted') {
      const abortErr = new Error(summary.stopDetail || 'Guarded sequence aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    return summary.report;
  });

  return true;
}

module.exports = {
  TOOL_NAME,
  MAX_STEPS,
  OPENAI_ALLOWED_TOOLS,
  WEB_LLM_ALLOWED_TOOLS,
  ALLOWED_GUARD_KEYS,
  OPENAI_TOOL_SCHEMA,
  validateSequenceArgs,
  validateGuard,
  evaluateGuard,
  extractExitCode,
  extractObservableOutput,
  formatSequenceReport,
  runGuardedSequence,
  registerOpenAiGuardedSequenceTool,
};
