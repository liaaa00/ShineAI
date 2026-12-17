'use strict';
// Startup remains cache-only. Model searches discover missing metadata on demand
// through the existing transport/authentication path; tool execution gates are unchanged.
const controllers=new WeakMap();
const CACHE_MAX_AGE_MS=24*60*60*1000;
// The outer CallTool deadline for search_mcp_tools is 15s, including IPC,
// process startup and response encoding. Discovery is a partial-result query.
const SEARCH_MS = 3500, SCOPED_MS = 8000, CLIENT_MS = 30000;
function install(gateway,{now=Date.now,timeoutMs,clientTimeoutMs=CLIENT_MS}={}){
 if(controllers.has(gateway))return controllers.get(gateway);
 const flights=new Map(),states=new Map(),confirmed=new Map();
 const fingerprints=new Map([...gateway.configs.keys()].map(id=>[id,gateway.configFingerprint(gateway.configs.get(id))])),staleClients=new Set();
 const fingerprint=id=>gateway.configFingerprint(gateway.configs.get(id));
 const rows=id=>gateway.searchTools('',id);
 function state(id){
  const fp=fingerprint(id);
  if(fingerprints.has(id)&&fingerprints.get(id)!==fp){states.delete(id);confirmed.delete(id);gateway.replaceToolMetasForServer(id,[]);if(gateway.activeClients?.has(id))staleClients.add(id);}
  fingerprints.set(id,fp);const s=states.get(id);
  if(s&&s.fingerprint===fp)return {...s};
  gateway.ensurePreScanCacheLoaded();const cache=gateway.preScanCacheEntries.get(id);
  const valid=gateway.preScanCacheEnabled&&cache?.fingerprint===fp&&cache.failCount===0&&now()-cache.updatedAt<CACHE_MAX_AGE_MS;
  if(valid&&cache.metas.length){gateway.replaceToolMetasForServer(id,cache.metas);return {status:'cached',fingerprint:fp,tool_count:cache.metas.length};}
  // Existing connected metadata is usable, even when persistent caching is disabled.
  if(!staleClients.has(id)&&gateway.activeClients?.has(id)&&rows(id).length)return {status:'discovered',fingerprint:fp,tool_count:rows(id).length};
  if(cache?.fingerprint===fp&&cache.failCount>0)return {status:'connection_failed',fingerprint:fp,retry_at:cache.nextRetryAt};
  return {status:'not_discovered',fingerprint:fp};
 }
 async function discover(id,force=false){
  if (!gateway.configs.has(id)) return;
  const old = state(id), fp = old.fingerprint;
  const previous = flights.get(id);
  if (previous?.fp === fp) return previous.work;
  if (!force && old.retry_at > now()) return old;
  const flight = { fp };
  flights.set(id, flight);
  states.set(id, {status:'discovering', fingerprint:fp});
  const current = () => flights.get(id) === flight && gateway.configs.has(id) && fingerprint(id) === fp;
  // Keep a slow lookup shareable across calls. A permanently hung transport must
  // not pin discovery forever; its late reply must not overwrite a newer config.
  const list = async () => {
    if (staleClients.has(id)) {
      await gateway.recycleServerForRetry(id);
      if (!current()) return;
      staleClients.delete(id);
    }
    // On a cold start spawnServer already lists tools and replaces the server's
    // metadata. A failed startup listing can leave old, cached rows untouched.
    const before = gateway.activeClients?.has(id) ? null : rows(id);
    const client = await gateway.ensureClient(id);
    if (!current()) return;
    if (before && gateway.activeClients?.get(id)?.client === client) {
      const fresh = rows(id);
      if (fresh.length !== before.length || fresh.some((row, i) => row !== before[i])) {
        return { fresh };
      }
    }
    return { listed: await client.listTools() };
  };
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('MCP discovery deadline')), clientTimeoutMs);
    timer.unref?.();
  });
  flight.work = Promise.race([Promise.resolve().then(list), expiry]).then(result => {
    if (!current() || !result) return;
    const metas = result.fresh ?? gateway.buildToolMetas(id, result.listed);
    if (!result.fresh) gateway.replaceToolMetasForServer(id,metas);
    gateway.recordPreScanSuccess(id,fp,metas);
    confirmed.set(id,fp);
    states.set(id,{status:metas.length?'discovered':'discovered_empty',fingerprint:fp,tool_count:metas.length});
  }).catch(error => {
    if (!current()) return;
    gateway.recordPreScanFailure(id,fp);
    const status = gateway.isUnauthorizedError?.(error) ? 'authorization_required' : 'connection_failed';
    states.set(id,{status,fingerprint:fp,retry_at:gateway.preScanCacheEntries.get(id)?.nextRetryAt || now()+30000});
  }).finally(() => {
    clearTimeout(timer);
    if (flights.get(id) === flight) flights.delete(id);
  });
  return flight.work;
 }
 function snapshot(ids=[...gateway.configs.keys()]){
  const servers=ids.filter(id=>gateway.configs.has(id)).map(id=>({server_id:id,...state(id)}));
  const warnings=servers.filter(s=>!['cached','discovered','discovered_empty'].includes(s.status)).map(s=>({code:'external_mcp_'+s.status,server_ids:[s.server_id],message:s.status==='not_discovered'?'Tool metadata has not been discovered; a matching search will discover this service.':s.status==='discovering'?'Tool discovery is still running; connection failure has not been established.':s.status==='authorization_required'?'Discovery attempted a connection and requires authorization.':'Discovery attempted a connection and failed; retry is subject to backoff.',...(s.retry_at?{retry_at:s.retry_at}:{})}));
  const status=servers.some(s=>s.status==='discovering')?'running':warnings.length?'incomplete':'completed';
  return {warnings,discovery:{status,servers:servers.map(({fingerprint,...s})=>s)}};
 }
 async function search(query='',serverId){
  if(typeof query!=='string'||query.length>4096||serverId!=null&&(typeof serverId!=='string'||serverId.length>256))throw Error('Invalid MCP discovery query');
  const ids=serverId?[serverId].filter(id=>gateway.configs.has(id)):[...gateway.configs.keys()];
  const wanted=[];
  for(const id of ids){
   const s=state(id),fp=fingerprint(id);
   const missingMatch=query.trim()&&!gateway.searchTools(query,id).length;
   const force=s.status==='cached'&&missingMatch&&confirmed.get(id)!==fp;
   if(force||s.status==='not_discovered'||s.status==='discovering'||(['connection_failed','authorization_required'].includes(s.status)&&!(s.retry_at>now())))wanted.push({id,force});
  }
  const results = () => ({tools:gateway.searchTools(query,serverId), ...snapshot(ids)});
  const haveMatch = () => !serverId && !!query.trim() && gateway.searchTools(query,serverId).length > 0;
  if (!wanted.length || haveMatch()) return results();
  // New services get a chance even when a previous query left slow clients pending.
  wanted.sort((a,b) => Number(flights.has(a.id)) - Number(flights.has(b.id)));
  const budget = serverId ? SCOPED_MS : SEARCH_MS;
  const wait = Math.max(1, Math.min(Number(timeoutMs) || budget, budget));
  const until = performance.now() + wait;
  let cursor = 0, finished = false, timer;
  const deadline = new Promise(resolve => { timer = setTimeout(resolve, wait); });
  let match;
  const found = new Promise(resolve => { match = resolve; });
  async function worker() {
    // Join a scoped lookup synchronously, even if scheduling consumed the budget.
    // The deadline promise still bounds waiting; never launch extra global work late.
    while (!finished && cursor < wanted.length && (serverId || performance.now() < until)) {
      const {id,force} = wanted[cursor++];
      await discover(id,force);
      if (finished) return;
      if (haveMatch()) { finished = true; match(); return; }
      // Let the bridge deliver pending replies before starting another process.
      if (cursor < wanted.length) await new Promise(resolve => setImmediate(resolve));
    }
  }
  try {
    const workers = Array.from({length:Math.min(3,wanted.length)}, worker);
    await Promise.race([Promise.all(workers),found,deadline]);
  } finally {
    finished = true;
    clearTimeout(timer);
  }
  return results();
 }
 const api={search,snapshot};controllers.set(gateway,api);return api;
}
module.exports={install,CACHE_MAX_AGE_MS};
