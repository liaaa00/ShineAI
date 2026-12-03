import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {root,openIsolatedDevApp,completeOnboarding} from './electron-test-helper.mjs';

const output=path.join(process.env.FEIBO_TMP || path.join(root,'.test-data'),'draft-isolation-'+Date.now());
const profile=path.join(output,'profile'),workspace=path.join(output,'workspace');
fs.mkdirSync(workspace,{recursive:true});
const report={checks:{},errors:[],scope:'Real workspace Electron, isolated profile, no external model calls'};
let app,page;
async function until(fn,label){const end=Date.now()+12000;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,40));}throw Error('Timed out: '+label);}
try{
 ({app,page}=await openIsolatedDevApp(profile,undefined,{SHINEAI_TEST_LANGUAGE:'zh-CN'}));
 page.setDefaultTimeout(15000);page.on('pageerror',e=>report.errors.push(e.message));
 await completeOnboarding(page);
 const source=fs.readFileSync(path.join(root,'src/renderer/assets/index-0LVJEr5c.js'),'utf8');
 const aliases=Object.fromEntries(['useSessionStore','useUIStore'].map(name=>[name,source.match(new RegExp(`${name} as (\\w+)`))[1]]));
 const ids=await page.evaluate(async({workspace,aliases})=>{
  const api=window.shineAI;await api.settings.update('backgroundAiAnalysisEnabled',false);
  const p=await api.provider.create({id:'draft-fixture',name:'草稿隔离测试',adapterType:'openai-api',command:'api',enabled:true,apiBaseUrl:'http://127.0.0.1:9/v1',apiKey:'fixture-only',defaultModel:'fixture'});
  const providerId=p.provider?.id||p.data?.id||p.id;
  const ids=[];for(const name of ['草稿隔离 A','草稿隔离 B']){const r=await api.session.create({name,workingDirectory:workspace,providerId,model:'fixture',permissionMode:'full_auto',worktreeEnabled:false});if(!r.success)throw Error(JSON.stringify(r));ids.push(r.sessionId||r.id);}
  const bundle=await import('./assets/index-0LVJEr5c.js');window.__draftUI=bundle[aliases.useUIStore];window.__draftSessions=bundle[aliases.useSessionStore];
  const ui=window.__draftUI.getState();
  ui.setDraftAttachments(ids[0],[{id:'draft-image-a',name:'草稿图片A.png',filePath:workspace+'/草稿图片A.png',previewUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZr8AAAAASUVORK5CYII='}]);
  ui.setDraftFileRefs(ids[0],[{id:'draft-file-a',name:'草稿文件A.md',ext:'md',filePath:workspace+'/草稿文件A.md'}]);
  await window.__draftSessions.getState().fetchSessions();window.__draftUI.getState().setActiveWorkspace('project');window.__draftUI.setState({newSessionEntryActive:false});
  return ids;
 },{workspace,aliases});
 const [a,b]=ids;
 const composer=page.locator('[data-shine-composer] textarea:visible').first();
 const row=id=>page.locator(`[data-tour="session-list"] [data-session-id="${id}"]`).first();
 const select=async id=>{await row(id).click();await composer.waitFor();};
 const expectText=async text=>{await until(async()=>await composer.inputValue()===text,'composer '+text);};
 const drafts=()=>page.evaluate(()=>{const s=window.__draftUI.getState();return {text:s.draftInputs,attachments:s.draftAttachments,refs:s.draftFileRefs};});
 await select(a);await composer.fill('A 未发送的中文草稿');
 await select(b);assert.equal(await composer.inputValue(),'','A draft leaked into empty B');
 await composer.fill('B 独立草稿');await select(a);await expectText('A 未发送的中文草稿');await select(b);await expectText('B 独立草稿');
 report.checks.idleSessionTextIsolation=true;
 for(let i=0;i<8;i++){await select(a);await expectText('A 未发送的中文草稿');await select(b);await expectText('B 独立草稿');}
 report.checks.rapidSwitchesPreserveBothDrafts=true;
 // Attachment and reference records were seeded before the first mount.
 await select(a);await expectText('A 未发送的中文草稿');
 assert.ok(await page.locator('[data-shine-composer]:visible').first().getByText('草稿文件A.md',{exact:true}).count());
 assert.ok(await page.locator('[data-shine-composer]:visible img').count());
 await select(b);await expectText('B 独立草稿');
 assert.equal(await page.locator('[data-shine-composer]:visible').first().getByText('草稿文件A.md',{exact:true}).count(),0);
 let saved=await drafts();assert.equal(saved.attachments[a]?.length,1);assert.equal(saved.refs[a]?.length,1);assert.equal(saved.attachments[b]?.length||0,0);assert.equal(saved.refs[b]?.length||0,0);
 report.checks.attachmentsAndFileRefsStayWithOwner=true;
 // Simulate the legacy global value written when an existing draft was restored.
 await composer.fill('');await select(a);await composer.fill('');
 await page.evaluate(()=>window.__draftSessions.getState().setDraftInput('A 撤回恢复的旧全局草稿'));
 await select(a);await select(b);assert.equal(await composer.inputValue(),'','Legacy global draft leaked into a different session');
 report.checks.legacyGlobalDraftCannotPopulateOtherSession=true;
 await composer.fill('B 仍然保留');await select(a);await composer.fill('A 最后一个字');
 // IME may not have emitted compositionend when navigation unmounts the editor.
 await composer.evaluate(el=>{el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;set.call(el,'A 中文输入法末尾');el.dispatchEvent(new Event('input',{bubbles:true}));});
 await select(b);await expectText('B 仍然保留');await select(a);await expectText('A 中文输入法末尾');
 report.checks.imeDraftSurvivesNavigation=true;
 saved=await drafts();assert.equal(saved.text[a],'A 中文输入法末尾');assert.equal(saved.text[b],'B 仍然保留');
 // Fail the actual renderer send boundary after navigating away; no request reaches a provider.
 await page.evaluate(()=>{window.__originalDraftSend=window.__draftSessions.getState().sendMessage;window.__draftSessions.setState({sendMessage:()=>new Promise((_resolve,reject)=>{window.__rejectDraftSend=()=>reject(Error('fixture permanent validation failure'));})});});
 await composer.fill('A 延迟失败消息');await page.locator('[data-shine-composer] [data-composer-send]:visible').first().click();
 await until(()=>page.evaluate(()=>!!window.__rejectDraftSend),'pending send');
 await select(b);await expectText('B 仍然保留');
 await page.evaluate(()=>window.__rejectDraftSend());
 await until(async()=>((await drafts()).text[a]||'').includes('A 延迟失败消息'),'failed send restores original owner');
 await expectText('B 仍然保留');await select(a);await until(async()=>(await composer.inputValue()).includes('A 延迟失败消息'),'failed draft restored visibly');
 report.checks.lateSendFailureRestoresOnlyOriginalSession=true;
 await page.evaluate(()=>window.__draftSessions.setState({sendMessage:window.__originalDraftSend}));
 await page.screenshot({path:path.join(output,'draft-a.png')});
 await select(b);await page.screenshot({path:path.join(output,'draft-b.png')});
 assert.deepEqual(report.errors,[]);
}catch(error){report.errors.push(error.stack||String(error));process.exitCode=1;}
finally{if(app)await app.close();fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,output},null,2));}
