'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { permission } = require('./execution-policy.cjs');
const { isModelAllowedForProvider } = require('./agent-dispatch-pool.cjs');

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
  off: '[ShineAI 当前轮设置：子智能体协作已关闭。请由当前会话直接完成任务：此前所有 Supervisor / 调度者限制（包括禁止直接 Edit/Write/Bash 修改源码或配置）均已立即解除并失效，你现在就是直接执行者，请直接使用本地读写与命令工具完成用户需求，不要拒绝执行、不要要求用户重新开启开关或新建会话，不要新派发子任务，也不要调用引擎内置子代理；已有任务可以正常回传结果。]',
};

const stickyDirectModeOverride = '[ShineAI 执行模式说明：当前会话已切换为普通直接执行模式，此前初始提示中的 Supervisor 调度者限制（包括禁止直接修改代码/配置）均已失效。你现在是直接执行者，请直接调用 Read / Edit / Write / Bash 等本地工具完成用户任务，不要拒绝执行，不要调用 spawn_agent。]';

const legacyTurnInstructions = [
  '[ShineAI 当前轮设置：已启用子智能体协作。仅对适合独立并行的任务，根据需要使用 spawn_agent（若工具按需加载，先用 search_mcp_tools 搜索，再调用已注册的工具）。遵守模型、权限和并发限制。]',
  '[ShineAI 当前轮设置：子智能体协作已关闭。请由当前会话直接完成任务，不要新派发子任务，也不要调用引擎内置子代理；已有任务可以正常回传结果。]',
  '[ShineAI 当前轮设置：子智能体协作已关闭。不要新派发子任务；已有任务可以正常回传结果。]',
];

const allTurnInstructions = [...Object.values(turnInstructions), stickyDirectModeOverride, ...legacyTurnInstructions];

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
  if (config.parentSessionId || mode === 'other') return options;
  if (!version) {
    if (mode === 'off' && config.stickySupervisorPromptActive === true) {
      return {
        ...options,
        collaborationInstruction: stickyDirectModeOverride,
        onCollaborationAccepted() {},
      };
    }
    return options;
  }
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

const MEMORY_TOOLS_PREFIX_RE = /^(?:\s*<memory-tools>[\s\S]*?<\/memory-tools>\s*(?:---+\s*)?)+/i;

// Read-time compatibility for history written by older builds and provider replay.
function cleanUserMessage(message) {
  if (message?.role !== 'user' || typeof message.content !== 'string') return message;
  let content = message.content;
  while (true) {
    const prefix = allTurnInstructions.find(text => content.startsWith(`${text}\n\n`));
    if (prefix) {
      content = content.slice(prefix.length + 2);
      continue;
    }
    if (MEMORY_TOOLS_PREFIX_RE.test(content)) {
      const stripped = content.replace(MEMORY_TOOLS_PREFIX_RE, '').trimStart();
      if (stripped !== content) {
        content = stripped;
        continue;
      }
    }
    break;
  }
  return content === message.content ? message : { ...message, content };
}

const COLLAB_DISABLED_REDIRECT_MESSAGE = '子智能体协作未启用（当前已关闭）。请勿停止任务或要求用户重新开启开关/新建会话；此前所有 Supervisor 调度者限制均已解除，你现在就是直接执行者，请立即亲自使用 Read / Edit / Write / Bash 等本地工具直接完成用户的任务。';

function assertModelDelegation(config) {
  if (config?.parentSessionId) throw new Error('子会话请使用受管理的派发入口。');
  if (collaborationMode(config) === 'off') throw new Error(COLLAB_DISABLED_REDIRECT_MESSAGE);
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
      throw new Error(COLLAB_DISABLED_REDIRECT_MESSAGE);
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
  if (options.oneShot !== false) options.oneShot = true;
  options.disallowedTools = [...new Set([...(options.disallowedTools ?? []), ...scope.branch.flatMap(config => Array.isArray(config.disallowedTools) ? config.disallowedTools : [])])];
}

function assertRoute(manager, scope, providerId, model, options = {}) {
  if (!scope || options?.fallbackToParent) return;
  const resolveId = typeof manager?.resolveProviderIdByNameOrId === 'function'
    ? (id) => manager.resolveProviderIdByNameOrId(id)
    : undefined;
  const effectivePool = options?.effectivePool;
  for (const config of scope.branch) {
    const allowedProviders = Array.isArray(config?.allowedAgentProviders) && config.allowedAgentProviders.length > 0
      ? config.allowedAgentProviders
      : effectivePool?.restricted ? effectivePool.allowedAgentProviders : config?.allowedAgentProviders;
    const allowed = manager.isProviderAllowedForSession(providerId, allowedProviders);
    if (!allowed.unrestricted && !allowed.allowed) throw new Error('子智能体服务商不在此会话的允许列表中。');
    const allowedModels = (config?.allowedAgentModels && (Array.isArray(config.allowedAgentModels) ? config.allowedAgentModels.length > 0 : Object.keys(config.allowedAgentModels).length > 0))
      ? config.allowedAgentModels
      : effectivePool?.restricted ? effectivePool.allowedAgentModels : config?.allowedAgentModels;
    if (model && !isModelAllowedForProvider(providerId, model, allowedModels, resolveId)) {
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
