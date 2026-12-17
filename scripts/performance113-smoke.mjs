import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {root,openIsolatedDevApp,completeOnboarding} from './electron-test-helper.mjs';
const output=path.join(process.env.FEIBO_TMP || path.join(root,'.test-data'),`performance113-${Date.now()}`),profile=path.join(output,'profile'),workspace=path.join(output,'workspace');fs.mkdirSync(workspace,{recursive:true});const report={scope:'Real isolated Electron, synthetic persisted history; no hosted model or installed profile.'};let app,page;
try{
 ({app,page}=await openIsolatedDevApp(profile,{auth:19962,meeting:18962},{SHINEAI_TEST_LANGUAGE:'zh-CN'}));await completeOnboarding(page);
 const {sid,other}=await page.evaluate(async workspace=>{await window.shineAI.settings.update('backgroundAiAnalysisEnabled',false);const p=await window.shineAI.provider.create({id:'paging-fixture',name:'分页验证',adapterType:'openai-api',command:'api',enabled:true,apiBaseUrl:'http://127.0.0.1:1/v1',apiKey:'fixture-only',defaultModel:'fixture'});const result=await window.shineAI.session.create({name:'正文与工具分离验证',workingDirectory:workspace,providerId:p.provider?.id || p.data?.id || p.id,model:'fixture',worktreeEnabled:false,permissionMode:'full_auto'});const other=await window.shineAI.session.create({name:'切换用空会话',workingDirectory:workspace,providerId:p.provider?.id || p.data?.id || p.id,model:'fixture',worktreeEnabled:false,permissionMode:'full_auto'});return {sid:result.sessionId || result.id,other:other.sessionId || other.id};},workspace);assert.ok(sid && other && sid !== other);
 report.seededRows=await app.evaluate(({app},{root,profile,sid})=>{if(app.getPath('userData')!==profile)throw Error('Unexpected profile');const path=process.getBuiltinModule('path'),require=process.getBuiltinModule('module').createRequire(path.join(root,'out/main/index.js'));const db=new(require('better-sqlite3'))(path.join(profile,'dev','claudeops.db'),{fileMustExist:true});let rows=0;try{const put=db.prepare('INSERT INTO conversation_messages(session_id,message_uuid,message_id,role,type,content,timestamp,tool_name,tool_input,tool_result,tool_use_id,is_error) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');db.transaction(()=>{for(let turn=0;turn<60;turn++){let step=0;const stamp=()=>new Date(Date.UTC(2026,0,1,turn,0,step++)).toISOString();const prefix=String(turn).padStart(3,'0');const add=(id,role,content,tool=null,input=null,result=null,useId=null,error=0)=>{put.run(sid,id,id,role,'text',content,stamp(),tool,input,result,useId,error);rows++;};add(prefix+'-user','user',`分页问题 ${turn}`);for(let tool=0;tool<(turn===59?150:10);tool++){const id=prefix+'-'+String(tool).padStart(3,'0');add(id+'-use','tool_use','读取测试内容','Read',JSON.stringify({file_path:`fixture-${turn}-${tool}.txt`}),null,id);add(id+'-result','tool_result','读取完成','Read',null,tool===0?'EACCES fixture detail':'output '+ 'x'.repeat(800),id,tool===0?1:0);}add(prefix+'-final','assistant',`分页回答 ${turn}`);}})();return rows;}finally{db.close();}},{root,profile,sid});
 report.ipc=await page.evaluate(async sid=>{const raw=await window.shineAI.session.getConversationPaged(sid,{limit:500}),page=await window.shineAI.session.getConversationPaged(sid,{mode:'dialogue',limit:100,recentToolLimit:200});if(page.error)throw Error(page.error);window.__pagingResult=page;return {rawRows:raw.messages.length,rawBytes:JSON.stringify(raw).length,dialogueRows:page.messages.length,dialogueBytes:JSON.stringify(page).length,dialogueTextRows:page.messages.filter(m=>!m.role.startsWith('tool_')).length,summaryCount:page.turnToolSummaries.length,oldestCursor:page.oldestCursor,hasMore:page.hasMore};},sid);
 assert.equal(report.ipc.rawRows,500);assert.equal(report.ipc.dialogueTextRows,100);assert.equal(report.ipc.dialogueRows,300);assert.equal(report.ipc.summaryCount,50);assert.ok(report.ipc.dialogueBytes<report.ipc.rawBytes);
 await page.evaluate(async sid=>{const source=await(await fetch('./assets/index-0LVJEr5c.js')).text();const bundle=await import('./assets/index-0LVJEr5c.js');const alias=name=>source.match(new RegExp(name+' as (\\w+)'))?.[1];window.__pagingStore=bundle[alias('useSessionStore')];const ui=bundle[alias('useUIStore')];await window.__pagingStore.getState().fetchSessions();ui.getState().setActiveWorkspace('project');ui.setState({newSessionEntryActive:false});await window.__pagingStore.getState().openSessionForChat(sid);},other);
 const select=id=>page.locator(`[data-tour="session-list"] [data-session-id="${id}"]`).first();
 await select(other).click();
 await page.waitForFunction(id=>window.__pagingStore.getState().selectedSessionId===id,other);
 await select(sid).click();
 const transcript=page.locator('[data-shine-transcript]:visible').first();await transcript.getByText('分页回答 59',{exact:true}).waitFor();
 await page.waitForFunction(sid=>window.__pagingStore.getState().conversationPagingMeta?.[sid]?.summaries?.['058-user'],sid);
 report.renderer=await page.evaluate(sid=>{const state=window.__pagingStore.getState();return {rows:state.conversations[sid].length,summaryCount:Object.keys(state.conversationPagingMeta[sid].summaries).length};},sid);assert.equal(report.renderer.rows,300);
 await page.screenshot({path:path.join(output,'collapsed.png')});
 const headers=transcript.locator('.sa-summary[aria-expanded]');
 await headers.last().waitFor();
 assert.equal(await headers.last().getAttribute('aria-expanded'),'true');
 assert.equal(await transcript.locator('[data-tool-use-id^="059-"] .wb-tool-row').count(),100);
 const more=transcript.locator('[data-shine-load-tools="059-user"]');await more.waitFor();await more.click();await page.waitForFunction(sid=>window.__pagingStore.getState().conversationPagingMeta[sid].summaries['059-user'].nextToolCursor,sid);
 await more.click();await page.waitForFunction(sid=>window.__pagingStore.getState().conversationPagingMeta[sid].summaries['059-user'].complete,sid);
 report.lastTurn=await page.evaluate(sid=>window.__pagingStore.getState().conversationPagingMeta[sid].summaries['059-user'],sid);assert.equal(report.lastTurn.loadedToolRows,300);
 // Expand the prior turn, which has no tool rows in the initial response.
 await headers.nth(await headers.count()-2).click();await page.waitForFunction(sid=>window.__pagingStore.getState().conversationPagingMeta[sid].summaries['058-user'].complete,sid);
 const failed=transcript.locator('[data-tool-use-id="058-000"]');await failed.locator('.wb-tool-row').click();await failed.locator('[data-shine-tool-detail]').first().waitFor();assert.ok((await failed.innerText()).includes('EACCES'));
 await page.screenshot({path:path.join(output,'expanded-detail.png')});
 const beforeOlder=await page.evaluate(sid=>window.__pagingStore.getState().conversationPagingMeta[sid].oldestCursor,sid);
 await transcript.evaluate(element=>{element.scrollTop=0;});
 // Exercise the existing history button/scroll listener; it must consume the dialogue cursor.
 // Original history loading is driven by the scroll handler after its local window expands.
 for(let attempt=0;attempt<12;attempt++) {
  await transcript.evaluate(element=>{element.scrollTop=1;element.dispatchEvent(new Event('scroll',{bubbles:true}));});
  await page.waitForTimeout(150);
  const advanced=await page.evaluate(({sid,before})=>window.__pagingStore.getState().conversationPagingMeta[sid].oldestCursor?.timestamp<before.timestamp,{sid,before:beforeOlder});
  if(advanced)break;
 }
 await page.waitForFunction(({sid,before})=>{const m=window.__pagingStore.getState().conversationPagingMeta[sid];return m.oldestCursor?.timestamp<before.timestamp;},{sid,before:beforeOlder},{timeout:15000});
 report.olderLoaded=true;
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/renderer/index.html')).setSize(1000,760));assert.equal(await transcript.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);await page.screenshot({path:path.join(output,'narrow.png')});
 const diagnostic=await page.evaluate(()=>window.shineAI.performance.report({tag:'longtask',durationMs:260,visibility:'visible',content:'must-not-be-written'}));report.performanceIpc=diagnostic;
 report.checks={recentActionsOpen:true,expandedOldTurn:true,loadMore:true,failedToolDetail:true,olderHistory:true,narrowNoOverflow:true};
 console.log(JSON.stringify({output,...report},null,2));
}catch(error){report.error=error.stack;try{await page?.screenshot({path:path.join(output,'failure.png')});}catch{}throw error;}finally{fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));await app?.close();}
