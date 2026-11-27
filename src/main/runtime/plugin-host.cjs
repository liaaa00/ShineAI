'use strict';
// 插件宿主（P0）：把 cordis 装进主进程，作为"一切插件化"的底座。
//
// 设计边界（刻意保守）：
//   1. **默认不接管任何现有功能**。宿主只提供 ctx 与基础服务，加载 src/main/plugins/*.mjs；
//      64 个旧 extension 仍由 bootstrap 原样注册。宿主挂了不影响应用启动。
//   2. 内核 → 插件的方向只有一个：内核通过 `provide` 暴露服务，插件用 `inject` 等它就绪。
//      插件绝不允许 require 内核内部符号（否则插件化就退化成再 import 一遍压缩产物）。
//   3. 每个插件都可能被卸载重载，所以它注册的一切必须走 `ctx.effect()` 的 disposer。
//
// cordis 用 vendored 副本（src/main/vendor/cordis，MIT，4.1.0），不从 node_modules 解析：
// 根 node_modules 是发布快照，不能往里面装东西。
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

// vendored 布局刻意用 node_modules 形状：cordis 的 lib 里有裸 specifier（@deepseek-ai/cosmokit），
// Node 的 ESM 解析会从 vendor/ 往上找，所以放在 vendor/node_modules/ 下才能解析。
const CORDIS_ENTRY = path.join(__dirname, '../vendor/node_modules/@deepseek-ai/cordis/lib/index.js');
const PLUGIN_DIR = path.join(__dirname, '../plugins');

/** 宿主暴露给插件的基础服务名。加服务要改这里，不能各插件自己造名字。 */
const BASE_SERVICES = ['app', 'ipc', 'paths', 'log', 'sessions', 'team', 'appearance', 'mcp'];

/**
 * 统一调用底层管理器方法，明确区分：
 *   - unavailable：管理器尚未就绪
 *   - unsupported：管理器已就绪但不支持该方法
 *   - ok：调用已发出（异步返回则解析后包装）
 *   - error：底层方法抛错
 */
function invokeManager(getManager, method, args) {
  const target = getManager();
  if (!target) return { ok: false, status: 'unavailable', method, error: 'manager-not-ready' };
  if (typeof target[method] !== 'function') return { ok: false, status: 'unsupported', method, error: 'method-unsupported' };
  try {
    const value = target[method](...args);
    if (value && typeof value.then === 'function') {
      return value.then(
        (resolved) => ({ ok: true, status: 'ok', method, value: resolved }),
        (error) => ({ ok: false, status: 'error', method, error: error instanceof Error ? error.message : String(error) }),
      );
    }
    return { ok: true, status: 'ok', method, value };
  } catch (error) {
    return { ok: false, status: 'error', method, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 会话服务：包住压缩产物里的 sessionManager（由 scripts/patch-session-service.mjs 注入到全局）。
 * 插件只认这个门面，不认识 sessionManager 的内部结构；管理器不在时服务仍然存在，只是 available=false。
 */
function createSessionsService() {
  const manager = () => globalThis.__shineaiSessionManager ?? null;
  /** 兼容旧调用的直接转发。需要区分“未就绪 / 不支持 / 成功返回 undefined”时请用 invoke()。 */
  const call = (name, ...args) => {
    const target = manager();
    if (!target || typeof target[name] !== 'function') return undefined;
    return target[name](...args);
  };
  return {
    get available() {
      return Boolean(manager());
    },
    get status() {
      return manager() ? 'ready' : 'unavailable';
    },
    supports(method) {
      const target = manager();
      return Boolean(target && typeof target[method] === 'function');
    },
    invoke(method, ...args) {
      return invokeManager(manager, method, args);
    },
    list() {
      const target = manager();
      if (!target?.sessions) return [];
      try {
        return [...target.sessions.values()].map((session) => ({
          id: session?.id,
          name: session?.name,
          status: session?.status,
          providerId: session?.config?.providerId,
          workingDirectory: session?.config?.workingDirectory,
        }));
      } catch {
        return [];
      }
    },
    get(sessionId) {
      return manager()?.sessions?.get?.(sessionId) ?? null;
    },
    conversation(sessionId) {
      try {
        return manager()?.getConversation?.(sessionId) ?? [];
      } catch {
        return [];
      }
    },
    /**
     * 等句柄出现（压缩产物的异步初始化晚于插件加载，会有一小段空窗）。
     * 插件拿会话前先 await 它，避免在空窗期读到“未就绪”就下结论。
     */
    whenAvailable({ timeoutMs = 15000, intervalMs = 100 } = {}) {
      if (manager()) return Promise.resolve(true);
      return new Promise((resolve) => {
        const deadline = Date.now() + timeoutMs;
        const timer = setInterval(() => {
          if (manager()) {
            clearInterval(timer);
            resolve(true);
          } else if (Date.now() > deadline) {
            clearInterval(timer);
            resolve(false);
          }
        }, intervalMs);
        timer.unref?.();
      });
    },
    // ---- 写能力（方法名来自运行时枚举，见 docs §14）----
    /** 建会话。config 与 session:create 通道同构。 */
    create: (config) => call('createSession', config),
    createStandalone: (config) => call('create_standalone_session', config),
    resumeLast: () => call('resume_last_session'),
    send: (sessionId, text, options) => call('sendMessage', sessionId, text, options),
    sendInput: (sessionId, payload) => call('sendInput', sessionId, payload),
    abort: (sessionId) => call('abortSession', sessionId),
    terminate: (sessionId) => call('terminateSession', sessionId),
    rename: (sessionId, name) => call('updateSessionName', sessionId, name),
    setPermissionMode: (sessionId, mode) => call('updateSessionPermissionMode', sessionId, mode),
    /** 写能力是否可用（管理器在且方法齐）。 */
    get writable() {
      const target = manager();
      return Boolean(target && typeof target.createSession === 'function' && typeof target.sendMessage === 'function');
    },
    /** 给插件用的原始句柄；只在确实需要管理器专有能力时使用。 */
    raw() {
      return manager();
    },
  };
}

/**
 * 禁用名单有两个来源，取并集：
 *   - 环境变量 SHINEAI_PLUGINS_DISABLED=resident,image（临时排查用）
 *   - plugins.json（长期开关，设置页以后读写它）：{ "disabled": ["resident"] }
 */
function parseDisabled(env, dir = PLUGIN_DIR) {
  const ids = new Set();
  const raw = String(env.SHINEAI_PLUGINS_DISABLED ?? '').trim();
  if (raw) for (const name of raw.split(',')) if (name.trim()) ids.add(name.trim());
  try {
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'plugins.json'), 'utf8'));
    for (const name of Array.isArray(config?.disabled) ? config.disabled : []) {
      if (typeof name === 'string' && name.trim()) ids.add(name.trim());
    }
  } catch { /* 没有配置文件或格式不对：等同于"没有禁用项" */ }
  return ids;
}

let host = null;

function listPluginFiles(dir = PLUGIN_DIR) {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.mjs'))
      .sort()
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

/**
 * 团队服务：包住压缩产物里的 teamManager（同样来自注入的 app 上下文）。
 * 方法白名单是按真实原型方法挑的（见 docs 里的枚举记录），没有逐个转发 60 个 ——
 * 只暴露"读"全量 + "写"最常用的那几个，其余需要时再逐个加，避免一次开太大口子。
 */
function createTeamService() {
  const manager = () => globalThis.__shineaiAppContext?.teamManager ?? null;
  const call = (name, ...args) => {
    const target = manager();
    if (!target || typeof target[name] !== 'function') return undefined;
    return target[name](...args);
  };
  return {
    get available() {
      return Boolean(manager());
    },
    get status() {
      return manager() ? 'ready' : 'unavailable';
    },
    supports(method) {
      const target = manager();
      return Boolean(target && typeof target[method] === 'function');
    },
    invoke(method, ...args) {
      return invokeManager(manager, method, args);
    },
    whenAvailable({ timeoutMs = 15000, intervalMs = 100 } = {}) {
      if (manager()) return Promise.resolve(true);
      return new Promise((resolve) => {
        const deadline = Date.now() + timeoutMs;
        const timer = setInterval(() => {
          if (manager()) { clearInterval(timer); resolve(true); }
          else if (Date.now() > deadline) { clearInterval(timer); resolve(false); }
        }, intervalMs);
        timer.unref?.();
      });
    },
    // ---- 读 ----
    definitions: () => call('getAllTeamDefinitions') ?? [],
    definition: (id) => call('getTeamDefinition', id),
    instance: (id) => call('getTeamInstance', id),
    tasks: (instanceId) => call('getTasks', instanceId) ?? [],
    claimableTasks: (instanceId) => call('getClaimableTasks', instanceId) ?? [],
    messages: (instanceId) => call('getMessages', instanceId) ?? [],
    memberSessions: (instanceId) => call('getMemberSessions', instanceId) ?? [],
    idleStates: () => call('getIdleStates') ?? {},
    snapshots: (instanceId) => call('getMemberSnapshots', instanceId) ?? [],
    productivity: (instanceId) => call('getProductivitySnapshot', instanceId),
    goalSummaries: (instanceId) => call('getGoalSummaries', instanceId) ?? [],
    // ---- 写（都从 IPC 同源调用，行为与界面按钮一致）----
    start: (config) => call('startTeam', config),
    stop: (instanceId, reason) => call('stopTeam', instanceId, reason),
    interrupt: (instanceId, reason) => call('interruptTeam', instanceId, reason),
    resume: (instanceId) => call('resumeTeam', instanceId),
    createTask: (instanceId, task) => call('createTask', instanceId, task),
    claimTask: (taskId, memberId) => call('claimTask', taskId, memberId),
    completeTask: (taskId, memberId, payload) => call('completeTask', taskId, memberId, payload),
    sendToRole: (instanceId, role, text) => call('sendToRole', instanceId, role, text),
    broadcast: (instanceId, text) => call('broadcastToTeam', instanceId, text),
    raw: () => manager(),
  };
}

/**
 * 外观服务：纯函数门面，直接转发 appearance.cjs 的 normalize/defaults/sniff/rangeFor。
 * 这一层没有任何状态，所以在插件里可以随便用，也不需要 whenAvailable。
 */
function createAppearanceService() {
  const load = () => {
    try { return require('../extensions/appearance.cjs'); } catch { return null; }
  };
  const call = (name, ...args) => {
    const mod = load();
    if (!mod || typeof mod[name] !== 'function') return undefined;
    return mod[name](...args);
  };
  return {
    get available() { return Boolean(load()); },
    defaults: () => call('defaults'),
    textDefaults: () => call('textDefaults'),
    normalize: (input) => call('normalize', input),
    sniff: (header, extension) => call('sniff', header, extension),
    rangeFor: (text) => call('rangeFor', text),
  };
}

/**
 * MCP 服务：只读列表 + 探测入口。
 * 数据来源是压缩产物里的 database.getAllMcps()（注入的 app 上下文），不自己读库。
 */
function createMcpService() {
  const database = () => globalThis.__shineaiAppContext?.database ?? null;
  return {
    get available() { return Boolean(database()); },
    list() {
      try { return database()?.getAllMcps?.() ?? []; } catch { return []; }
    },
    probe(command, args, env) {
      try { return require('../extensions/mcp-probe.cjs').probeMcp(command, args, env); } catch { return undefined; }
    },
  };
}

/**
 * 导入插件前静态读取它声明的 `export const name = '...'`，以便在禁用命中时跳过 import，
 * 避免执行已禁用插件的顶层副作用代码。
 */
function peekDeclaredPluginName(file) {
  try {
    const source = fs.readFileSync(file, 'utf8');
    const match = source.match(/^\s*export\s+(?:const|let|var)\s+name\s*=\s*(['"`])([^'"`\r\n]+)\1/m);
    return match ? match[2].trim() : null;
  } catch {
    return null;
  }
}

/**
 * 启动宿主。任何失败都只记日志，不抛给调用方 —— 启动路径不能被插件拖死。
 * @param {{ app?: unknown, ipc?: unknown, env?: NodeJS.ProcessEnv }} [options]
 */
async function startPluginHost(options = {}) {
  const env = options.env ?? process.env;
  if (env.SHINEAI_PLUGINS === '0') return { ok: true, skipped: true, loaded: [] };
  if (host) return { ok: true, already: true, loaded: host.loaded };

  let Context;
  try {
    ({ Context } = await import(pathToFileURL(CORDIS_ENTRY).href));
  } catch (error) {
    console.warn('[plugins] cordis unavailable:', error && error.message);
    return { ok: false, error: String(error && error.message), loaded: [] };
  }

  const ctx = new Context();
  const loaded = [];
  const services = {
    app: options.app,
    ipc: options.ipc,
    sessions: createSessionsService(),
    team: createTeamService(),
    appearance: createAppearanceService(),
    mcp: createMcpService(),
    paths: { pluginDir: PLUGIN_DIR, vendorDir: path.join(__dirname, '../vendor') },
    log: {
      info: (message) => console.log('[plugins]', message),
      warn: (message) => console.warn('[plugins]', message),
    },
  };
  for (const name of BASE_SERVICES) ctx.provide(name, services[name]);

  const files = listPluginFiles(options.pluginDir ?? PLUGIN_DIR);
  const disabled = parseDisabled(env, options.pluginDir ?? PLUGIN_DIR);
  const skipped = [];
  for (const file of files) {
    const fileId = path.basename(file, '.mjs');
    const declaredName = peekDeclaredPluginName(file);
    const staticId = declaredName || fileId;
    if (disabled.has(fileId) || (declaredName && disabled.has(declaredName))) {
      skipped.push(disabled.has(staticId) ? staticId : fileId);
      continue;
    }
    try {
      const module = await import(pathToFileURL(file).href);
      const plugin = module.default ?? module;
      // 插件 id 优先用 manifest 里的 name，退回文件名（不含扩展名）。
      const id = plugin?.name ?? fileId;
      if (disabled.has(id)) {
        skipped.push(id);
        continue;
      }
      const fork = ctx.plugin(plugin);
      loaded.push({ name: path.basename(file), id, fork });
    } catch (error) {
      // 单个插件坏掉不能影响其他插件，也不能影响启动。
      console.warn('[plugins] failed to load', path.basename(file), error && error.message);
    }
  }

  host = { ctx, loaded };
  return { ok: true, loaded: loaded.map((entry) => entry.id), skipped };
}

async function stopPluginHost() {
  if (!host) return { ok: true, stopped: false };
  const { ctx, loaded } = host;
  host = null;
  for (const entry of loaded.reverse()) {
    try {
      await entry.fork?.dispose?.();
    } catch (error) {
      console.warn('[plugins] dispose failed', entry.name, error && error.message);
    }
  }
  try {
    await ctx.dispose?.();
  } catch { /* 已经停掉 */ }
  return { ok: true, stopped: true };
}

module.exports = {
  startPluginHost,
  stopPluginHost,
  listPluginFiles,
  createSessionsService,
  createTeamService,
  peekDeclaredPluginName,
  BASE_SERVICES,
  PLUGIN_DIR,
};
