'use strict';

// Explicit Agent Operating Modes (`code` | `plan` | `debug`) + Architect/Editor route state.
// Inspired by:
// - Aider (`--architect` / `--editor-model`): separate high-reasoning planning from fast execution.
// - charmbracelet/crush (`plan.md.tpl` / `coder.md.tpl` + `plan_persistence.go`): distinct prompt &
//   tool surfaces for read-only planning vs full coding.
// - Cline / Roo Code: 1-click mode toggle per session with clear visual feedback.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { loadSessionPlanSnapshot, formatPlanResumeSummary } = require('./continuation-engine.cjs');

const VALID_MODES = new Set(['code', 'plan', 'debug']);
const DEFAULT_MODE = 'code';

const PLAN_PRUNED_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'create_file',
  'delete_file',
  'shineai_write_file',
  'shineai_edit_file',
  'shineai_create_file',
  'shineai_delete_file',
  'write',
  'edit',
  'notebookedit',
]);

let configuredUserDataDir = '';
let broadcastModeChange = null;
let loadedStorePath = '';
let storeCache = { version: 1, draftMode: DEFAULT_MODE, sessions: {}, architectRoute: null };

function normalizeAgentMode(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'architect' || v === 'readonly' || v === 'read_only' || v === 'plan') return 'plan';
  if (v === 'debug' || v === 'diagnose' || v === 'troubleshoot') return 'debug';
  if (VALID_MODES.has(v)) return v;
  return DEFAULT_MODE;
}

function getStorePath(userDataDir) {
  const base = userDataDir || configuredUserDataDir || process.env.SHINEAI_USER_DATA_DIR || process.env.SHINEAI_DEV_USER_DATA_DIR || path.join(os.tmpdir(), 'shineai-dev');
  return path.join(base, 'agent-modes.json');
}

function ensureLoaded(userDataDir) {
  const p = getStorePath(userDataDir);
  if (loadedStorePath === p) return storeCache;
  loadedStorePath = p;
  storeCache = { version: 1, draftMode: DEFAULT_MODE, sessions: {}, architectRoute: null };
  try {
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        storeCache = {
          version: 1,
          draftMode: normalizeAgentMode(parsed.draftMode || DEFAULT_MODE),
          sessions: parsed.sessions && typeof parsed.sessions === 'object' ? { ...parsed.sessions } : {},
          architectRoute: parsed.architectRoute && typeof parsed.architectRoute === 'object' ? parsed.architectRoute : null,
        };
      }
    }
  } catch {
    // Corrupted file falls back cleanly to defaults.
  }
  return storeCache;
}

function persistStore(userDataDir) {
  const p = getStorePath(userDataDir);
  try {
    // Cap stored sessions map to the most recent 400 entries.
    const keys = Object.keys(storeCache.sessions);
    if (keys.length > 400) {
      const drop = keys.slice(0, keys.length - 400);
      for (const k of drop) delete storeCache.sessions[k];
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(storeCache, null, 2), 'utf8');
    fs.renameSync(tmp, p);
  } catch {}
}

function isDraftKey(sessionId) {
  const id = String(sessionId || '').trim();
  return !id || id === '__draft__';
}

function readNativeSessionPlanMode(sessionId) {
  try {
    const sess = globalThis.__shineaiSessionManager?.sessions?.get?.(sessionId);
    return Boolean(sess?.config?.planModeEnabled);
  } catch {
    return false;
  }
}

function getSessionAgentMode(sessionId, { userDataDir, planModeEnabled } = {}) {
  if (planModeEnabled === true) return 'plan';
  const store = ensureLoaded(userDataDir);
  if (isDraftKey(sessionId)) return normalizeAgentMode(store.draftMode || DEFAULT_MODE);
  const id = String(sessionId).trim();
  if (planModeEnabled === undefined && readNativeSessionPlanMode(id)) return 'plan';
  return normalizeAgentMode(store.sessions[id] || DEFAULT_MODE);
}

function setSessionAgentMode(sessionId, rawMode, { userDataDir } = {}) {
  const mode = normalizeAgentMode(rawMode);
  const store = ensureLoaded(userDataDir);
  if (isDraftKey(sessionId)) {
    store.draftMode = mode;
    persistStore(userDataDir);
    const payload = { sessionId: '__draft__', mode, updatedAt: Date.now() };
    try { broadcastModeChange?.(payload); } catch {}
    return { ok: true, ...payload };
  }
  const id = String(sessionId).trim();
  if (mode === DEFAULT_MODE) {
    delete store.sessions[id];
  } else {
    store.sessions[id] = mode;
  }
  persistStore(userDataDir);
  const payload = { sessionId: id, mode, updatedAt: Date.now() };
  try { broadcastModeChange?.(payload); } catch {}
  return { ok: true, ...payload };
}

/**
 * When a brand-new session starts after the user toggled a non-default mode on the Draft
 * composer, bind that mode onto the new sessionId and reset draftMode back to default.
 */
function adoptDraftModeForSession(sessionId, { userDataDir } = {}) {
  if (isDraftKey(sessionId)) return DEFAULT_MODE;
  const id = String(sessionId).trim();
  const store = ensureLoaded(userDataDir);
  if (store.sessions[id]) return normalizeAgentMode(store.sessions[id]);
  const pending = normalizeAgentMode(store.draftMode || DEFAULT_MODE);
  if (pending !== DEFAULT_MODE) {
    store.sessions[id] = pending;
    store.draftMode = DEFAULT_MODE;
    persistStore(userDataDir);
    try {
      broadcastModeChange?.({ sessionId: id, mode: pending, updatedAt: Date.now() });
      broadcastModeChange?.({ sessionId: '__draft__', mode: DEFAULT_MODE, updatedAt: Date.now() });
    } catch {}
    return pending;
  }
  return DEFAULT_MODE;
}

function getArchitectRoute({ userDataDir } = {}) {
  const store = ensureLoaded(userDataDir);
  return store.architectRoute || null;
}

function setArchitectRoute(route, { userDataDir } = {}) {
  const store = ensureLoaded(userDataDir);
  if (!route || !route.providerId) {
    store.architectRoute = null;
  } else {
    store.architectRoute = {
      providerId: String(route.providerId).trim(),
      model: String(route.model || '').trim(),
    };
  }
  persistStore(userDataDir);
  return { ok: true, architectRoute: store.architectRoute };
}

/**
 * Hard-prune mutating file tools at the protocol schema level in `plan` mode so models
 * never waste tool calls attempting edits while in read-only Architect/Plan mode.
 */
function filterToolDefinitionsForMode(toolDefs, agentMode) {
  if (!Array.isArray(toolDefs)) return [];
  const mode = normalizeAgentMode(agentMode);
  if (mode !== 'plan') return toolDefs;
  return toolDefs.filter((def) => {
    const rawName = String(def?.name || def?.function?.name || '').trim();
    const base = rawName.split('__').pop().toLowerCase();
    return !PLAN_PRUNED_TOOLS.has(base);
  });
}

function buildModePromptSection(agentMode, { language = 'zh', sessionId = '', userDataDir, adapterType = '', providerId = '' } = {}) {
  const mode = normalizeAgentMode(agentMode);
  const en = String(language || 'zh').toLowerCase().startsWith('en');
  const isClaudeSdk =
    String(adapterType || '').trim().toLowerCase() === 'claude-sdk' ||
    String(providerId || '').trim().toLowerCase() === 'claude-code';
  const planSnap = sessionId ? loadSessionPlanSnapshot(sessionId, userDataDir) : null;
  const planSummary = planSnap ? formatPlanResumeSummary(planSnap) : '';

  if (mode === 'plan') {
    const readTools = isClaudeSdk
      ? '`Read`, `Grep`, `Glob`'
      : '`repo_map`, `read_file`, `grep`, `glob`';
    const readToolsZh = isClaudeSdk
      ? '`Read`、`Grep`、`Glob`'
      : '`repo_map`、`read_file`、`grep`、`glob`';
    const planTool = isClaudeSdk ? '`TodoWrite` / `TaskCreate`' : '`update_plan`';
    const body = en
      ? [
          'Active mode: **Plan / Architect (Read-Only)**.',
          '- Do NOT modify repository files or run mutating shell commands.',
          `- Explore the codebase first (${readTools}), analyze root causes and trade-offs, and produce a clear, concrete step-by-step implementation plan.`,
          `- Record the executable checklist via ${planTool} (steps persist across compaction and carry directly into Code mode).`,
          '- End with key decisions, touched file paths, verification strategy, and invite the user to switch to **Code** mode to execute.',
        ].join('\n')
      : [
          '当前工作模式：**规划模式（Plan / 只读架构）**。',
          '- 严禁修改项目代码文件或执行写操作/安装类 Shell 命令。',
          `- 先充分只读调研（优先 ${readToolsZh}），厘清架构影响、边界与风险。`,
          `- 用 ${planTool} 沉淀清晰可执行的分步清单（会自动落盘持久化，切回「执行模式」时无缝衔接）。`,
          '- 结尾列出待改动文件清单、关键取舍与验收方法，提醒用户确认后切到「执行模式」落地。',
        ].join('\n');
    return planSummary ? `${body}\n\n${planSummary}` : body;
  }

  if (mode === 'debug') {
    const body = en
      ? [
          'Active mode: **Debug (Root-Cause Diagnostic)**.',
          '- Follow strict scientific debugging: **Reproduce → Inspect logs/state → Form falsifiable hypothesis → Minimal targeted fix → Verify regression**.',
          '- Never apply shotgun edits before confirming the root cause with evidence (stack trace, failing assertion, or concrete log output).',
          '- Keep changes surgical and report the exact root cause + before/after verification proof.',
        ].join('\n')
      : [
          '当前工作模式：**排障模式（Debug / 根因诊断）**。',
          '- 严格遵循科学排障闭环：**复现现象 → 收集日志/状态证据 → 提出可证伪假设 → 最小根因修复 → 回归验证**。',
          '- 未拿到确凿证据（报错堆栈、日志、最小复现）前不要盲改代码或同时改多处碰运气。',
          '- 修复保持外科手术式精准，结尾给出明确根因分析与修复前后验证依据。',
        ].join('\n');
    return planSummary ? `${body}\n\n${planSummary}` : body;
  }

  // Default `code` mode: only inject persisted unfinished plan if handing off from Plan mode / compaction.
  if (planSummary) {
    return en
      ? `Active mode: **Code (Execution)**.\nResuming persisted plan:\n${planSummary}`
      : `当前工作模式：**执行模式（Code）**。\n衔接已持久化任务计划：\n${planSummary}`;
  }
  return '';
}

function registerAgentModesIpc({ ipcMain, BrowserWindow, config } = {}) {
  if (config?.userData) configuredUserDataDir = config.userData;
  broadcastModeChange = (payload) => {
    try {
      const wins = BrowserWindow?.getAllWindows?.() || [];
      for (const w of wins) {
        if (!w.isDestroyed()) w.webContents.send('dev:agent-mode:changed', payload);
      }
    } catch {}
  };

  ipcMain.handle('dev:agent-mode:get', async (_event, params = {}) => {
    const sessionId = String(params?.sessionId || '').trim();
    const mode = getSessionAgentMode(sessionId);
    const plan = sessionId ? loadSessionPlanSnapshot(sessionId, configuredUserDataDir) : null;
    return {
      ok: true,
      sessionId,
      mode,
      architectRoute: getArchitectRoute(),
      plan,
    };
  });

  ipcMain.handle('dev:agent-mode:set', async (_event, params = {}) => {
    const sessionId = String(params?.sessionId || '').trim();
    const mode = params?.mode;
    return setSessionAgentMode(sessionId, mode);
  });

  ipcMain.handle('dev:agent-mode:set-architect-route', async (_event, params = {}) => {
    return setArchitectRoute(params?.route || null);
  });
}

module.exports = {
  VALID_MODES,
  DEFAULT_MODE,
  PLAN_PRUNED_TOOLS,
  normalizeAgentMode,
  getSessionAgentMode,
  setSessionAgentMode,
  adoptDraftModeForSession,
  getArchitectRoute,
  setArchitectRoute,
  filterToolDefinitionsForMode,
  buildModePromptSection,
  registerAgentModesIpc,
};
