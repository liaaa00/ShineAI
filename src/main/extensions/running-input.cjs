'use strict';
// Delivery evidence is recorded at the native transport, never at queue removal.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const ledgers = new Map(), managers = new Map(), managerSet = new Set(), subscribers = new Map();
const installed = Symbol('shine-input-manager');
const historyInstalled = Symbol('shine-input-history');
const marker = /<context-reminder data-shine-input="([a-f0-9-]{36})" revision="(\d+)">[\s\S]*?<\/context-reminder>\s*/g;
const waiting = new Set(['dispatching','queued','submitted']);
// A historical SDK handoff is not an owned queue. Keep deduplication scoped
// to physical local queues and to a send that is still awaiting dispatch.
const dispatchingInputs = new Set();
const dispatchedTexts = new Map();
const activeSingleDispatch = new Map();
function dispatchKey(item) { return `${item.id}:${item.revision}`; }
function trackDispatchedText(item, text) {
  if (!item || typeof text !== 'string') return;
  const trimmed = text.trim();
  if (!trimmed) return;
  const key = dispatchKey(item);
  let set = dispatchedTexts.get(key);
  if (!set) {
    if (dispatchedTexts.size >= 256) dispatchedTexts.delete(dispatchedTexts.keys().next().value);
    set = new Set();
    dispatchedTexts.set(key, set);
  }
  set.add(trimmed);
}
function forgetDispatchedText(item) {
  if (item) dispatchedTexts.delete(dispatchKey(item));
}
let storageRoot;
function validId(id) { if (typeof id !== 'string' || !id || id.length > 200) throw Error('Invalid session id'); }
function directory() { return storageRoot || path.join(process.env.SHINEAI_USER_DATA_DIR, 'running-input'); }
function filename(id) { return path.join(directory(), createHash('sha256').update(id).digest('hex') + '.json'); }
function read(id) {
  validId(id);
  if (ledgers.has(id)) return ledgers.get(id);
  let value;
  try { value = JSON.parse(fs.readFileSync(filename(id), 'utf8')); } catch {}
  if (!value || value.sessionId !== id || !Array.isArray(value.inputs)) value = { sessionId:id, revision:0, reviewedRevision:0, requestRevision:0, version:0, inputs:[] };
  // Process-local adapter queues cannot be assumed to survive a restart.
  let recovered=false;
  for (const item of value.inputs) if (waiting.has(item.state)) { item.state = 'interrupted';recovered=true; }
  // Before showing "unconfirmed after restart", check the saved conversation.
  if (reconcileFromHistory(id, value)) recovered = true;
  ledgers.set(id, value);
  if (ledgers.size > 200) {
    for (const [oldId, oldState] of ledgers) {
      if (oldId === id) continue;
      const busy = Array.isArray(oldState?.inputs) && oldState.inputs.some(i => waiting.has(i.state));
      if (!busy) {
        ledgers.delete(oldId);
        if (ledgers.size <= 200) break;
      }
    }
  }
  // Persist the recovery transition once; otherwise every app launch rediscovers
  // the same submitted row as a fresh interruption.
  if(recovered)save(value);
  return value;
}
// SDK adapters (Claude Code, Codex CLI) give no request receipt, so their inputs
// stay "submitted" and become "interrupted" after a restart even when the SDK
// consumed them. The saved conversation is the evidence: if the exact text was
// recorded as a user message at/after creation and an assistant reply follows,
// the input was delivered. Anything without that evidence keeps its state.
function messageTime(value) { const n = typeof value === 'number' ? value : Date.parse(value); return Number.isFinite(n) ? n : NaN; }
function messageText(value) { return strip(typeof value === 'string' ? value : '').replace(/\r\n/g, '\n').trim(); }
function reconcileDelivered(id, items, history) {
  if (!Array.isArray(history) || !history.length) return [];
  const rows = history.map(m => ({ role: m?.role, text: m?.role === 'user' ? messageText(m.content) : '', ids: tokens(m?.content), at: messageTime(m?.timestamp) }))
    .filter(r => Number.isFinite(r.at)).sort((a, b) => a.at - b.at);
  const used = new Set(), matches = new Map(), delivered = [];
  const ordered = [...items].sort((a, b) => messageTime(a.createdAt) - messageTime(b.createdAt));
  // 先预留精确标识，不能让较早的同文输入抢走另一条输入的回执。
  for (const item of ordered) {
    const index = rows.findIndex((r, i) => !used.has(i) && r.role === 'user' && r.ids.some(t => t.id === item.id && t.revision === item.revision));
    if (index >= 0) { used.add(index); matches.set(item, index); }
  }
  for (const item of ordered) {
    const expected = messageText(item.text), created = messageTime(item.createdAt);
    if (!expected || !Number.isFinite(created)) continue;
    let index = matches.get(item);
    if (index === undefined) {
      index = rows.findIndex((r, i) => !used.has(i) && r.role === 'user' && !r.ids.length && r.at >= created && r.text === expected);
      if (index < 0) continue;
      used.add(index);
    }
    if (rows.slice(index + 1).find(r => ['user','assistant'].includes(r.role))?.role !== 'assistant') continue;
    delivered.push({ item, at: new Date(rows[index].at).toISOString() });
  }
  return delivered;
}
let historySource;
function reconcileFromHistory(id, state) {
  const pending = new Set(state.inputs.filter(i => ['submitted', 'interrupted'].includes(i.state) && i.transport !== 'native-api' && !withdrawalStatus(id,i).canCancel));
  if (!pending.size || typeof historySource !== 'function') return false;
  let history;
  try { history = historySource(id); } catch { return false; }
  // 已确认、撤回或隐藏的输入同样占用历史行，轮询不能复用旧同文回执。
  const delivered = reconcileDelivered(id, state.inputs, history).filter(({item}) => pending.has(item));
  for (const { item, at } of delivered) { item.state = 'sent'; item.sentAt = at; item.confirmedBy = 'conversation-history'; delete item.error; }
  return delivered.length > 0;
}
// A handed-off SDK input keeps no transport receipt. Once its session has
// stopped running, the turn that owned it is over, so an unconfirmed
// "submitted" row must surface as recoverable instead of staying invisible
// forever (it is not cancellable, not retryable and not shown in the queue).
// A turn that failed (e.g. "API Error: 499") leaves session.status at
// "running" while nothing is actually executing. The native queue keeps the
// new message and drainRunningInputQueue refuses to run for a terminal status,
// so the message would sit in "queued" forever. A stale running state is only
// treated as stale when there is no live turn evidence at all.
const STALE_TURN_MS = 45000;
// Only positive evidence counts as "the turn is alive". Absent any evidence we
// must not assume it is: an aborted turn (API Error 499) also has none.
function liveTurnEvidence(session, id) {
  if (!session) return false;
  const manager = findManager(id);
  let native;
  try { native = manager?.resolveAdapter?.(session.provider)?.sessions?.get(id); } catch { return true; }
  if (!native) return false;
  if (native.activeToolUseIds?.size || native.activeToolCalls?.size) return true;
  if (native.activeTurnId) return true;
  const last = Math.max(
    messageTime(native.lastSubstantiveEventAt) || 0,
    messageTime(native.lastServerEventAt) || 0,
    messageTime(native.lastOutputAt) || 0,
  );
  return last > 0 && Date.now() - last < STALE_TURN_MS;
}
// The turn is abandoned only when the session claims to be running yet shows no
// live evidence AND has been silent past the window. A merely "starting"
// session is never treated as abandoned.
function turnAbandoned(session, id) {
  if (!session || session.status !== 'running') return false;
  if (liveTurnEvidence(session, id)) return false;
  const manager = findManager(id);
  let native;
  try { native = manager?.resolveAdapter?.(session.provider)?.sessions?.get(id); } catch { return false; }
  const last = Math.max(
    messageTime(native?.lastSubstantiveEventAt) || 0,
    messageTime(native?.lastServerEventAt) || 0,
    messageTime(native?.lastOutputAt) || 0,
    messageTime(session.lastActivityAt) || 0,
  );
  return last > 0 && Date.now() - last >= STALE_TURN_MS;
}
// A queue that the owning turn can never drain is a dead end, not a queue.
function rescueQueuedInputs(id) {
  const manager = findManager(id), session = manager?.sessions.get(id);
  if (!session || !turnAbandoned(session, id)) return false;
  const state = read(id);
  let changed = false, dropped = 0;
  for (const key of ['runningInputQueue', 'scheduledMessages']) {
    const list = Array.isArray(session[key]) ? session[key] : [];
    if (!list.length) continue;
    session[key] = list.filter(item => {
      if (!item || !(item.source === undefined || item.source === 'user')) return true;
      const tracked = tokens(typeof item.text === 'string' ? item.text : '')
        .map(t => state.inputs.find(i => i.id === t.id)).filter(Boolean);
      // Untracked native queue entries are never silently released.
      if (!tracked.length) return true;
      for (const row of tracked) {
        if (row.state === 'cancelled') continue;
        // The turn is over and cannot deliver: surface it for a deliberate retry.
        row.state = 'failed';
        row.error = '上一轮已结束，这条消息没有被执行；请重新发送';
        row.orphanedAt = new Date().toISOString();
        changed = true;
      }
      dropped++;
      return false;
    });
  }
  if (dropped && typeof manager.emit === 'function') {
    try { manager.emit('queue-update', id, manager.getScheduledMessages?.(id) ?? []); } catch {}
  }
  return changed;
}
// The native sender queues whenever status says "running". An abandoned turn
// must therefore be marked idle too, otherwise the rescued message is merely
// re-queued into the same dead end.
function clearStaleRunning(id) {
  const manager = findManager(id), session = manager?.sessions.get(id);
  if (!session || !turnAbandoned(session, id)) return false;
  const adapter = (() => { try { return manager.resolveAdapter?.(session.provider); } catch { return undefined; } })();
  const native = adapter?.sessions?.get(id);
  try {
    if (native) {
      if (native.activeTurnId) return false;
      if (native.adapter) native.adapter.status = 'waiting_input';
      native.status = 'waiting_input';
    }
    session.status = 'waiting_input';
    adapter?.emit?.('status-change', id, 'waiting_input');
  } catch { return false; }
  return true;
}

const ORPHAN_GRACE_MS = 30000;
// Reads and writes the real ledger: callers only pass an id, so a clone can
// never be mistaken for the persisted state.
function settleOrphans(id, now = Date.now(), options = {}) {
  const manager = findManager(id), session = manager?.sessions.get(id);
  const status = session?.status;
  // While the owning session still runs, a handed-off input may legitimately be
  // in flight. Only settle once the session is clearly idle, or when it has
  // fallen into a terminal/unknown state that will never produce a receipt.
  if (session && ['running', 'starting'].includes(status)) return false;
  const terminal = session && ['error', 'terminated', 'interrupted'].includes(status);
  const immediate = Boolean(options?.immediate);
  const state = read(id);
  let changed = false;
  for (const item of state.inputs) {
    if (item.state !== 'submitted' || item.transport === 'native-api' || item.sentAt) continue;
    if (withdrawalStatus(id, item).canCancel) continue;
    const created = messageTime(item.createdAt);
    if (!Number.isFinite(created)) continue;
    // A failed turn or an explicit turn-end status transition settles immediately;
    // passive polling keeps a short grace window for late receipts.
    if (!terminal && !immediate && now - created < ORPHAN_GRACE_MS) continue;
    item.state = 'interrupted';
    item.orphanedAt = new Date(now).toISOString();
    item.orphanReason = terminal ? 'turn_failed' : 'turn_ended_unconfirmed';
    changed = true;
  }
  return changed;
}
function liveQueueOrder(id) {
  const manager = findManager(id), session = manager?.sessions.get(id);
  if (!session) return new Map();
  const rank = new Map();
  const collect = list => {
    if (!Array.isArray(list)) return;
    for (const value of list) {
      for (const token of tokens(inputText(value))) {
        if (!rank.has(token.id)) rank.set(token.id, rank.size);
      }
    }
  };
  const adapter = (() => { try { return manager.resolveAdapter?.(session.provider); } catch { return undefined; } })();
  const native = adapter?.sessions?.get(id);
  if (typeof adapter?.takeRoundInput === 'function') collect(native?.pendingMessages);
  for (const key of ['pendingMessages', 'runningInputQueue', 'scheduledMessages']) collect(session[key]);
  collect(native?.delayedInputQueue);
  collect(adapter?.inputStreams?.get(id)?.queue);
  return rank;
}
function snapshot(id) {
  const state = read(id);
  const rank = liveQueueOrder(id);
  return structuredClone({
    ...state,
    requiredRevision: requiredRevision(state),
    inputs: state.inputs.map(({ envelope, ...item }) => {
      const ws = withdrawalStatus(id, item);
      const queuePosition = rank.has(item.id) ? rank.get(item.id) : item.queuePosition;
      return { ...item, ...ws, ...(Number.isFinite(queuePosition) ? { queuePosition } : {}) };
    }),
  });
}
function findManager(id) { return managers.get(id)||[...managerSet].find(m=>m.sessions.has(id)); }
function inputText(value) {
  if(typeof value==='string')return value;
  if(value?.type==='user'&&value.message?.role==='user') {
    const content=value.message.content;
    if(typeof content==='string')return content;
    if(Array.isArray(content)&&content.every(b=>b.type==='text'))return content.map(b=>b.text).join('');
    return '';
  }
  return value?.source&&value.source!=='user'?'':value?.text||'';
}
function matchesInput(value,item) {
  const text=inputText(value),found=tokens(text);
  const original=strip(text).trim(),expected=item.text.trim();
  // Never delete a recovery prompt, merged input, attachment or another message.
  const sdkThinkingSuffix=value?.type==='user'&&original===(item.text+'\nultrathink').trim();
  const trackedOutbound=dispatchedTexts.get(dispatchKey(item))?.has(text.trim())===true;
  return found.length===1&&found[0].id===item.id&&found[0].revision===item.revision&&(original===expected||sdkThinkingSuffix||trackedOutbound);
}
function pendingLocations(id,item) {
  const manager=findManager(id),session=manager?.sessions.get(id);
  if(!session)return [];
  const locations=[];
  const add=(owner,key)=>{if(Array.isArray(owner?.[key])&&owner[key].some(v=>matchesInput(v,item)))locations.push({owner,key});};
  for(const key of ['pendingMessages','scheduledMessages','runningInputQueue'])add(session,key);
  const adapter=manager.resolveAdapter(session.provider),native=adapter?.sessions?.get(id);
  if(typeof adapter?.takeRoundInput==='function')add(native,'pendingMessages');
  // Codex delayed inputs and Claude's unconsumed async-iterator queue are local.
  add(native,'delayedInputQueue');
  add(adapter?.inputStreams?.get(id),'queue');
  return locations;
}
function withdrawalStatus(id,item) {
  if(item.state==='cancelled')return {canCancel:false,cancelReason:'cancelled'};
  if(item.state==='sent'||item.sentAt)return {canCancel:false,cancelReason:'sent'};
  if(pendingLocations(id,item).length)return {canCancel:true,cancelReason:'local_queue'};
  return {canCancel:false,cancelReason:item.state==='submitted'?'handoff_unconfirmed':'not_in_queue'};
}
function withoutCancelled(id,messages) {
  const state=read(id),cancelled=new Set([...(state.cancelledInputIds||[]),...state.inputs.filter(i=>i.state==='cancelled').map(i=>i.id)]);
  return messages.filter(m=>m.role!=='user'||!tokens(m.content).some(t=>cancelled.has(t.id)));
}
function cancelInput(id,inputId,restoreToComposer=false) {
  validId(id);
  if(typeof inputId!=='string'||inputId.length>100)return {success:false,removed:false,error:'无效的消息编号'};
  const state=read(id),item=state.inputs.find(i=>i.id===inputId);
  if(!item)return {success:false,removed:false,error:'找不到这条消息'};
  // Re-check at the point of removal; a previously rendered button is no proof.
  if(item.state==='cancelled')return {success:true,removed:false,reason:'cancelled'};
  const status=withdrawalStatus(id,item);
  if(!status.canCancel)return {success:false,removed:false,reason:status.cancelReason,error:status.cancelReason==='sent'?'这条消息已经发出，无法撤回':'消息已离开可撤回的本地队列，无法保证撤回；这不代表模型已经收到。'};
  const locations=pendingLocations(id,item);
  // No await between checking and splicing: queue consumption cannot interleave.
  for(const {owner,key}of locations)for(let i=owner[key].length-1;i>=0;i--)if(matchesInput(owner[key][i],item))owner[key].splice(i,1);
  item.state='cancelled';item.cancelledAt=new Date().toISOString();delete item.error;
  forgetDispatchedText(item);
  if(restoreToComposer)item.pendingDraftRestore=true;
  state.cancelledInputIds=[...new Set([...(state.cancelledInputIds||[]),item.id])];
  const manager=findManager(id),session=manager.sessions.get(id),adapter=manager.resolveAdapter(session.provider),a=adapter.sessions?.get(id);
  // SDKs may emit a local conversation row before consuming their input stream.
  // Keep the audit record on disk, but exclude withdrawn input from replay.
  for(const owner of [a,a?.adapter])if(Array.isArray(owner?.messages))owner.messages=withoutCancelled(id,owner.messages);
  save(state);manager.emit('queue-update',id,manager.getScheduledMessages(id));
  return {success:true,removed:true,text:item.text,inputId:item.id};
}
function notifySubscribers(id) {
  const value=snapshot(id);
  for (const [contents,ids] of subscribers) if (!contents.isDestroyed() && ids.has(id)) contents.send('dev:input-flow:changed', value);
}
function save(state) {
  state.version++;
  fs.mkdirSync(directory(), { recursive:true });
  const file=filename(state.sessionId), tmp=file+'.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));fs.renameSync(tmp,file);
  notifySubscribers(state.sessionId);
}
function strip(text) { return typeof text === 'string' ? text.replace(marker,'') : text; }
function tokens(text) {
  return typeof text === 'string' ? [...text.matchAll(new RegExp(marker.source,'g'))].map(m=>({id:m[1],revision:Number(m[2])})) : [];
}
function envelope(item) {
  return `<context-reminder data-shine-input="${item.id}" revision="${item.revision}">\n用户在任务期间发来了新要求（输入版本 ${item.revision}）。遵守系统指令和既有权限；以最新用户要求核对执行方向，历史待办不能覆盖后续纠正。先理解下面的原文，再继续工具操作。补充信息不等于取消整个目标；只取消明确过时的任务，取消不能标成完成。若有任务计划，先调用 update_plan 核对或修订，即使步骤不变也要确认；原生 update_plan 请填写 input_revision: ${item.revision}。无法使用该工具时，在回复中说明调整结果。不要为遵循旧计划而忽略新要求。\n</context-reminder>\n\n${item.text}`;
}
function create(id,text,initialState='queued') {
  const state=read(id);
  if (state.inputs.filter(i=>waiting.has(i.state)).length >= 30) throw Error('仍有过多消息等待投递，请先处理或清理队列');
  const item={id:randomUUID(),revision:++state.revision,text,state:initialState,createdAt:new Date().toISOString(),transport:'unknown'};
  state.inputs.push(item);
  // Keep actionable rows even when they alone exceed the recent-history budget.
  while(state.inputs.length>40){
    const index=state.inputs.findIndex(i=>!waiting.has(i.state) && i.state!=='failed' &&
      !i.pendingDraftRestore && !(i.stoppedWhileQueued && !i.resolvedAt));
    if(index<0)break;
    state.inputs.splice(index,1);
  }
  save(state);return item;
}
function change(id,inputId,patch) {
  const state=read(id),item=state.inputs.find(i=>i.id===inputId);
  if (!item) return;
  // A late adapter rejection must not turn a withdrawn input into a retry.
  if(item.state==='cancelled'&&patch.state!=='cancelled')return;
  if(patch.state==='cancelled')state.cancelledInputIds=[...new Set([...(state.cancelledInputIds||[]),item.id])];
  Object.assign(item,patch);save(state);
}
function tracked(id,text) { const state=read(id);return tokens(text).map(t=>state.inputs.find(i=>i.id===t.id)).filter(Boolean); }
function requiredRevision(state) { return Math.max(0,...state.inputs.filter(i=>i.state!=='cancelled').map(i=>i.revision)); }
function needsReview(id) { const s=read(id);return requiredRevision(s)>s.reviewedRevision; }
function review(id,revision) {
  const s=read(id);
  if (!Number.isSafeInteger(revision) || revision!==s.requestRevision || revision!==requiredRevision(s)) return false;
  s.reviewedRevision=revision;save(s);return true;
}
// The body at this boundary may be a Responses delta; match only actual input,
// not tool output that happens to quote a previous request marker.
function requestTokens(body) {
  const list=Array.isArray(body.messages)?body.messages:Array.isArray(body.input)?body.input:[];
  const found=[];
  for(const m of list) if(m.role==='user') {
    if(typeof m.content==='string') found.push(...tokens(m.content));
    else if(Array.isArray(m.content)) for(const b of m.content) if(['text','input_text'].includes(b.type)) found.push(...tokens(b.text));
  }
  return found;
}
function beginRequest(id,body) {
  if(!id)return[];
  const found=requestTokens(body);if(!found.length)return[];
  const state=read(id),attempt=[];
  for(const token of found){
    const item=state.inputs.find(i=>i.id===token.id&&i.revision===token.revision);
    if(!item)continue;
    state.requestRevision=Math.max(state.requestRevision,item.revision);
    if(['dispatching','queued','submitted','failed','interrupted'].includes(item.state)) {
      item.state='sent';item.transport='native-api';item.sentAt=new Date().toISOString();delete item.error;forgetDispatchedText(item);attempt.push(item.id);
    }
  }
  if(found.length)save(state);
  return attempt;
}
function requestFailed(id,attempt) { for(const inputId of attempt) change(id,inputId,{state:'failed',error:'请求发送失败；可在确认当前会话状态后重试'}); }
function installAdapter(adapter) {
  if(!adapter||adapter.__shineInputAdapter)return;
  adapter.__shineInputAdapter=true;
  const send=adapter.sendMessage;
  if(typeof send!=='function')return;
  const native=typeof adapter.takeRoundInput==='function';
  adapter.sendMessage=async function(id,text,options){
    const items=tracked(id,text);
    if(items.length===1&&typeof text==='string'){
      const active=activeSingleDispatch.get(id);
      if(active&&active.id===items[0].id&&active.revision===items[0].revision)trackDispatchedText(items[0],text);
    }
    for(const item of items)if(item.state!=='sent')change(id,item.id,{state:'submitted',transport:native?'native-api':'sdk'});
    try{
      const result=await send.call(this,id,text,options);
      if(items.length&&ledgers.has(id))notifySubscribers(id);
      return result;
    }
    catch(error){for(const item of items)if(item.state!=='sent')change(id,item.id,{state:'failed',error:error?.message||'适配器投递失败，可重试'});throw error;}
  };
}
function installManager(manager) {
  if(manager[installed])return;
  manager[installed]=true;
  managerSet.add(manager);
  const conversation=manager.getConversation;
  if(conversation)manager.getConversation=function(id,...args){return withoutCancelled(id,conversation.call(this,id,...args));};
  const database=manager.database;
  if(database&&!database[historyInstalled]&&typeof database.getConversationMessages==='function'){
    database[historyInstalled]=true;
    const get=database.getConversationMessages;
    database.getConversationMessages=function(id,...args){return withoutCancelled(id,get.call(this,id,...args));};
    // Unwrapped reader: reconciliation must see every saved user row.
    historySource=id=>get.call(database,id,500);
    // Ledgers read before the database was available get a second chance.
    for(const [id,state] of ledgers)if(reconcileFromHistory(id,state))save(state);
  }
  const origDispatch=manager.dispatchMessageToAdapter;
  if(typeof origDispatch==='function'){
    manager.dispatchMessageToAdapter=async function(id,session,rawText,options){
      const found=tokens(rawText);
      const hasPrevious=activeSingleDispatch.has(id);
      const previous=activeSingleDispatch.get(id);
      if(found.length===1){
        const item=read(id).inputs.find(i=>i.id===found[0].id&&i.revision===found[0].revision);
        if(item&&strip(rawText).trim()===item.text.trim())activeSingleDispatch.set(id,{id:item.id,revision:item.revision});
      }
      try{return await origDispatch.call(this,id,session,rawText,options);}
      finally{if(hasPrevious)activeSingleDispatch.set(id,previous);else activeSingleDispatch.delete(id);}
    };
  }
  const resolve=manager.resolveAdapter,send=manager.sendMessage,queued=manager.getScheduledMessages;
  manager.resolveAdapter=function(...args){const adapter=resolve.apply(this,args);installAdapter(adapter);return adapter;};
  manager.getScheduledMessages=function(...args){return queued.apply(this,args).map(m=>({...m,text:strip(m.text),displayText:strip(m.displayText)}));};
  manager.sendMessage=async function(id,text,options){
    managers.set(id,this);
    if(tokens(text).length)return send.call(this,id,text,options);
    const session=this.sessions.get(id),source=options?.source||'user';
    // A turn that died with an API error leaves status at "running" with no
    // live turn. Stop treating that as busy, so this message is sent instead of
    // being parked in a queue that nothing will ever drain.
    if(source==='user'&&turnAbandoned(session,id)){
      rescueQueuedInputs(id);
      clearStaleRunning(id);
    }
    const hasPlan=session?.latestTodos?.items?.some(i=>!['completed','cancelled'].includes(i.status));
    if(source!=='user'||!session||text.startsWith('/')||(!hasPlan&&!['running','starting'].includes(session.status)))return send.call(this,id,text,options);
    const state=read(id),duplicate=state.inputs.find(i=>waiting.has(i.state)&&i.text===text&&(dispatchingInputs.has(i.id)||withdrawalStatus(id,i).canCancel));
    if(duplicate)return {dispatched:false,scheduled:true,strategy:'enqueue_while_running',reason:'session_running_input_queue',inputId:duplicate.id};
    // An unfinished plan requires review, but does not make an idle turn busy.
    // Preparing hooks/snapshots is a direct send until the scheduler says otherwise.
    const item=create(id,text,['running','starting'].includes(session.status)?'queued':'dispatching');
    dispatchingInputs.add(item.id);
    try {
      const result=await send.call(this,id,envelope(item),options);
      if(result&&!result.dispatched&&!result.scheduled)change(id,item.id,{state:'failed',error:'消息未进入执行队列'});
      else if(result?.scheduled&&item.state==='dispatching')change(id,item.id,{state:'queued'});
      return {...result,inputId:item.id};
    } catch(error){change(id,item.id,{state:'failed',error:error?.message||'消息投递失败，可重试'});throw error;}
    finally{dispatchingInputs.delete(item.id);}
  };
  const complete=manager.maybeCompleteSessionTodosOnAgentCompletion;
  manager.maybeCompleteSessionTodosOnAgentCompletion=function(id){
    // A child-agent completion is not evidence that this revised plan is done.
    if(!read(id).inputs.length&&!this.sessions.get(id)?.latestTodos?.items?.some(i=>i.status==='cancelled'))return complete.call(this,id);
  };
  const sanitizeResult=result=>result&&typeof result==='object'?{...result,...result.message?{message:{...result.message,text:strip(result.message.text)}}:{}}:result;
  const remove=manager.removeScheduledMessage;
  if(remove)manager.removeScheduledMessage=function(id,queuedId){
    const session=this.sessions.get(id),text=this.findRealQueuedMessage(session,queuedId)?.message?.text;
    const items=tracked(id,text);
    if(items.length===1){const result=cancelInput(id,items[0].id);return {...result,messages:this.getScheduledMessages(id)};}
    const result=remove.call(this,id,queuedId);
    if(result.removed)for(const item of tracked(id,text))change(id,item.id,{state:'cancelled'});
    return sanitizeResult(result);
  };
  const edit=manager.updateScheduledMessage;
  if(edit)manager.updateScheduledMessage=function(id,queuedId,text){
    const old=this.findRealQueuedMessage(this.sessions.get(id),queuedId)?.message;
    if(!old||!tokens(old.text).length||!text?.trim())return edit.call(this,id,queuedId,text);
    const oldItems=tracked(id,old.text),item=create(id,text),result=edit.call(this,id,queuedId,envelope(item));
    if(result.updated)for(const previous of oldItems)change(id,previous.id,{state:'cancelled'});
    else change(id,item.id,{state:'cancelled'});
    return sanitizeResult(result);
  };
  // Cancellation retains the local input instead of silently replaying it later.
  function removePending(id,state){
    const ids=new Set(state.inputs.filter(i=>waiting.has(i.state)).map(i=>i.id));
    const keep=value=>!tokens(typeof value==='string'?value:value?.text).some(t=>ids.has(t.id));
    const session=manager.sessions.get(id);
    for(const key of ['pendingMessages','scheduledMessages','runningInputQueue'])if(Array.isArray(session?.[key]))session[key]=session[key].filter(keep);
    if(session){const a=manager.resolveAdapter(session.provider).sessions?.get(id);for(const key of ['pendingMessages','delayedInputQueue'])if(Array.isArray(a?.[key]))a[key]=a[key].filter(keep);}
  }
  const clear=manager.clearScheduledMessages;
  if(clear)manager.clearScheduledMessages=function(id){
    const state=read(id);
    for(const item of state.inputs)if(withdrawalStatus(id,item).canCancel)cancelInput(id,item.id);
    // Handed-off SDK input is not withdrawn by clearing the manager queue.
    return clear.call(this,id);
  };
  const onStatusChange=(id,status)=>{
    if(!id||['running','starting'].includes(status))return;
    if(!ledgers.has(id))return;
    try{
      const state=read(id);
      let changed=reconcileFromHistory(id,state);
      if(settleOrphans(id,Date.now(),{immediate:true}))changed=true;
      if(changed)save(state);
    }catch{}
  };
  if(typeof manager.on==='function'){
    manager.on('status-change',onStatusChange);
  }else{
    const emit=manager.emit;
    if(typeof emit==='function'&&!manager.__shineStatusHook){
      manager.__shineStatusHook=true;
      manager.emit=function(event,id,status,...rest){
        const result=emit.call(this,event,id,status,...rest);
        if(event==='status-change')onStatusChange(id,status);
        return result;
      };
    }
  }
  const abort=manager.abortSession;
  manager.abortSession=async function(id){
    require('./transient-stream-recovery.cjs').cancelSession(id);
    const state=read(id);
    for(const item of state.inputs){
      if(!waiting.has(item.state)||item.sentAt)continue;
      const locations=pendingLocations(id,item);
      if(!locations.length)continue;
      for(const {owner,key} of locations)for(let i=owner[key].length-1;i>=0;i--){
        if(matchesInput(owner[key][i],item))owner[key].splice(i,1);
      }
      item.state='cancelled';
      item.cancelledAt=new Date().toISOString();
      item.stoppedWhileQueued=true;
      state.cancelledInputIds=[...new Set([...(state.cancelledInputIds||[]),item.id])];
    }
    removePending(id,state);
    for(const item of state.inputs)if(waiting.has(item.state))item.state='interrupted';
    const session=this.sessions.get(id);
    const adapter=session&&this.resolveAdapter(session.provider)?.sessions?.get(id);
    for(const owner of [adapter,adapter?.adapter])if(Array.isArray(owner?.messages))owner.messages=withoutCancelled(id,owner.messages);
    // Signal the adapter before synchronous persistence; queue removal above
    // ensures turn completion cannot accidentally send a queued follow-up.
    const stopping = Promise.resolve(abort.call(this,id));
    save(state);
    this.emit('queue-update',id,this.getScheduledMessages(id));
    return stopping;
  };
  manager.__shineRawAbortSession=abort;
}
function queueValueForItem(value, item) {
  const encoded = envelope(item);
  if (typeof value === 'string') return encoded;
  if (!value || typeof value !== 'object') return encoded;
  return {...value, text: encoded, ...(Object.prototype.hasOwnProperty.call(value, 'displayText') ? {displayText: encoded} : {})};
}
function queueEntryMatches(value, item) { return matchesInput(value, item); }
function updateInput(id, inputId, text) {
  validId(id);
  if (typeof inputId !== 'string' || inputId.length > 100 || typeof text !== 'string' || !text.trim()) return {success:false,error:'请输入有效的消息内容'};
  const state = read(id), old = state.inputs.find(item => item.id === inputId);
  if (!old || !waiting.has(old.state)) return {success:false,error:'这条消息已经离开可编辑队列'};
  const locations = pendingLocations(id, old);
  if (!locations.length) return {success:false,error:'这条消息已离开本地队列，无法编辑'};
  const next = {id:randomUUID(), revision:++state.revision, text:text.trim(), state:'queued', createdAt:new Date().toISOString(), transport:'unknown'};
  for (const {owner,key} of locations) {
    if (!Array.isArray(owner[key])) continue;
    owner[key] = owner[key].map(value => queueEntryMatches(value, old) ? queueValueForItem(value, next) : value);
  }
  old.state='cancelled'; old.cancelledAt=new Date().toISOString(); old.editedInto=next.id;
  forgetDispatchedText(old);
  state.inputs.push(next); save(state);
  const manager=findManager(id); manager?.emit?.('queue-update', id, manager.getScheduledMessages?.(id) ?? []);
  return {success:true,inputId:next.id,previousInputId:old.id,text:next.text};
}
function moveInput(id, inputId, direction) {
  validId(id);
  if (!['up','down'].includes(direction)) return {success:false,error:'无效的移动方向'};
  const state=read(id), item=state.inputs.find(value=>value.id===inputId);
  if (!item || !waiting.has(item.state)) return {success:false,error:'这条消息不在可调整的队列中'};
  const locations=pendingLocations(id,item); let moved=false;
  for (const {owner,key} of locations) {
    const list=owner[key]; if (!Array.isArray(list)) continue;
    const index=list.findIndex(value=>queueEntryMatches(value,item)); if(index<0)continue;
    const step=direction==='up'?-1:1; let swap=index+step;
    while(swap>=0&&swap<list.length&&!tokens(inputText(list[swap])).length)swap+=step;
    if(swap<0||swap>=list.length)continue;
    [list[index],list[swap]]=[list[swap],list[index]]; moved=true;
  }
  if(!moved)return {success:false,error:direction==='up'?'已经是队首':'已经是队尾'};
  const ordered=locations[0]?.owner?.[locations[0].key];
  if(Array.isArray(ordered)) {
    const ids=ordered.flatMap(value=>tokens(inputText(value))).map(token=>token.id);
    const rank=new Map(ids.map((value,index)=>[value,index]));
    for(const row of state.inputs)if(rank.has(row.id))row.queuePosition=rank.get(row.id);
  }
  save(state); findManager(id)?.emit?.('queue-update',id,findManager(id)?.getScheduledMessages?.(id)??[]);
  return {success:true,inputId};
}
function clearQueue(id) {
  validId(id);
  const state=read(id);
  const targets=state.inputs.filter(item=>waiting.has(item.state)&&!item.sentAt&&withdrawalStatus(id,item).canCancel);
  let removed=0;
  for(const item of targets){
    const result=cancelInput(id,item.id,false);
    if(result.removed)removed++;
  }
  const manager=findManager(id);
  manager?.emit?.('queue-update',id,manager.getScheduledMessages?.(id)??[]);
  return {success:true,removed};
}
async function sendNow(id, inputId) {
  validId(id);
  if(typeof inputId!=='string'||inputId.length>100)return {success:false,error:'无效的消息编号'};
  const state=read(id),item=state.inputs.find(value=>value.id===inputId);
  if(!item||!waiting.has(item.state))return {success:false,error:'这条消息已离开待发送队列'};
  const status=withdrawalStatus(id,item);
  if(!status.canCancel)return {success:false,error:status.cancelReason==='sent'?'这条消息已经发出':'这条消息已离开本地队列，无法插队发送'};
  const manager=findManager(id),session=manager?.sessions.get(id);
  if(!manager||!session)return {success:false,error:'当前会话不可用'};
  // Remove only the promoted item from local queues; keep all other queued items intact.
  const locations=pendingLocations(id,item);
  for(const {owner,key} of locations)for(let i=owner[key].length-1;i>=0;i--)if(matchesInput(owner[key][i],item))owner[key].splice(i,1);
  const text=item.text;
  item.state='cancelled';
  item.cancelledAt=new Date().toISOString();
  item.promotedAt=item.cancelledAt;
  delete item.error;
  forgetDispatchedText(item);
  state.cancelledInputIds=[...new Set([...(state.cancelledInputIds||[]),item.id])];
  const adapter=manager.resolveAdapter?.(session.provider),native=adapter?.sessions?.get(id);
  for(const owner of [native,native?.adapter])if(Array.isArray(owner?.messages))owner.messages=withoutCancelled(id,owner.messages);
  save(state);
  manager.emit?.('queue-update',id,manager.getScheduledMessages?.(id)??[]);

  // Temporarily stash remaining queued entries so aborting the current turn does not
  // accidentally flush or drop them before the promoted message starts.
  const stashed=[];
  const stash=(owner,key)=>{
    if(!Array.isArray(owner?.[key])||!owner[key].length)return;
    stashed.push({owner,key,items:owner[key].splice(0)});
  };
  for(const key of ['pendingMessages','scheduledMessages','runningInputQueue'])stash(session,key);
  if(typeof adapter?.takeRoundInput==='function')stash(native,'pendingMessages');
  stash(native,'delayedInputQueue');
  stash(adapter?.inputStreams?.get(id),'queue');
  const restoreStash=()=>{
    for(const {owner,key,items} of stashed){
      if(!Array.isArray(owner[key]))owner[key]=[];
      owner[key].push(...items);
    }
    stashed.length=0;
  };

  try{
    if(['running','starting'].includes(session.status)){
      require('./transient-stream-recovery.cjs').cancelSession(id);
      const rawAbort=manager.__shineRawAbortSession;
      if(typeof rawAbort==='function')await Promise.resolve(rawAbort.call(manager,id));
      else if(typeof adapter?.abortCurrentTurn==='function')await Promise.resolve(adapter.abortCurrentTurn(id));
      if(typeof native?.agentLoop?.waitForSettled==='function'){
        await Promise.race([
          Promise.resolve(native.agentLoop.waitForSettled()).catch(()=>{}),
          new Promise(resolve=>setTimeout(resolve,3000)),
        ]);
        await new Promise(resolve=>setImmediate(resolve));
        native.agentLoop.resetToIdle?.();
      }
      if(native){
        if(native.adapter)native.adapter.status='waiting_input';
        native.status='waiting_input';
      }
      session.status='waiting_input';
      adapter?.emit?.('status-change',id,'waiting_input');
    }
    const result=await manager.sendMessage(id,text,{source:'user'});
    restoreStash();
    save(state);
    manager.emit?.('queue-update',id,manager.getScheduledMessages?.(id)??[]);
    return {success:true,inputId:result?.inputId||item.id,promotedFrom:item.id,dispatched:result?.dispatched!==false};
  }catch(error){
    restoreStash();
    const failed=create(id,text,'failed');
    change(id,failed.id,{error:error?.message||'立即插队发送失败，可重试'});
    manager.emit?.('queue-update',id,manager.getScheduledMessages?.(id)??[]);
    return {success:false,error:error?.message||'立即插队发送失败，可重试',inputId:failed.id};
  }
}
function register(ipcMain) {
  ipcMain.handle('dev:input-flow:update',(_event,id,inputId,text)=>updateInput(id,inputId,text));
  ipcMain.handle('dev:input-flow:move',(_event,id,inputId,direction)=>moveInput(id,inputId,direction));
  ipcMain.handle('dev:input-flow:clear',(_event,id)=>clearQueue(id));
  ipcMain.handle('dev:input-flow:send-now',(_event,id,inputId)=>sendNow(id,inputId));
  ipcMain.handle('dev:input-flow:cancel',(_event,id,inputId)=>cancelInput(id,inputId,true));
  ipcMain.handle('dev:input-flow:resolve',(_event,id,inputId,action)=>{
    validId(id);
    if(!['restore','dismiss','ack-draft'].includes(action))return {success:false,error:'无效的处理方式'};
    const state=read(id),item=state.inputs.find(i=>i.id===inputId);
    if(action==='ack-draft'){
      if(item?.state!=='cancelled'||!item.pendingDraftRestore)return {success:false,error:'没有待写入的草稿'};
      delete item.pendingDraftRestore;
      item.resolvedAt=new Date().toISOString();
      save(state);
      return {success:true,inputId:item.id};
    }
    const stoppedWhileQueued=item?.state==='cancelled'&&item.stoppedWhileQueued&&!item.resolvedAt;
    if(stoppedWhileQueued && action==='restore'){
      if(!item.pendingDraftRestore){item.pendingDraftRestore=true;save(state);}
      return {success:true,inputId:item.id};
    }
    if(item?.pendingDraftRestore)return {success:false,error:'正在恢复到草稿'};
    if(!stoppedWhileQueued&&(!item||!['submitted','interrupted'].includes(item.state)))return {success:false,error:'这条消息已处理或不需要恢复'};
    if(withdrawalStatus(id,item).canCancel)return {success:false,error:'这条消息仍在本地队列，请使用撤回，避免重复发送'};
    const text=action==='restore'?item.text:undefined;
    if(!stoppedWhileQueued)item.state=action==='restore'?'restored':'dismissed';
    item.resolvedAt=new Date().toISOString();
    save(state);
    return {success:true,...text!==undefined?{text,inputId:item.id}:{}};
  });
  ipcMain.handle('dev:input-flow:get',(event,id)=>{
    validId(id);
    if(!subscribers.has(event.sender)){subscribers.set(event.sender,new Set());event.sender.once('destroyed',()=>subscribers.delete(event.sender));}
    const ids=subscribers.get(event.sender);if(ids.size>=128)ids.clear();ids.add(id);
    const state=read(id);
    let changed=reconcileFromHistory(id,state);
    // The renderer polls this while unconfirmed rows exist, so a handed-off
    // input whose turn already ended leaves "invisible submitted" here.
    if(settleOrphans(id))changed=true;
    if(changed)save(state);
    return snapshot(id);
  });
  // A turn that fails can never deliver its handed-off inputs. Sending again
  // must not be queued behind a stale "running" session, so the composer calls
  // this before dispatch and gets the settled rows back.
  ipcMain.handle('dev:input-flow:settle',(_event,id)=>{
    validId(id);
    const state=read(id);
    if(settleOrphans(id))save(state);
    return snapshot(id);
  });
  ipcMain.handle('dev:input-flow:retry',async(_event,id,inputId)=>{
    validId(id);
    const state=read(id),item=state.inputs.find(i=>i.id===inputId);
    if(!item||!['failed','interrupted'].includes(item.state))return {success:false,error:'这条消息当前不需要重试'};
    const manager=managers.get(id)||[...managerSet].find(m=>m.sessions.has(id));
    if(!manager)return {success:false,error:'请先恢复此会话再重试'};
    const sessionMeta=manager.sessions.get(id);
    if(!sessionMeta)return {success:false,error:'请先恢复此会话再重试'};
    const adapter=manager.resolveAdapter(sessionMeta.provider),session=adapter?.sessions?.get(id);
    const loopState=session?.agentLoop?.getState();
    if(loopState&&!['idle','turn_complete','error','aborted'].includes(loopState))return {success:false,error:'模型仍在处理或自动重试，请稍后再试'};
    if(session?.agentLoop&&session.contextManager){
      const messages=session.contextManager.getMessages(),users=messages.filter(m=>m.role==='user');
      const alreadyInContext=users.some(m=>tokens(m.content).some(t=>t.id===inputId));
      if(alreadyInContext){
        if(!tokens(users.at(-1)?.content).some(t=>t.id===inputId))return {success:false,error:'此后已有新的对话，请直接说明最新要求，避免重复执行旧消息'};
        item.state='submitted';delete item.error;save(state);
        session.status='running';adapter.emit('status-change',id,'running');
        session.agentLoop.retryLastTurn().catch(()=>change(id,item.id,{state:'failed',error:'重试失败，请检查网络状态'}));
        return {success:true};
      }
    }
    // A failure may leave an envelope in a native queue. Remove that exact
    // envelope before explicit retry; never remove another user's message.
    if(Array.isArray(session?.pendingMessages))session.pendingMessages=session.pendingMessages.filter(t=>!tokens(t).some(t=>t.id===inputId));
    item.state='queued';delete item.error;save(state);
    try {await manager.sendMessage(id,envelope(item),{source:'user'});return {success:true};}
    catch {change(id,item.id,{state:'failed',error:'重试失败，请检查会话或网络状态'});return {success:false,error:'重试失败，请检查会话或网络状态'};}
  });
}
module.exports={installManager,register,strip,tokens,needsReview,review,beginRequest,requestFailed,snapshot,cancelInput,updateInput,moveInput,clearQueue,sendNow,
  // Isolated state tests use a temporary profile, never the live profile.
  reconcileDelivered, settleOrphans,
  configureForTest(root,options={}){storageRoot=root;ledgers.clear();managers.clear();managerSet.clear();subscribers.clear();dispatchingInputs.clear();dispatchedTexts.clear();activeSingleDispatch.clear();historySource=options.history;}};
