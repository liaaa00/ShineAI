'use strict';

// Unified Continuation State Machine + Persistent Session Task DAG.
// Inspired by:
// - oh-my-openagent (`packages/boulder-state`): refuses to silently stop while active plan
//   steps remain unfinished, nudging the model to complete or explicitly close them.
// - charmbracelet/crush (`internal/agent/continuation.go`, `text_tool_call.go`): detects when
//   a model writes a tool call as plain text instead of invoking it, nudges once, and bounds
//   consecutive first-step compactions (`maxFirstStepCompactions = 2`) to prevent loops.
// - shareAI-lab/learn-claude-code (`s07_task_system.py`): persists session task plans (with
//   optional `id` and `blockedBy` dependencies) on disk so state survives compaction & resume.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { isPrematureIntentOnlyStop, PREMATURE_STOP_CONTINUE_PROMPT } = require('./premature-stop-recovery.cjs');

const MAX_FIRST_STEP_COMPACTIONS = 2;
const DEFAULT_PLAN_TTL_MS = 90 * 60 * 1000; // 90 minutes: stale abandoned plans won't hijack new topics

const USER_CONTINUATION_CUE_RE = /(?:继续|接着|下一步|往下|按计划|按方案|完成剩余|把剩下|没做完|还没做完|\b(?:continue|resume|proceed|keep\s+going|finish\s+the\s+rest|next\s+step)\b)/i;

const TEXT_TOOL_CALL_NUDGE_ZH =
  '你刚才把工具调用写成了纯文本，系统并未实际执行任何工具。请直接通过正式的工具调用接口发起该操作并继续完成任务。';
const TEXT_TOOL_CALL_NUDGE_EN =
  'Your last reply wrote a tool call as plain text, so nothing ran. Make the actual tool call now and continue the task.';

// Detects models (DeepSeek/GLM/Qwen/Gemini behind proxies) printing raw tool invocations as text.
const LEAKED_TOOL_CALL_RE = new RegExp(
  [
    '<tool_call\\b',
    '<function_calls\\b',
    '<invoke\\s+name=',
    '\\{"(?:tool|tool_name|function|name)"\\s*:\\s*"(?:read_file|write_file|edit_file|apply_patch|bash|glob|grep|repo_map|update_plan|call_mcp_tool|spawn_agent)"',
    '```(?:tool_call|tool_code|function_call)\\b',
    '(?:^|\\n)\\s*(?:read_file|write_file|edit_file|apply_patch|bash|update_plan|call_mcp_tool)\\s*\\(\\s*\\{',
  ].join('|'),
  'i'
);

// Explicit user-facing question, blocker, refusal, or completion signal that should NOT be forced to continue.
const EXPLICIT_BLOCKER_OR_QUESTION_RE = new RegExp(
  [
    '[?？]\\s*$',
    '(?:请确认|请问|请提供|请告诉|是否需要|要不要|需要你|请前往|未配置|权限不足|被拒绝|无法访问|无法继续|已暂停|等你确认|等待确认|请拍板)',
    '\\b(?:please\\s+confirm|please\\s+provide|would\\s+you\\s+like|waiting\\s+for\\s+your|need\\s+your\\s+input|cannot\\s+proceed|blocked\\s+by|permission\\s+denied)\\b',
  ].join('|'),
  'i'
);

function looksLikeTextToolCall(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  // Don't trigger on long explanatory markdown docs that merely discuss tool names.
  if (s.length > 2200 && !/<tool_call\b|<function_calls\b|<invoke\s+name=/i.test(s)) return false;
  return LEAKED_TOOL_CALL_RE.test(s);
}

function getSessionPlansDir(userDataDir) {
  const base = userDataDir || process.env.SHINEAI_USER_DATA_DIR || process.env.SHINEAI_DEV_USER_DATA_DIR || path.join(os.tmpdir(), 'shineai-dev');
  return path.join(base, 'session-plans');
}

function sanitizeSessionId(sessionId) {
  const clean = String(sessionId || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 96);
  return clean || '';
}

function getPlanFilePath(sessionId, userDataDir) {
  const id = sanitizeSessionId(sessionId);
  if (!id) return null;
  return path.join(getSessionPlansDir(userDataDir), `${id}.json`);
}

function normalizePlanStep(row, index) {
  if (!row) return null;
  const label = typeof row === 'string'
    ? row.trim()
    : [row.step, row.content, row.subject, row.title, row.text, row.description, row.activeForm]
        .find((v) => typeof v === 'string' && v.trim());
  if (!label) return null;
  const rawStatus = typeof row === 'object' ? row.status : 'pending';
  const s = String(rawStatus || 'pending').trim().toLowerCase().replace(/[\s-]+/g, '_');
  let status = 'pending';
  if (s === 'completed' || s === 'done' || s === 'finished') status = 'completed';
  else if (s === 'in_progress' || s === 'inprogress' || s === 'running' || s === 'active' || s === 'current' || s === 'doing') status = 'in_progress';
  else if (s === 'cancelled' || s === 'canceled') status = 'cancelled';
  else if (s === 'blocked') status = 'blocked';

  const id = (typeof row === 'object' && row.id != null && String(row.id).trim())
    ? String(row.id).trim()
    : `step-${index + 1}`;
  const blockedBy = (typeof row === 'object' && Array.isArray(row.blockedBy))
    ? row.blockedBy.map((x) => String(x || '').trim()).filter(Boolean)
    : [];

  return { id, step: label.trim(), status, blockedBy };
}

function saveSessionPlanSnapshot({ sessionId, steps, workspaceRoot = '', explanation = '', userDataDir } = {}) {
  const filePath = getPlanFilePath(sessionId, userDataDir);
  if (!filePath || !Array.isArray(steps) || steps.length === 0) return null;
  const normalized = steps.map(normalizePlanStep).filter(Boolean);
  if (normalized.length === 0) return null;

  const payload = {
    version: 1,
    sessionId: String(sessionId),
    workspaceRoot: String(workspaceRoot || ''),
    explanation: String(explanation || ''),
    updatedAt: new Date().toISOString(),
    steps: normalized,
  };
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return payload;
  } catch {
    return null;
  }
}

function loadSessionPlanSnapshot(sessionId, userDataDir, options = {}) {
  const filePath = getPlanFilePath(sessionId, userDataDir);
  if (!filePath) return null;
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw || !Array.isArray(raw.steps) || raw.steps.length === 0) return null;
    const maxAgeMs = options.maxAgeMs ?? DEFAULT_PLAN_TTL_MS;
    const updatedMs = raw.updatedAt ? Date.parse(raw.updatedAt) : NaN;
    const now = options.now ?? Date.now();
    const isStale = Number.isFinite(maxAgeMs) && maxAgeMs > 0 && Number.isFinite(updatedMs) && (now - updatedMs) > maxAgeMs;
    return { ...raw, isStale };
  } catch {
    return null;
  }
}

function formatPlanResumeSummary(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.steps) || snapshot.steps.length === 0) return '';
  const remaining = snapshot.steps.filter((s) => s.status !== 'completed' && s.status !== 'cancelled');
  if (remaining.length === 0) return '';
  const doneCount = snapshot.steps.length - remaining.length;
  const completedIds = new Set(snapshot.steps.filter((s) => s.status === 'completed' || s.status === 'cancelled').map((s) => s.id));
  const lines = [
    `[Persistent Task Plan: ${doneCount}/${snapshot.steps.length} completed]`,
    ...snapshot.steps.map((s, idx) => {
      const mark = s.status === 'completed' ? '✓' : s.status === 'in_progress' ? '▶' : s.status === 'cancelled' ? '×' : '○';
      const activeBlockers = (s.blockedBy || []).filter((id) => !completedIds.has(id));
      const dep = activeBlockers.length > 0 ? ` (blockedBy: ${activeBlockers.join(', ')})` : '';
      return `${mark} [${s.id || idx + 1}] ${s.step}${dep}`;
    }),
  ];
  return lines.join('\n');
}

function buildUnfinishedPlanNudge(planState, language = 'zh') {
  const steps = Array.isArray(planState?.steps) ? planState.steps : [];
  const remaining = steps.filter((s) => s.status !== 'completed' && s.status !== 'cancelled');
  const total = planState?.total || steps.length;
  const completed = planState?.completed ?? (total - remaining.length);
  const preview = remaining
    .slice(0, 4)
    .map((s) => `- [${s.status}] ${s.step}`)
    .join('\n');

  if (String(language || 'zh').toLowerCase().startsWith('en')) {
    return (
      `Your active task plan still has unfinished steps (${completed}/${total} completed):\n` +
      `${preview || '- (remaining steps in update_plan)'}\n` +
      `Continue executing the remaining steps now, or if they are already completed, call update_plan to mark them completed before giving your final answer. Only stop if genuinely blocked by a missing user decision.`
    );
  }
  return (
    `当前任务计划仍有未完成步骤（已完成 ${completed}/${total}）：\n` +
    `${preview || '- （update_plan 中仍有待完成步骤）'}\n` +
    `请立即继续执行剩余步骤；若这些步骤实际上已经完成，请先调用 update_plan 将其全部标为 completed 再给出最终总结。仅在确实遇到需用户拍板的阻塞时才停下。`
  );
}

class ContinuationEngine {
  constructor(options = {}) {
    this.maxTextToolNudges = Math.max(0, Math.min(2, Number(options.maxTextToolNudges ?? 1)));
    this.maxPlanContinues = Math.max(0, Math.min(3, Number(options.maxPlanContinues ?? 2)));
    this.maxIntentContinues = Math.max(0, Math.min(3, Number(options.maxIntentContinues ?? 2)));
    this.maxSemanticRepairs = Math.max(0, Math.min(2, Number(options.maxSemanticRepairs ?? 2)));
    this.maxFirstStepCompactions = Math.max(1, Number(options.maxFirstStepCompactions ?? MAX_FIRST_STEP_COMPACTIONS));
    this.language = options.language || 'zh';

    this.textToolNudges = 0;
    this.planContinues = 0;
    this.intentContinues = 0;
    this.semanticRepairs = 0;
    this.firstStepCompactions = 0;
    this.sawToolCallSinceCompaction = false;
  }

  noteToolRound() {
    this.sawToolCallSinceCompaction = true;
    this.firstStepCompactions = 0;
  }

  noteCompaction({ isFirstStep = false } = {}) {
    if (isFirstStep || !this.sawToolCallSinceCompaction) {
      this.firstStepCompactions += 1;
    } else {
      this.firstStepCompactions = 0;
    }
    this.sawToolCallSinceCompaction = false;
    return {
      overflowBreakerTripped: this.firstStepCompactions >= this.maxFirstStepCompactions,
      firstStepCompactions: this.firstStepCompactions,
    };
  }

  /**
   * Decide whether a zero-tool-call assistant turn should be auto-continued instead of
   * terminating prematurely. Priority order:
   * 1. Semantic post-edit diagnostics failure (real typecheck/lint error in edited files)
   * 2. Plain-text leaked tool call (Crush `textToolCallNudge`)
   * 3. Short intent-only premature stop ("下面修改 xxx：")
   * 4. Unfinished active plan steps (OmO `boulder-state` / `todo-continuation-enforcer`)
   */
  decideBeforeTurnComplete({
    text = '',
    hadToolCalls = false,
    planState = null,
    semanticDiagnostics = '',
    agentMode = 'code',
    userForbidsTesting = false,
    latestUserText = '',
  } = {}) {
    const trimmed = String(text || '').trim();

    // 1. Semantic typecheck/lint failure on edited files (only in code/debug modes, never if user forbade testing)
    if (
      semanticDiagnostics &&
      !userForbidsTesting &&
      agentMode !== 'plan' &&
      this.semanticRepairs < this.maxSemanticRepairs
    ) {
      this.semanticRepairs += 1;
      return {
        shouldContinue: true,
        kind: 'semantic_repair',
        attempt: this.semanticRepairs,
        maxAttempts: this.maxSemanticRepairs,
        prompt:
          String(this.language).toLowerCase().startsWith('en')
            ? `Automated post-edit project verification detected errors in the files you modified:\n\n${semanticDiagnostics}\n\nFix these errors in place and re-verify before finishing.`
            : `自动项目语义检查发现你本次修改的文件存在以下报错：\n\n${semanticDiagnostics}\n\n请原位修复这些错误后再结束交付。`,
      };
    }

    // 2. Model printed a raw tool call as plain text instead of invoking a tool (Crush pattern)
    if (looksLikeTextToolCall(trimmed) && this.textToolNudges < this.maxTextToolNudges) {
      this.textToolNudges += 1;
      return {
        shouldContinue: true,
        kind: 'text_tool_call',
        attempt: this.textToolNudges,
        maxAttempts: this.maxTextToolNudges,
        prompt: String(this.language).toLowerCase().startsWith('en')
          ? TEXT_TOOL_CALL_NUDGE_EN
          : TEXT_TOOL_CALL_NUDGE_ZH,
      };
    }

    // 3. Premature short intent-only announcement right after tool calls
    if (
      hadToolCalls &&
      this.intentContinues < this.maxIntentContinues &&
      isPrematureIntentOnlyStop(trimmed, { hadToolCalls })
    ) {
      this.intentContinues += 1;
      return {
        shouldContinue: true,
        kind: 'premature_intent',
        attempt: this.intentContinues,
        maxAttempts: this.maxIntentContinues,
        prompt: PREMATURE_STOP_CONTINUE_PROMPT,
      };
    }

    // 4. Boulder / Todo continuation enforcer: active plan has incomplete steps.
    // Guard against topic-switch false positives: only enforce when the plan was actively
    // created/updated in this turn, OR the user explicitly asked to continue/resume an
    // existing fresh (non-stale) plan.
    const hasUnfinishedPlan = Boolean(
      planState &&
      planState.hasPlan &&
      !planState.isStale &&
      planState.total > 0 &&
      planState.completed < planState.total
    );
    const planRelevantToTurn = Boolean(
      planState?.updatedInCurrentTurn !== false ||
      USER_CONTINUATION_CUE_RE.test(String(latestUserText || ''))
    );
    if (
      hasUnfinishedPlan &&
      planRelevantToTurn &&
      hadToolCalls &&
      agentMode !== 'plan' &&
      this.planContinues < this.maxPlanContinues &&
      !EXPLICIT_BLOCKER_OR_QUESTION_RE.test(trimmed)
    ) {
      this.planContinues += 1;
      return {
        shouldContinue: true,
        kind: 'unfinished_plan',
        attempt: this.planContinues,
        maxAttempts: this.maxPlanContinues,
        prompt: buildUnfinishedPlanNudge(planState, this.language),
      };
    }

    return { shouldContinue: false, kind: 'none', prompt: '' };
  }
}

module.exports = {
  MAX_FIRST_STEP_COMPACTIONS,
  DEFAULT_PLAN_TTL_MS,
  USER_CONTINUATION_CUE_RE,
  TEXT_TOOL_CALL_NUDGE_ZH,
  TEXT_TOOL_CALL_NUDGE_EN,
  looksLikeTextToolCall,
  getSessionPlansDir,
  getPlanFilePath,
  normalizePlanStep,
  saveSessionPlanSnapshot,
  loadSessionPlanSnapshot,
  formatPlanResumeSummary,
  buildUnfinishedPlanNudge,
  ContinuationEngine,
};
