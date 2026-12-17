import {test} from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import fs from 'node:fs';import {patchMcpDiscovery,patchDiscoveryAgent} from '../scripts/patch-mcp-discovery.mjs';import vm from 'node:vm';
test('main patch is scoped to bootstrap and preserves unrelated same-name function',()=>{const s=fs.readFileSync(new URL('../src/main/index.js',import.meta.url),'utf8');assert.equal(patchMcpDiscovery(s),s);const marker=s.indexOf('/* shine-on-demand-discovery */');assert.ok(marker>s.indexOf('async function VOt({app:a02,sendToRenderer:a03,dataDir:a04})'));assert.equal(s.split('/* shine-on-demand-discovery */').length,2);assert.ok(s.includes('function a0d(a0h){const dh2=a01;this["capacity"]=0x0|a0h,this["map"]=Object["create"](null),this["list"]=new a0f();'));assert.throws(()=>patchMcpDiscovery('function a0d(a0h){}'),/scope missing/)});
const require=createRequire(import.meta.url);const {install}=require('../src/main/extensions/mcp-discovery.cjs');
test('only tool search gets the longer bridge budget',()=>{const source='function Se(_0x61afc7,_0x3281f1){return Ie(_0x61afc7,_0x3281f1,2500,100);}';const next=patchDiscoveryAgent(source);const ctx={Ie:(...args)=>args};vm.runInNewContext(next,ctx);assert.equal(ctx.Se('mcp:search_tools',{}).slice(2).join(','),'20000,1000');assert.equal(ctx.Se('mcp:list_servers',{}).slice(2).join(','),'2500,100');assert.equal(patchDiscoveryAgent(next),next);assert.throws(()=>patchDiscoveryAgent('function Se(){}'),/anchor/)});
test('runtime configuration change recycles an active stale client',async()=>{const f=fixture();await f.api.search('browser','browser');f.gateway.activeClients.set('browser',{});const recycled=[];f.gateway.recycleServerForRetry=async id=>{recycled.push(id);f.gateway.activeClients.delete(id)};f.gateway.configs.get('browser').v=2;assert.equal(f.api.snapshot(['browser']).discovery.servers[0].status,'not_discovered');await f.api.search('browser','browser');assert.deepEqual(recycled,['browser']);assert.equal(f.attempts.length,2)});
function fixture(options={}){let clock=1000000;const attempts=[];const gateway={configs:new Map([['browser',{v:1}],['other',{v:1}]]),activeClients:new Map(),preScanCacheEnabled:true,preScanCacheEntries:new Map(),toolRegistry:[],ensurePreScanCacheLoaded(){},configFingerprint(c){return String(c.v)},searchTools(q,id){return this.toolRegistry.filter(t=>(!id||t.serverId===id)&&t.name.includes(q))},replaceToolMetasForServer(id,metas){this.toolRegistry=this.toolRegistry.filter(t=>t.serverId!==id).concat(metas)},buildToolMetas(id,r){return r.tools.map(t=>({...t,serverId:id}))},recordPreScanSuccess(id,fp,metas){this.preScanCacheEntries.set(id,{fingerprint:fp,metas,updatedAt:clock,failCount:0,nextRetryAt:0})},recordPreScanFailure(id,fp){this.preScanCacheEntries.set(id,{fingerprint:fp,metas:[],updatedAt:clock,failCount:1,nextRetryAt:clock+30000})},async ensureClient(id){attempts.push(id);return {listTools:async()=>({tools:[{name:'browser_navigate'}]})}},isUnauthorizedError(e){return e.code===401}};return {gateway,attempts,api:install(gateway,{now:()=>clock,timeoutMs:20,...options}),advance:ms=>clock+=ms};}
test('empty cache is not offline; scoped concurrent search discovers once',async()=>{const f=fixture();assert.equal(f.api.snapshot().discovery.servers[0].status,'not_discovered');assert.equal(f.attempts.length,0);const [a,b]=await Promise.all([f.api.search('browser','browser'),f.api.search('browser','browser')]);assert.equal(a.tools.length,1);assert.equal(b.tools.length,1);assert.deepEqual(f.attempts,['browser']);assert.equal(a.warnings.length,0)});
test('valid matching cache avoids connections; missing match refreshes once',async()=>{const f=fixture();f.gateway.recordPreScanSuccess('browser','1',[{name:'old_tool',serverId:'browser'}]);await f.api.search('old','browser');assert.equal(f.attempts.length,0);assert.equal((await f.api.search('browser','browser')).tools.length,1);await f.api.search('absent','browser');assert.equal(f.attempts.length,1)});
test('expired and fingerprint-invalid cache discover on demand',async()=>{for(const mode of ['expired','changed']){const f=fixture();f.gateway.recordPreScanSuccess('browser','1',[{name:'old',serverId:'browser'}]);if(mode==='expired')f.advance(86400001);else f.gateway.configs.get('browser').v=2;assert.equal((await f.api.search('browser','browser')).tools.length,1);assert.equal(f.attempts.length,1)}});
test('failure vs authorization and backoff are explicit; no exception text leaks',async()=>{for(const code of [500,401]){const f=fixture();f.gateway.ensureClient=async id=>{f.attempts.push(id);throw Object.assign(Error('secret connection string'),{code})};const r=await f.api.search('browser','browser');assert.equal(r.discovery.servers[0].status,code===401?'authorization_required':'connection_failed');assert.ok(!JSON.stringify(r).includes('secret'));await f.api.search('browser','browser');assert.equal(f.attempts.length,1);f.advance(30001);await f.api.search('browser','browser');assert.equal(f.attempts.length,2)}});
test('slow discovery is reported running and subsequent searches share flight',async()=>{const f=fixture();let release;f.gateway.ensureClient=id=>{f.attempts.push(id);return new Promise(r=>release=()=>r({listTools:async()=>({tools:[]})}))};const r=await f.api.search('x','browser');assert.equal(r.discovery.status,'running');const next=f.api.search('x','browser');release();const done=await next;assert.equal(done.discovery.servers[0].status,'discovered_empty');assert.equal(done.warnings.length,0);assert.equal(f.attempts.length,1)});

const guard = require('../src/main/chunks/AgentMCPServerPathGuard-B4oe9EWb.js');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('global search returns available matches without opening unrelated services', async () => {
  const f = fixture();
  f.gateway.toolRegistry.push({name:'web_search',serverId:'__builtin__'});
  const result = await f.api.search('web_search');
  assert.equal(result.tools[0].name,'web_search');
  assert.deepEqual(f.attempts,[]);
  assert.equal(result.discovery.status,'incomplete');
  assert.ok(result.warnings.every(w=>w.code==='external_mcp_not_discovered'));
});

test('fast matches return before a slow peer; late metadata is reusable', async () => {
  const f = fixture({timeoutMs:1200});
  let finish;
  f.gateway.ensureClient = async id => {
    f.attempts.push(id);
    return {listTools: () => id === 'browser' ? new Promise(r=>{finish=r;}) : {tools:[{name:'web search'}]}};
  };
  const query = f.api.search('web search');
  let early;
  query.then(value=>{early=value;});
  await tick();
  assert.equal(early?.tools[0]?.serverId,'other');
  assert.equal(early.discovery.status,'running');
  assert.ok(early.warnings.some(w=>w.code==='external_mcp_discovering'));
  const scoped = f.api.search('browser','browser');
  finish({tools:[{name:'browser_navigate'}]});
  assert.equal((await scoped).tools[0].name,'browser_navigate');
  assert.deepEqual(f.attempts,['browser','other']);
});

test('default global discovery returns a partial snapshot before the real AgentMCP CallTool guard', async () => {
  const f = fixture({timeoutMs:undefined});
  let finish;
  f.gateway.ensureClient = async id => ({ listTools: () => id === 'other' ? {tools:[]} : new Promise(r=>{finish=r;}) });
  const outer = guard.resolveCallToolBudgetMs('search_mcp_tools',{query:'web search'});
  const start = performance.now();
  const result = await f.api.search('web search');
  const elapsed = performance.now()-start;
  finish({tools:[]});
  assert.ok(elapsed < outer - 2500, `elapsed ${elapsed}, upper deadline ${outer}`);
  assert.equal(result.discovery.status,'running');
  assert.deepEqual(result.tools,[]);
  assert.equal(result.discovery.servers.find(s=>s.server_id==='other').status,'discovered_empty');
});

test('a slow cold connection shares the list already fetched by spawnServer', async () => {
  const f = fixture({timeoutMs: 1000});
  let release, lists = 0;
  const ready = new Promise(resolve => { release = resolve; });
  const client = { async listTools() { lists++; await ready; return {tools:[{name:'browser_navigate'}]}; } };
  f.gateway.ensureClient = async id => {
    f.attempts.push(id);
    const metas = f.gateway.buildToolMetas(id, await client.listTools());
    f.gateway.replaceToolMetasForServer(id, metas);
    f.gateway.activeClients.set(id, {client});
    return client;
  };
  const first = f.api.search('browser','browser');
  await tick();
  assert.equal(f.api.snapshot(['browser']).discovery.status, 'running');
  const second = f.api.search('browser','browser');
  release();
  for (const result of await Promise.all([first, second])) {
    assert.equal(result.discovery.status, 'completed');
    assert.equal(result.tools[0].name, 'browser_navigate');
  }
  assert.equal(lists, 1);
  assert.deepEqual(f.attempts, ['browser']);
  assert.equal(f.gateway.preScanCacheEntries.get('browser').metas[0].name, 'browser_navigate');
});

test('unchanged cached rows are not proof of a successful startup listing', async () => {
  const f = fixture({timeoutMs: 1000});
  f.gateway.recordPreScanSuccess('browser','1',[{name:'old_tool',serverId:'browser'}]);
  let lists = 0;
  const client = {async listTools() { lists++; return {tools:[{name:'browser_navigate'}]}; }};
  f.gateway.ensureClient = async id => {
    f.gateway.activeClients.set(id, {client});
    return client;
  };
  const result = await f.api.search('browser','browser');
  assert.equal(lists, 1);
  assert.equal(result.tools[0].name,'browser_navigate');
  assert.deepEqual(f.gateway.toolRegistry.map(row=>row.name), ['browser_navigate']);
});

test('a hung discovery enters backoff and cannot overwrite its replacement', async () => {
  const f = fixture({clientTimeoutMs:25,timeoutMs:250});
  let finish;
  const healthy = f.gateway.ensureClient;
  f.gateway.ensureClient = async () => ({listTools:()=>new Promise(r=>{finish=r;})});
  const result = await f.api.search('browser','browser');
  assert.equal(result.discovery.servers[0].status,'connection_failed');
  f.gateway.ensureClient = healthy;
  await f.api.search('browser','browser');
  assert.equal(f.attempts.length,0);
  f.advance(30001);
  assert.equal((await f.api.search('browser','browser')).tools.length,1);
  finish({tools:[{name:'late'}]});
  await tick();
  assert.deepEqual(f.gateway.toolRegistry.map(t=>t.name),['browser_navigate']);
});
