'use strict';

// Real-time task progress tracking and unconfigured media MCP gating:
// 1. PlanProgressTracker: keeps OpenAiApiAdapter's `update_plan` checklist alive during
//    long multi-step coding turns by injecting a lightweight context-only reminder when
//    the model has made substantial progress without checking off completed steps.
// 2. ClaudeTaskTracker: bridges Claude Code SDK v2 incremental `TaskCreate` / `TaskUpdate`
//    calls (alongside legacy `TodoWrite`) into ShineAI's `session-todos-update` stream so
//    Claude Code sessions display live task progress just like OpenAI and Codex.
// 3. isUnconfiguredRelayMcp: hides `relay-image` / `relay-video` from MCP gateways and
//    system prompt tool lists until the user explicitly configures them in Settings.

const { parseToolArgumentsJson } = require('./tool-json-repair.cjs');
const {
  normalizePlanStep,
  saveSessionPlanSnapshot,
  loadSessionPlanSnapshot,
  formatPlanResumeSummary,
} = require('./continuation-engine.cjs');

const PLAN_TOOL_NAMES = new Set(['update_plan', 'todo_write', 'todowrite', 'todo-write']);
const SUBSTANTIAL_WORK_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'create_file',
  'delete_file',
  'bash',
  'shell',
  'run_command',
  'call_mcp_tool',
  'shineai_write_file',
  'shineai_edit_file',
  'shineai_create_file',
]);

function normalizeStepStatus(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'completed' || s === 'done' || s === 'finished') return 'completed';
  if (s === 'in_progress' || s === 'inprogress' || s === 'running' || s === 'active' || s === 'current' || s === 'doing') {
    return 'in_progress';
  }
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  if (s === 'deleted' || s === 'removed') return 'deleted';
  return 'pending';
}

function parsePlanArgs(rawArgs) {
  let obj = rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      obj = parseToolArgumentsJson(rawArgs);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const rows = [obj.steps, obj.plan, obj.plan?.steps, obj.todos, obj.items].find(Array.isArray);
  if (!rows) return null;
  let total = 0;
  let completed = 0;
  let inProgress = 0;
  const steps = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const norm = normalizePlanStep(row, i);
    if (!norm) continue;
    steps.push(norm);
    total += 1;
    if (norm.status === 'completed' || norm.status === 'cancelled') completed += 1;
    else if (norm.status === 'in_progress') inProgress += 1;
  }
  const explanation = typeof obj.explanation === 'string' ? obj.explanation.trim() : '';
  return { total, completed, inProgress, steps, explanation };
}

class PlanProgressTracker {
  constructor(options = {}) {
    this.syncInterval = Math.max(3, Number(options.syncInterval) || 6);
    this.createThreshold = Math.max(2, Number(options.createThreshold) || 4);
    this.maxNudges = Math.max(1, Number(options.maxNudges) || 5);
    this.sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
    this.workspaceRoot = typeof options.workspaceRoot === 'string' ? options.workspaceRoot.trim() : '';
    this.userDataDir = options.userDataDir;
    this.maxPlanAgeMs = options.maxPlanAgeMs;
    this.nowFn = typeof options.now === 'function' ? options.now : null;
    this.hasPlan = false;
    this.total = 0;
    this.completed = 0;
    this.inProgress = 0;
    this.steps = [];
    this.explanation = '';
    this.updatedInCurrentTurn = false;
    this.isStale = false;
    this.actionsSinceUpdate = 0;
    this.substantialWorkCount = 0;
    this.nudgesSent = 0;
    this.createNudged = false;

    if (this.sessionId && options.hydrateFromDisk !== false) {
      this._hydrateFromDisk();
    }
  }

  _hydrateFromDisk() {
    const snap = loadSessionPlanSnapshot(this.sessionId, this.userDataDir, {
      maxAgeMs: this.maxPlanAgeMs,
      now: this.nowFn ? this.nowFn() : Date.now(),
    });
    if (!snap || !Array.isArray(snap.steps) || snap.steps.length === 0) return;
    if (snap.isStale) {
      this.isStale = true;
      return;
    }
    const total = snap.steps.length;
    const completed = snap.steps.filter((s) => s.status === 'completed' || s.status === 'cancelled').length;
    const inProgress = snap.steps.filter((s) => s.status === 'in_progress').length;
    // Only revive an active unfinished fresh plan so finished or stale plans don't leak into new tasks.
    if (completed < total) {
      this.hasPlan = true;
      this.total = total;
      this.completed = completed;
      this.inProgress = inProgress;
      this.steps = snap.steps;
      this.explanation = snap.explanation || '';
      this.updatedInCurrentTurn = false;
      this.isStale = false;
    }
  }

  getState() {
    return {
      hasPlan: this.hasPlan,
      total: this.total,
      completed: this.completed,
      inProgress: this.inProgress,
      steps: this.steps.slice(),
      explanation: this.explanation,
      updatedInCurrentTurn: this.updatedInCurrentTurn,
      isStale: this.isStale,
    };
  }

  getCompactionResumeHint() {
    if (!this.hasPlan || this.completed >= this.total || this.steps.length === 0) return '';
    return formatPlanResumeSummary({ steps: this.steps });
  }

  observeBatch(results) {
    if (!Array.isArray(results) || results.length === 0) return '';

    let sawPlanUpdate = false;
    let nonPlanCount = 0;
    let batchSubstantial = 0;

    for (const item of results) {
      if (!item) continue;
      const baseName = String(item.toolName || '').trim().split('__').pop().toLowerCase();
      if (PLAN_TOOL_NAMES.has(baseName)) {
        if (!item.isError) {
          const parsed = parsePlanArgs(item.toolCall?.function?.arguments ?? item.toolInput);
          if (parsed && parsed.total > 0) {
            this.hasPlan = true;
            this.total = parsed.total;
            this.completed = parsed.completed;
            this.inProgress = parsed.inProgress;
            this.steps = parsed.steps;
            this.explanation = parsed.explanation || '';
            this.updatedInCurrentTurn = true;
            this.isStale = false;
            this.actionsSinceUpdate = 0;
            sawPlanUpdate = true;
            if (this.sessionId) {
              saveSessionPlanSnapshot({
                sessionId: this.sessionId,
                steps: parsed.steps,
                workspaceRoot: this.workspaceRoot,
                explanation: this.explanation,
                userDataDir: this.userDataDir,
              });
            }
          }
        }
        continue;
      }
      nonPlanCount += 1;
      if (SUBSTANTIAL_WORK_TOOLS.has(baseName)) {
        batchSubstantial += 1;
      }
    }

    if (sawPlanUpdate) return '';

    // Cap per-batch credit so a single parallel read fan-out does not count as 10 sequential milestones.
    this.actionsSinceUpdate += Math.min(3, nonPlanCount);
    this.substantialWorkCount += Math.min(2, batchSubstantial);

    if (this.nudgesSent >= this.maxNudges) return '';

    if (this.hasPlan && this.total > 0 && this.completed < this.total) {
      if (this.actionsSinceUpdate >= this.syncInterval) {
        this.actionsSinceUpdate = 0;
        this.nudgesSent += 1;
        return `[进度同步提醒：当前任务进度仍停留在 ${this.completed}/${this.total}，但你已推进了多步操作。若已有阶段完成，请顺手调用 update_plan 把已完成步骤标为 completed、当前步骤标为 in_progress，让用户实时看到进度。]`;
      }
      return '';
    }

    if (!this.hasPlan && !this.createNudged && this.substantialWorkCount >= this.createThreshold) {
      this.createNudged = true;
      this.actionsSinceUpdate = 0;
      this.nudgesSent += 1;
      return '[任务进度提醒：当前任务已进入多步骤实施阶段，建议顺手调用 update_plan 列出 3-6 个核心步骤（已完成标 completed、当前标 in_progress），并在推进时实时更新进度。]';
    }

    return '';
  }
}

class ClaudeTaskTracker {
  constructor() {
    this.sessions = new Map();
  }

  _getSession(sessionId) {
    let state = this.sessions.get(sessionId);
    if (!state) {
      state = { tasks: new Map(), nextId: 1 };
      this.sessions.set(sessionId, state);
    }
    return state;
  }

  clearSession(sessionId) {
    this.sessions.delete(sessionId);
  }

  handleToolUse(sessionId, toolName, input) {
    if (!sessionId || typeof toolName !== 'string') return null;
    const base = toolName.split('__').pop();
    const obj = input && typeof input === 'object' ? input : {};

    if (base === 'TodoWrite' || base === 'todo_write') {
      // TodoWrite replaces the full checklist authoritatively, so drop incremental TaskCreate state.
      this.sessions.delete(sessionId);
      return null;
    }

    if (base === 'TaskCreate') {
      const label = [obj.subject, obj.title, obj.content, obj.description, obj.activeForm]
        .find((v) => typeof v === 'string' && v.trim());
      if (!label) return null;
      const state = this._getSession(sessionId);
      const rawId = obj.taskId ?? obj.id;
      const id = rawId != null && String(rawId).trim() ? String(rawId).trim() : String(state.nextId++);
      const numId = Number(id);
      if (Number.isInteger(numId) && numId >= state.nextId) state.nextId = numId + 1;
      const status = normalizeStepStatus(obj.status || 'pending');
      const activeForm = typeof obj.activeForm === 'string' && obj.activeForm.trim() ? obj.activeForm.trim() : undefined;
      state.tasks.set(id, {
        id,
        content: label.trim(),
        ...(activeForm && activeForm !== label.trim() ? { activeForm } : {}),
        status: status === 'deleted' ? 'pending' : status,
      });
      return this._snapshot(sessionId, state);
    }

    if (base === 'TaskUpdate') {
      const state = this._getSession(sessionId);
      const rawId = obj.taskId ?? obj.id;
      const id = rawId != null ? String(rawId).trim() : '';
      if (!id) return null;
      const existing = state.tasks.get(id);
      const nextStatus = obj.status != null ? normalizeStepStatus(obj.status) : (existing?.status || 'pending');
      if (nextStatus === 'deleted') {
        state.tasks.delete(id);
        return this._snapshot(sessionId, state);
      }
      const label = [obj.subject, obj.title, obj.content, obj.description]
        .find((v) => typeof v === 'string' && v.trim()) || existing?.content;
      if (!label) return null;
      const activeForm = typeof obj.activeForm === 'string' && obj.activeForm.trim()
        ? obj.activeForm.trim()
        : existing?.activeForm;
      state.tasks.set(id, {
        id,
        content: label.trim(),
        ...(activeForm && activeForm !== label.trim() ? { activeForm } : {}),
        status: nextStatus,
      });
      return this._snapshot(sessionId, state);
    }

    return null;
  }

  _snapshot(sessionId, state) {
    const items = [...state.tasks.values()].map((t) => ({
      content: t.content,
      ...(t.activeForm ? { activeForm: t.activeForm } : {}),
      status: t.status,
    }));
    return {
      sessionId,
      source: 'claude-task',
      items,
      updatedAt: Date.now(),
    };
  }
}

function isUnconfiguredRelayMcp(serverId, appSettings, relayImageMod, relayVideoMod) {
  if (serverId === 'relay-image') {
    try {
      return !(relayImageMod && typeof relayImageMod.resolveRelayImageConfig === 'function'
        && relayImageMod.resolveRelayImageConfig(appSettings));
    } catch {
      return true;
    }
  }
  if (serverId === 'relay-video') {
    try {
      return !(relayVideoMod && typeof relayVideoMod.resolveRelayVideoConfig === 'function'
        && relayVideoMod.resolveRelayVideoConfig(appSettings));
    } catch {
      return true;
    }
  }
  return false;
}

const sharedClaudeTaskTracker = new ClaudeTaskTracker();

module.exports = {
  PlanProgressTracker,
  ClaudeTaskTracker,
  sharedClaudeTaskTracker,
  isUnconfiguredRelayMcp,
  normalizeStepStatus,
  parsePlanArgs,
};
