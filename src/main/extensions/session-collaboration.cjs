'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { permission } = require('./execution-policy.cjs');

const MAX_ACTIVE_COLLABORATORS = 8;
const DEFAULTS = Object.freeze({ maxDepth: 1, maxActive: MAX_ACTIVE_COLLABORATORS, route: null });
const MAX_DEPTH = 8;
const MAX_ACTIVE = 32;
const rootsByAgent = new WeakMap();
const turnModes = new WeakMap();
let settings = DEFAULTS;

function validate(value) {
  if (!value || !Number.isInteger(value.maxDepth) || value.maxDepth < 0 || value.maxDepth > MAX_DEPTH ||
      !Number.isInteger(value.maxActive) || value.maxActive < 1 || value.maxActive > MAX_ACTIVE) {
    throw new Error('无效的子智能体层级或并发上限。');
  }
  let route = null;
  if (value.route != null) {
    const { providerId, model } = value.route;
    if (![providerId, model].every(x => typeof x === 'string' && x.trim().length > 0 && x.length <= 256 && !/[\x00-\x1f\x7f]/.test(x))) {
      throw new Error('无效的子智能体模型。');
    }
    route = Object.freeze({ providerId: providerId.trim(), model: model.trim() });
  }
  return Object.freeze({ maxDepth: value.maxDepth, maxActive: value.maxActive, route });
}

function registerCollaborationSettings(ipcMain, profile) {
  const filename = path.join(profile, 'session-collaboration.json');
  try { settings = validate(JSON.parse(fs.readFileSync(filename, 'utf8'))); }
  catch (error) {
    if (error.code !== 'ENOENT') console.warn('[Collaboration] Could not load preferences:', error.message);
    settings = DEFAULTS;
  }
  ipcMain.handle('dev:collaboration:get', () => settings);
  ipcMain.handle('dev:collaboration:save', (_event, value) => {
    const next = validate(value);
    const temp = `${filename}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(next), { flag: 'wx' });
      fs.renameSync(temp, filename);
    } finally { fs.rmSync(temp, { force: true }); }
    settings = next;
    return settings;
  });
}

function collaborationMode(config) {
  if (!config || config.missionMode || config.workflowBuilderMode || config.teamId || config.teamInstanceId) return 'other';
  const mode = config.sessionMode;
  if (mode && !['normal', 'awareness', 'supervisor'].includes(mode)) return 'other';
  if (['prototype', 'workflow_builder'].includes(config.sessionType)) return 'other';
  return config.supervisorMode || mode === 'supervisor' ? 'on' : 'off';
}

function isActiveTurn(session) {
  return ['running', 'starting'].includes(session?.status);
}

function saveTurnMode(session, previousConfig) {
  if (isActiveTurn(session) && !turnModes.has(session)) {
    turnModes.set(session, collaborationMode(previousConfig));
  }
}

function modeForDispatch(session) {
  return (isActiveTurn(session) ? turnModes.get(session) : undefined) ?? collaborationMode(session?.config);
}

function hasPendingMode(session) {
  return isActiveTurn(session) && modeForDispatch(session) !== collaborationMode(session.config);
}

const turnInstructions = {
  on: '[ShineAI 当前轮设置：已启用子智能体协作（用户手动开启）。可直接调用 spawn_agent 委派任务，无需先执行 list_mcp_servers / search_mcp_tools / list_providers；省略 provider 与 model 自动沿用当前或全局配置，单文件或独立任务也可按需派发。禁止使用引擎内置 Agent 工具替代，遵守权限与并发限制。]',
  off: '[ShineAI 当前轮设置：子智能体协作已关闭。请由当前会话直接完成任务，不要新派发子任务，也不要调用引擎内置子代理；已有任务可以正常回传结果。]',
};

const legacyTurnInstructions = [
  '[ShineAI 当前轮设置：已启用子智能体协作。仅对适合独立并行的任务，根据需要使用 spawn_agent（若工具按需加载，先用 search_mcp_tools 搜索，再调用已注册的工具）。遵守模型、权限和并发限制。]',
  '[ShineAI 当前轮设置：子智能体协作已关闭。不要新派发子任务；已有任务可以正常回传结果。]',
];

const allTurnInstructions = [...Object.values(turnInstructions), ...legacyTurnInstructions];

function liveSessionMode(config) {
  const state = collaborationMode(config);
  if (state === 'on') return 'supervisor';
  if (state === 'off') return 'normal';
  return String(config?.sessionMode || config?.mode || '').trim();
}

function currentPreferences() {
  return settings;
}

function appendCodexSingleTrackFeatures(lines) {
  if (!Array.isArray(lines)) return lines;
  const joined = lines.join('\n');
  if (/^\s*multi_agent\s*=\s*false\b/m.test(joined)) return lines;
  lines.push('', '# ShineAI 单轨子智能体隔离：禁用 Codex 原生 multi_agent', '[features]', 'multi_agent = false');
  return lines;
}

function pendingVersion(config) {
  return config?.collaborationNoticeVersion ?? (config?.collaborationChanged === true ? 'legacy' : undefined);
}

function updateTurnConfig(previous, next) {
  const config = { ...next };
  delete config.collaborationChanged;
  const version = collaborationMode(previous) === collaborationMode(next) ? pendingVersion(previous) : randomUUID();
  if (version) config.collaborationNoticeVersion = version;
  return config;
}

function prepareTurn(session, options, persist, source) {
  const config = session.config;
  const mode = collaborationMode(config);
  turnModes.set(session, mode);
  const version = pendingVersion(config);
  if (!version || config.parentSessionId || mode === 'other') return options;
  const isUserTurn = !source || source === 'user';
  return {
    ...options,
    collaborationInstruction: turnInstructions[mode],
    onCollaborationAccepted() {
      if (!isUserTurn) return;
      const current = session.config;
      if (pendingVersion(current) !== version) return;
      const next = { ...current };
      delete next.collaborationChanged;
      delete next.collaborationNoticeVersion;
      try {
        persist(next);
        session.config = next;
      } catch (error) {
        console.warn('[Collaboration] Could not record turn instruction delivery:', error.message);
      }
    },
  };
}

function modelInput(text, options) {
  return options?.collaborationInstruction ? `${options.collaborationInstruction}\n\n${text}` : text;
}

function modelInstruction(existing, options) {
  return [existing, options?.collaborationInstruction].filter(Boolean).join('\n\n') || undefined;
}

// Read-time compatibility for history written by older builds and provider replay.
function cleanUserMessage(message) {
  if (message?.role !== 'user' || typeof message.content !== 'string') return message;
  let content = message.content;
  while (true) {
    const prefix = allTurnInstructions.find(text => content.startsWith(`${text}\n\n`));
    if (!prefix) break;
    content = content.slice(prefix.length + 2);
  }
  return content === message.content ? message : { ...message, content };
}

function assertModelDelegation(config) {
  if (config?.parentSessionId) throw new Error('子会话请使用受管理的派发入口。');
  if (collaborationMode(config) === 'off') throw new Error('子智能体协作未启用。请点击输入框下方「子智能体」开关或在模型菜单中开启。');
}

function assertLegacyDelegation(config) {
  if (config?.parentSessionId) assertModelDelegation(config);
  if (collaborationMode(config) === 'other') return;
  assertModelDelegation(config);
  throw new Error('请使用 spawn_agent 委派任务，以应用并发上限与结果回传。');
}

function scopeOf(manager, sessionId) {
  const get = id => manager.sessionManager.getSession(id)?.config;
  let id = sessionId;
  let config = get(id);
  if (!config) return null;
  const branch = [config];
  const seen = new Set([id]);
  while (config.parentSessionId) {
    const agent = manager.agents.get(manager.childToAgent.get(id));
    if (!agent || agent.parentSessionId !== config.parentSessionId || collaborationMode(config) === 'other' || seen.has(config.parentSessionId)) return null;
    id = config.parentSessionId;
    seen.add(id);
    config = get(id);
    if (!config) return null;
    branch.push(config);
  }
  return { root: id, mode: modeForDispatch(manager.sessionManager.getSession(id)), depth: branch.length - 1, branch };
}

function checkDispatch(manager, id, modelCall = true) {
  const config = manager.sessionManager.getSession(id)?.config;
  const scope = scopeOf(manager, id);
  if (!scope && modelCall) throw new Error('无法确认子智能体所属的会话。');
  if (!scope) return null;
  if (scope.mode !== 'on') {
    if (scope.mode === 'off' && (modelCall || config?.parentSessionId)) {
      throw new Error('子智能体协作未启用。请点击输入框下方「子智能体」开关或在模型菜单中开启。');
    }
    if (modelCall || config?.parentSessionId) assertModelDelegation(config);
    return null;
  }
  if (scope.depth >= settings.maxDepth) throw new Error(`已达到子智能体层级上限（${settings.maxDepth}）。`);
  return scope;
}

function configureDispatch(options, scope) {
  if (!scope) return;
  if (settings.route) Object.assign(options, settings.route);
  const order = ['manual', 'balanced', 'full_auto'];
  const level = Math.min(order.indexOf(permission(options).permissionMode), ...scope.branch.map(config => order.indexOf(permission(config).permissionMode)));
  options.permissionMode = order[level];
  options.autoAccept = options.permissionMode === 'full_auto';
  options.oneShot = true;
  options.disallowedTools = [...new Set([...(options.disallowedTools ?? []), ...scope.branch.flatMap(config => Array.isArray(config.disallowedTools) ? config.disallowedTools : [])])];
}

function assertRoute(manager, scope, providerId, model) {
  if (!scope) return;
  for (const config of scope.branch) {
    const allowed = manager.isProviderAllowedForSession(providerId, config.allowedAgentProviders);
    if (!allowed.unrestricted && !allowed.allowed) throw new Error('子智能体服务商不在此会话的允许列表中。');
    if (model && Array.isArray(config.allowedAgentModels) && config.allowedAgentModels.length && !config.allowedAgentModels.includes(model)) {
      throw new Error('子智能体模型不在此会话的允许列表中。');
    }
  }
}

function assertTreeCapacity(manager, scope) {
  if (!scope) return;
  const materialized = new Set();
  let count = 0;
  for (const agent of manager.agents.values()) {
    if (!['pending', 'running'].includes(agent.info.status)) continue;
    if ((rootsByAgent.get(agent.info) ?? scopeOf(manager, agent.parentSessionId)?.root) !== scope.root) continue;
    count++;
    materialized.add(`${agent.parentSessionId}::${agent.info.name}`);
  }
  for (const key of manager.inflightSpawns) {
    if (materialized.has(key)) continue;
    const parentId = key.slice(0, key.indexOf('::'));
    if (scopeOf(manager, parentId)?.root === scope.root) count++;
  }
  if (count >= settings.maxActive) throw new Error(`此会话的子智能体树已达到并发上限（${settings.maxActive}）。`);
}

function recordTree(agent, scope) {
  if (scope) rootsByAgent.set(agent, scope.root);
}

module.exports = { DEFAULTS, MAX_DEPTH, MAX_ACTIVE, MAX_ACTIVE_COLLABORATORS, collaborationMode, liveSessionMode,
  currentPreferences, appendCodexSingleTrackFeatures, assertModelDelegation, assertLegacyDelegation, checkDispatch,
  configureDispatch, assertRoute, assertTreeCapacity, recordTree, registerCollaborationSettings, saveTurnMode,
  hasPendingMode, updateTurnConfig, prepareTurn, modelInput, modelInstruction, cleanUserMessage };
