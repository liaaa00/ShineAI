import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {root,openIsolatedDevApp,completeOnboarding} from './electron-test-helper.mjs';

const data = fs.mkdtempSync(path.join(os.tmpdir(),'shine-reading-'));
const workspace = path.join(data,'workspace');
fs.mkdirSync(workspace);
fs.writeFileSync(path.join(workspace,'阅读样片.md'),'# 文档样片\n\n> 文档引用\n\n```js\nconst documentSample = 2;\n```\n');
const source=fs.readFileSync(path.join(root,'src/renderer/assets/index-0LVJEr5c.js'),'utf8');
const stores=Object.fromEntries(['useSessionStore','useSettingsStore','useUIStore'].map(name=>[name,source.match(new RegExp(name+' as (\\w+)'))[1]]));
const {app,page}=await openIsolatedDevApp(data,{auth:19677,meeting:18477});
try {
  await completeOnboarding(page);
  await page.evaluate(async({stores,workspace})=>{
    const module=await import('./assets/index-0LVJEr5c.js');
    const sessions=module[stores.useSessionStore], ui=module[stores.useUIStore];
    window.setReadingSize=value=>module[stores.useSettingsStore].getState().updateSetting('fontSize',value);
    const id='reading-smoke';
    await window.shineAI.workspace.create({name:'字号专项',rootPath:workspace,repos:[{repoPath:workspace,name:'fixture',isPrimary:true}]});
    sessions.setState({sessions:[{id,name:'字号专项',status:'idle',startedAt:Date.now(),workingDirectory:workspace,config:{workingDirectory:workspace,providerId:'codex',model:'fixture'}}],selectedSessionId:id});
    ui.getState().setActiveWorkspace('project');ui.setState({newSessionEntryActive:false});
    await sessions.getState().openSessionForChat(id);
    sessions.setState({conversations:{[id]:[{id:'answer',timestamp:Date.now(),role:'assistant',content:'[查看阅读样片](阅读样片.md)\n\n> 对话引用\n\n```js\nconst chatSample = 1;\n```'}]},conversationLoading:{}});
  },{stores,workspace});
  const chat=page.locator('pre.markdown-code-block').filter({hasText:'chatSample'}).first();
  const doc=page.locator('pre.markdown-code-block').filter({hasText:'documentSample'}).first();
  const sample=async block=>block.evaluate(pre=>{
    const body=pre.closest('.markdown-body'),copy=pre.previousElementSibling,quote=body.querySelector('blockquote');
    return {body:parseFloat(getComputedStyle(body).fontSize),edge:getComputedStyle(pre).borderLeftWidth,quote:getComputedStyle(quote).borderLeftWidth,copy:getComputedStyle(copy).opacity};
  });
  await chat.waitFor();
  const sizes=[];
  for(const size of [14,18]){
    await page.evaluate(value=>window.setReadingSize(value),size);
    await page.waitForFunction(size=>parseFloat(document.documentElement.style.getPropertyValue('--font-size-base'))===size,size);
    const style=await sample(chat);
    sizes.push({...style,composer:await page.locator('[data-shine-composer] [data-shine-composer-editor]').first().evaluate(e=>parseFloat(getComputedStyle(e).fontSize)),root:await page.evaluate(()=>getComputedStyle(document.documentElement).fontSize)});
  }
  console.log('chat',JSON.stringify(sizes));
  assert.ok(sizes[1].body>sizes[0].body+3);assert.ok(sizes[1].composer>sizes[0].composer+3);assert.equal(sizes[0].root,sizes[1].root);
  // Chromium snaps borders to the device-pixel grid (e.g. at 150% scaling).
  const reference=await page.evaluate(()=>{const probe=document.createElement('div');probe.style.cssText='border:1px solid;border-left-width:3px';document.body.append(probe);const edge=getComputedStyle(probe).borderRightWidth,quote=getComputedStyle(probe).borderLeftWidth;probe.remove();return {edge,quote};});
  for(const s of sizes){assert.equal(s.edge,reference.edge);assert.equal(s.copy,'1');assert.equal(s.quote,reference.quote);}
  await page.getByRole('link',{name:'查看阅读样片'}).click();
  if(!await doc.isVisible()) await page.getByRole('button',{name:/^(预览|Preview)$/i}).last().click({timeout:15000});
  await doc.waitFor({timeout:15000});
  const style=await sample(doc);console.log('md',JSON.stringify(style));assert.equal(style.copy,'1');assert.equal(style.edge,reference.edge);assert.equal(style.quote,reference.quote);
} finally {await app.close();}
