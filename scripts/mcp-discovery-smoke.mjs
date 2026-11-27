import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {root,openIsolatedDevApp,completeOnboarding} from './electron-test-helper.mjs';
const require=createRequire(path.join(root,'package.json')), WebSocket=require('ws');
const output=fs.mkdtempSync(path.join(root,'.test-data','mcp-discovery-'));
const file=path.join(output,'upload-proof.txt'),download=path.join(output,'download-proof.txt');
const proof='ShineAI transfer fixture '+Date.now();fs.writeFileSync(file,proof);
const report={checks:{},errors:[]},calls=[];let uploaded='',base,app,page,ws,seq=0;const pending=new Map();
const html=`<!doctype html><meta charset=utf-8><title>Transfer fixture</title><input id=file type=file><button id=upload onclick="(async()=>{const f=document.querySelector('#file').files[0];const r=await fetch('/upload',{method:'POST',body:f});document.querySelector('#result').textContent=await r.text()})()">Upload</button><a id=download href=/download>Download</a><output id=result></output>`;
function answer(res,delta,finish='stop'){res.writeHead(200,{'content-type':'text/event-stream'});for(const x of [{delta,finish_reason:null},{delta:{},finish_reason:finish}])res.write('data: '+JSON.stringify({id:'fixture',choices:[{index:0,...x}]})+'\n\n');res.end('data: [DONE]\n\n');}
const server=http.createServer(async(req,res)=>{
 if(req.url==='/fixture'){res.setHeader('content-type','text/html');res.end(html);return;}
 if(req.url==='/download'){res.writeHead(200,{'content-type':'application/octet-stream','content-disposition':'attachment; filename="download-proof.txt"'});res.end(proof);return;}
 if(req.method==='GET'){res.writeHead(404);res.end();return;}
 let raw='';for await(const b of req)raw+=b;
 if(req.url==='/upload'){uploaded=raw;res.end('uploaded:'+raw.length);return;}
 const body=JSON.parse(raw);calls.push(body);const tools=(body.messages||[]).filter(m=>m.role==='tool');
 if(tools.length>=6){answer(res,{content:'BROWSER_READY'});return;}
 const plan=[['search',{query:'browser',server_id:'shineai-claw'}],['browser_navigate',{url:base+'/fixture'}],['browser_get_capabilities',{}],['browser_execute_action',{action:{type:'upload',selector:{css:'#file'},files:[file]}}],['browser_execute_action',{action:{type:'click',selector:{css:'#upload'}}}],['browser_execute_action',{action:{type:'download',selector:{css:'#download'},timeoutMs:5000}}]];
 const [tool,args]=plan[tools.length];
 answer(res,{tool_calls:[{index:0,id:'transfer-'+tools.length,type:'function',function:{name:tool==='search'?'search_mcp_tools':'call_mcp_tool',arguments:JSON.stringify(tool==='search'?args:{server_id:'shineai-claw',tool_name:tool,arguments:args})}}]},'tool_calls');
});
async function until(fn,label,timeout=30000){const end=Date.now()+timeout;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Timeout '+label);}
function results(){return calls.flatMap(b=>(b.messages||[]).filter(m=>m.role==='tool').map(m=>{try{return JSON.parse(m.content)}catch{return {}}}));}
async function connect(url){ws=new WebSocket(url);await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j)});ws.on('message',d=>{const m=JSON.parse(String(d)),p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}});}
function send(method,params={}){const id=++seq;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},10000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))});}
async function evaluate(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;}
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
 ({app,page}=await openIsolatedDevApp(output,{auth:19876,meeting:18876},{SHINEAI_TEST_LANGUAGE:'zh-CN',SHINEAI_BROWSER_CDP:'1',SHINEAI_INTERNAL_CDP_PORT:'28776',SHINEAI_BROWSER_CDP_FACADE_PORT:'19877'}));await completeOnboarding(page);
 const aliases=await page.evaluate(async()=>{const t=await(await fetch('./assets/index-0LVJEr5c.js')).text();return Object.fromEntries(['useButlerStore','useUIStore','useSessionStore'].map(n=>[n,t.match(new RegExp(n+' as (\\w+)'))[1]]));});
 await page.evaluate(url=>window.shineAI.provider.create({id:'transfer-fixture',name:'Transfer fixture',adapterType:'openai-api',command:'api',enabled:true,apiBaseUrl:url,apiKey:'fixture',defaultModel:'fixture'}),base+'/v1');
 const created=await page.evaluate(dir=>window.shineAI.session.create({name:'Browser transfer',workingDirectory:dir,providerId:'transfer-fixture',model:'fixture',permissionMode:'full_auto',worktreeEnabled:false}),output);assert.equal(created.success,true);const id=created.sessionId||created.id;
 await app.evaluate(({app,webContents},params)=>{const seen=new WeakSet();const attach=wc=>{if(seen.has(wc.session))return;seen.add(wc.session);wc.session.on('will-download',(_e,item)=>{if(item.getURL()===params.url)item.setSavePath(params.path)})};webContents.getAllWebContents().forEach(attach);app.on('web-contents-created',(_e,wc)=>attach(wc));},{url:base+'/download',path:download});
 assert.equal(fs.existsSync(path.join(output,'mcp-tool-meta-cache.json')),false);
  await page.evaluate(id=>window.shineAI.session.sendMessage(id,'Run transfer fixture'),id);
 await until(()=>results().some(v=>v.endpoint?.port),'browser capability');const cap=results().find(v=>v.endpoint?.port);report.capability=cap;
 await until(()=>results().some(v=>v.action==='download'),'native download receipt',30000);
 report.transfers=results().filter(v=>v.action==='upload'||v.action==='download');
 assert.ok(report.transfers.some(v=>v.action==='upload'&&v.ok===true));assert.ok(report.transfers.some(v=>v.action==='download'&&v.ok===true));
 assert.equal(uploaded,proof);report.checks.uploadReachesServerWithExactBytes=true;
 await until(()=>fs.existsSync(download),'download file');assert.equal(fs.readFileSync(download,'utf8'),proof);report.checks.downloadLandsWithExactBytes=true;
 report.checks.actualMcpTransferToolsVerified=true;
  fs.writeFileSync(path.join(output,'tool-results.json'),JSON.stringify(results(),null,2));
  const found=results().find(v=>Array.isArray(v.tools)&&v.tools.some(t=>[t.name,t.toolName,t.tool_name].includes('browser_navigate')));
  assert.ok(found,'Model must discover browser_navigate before invoking it');report.discovery=found;report.checks.emptyCacheSearchThenBrowserCall=true;
  await until(async()=>{const list=await page.evaluate(()=>window.shineAI.session.getAll());const a=Array.isArray(list)?list:list.sessions||list.data||[];return a.some(s=>s.id===id&&s.status==='waiting_input')},'idle session');
  await page.evaluate(async({aliases,id})=>{const mod=await import('./assets/index-0LVJEr5c.js');const list=await window.shineAI.session.getAll();const sessions=Array.isArray(list)?list:list.sessions||list.data||[];mod[aliases.useSessionStore].setState({sessions});},{aliases,id});
  report.switchSamples=[];
  for(const model of ['fixture-2','fixture-3','fixture']){const result=await page.evaluate(async({aliases,id,model})=>{const store=(await import('./assets/index-0LVJEr5c.js'))[aliases.useSessionStore];const start=performance.now();await store.getState().switchProvider(id,'transfer-fixture',{model});return {durationMs:performance.now()-start,model:store.getState().sessionInitData[id]?.model};},{aliases,id,model});report.switchSamples.push(result);assert.equal(result.model,model);}
  report.checks.actualRendererSameApiModelSwitch=true;
}catch(e){report.errors.push(e.stack||e.message);process.exitCode=1;}
finally{ws?.close();if(app)await app.close();server.closeAllConnections();server.close();fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({output,...report},null,2));}
