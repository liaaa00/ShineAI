// 真数据读取层：把 preload 暴露的 `session.*` API 包成带类型、永不抛的读取函数。
//
// 命名来自 main bundle 里的频道表（三元组 api/channel/params），是权威来源，不是猜的：
//   api "session.getHistory"            → channel session:get-history,            params (options?: {limit?, offset?})
//   api "session.getConversation"       → channel session:conversation-history,    params (sessionId)
//   api "session.getConversationPaged"  → channel session:conversation-history-paged, params (sessionId, {beforeTimestamp?, beforeId?, limit?})
//   api "session.getQueue"              → channel session:get-queue,               params (sessionId)
//
// 三条硬规矩：
//   1. 读失败一律返回空数组/空页，绝不 throw —— 界面不能因为一条通道挂了变白屏。
//   2. 不猜字段：返回值只做「数组还是 { messages, hasMore }」这种形状容错，字段原样交给 projection。
//   3. 不主动调写通道（send/abort/delete），本文件只读。

/** @typedef {import('./ipc.ts').ConversationMessage} ConversationMessage */
/** @typedef {import('./ipc.ts').PersistedSession} PersistedSession */

/**
 * 从 preload 暴露的通用 ipcRenderer 造出 session API。
 * 真实 renderer 里 preload 只暴露了 `window.electron.ipcRenderer`（经 safeIpcRenderer 白名单），
 * 没有 `electronAPI.session` 这种分门别类的对象 —— 所以这里按通道名直接 invoke。
 * @param {any} ipc
 */
export function buildIpcSessionApi(ipc) {
  if (!ipc || typeof ipc.invoke !== 'function') return null;
  return {
    getHistory: (options) => ipc.invoke('session:get-history', options),
    getConversation: (sessionId) => ipc.invoke('session:conversation-history', sessionId),
    getConversationPaged: (sessionId, options) => ipc.invoke('session:conversation-history-paged', sessionId, options),
    getQueue: (sessionId) => ipc.invoke('session:get-queue', sessionId),
  };
}

/**
 * 从任意宿主对象上找 preload 注入的 session API。
 * 兼容三种挂法：window.electronAPI.session / window.api.session / 只有 window.electron.ipcRenderer。
 * @param {any} [host]
 */
export function resolveSessionApi(host = globalThis) {
  const candidates = [host?.electronAPI?.session, host?.api?.session, host?.sessionApi];
  for (const candidate of candidates) {
    if (candidate && typeof candidate === 'object') return candidate;
  }
  // 最后兜底：preload 只给了通用 ipcRenderer（这是 ShineAI 真实 renderer 的情况）
  return buildIpcSessionApi(host?.electron?.ipcRenderer ?? host?.electronIPC ?? host?.ipcRenderer);
}

/** 宿主是否已经具备真数据能力（用来决定走真数据还是夹具）。 */
export function hasSessionApi(host = globalThis) {
  const api = resolveSessionApi(host);
  return Boolean(api && (typeof api.getHistory === 'function' || typeof api.getConversation === 'function'));
}

const asArray = (value) => (Array.isArray(value) ? value : []);

/**
 * 持久化会话列表。侧栏的数据源。
 * @param {any} api
 * @param {{ limit?: number, offset?: number, onError?: (error: unknown) => void }} [options]
 * @returns {Promise<PersistedSession[]>}
 */
export async function loadSessionList(api, options = {}) {
  const { limit = 200, offset = 0, onError } = options;
  if (!api || typeof api.getHistory !== 'function') return [];
  try {
    return asArray(await api.getHistory({ limit, offset }));
  } catch (error) {
    onError?.(error);
    return [];
  }
}

/**
 * 一个会话的完整消息（升序）。会话流的数据源。
 * 通道返回「数组」，但 paged 返回 `{ messages, hasMore }`；两个都吃，避免上层分叉。
 * @param {any} api
 * @param {string} sessionId
 * @param {{ onError?: (error: unknown) => void }} [options]
 * @returns {Promise<ConversationMessage[]>}
 */
export async function loadConversation(api, sessionId, options = {}) {
  if (!api || typeof api.getConversation !== 'function' || !sessionId) return [];
  try {
    const payload = await api.getConversation(sessionId);
    return asArray(Array.isArray(payload) ? payload : payload?.messages);
  } catch (error) {
    options.onError?.(error);
    return [];
  }
}

/**
 * 往前翻更早的消息（滚到顶时用）。
 * @param {any} api
 * @param {string} sessionId
 * @param {{ beforeTimestamp?: string, beforeId?: string, limit?: number, onError?: (error: unknown) => void }} [options]
 * @returns {Promise<{ messages: ConversationMessage[], hasMore: boolean }>}
 */
export async function loadConversationPage(api, sessionId, options = {}) {
  const empty = { messages: [], hasMore: false };
  if (!api || typeof api.getConversationPaged !== 'function' || !sessionId) return empty;
  const { beforeTimestamp, beforeId, limit = 50, onError } = options;
  try {
    const payload = await api.getConversationPaged(sessionId, { beforeTimestamp, beforeId, limit });
    if (!payload || typeof payload !== 'object') return empty;
    return { messages: asArray(payload.messages), hasMore: payload.hasMore === true };
  } catch (error) {
    onError?.(error);
    return empty;
  }
}

/**
 * 排队中的输入。按设计 §6：queue 不进消息流，只在输入区显示计数。
 * @param {any} api
 * @param {string} sessionId
 * @param {{ onError?: (error: unknown) => void }} [options]
 * @returns {Promise<Array<{ id: string, text: string, state?: string }>>}
 */
export async function loadQueue(api, sessionId, options = {}) {
  if (!api || typeof api.getQueue !== 'function' || !sessionId) return [];
  try {
    const payload = await api.getQueue(sessionId);
    return asArray(Array.isArray(payload) ? payload : payload?.messages ?? payload?.queue);
  } catch (error) {
    options.onError?.(error);
    return [];
  }
}

/**
 * 两段消息拼接（历史页 + 当前页）。同一个 id 只留一条，结果按 timestamp 升序。
 * @param {ConversationMessage[]} head 更早的一段
 * @param {ConversationMessage[]} tail 更晚的一段
 */
export function mergeMessages(head, tail) {
  const seen = new Set();
  const merged = [];
  for (const message of [...asArray(head), ...asArray(tail)]) {
    if (!message || typeof message !== 'object') continue;
    const key = message.id ?? undefined;
    if (key !== undefined) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    merged.push(message);
  }
  const at = (message) => {
    const raw = String(message.timestamp ?? '');
    const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw) ? `${raw.replace(' ', 'T')}Z` : raw;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
  };
  return merged.sort((a, b) => at(a) - at(b));
}

// ---------------------------------------------------------------------------
// 团队任务板（只读）
//
// 频道名同样来自 main bundle 的频道表，不是猜的：
//   team.listInstances → team:list-instances            params ()
//   team.getTasks      → team:get-tasks                 params (instanceId)
//   team.getIdleStates → team:get-idle-states           params (instanceId)
// 与会话读取同一套规矩：读失败返回空，绝不 throw，不碰任何写通道。
// ---------------------------------------------------------------------------

/**
 * @param {any} [host]
 *
 * 优先用 preload 暴露的 `window.shineAI.team`：那些方法走的是未过滤的 ipcRenderer，
 * 而通用的 `window.electron.ipcRenderer` 带 invoke 白名单，`team:*` 大部分不在名单里
 * （实测 `IPC channel not allowed: team:list-instances`）。拿不到才退回通用通道。
 */
export function resolveTeamApi(host = globalThis) {
  const team = host?.shineAI?.team;
  if (team && typeof team.listInstances === 'function' && typeof team.getTasks === 'function') {
    return {
      listInstances: () => team.listInstances(),
      getTasks: (instanceId) => team.getTasks(instanceId),
      getIdleStates: (instanceId) => (typeof team.getIdleStates === 'function' ? team.getIdleStates(instanceId) : []),
    };
  }
  const ipc = host?.electron?.ipcRenderer ?? host?.electronIPC ?? host?.ipcRenderer;
  if (!ipc || typeof ipc.invoke !== 'function') return null;
  return {
    listInstances: () => ipc.invoke('team:list-instances'),
    getTasks: (instanceId) => ipc.invoke('team:get-tasks', instanceId),
    getIdleStates: (instanceId) => ipc.invoke('team:get-idle-states', instanceId),
  };
}

/** @param {any} [host] */
export function hasTeamApi(host = globalThis) {
  return Boolean(resolveTeamApi(host));
}

/** 团队实例列表（最近在前）。 */
export async function loadTeamInstances(api, options = {}) {
  if (!api || typeof api.listInstances !== 'function') return [];
  try {
    const payload = await api.listInstances();
    return asArray(Array.isArray(payload) ? payload : payload?.items);
  } catch (error) {
    options.onError?.(error);
    return [];
  }
}

/** 一个实例的任务板数据。 */
export async function loadTeamTasks(api, instanceId, options = {}) {
  if (!api || typeof api.getTasks !== 'function' || !instanceId) return [];
  try {
    const payload = await api.getTasks(instanceId);
    return asArray(Array.isArray(payload) ? payload : payload?.items ?? payload?.tasks);
  } catch (error) {
    options.onError?.(error);
    return [];
  }
}

/** 各角色的空闲/忙碌状态。 */
export async function loadTeamIdleStates(api, instanceId, options = {}) {
  if (!api || typeof api.getIdleStates !== 'function' || !instanceId) return [];
  try {
    const payload = await api.getIdleStates(instanceId);
    const list = asArray(Array.isArray(payload) ? payload : payload?.items ?? payload?.states);
    return list.filter((item) => item && typeof item === 'object');
  } catch (error) {
    options.onError?.(error);
    return [];
  }
}
