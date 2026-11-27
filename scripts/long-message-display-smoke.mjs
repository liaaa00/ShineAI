import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

const dir = fs.mkdtempSync(path.join(process.env.FEIBO_TMP || os.tmpdir(), 'long-message-'));
const code = '<!-- goal_progress\nA\n\n\n\nB\n';
const visible = '示例\n\n```html\n' + code + '```\n\nEND';
const progress = '\n\n<!--goal_progress\n{"doneIds":[],"summary":"fixture-progress","complete":false}\n-->';
const { app, page } = await openIsolatedDevApp(dir, {auth:19875,meeting:18675});
try {
  await completeOnboarding(page);
  await page.evaluate(async dir => {
    const api = window.shineAI;
    const p = await api.provider.create({id:'display-fixture',name:'Display fixture',adapterType:'openai-api',command:'api',enabled:true,apiBaseUrl:'http://127.0.0.1:1/v1',apiKey:'fixture',defaultModel:'fixture'});
    const res = await api.session.create({name:'显示回归',workingDirectory:dir,providerId:p.provider?.id || p.data?.id || p.id,model:'fixture',worktreeEnabled:false});
    const id = res.sessionId || res.session?.id || res.id;
    if (!id) throw Error('Missing fixture session');
    const url = './assets/index-0LVJEr5c.js';
    const src = await (await fetch(url,{signal:AbortSignal.timeout(5000)})).text();
    const mod = await import(url);
    const store = name => mod[src.match(new RegExp(name+' as (\\w+)'))[1]];
    const sessions = store('useSessionStore'), ui = store('useUIStore');
    await sessions.getState().fetchSessions();
    ui.getState().setActiveWorkspace('project');
    ui.setState({newSessionEntryActive:false});
    await sessions.getState().openSessionForChat(id);
    sessions.setState({selectedSessionId:id});
    window.showFixture = (content, live) => {
      const timestamp = new Date().toISOString();
      sessions.setState({sessions:sessions.getState().sessions.map(s => s.id === id ? {...s,status:live?'running':'waiting_input'} : s),streamingSessions:new Set(live?[id]:[]),conversationLoading:{},conversations:{[id]:[
        {id:'fixture-user',role:'user',sessionId:id,content:'显示回归',timestamp},
        {id:live?'delta-display':'final-display',role:'assistant',sessionId:id,content,timestamp,isDelta:live}
      ]}});
    };
    Object.defineProperty(navigator.clipboard,'writeText',{value:async text => {window.copiedFixture=text;}});
  },dir);
  const stream = page.locator('[data-shine-transcript] .wb-stream-body:visible').last();
  await page.evaluate(text=>window.showFixture(text,true), visible+progress.slice(0,-3));
  await stream.waitFor({timeout:12000});
  assert.equal((await stream.textContent()).trimEnd(),visible);
  console.log('流式代码、连续换行、末行与未完成的进度注释通过');
  await page.evaluate(text=>window.showFixture(text,false),visible+progress);
  const row = page.locator('[data-message-id="final-display"]:visible').last();
  const pre = row.locator('pre').first();
  await pre.waitFor({timeout:12000});
  assert.equal(await pre.textContent(),code);
  assert.match(await row.innerText(),/END/);
  assert.doesNotMatch(await row.textContent(),/fixture-progress/);
  await pre.locator('..').getByRole('button').first().click();
  assert.equal(await page.evaluate(()=>window.copiedFixture),code);
  console.log('完成态代码、末行、进度隐藏与复制内容逐字符比对通过');
} finally { await app.close(); }
