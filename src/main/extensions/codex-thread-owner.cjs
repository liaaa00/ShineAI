'use strict';

// Only the response to a request we initiated can change the conversation owner.
function observe(session, id) {
  if (id && session.threadId && id !== session.threadId) {
    (session._ignoredIsolatedThreadIds ??= new Set()).add(id);
  }
}
function parentOf(thread) {
  const source = thread?.source?.subAgent ?? thread?.source?.sub_agent;
  const spawn = source?.thread_spawn ?? source?.threadSpawn;
  return spawn?.parent_thread_id ?? spawn?.parentThreadId;
}
function ensureCurrent(host, key, session, threadId) {
  if (host.sessions.get(key) !== session || session.threadId !== threadId || host._userAbortedSessions?.has(key) || session.adapter.status !== 'running') {
    throw new Error('会话状态已变化，已取消线程恢复');
  }
}
async function sendTurn(host, key, session, params) {
  const rejected = params.threadId;
  const mediaMod = require('./chat-media-attachments.cjs');
  const rawInput = Array.isArray(params.input) ? params.input : [];
  let effectiveInput = rawInput;
  if (rawInput.length === 1 && rawInput[0]?.type === 'text' && typeof rawInput[0].text === 'string') {
    try {
      effectiveInput = await mediaMod.prepareCodexTurnInput(session, rawInput[0].text);
    } catch {}
  }
  const effectiveParams = effectiveInput === rawInput ? params : { ...params, input: effectiveInput };
  try { return await host.rpc(key, 'turn/start', effectiveParams); }
  catch (error) {
    const msg = String(error?.message || '');
    if (effectiveInput !== rawInput && /unknown variant|invalid type|deserialize|localImage|localAudio|unsupported.*input/i.test(msg)) {
      try { return await host.rpc(key, 'turn/start', params); }
      catch (fallbackErr) {
        if (!/direct app-server input is not allowed for multi-agent v2 sub-agents/i.test(fallbackErr?.message || '')) throw fallbackErr;
      }
    } else if (!/direct app-server input is not allowed for multi-agent v2 sub-agents/i.test(msg)) {
      throw error;
    }
  }
  // The server explicitly rejected the input. Timeouts never enter this path.
  const rpc = async (method, args) => {
    ensureCurrent(host, key, session, rejected);
    const result = await host.rpc(key, method, args);
    ensureCurrent(host, key, session, rejected);
    return result;
  };
  const visited = new Set([rejected]);
  let probe = rejected, owner;
  while (visited.size <= 16) {
    let record;
    try { record = (await rpc('thread/read', {threadId: probe, includeTurns: false}))?.thread; }
    catch (e) { if (!/not found|no rollout|unknown method|method not found/i.test(e?.message || '')) throw e; break; }
    if (record?.id !== probe) break;
    const parent = parentOf(record);
    if (!parent) {
      if (probe !== rejected && !record.source?.subAgent && !record.source?.sub_agent) {
        const resumed = await rpc('thread/resume', host.buildThreadResumeParams({...session.config, nativeResumeSource: 'thread_id', resumeThreadId: probe}));
        if (host.resolveThreadId(resumed) === probe) owner = probe;
      }
      break;
    }
    if (typeof parent !== 'string' || visited.has(parent)) break;
    visited.add(parent); probe = parent;
  }
  let input = params.input;
  if (!owner) {
    const history = (session.adapter.messages?.length ? session.adapter.messages : session.config?.resumeHistory) || [];
    const entries = history.filter(m => ['user','assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim());
    const context = session.recoveryContext?.prompt || entries.slice(-40).map(m => `${m.role}: ${m.content}`).join('\n').slice(-24000) || (session.config?.initialPromptVisibility === 'hidden' ? session.config.initialPrompt : '');
    if (!context) throw Error('旧会话关联到了 Codex 子代理，原主线程和历史上下文暂不可用。原消息已保留。');
    const created = await rpc('thread/start', host.buildThreadStartParams(session.config));
    owner = host.resolveThreadId(created);
    if (!owner || visited.has(owner)) throw Error('Codex 未返回可恢复的主线程');
    input = [{type:'text',text:`以下是原会话历史，仅作上下文：\n${context}\n\n当前用户消息：`}, ...input];
  }
  ensureCurrent(host, key, session, rejected);
  observe(session, owner); // remove it from any earlier notification quarantine before binding
  session._ignoredIsolatedThreadIds?.delete(owner);
  host.syncProviderSessionId(key, session, owner, {forceEmit:true});
  observe(session, rejected);
  return host.rpc(key, 'turn/start', {...params, threadId:owner, input});
}
module.exports = {observe, sendTurn};
