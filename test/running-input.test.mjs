import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {patchRunningInputMain,patchRunningInputRenderer,patchRunningInputPreload} from '../scripts/patch-running-input.mjs';
import {applyPendingDraft,createRetryTracker,pruneWithdrawnNotices,visibleInputFlowItems,isInternalQueuedMessage,describeQueuedMessage,queuedMessageSummary} from '../src/renderer/assets/dev-running-input.mjs';
const require=createRequire(import.meta.url),flow=require('../src/main/extensions/running-input.cjs');
const root=path.resolve(import.meta.dirname,'..');
function setup(t,{native=true,hasPlan=true,beforeDispatch,database}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shine-input-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));flow.configureForTest(dir);
 const calls=[],session={status:'running',provider:{},latestTodos:{items:hasPlan?[{content:'old',status:'pending'}]:[]},runningInputQueue:[],scheduledMessages:[],pendingMessages:[]};
 const adapter={sessions:new Map([['s',{pendingMessages:[]}]]),...(native?{takeRoundInput(){}}:{}),sendMessage:async(id,text)=>{calls.push(text);adapter.sessions.get(id).pendingMessages.push(text);}};
 const manager={sessions:new Map([['s',session]]),resolveAdapter:()=>adapter,sendMessage:async(id,text)=>{if(beforeDispatch){const result=await beforeDispatch();if(result)return result;}const scheduled=['running','starting'].includes(session.status);await manager.resolveAdapter().sendMessage(id,text);return {dispatched:!scheduled,scheduled,strategy:scheduled?'enqueue_while_running':undefined};},getScheduledMessages:()=>session.scheduledMessages,maybeCompleteSessionTodosOnAgentCompletion:()=>{session.autoCompleted=true;},abortSession:async()=>{},emit(){},clearScheduledMessages(){session.scheduledMessages=[];return 1;},findRealQueuedMessage(_s,id){const message=session.scheduledMessages.find(m=>m.id===id);return message?{message}:undefined;},removeScheduledMessage(id,q){session.scheduledMessages=session.scheduledMessages.filter(m=>m.id!==q);return {removed:true};},updateScheduledMessage(id,q,text){session.scheduledMessages.find(m=>m.id===q).text=text;return {updated:true};}};
 manager.database=database;manager.getConversation=()=>adapter.sessions.get('s').messages||[];
 flow.installManager(manager);
 return {dir,manager,adapter,session,calls};
}
test('adapter acknowledgement is not a request receipt; stale plan cannot acknowledge newer input',async t=>{
 const {manager,calls}=setup(t);
 const first=await manager.sendMessage('s','先分析，不要修改');
 assert.equal(flow.snapshot('s').inputs[0].state,'submitted');
 assert.equal(flow.strip(calls[0]),'先分析，不要修改');
 const firstWire={messages:[{role:'user',content:calls[0]}]};
 assert.deepEqual(flow.beginRequest('s',firstWire),[first.inputId]);
 assert.equal(flow.snapshot('s').inputs[0].state,'sent');
 await manager.sendMessage('s','保留原来的配置');
 assert.equal(flow.review('s',1),false);
 flow.beginRequest('s',{messages:calls.map(content=>({role:'user',content}))});
 assert.equal(flow.review('s',1),false);assert.equal(flow.review('s',2),true);
 assert.equal(flow.needsReview('s'),false);
 assert.equal(flow.snapshot('s').inputs.length,2);
});
test('submitted records leave the queue UI independently of streaming, preserving local queues and recovery',()=>{
 const submitted={id:'a',state:'submitted',canCancel:false,text:'请先确认再执行'};
 const queued={id:'b',state:'submitted',canCancel:true,text:'保留这条待处理消息'};
 const interrupted={id:'c',state:'interrupted',canCancel:false,text:'上次关闭时未确认'};
 const failed={id:'d',state:'failed',text:'发送失败'};
 assert.deepEqual(visibleInputFlowItems([submitted,queued,interrupted,failed]),[queued,failed]);
 // Handed-off SDK submissions (canCancel:false) and interrupted rows stay hidden
 // from the queue tray so finished replies never show a stale "waiting" banner.
 assert.deepEqual(visibleInputFlowItems([interrupted]),[]);
 assert.deepEqual(visibleInputFlowItems([submitted,{...submitted,id:'sent',state:'sent',sentAt:new Date().toISOString()}]),[]);
 const many=[...Array.from({length:6},(_,i)=>({...queued,id:'queued-'+i}))];
 assert.deepEqual(visibleInputFlowItems(many).map(i=>i.id),['queued-2','queued-3','queued-4','queued-5']);
 assert.deepEqual(visibleInputFlowItems(many,true).map(i=>i.id),many.map(i=>i.id));
 assert.deepEqual(visibleInputFlowItems([{...queued,canCancel:false}]),[]);
});
test('duplicate pending sends do not duplicate model input; cancellation is never completion',async t=>{
 const {manager,calls,session}=setup(t);
 await manager.sendMessage('s','change direction');await manager.sendMessage('s','change direction');
 assert.equal(calls.length,1);manager.maybeCompleteSessionTodosOnAgentCompletion('s');assert.equal(session.autoCompleted,undefined);
 session.scheduledMessages=[{id:'queue1',text:calls[0],source:'user'}];
 assert.equal(manager.getScheduledMessages('s')[0].text,'change direction');
 manager.removeScheduledMessage('s','queue1');assert.equal(flow.snapshot('s').inputs[0].state,'cancelled');
 assert.equal(flow.needsReview('s'),false);
});
test('an old SDK handoff cannot swallow a new identical user message as queued',async t=>{
 const {manager,calls}=setup(t,{native:false,hasPlan:false});
 const first=await manager.sendMessage('s','继续');
 assert.equal(flow.snapshot('s').inputs[0].state,'submitted');
 assert.equal(flow.snapshot('s').inputs[0].canCancel,false);
 const next=await manager.sendMessage('s','继续');
 assert.notEqual(next.inputId,first.inputId);assert.equal(calls.length,2);
 assert.equal(flow.snapshot('s').inputs.length,2);
});
test('an in-flight dispatch still deduplicates before adapter acknowledgement',async t=>{
 const {manager,adapter,calls}=setup(t,{native:false});let release;
 adapter.sendMessage=async(id,text)=>{calls.push(text);await new Promise(r=>release=r);};
 const first=manager.sendMessage('s','继续');
 const next=await manager.sendMessage('s','继续');
 assert.equal(calls.length,1);assert.equal(next.inputId,flow.snapshot('s').inputs[0].id);
 release();await first;
 const later=manager.sendMessage('s','继续');assert.equal(calls.length,2);release();await later;
});
test('queue edits create a new input version and do not lose the revision marker',async t=>{
 const {manager,calls,session}=setup(t);await manager.sendMessage('s','old input');session.scheduledMessages=[{id:'q',text:calls[0]}];
 manager.updateScheduledMessage('s','q','corrected input');
 const state=flow.snapshot('s');assert.equal(state.inputs[0].state,'cancelled');assert.equal(state.inputs[1].text,'corrected input');
 assert.equal(flow.tokens(session.scheduledMessages[0].text)[0].revision,2);assert.equal(manager.getScheduledMessages('s')[0].text,'corrected input');
});
test('queue edit and move mutate only the selected pending message',async t=>{
 const {manager,session,calls}=setup(t);session.status='running';
 const first=await manager.sendMessage('s','第一条');const second=await manager.sendMessage('s','第二条');
 session.scheduledMessages=[{id:'q1',text:calls[0],source:'user'},{id:'q2',text:calls[1],source:'user'}];
 const edited=flow.updateInput('s',first.inputId,'修正后的第一条');
 assert.equal(edited.success,true);assert.equal(flow.snapshot('s').inputs.find(i=>i.id===first.inputId).state,'cancelled');
 assert.equal(flow.strip(session.scheduledMessages[0].text),'修正后的第一条');assert.equal(flow.strip(session.scheduledMessages[1].text),'第二条');
 assert.equal(flow.moveInput('s',edited.inputId,'down').success,true);
 assert.equal(flow.strip(session.scheduledMessages[0].text),'第二条');assert.equal(flow.strip(session.scheduledMessages[1].text),'修正后的第一条');
 assert.equal(flow.moveInput('s',edited.inputId,'down').success,false);
});
test('network failure is retryable; historical markers and tool quotes do not invent new receipts',async t=>{
 const {manager,calls}=setup(t);const r=await manager.sendMessage('s','correction');
 assert.deepEqual(flow.beginRequest('s',{messages:[{role:'tool',content:calls[0]}]}),[]);
 const attempt=flow.beginRequest('s',{input:[{role:'user',content:[{type:'input_text',text:calls[0]}]}]});flow.requestFailed('s',attempt);
 assert.equal(flow.snapshot('s').inputs[0].state,'failed');
 flow.beginRequest('s',{messages:[{role:'user',content:calls[0]}]});assert.equal(flow.snapshot('s').inputs[0].state,'sent');
 assert.deepEqual(flow.beginRequest('s',{messages:[{role:'user',content:calls[0]}]}),[]);assert.equal(flow.snapshot('s').inputs[0].id,r.inputId);
});
test('stop keeps confirmed unsent queue entries recoverable without replay',async t=>{
 const {manager,adapter,dir,calls}=setup(t);
 const {inputId}=await manager.sendMessage('s','do not lose this');
 await manager.abortSession('s');
 assert.equal(adapter.sessions.get('s').pendingMessages.length,0);
 assert.deepEqual(flow.beginRequest('s',{messages:[{role:'user',content:calls[0]}]}),[]);
 flow.configureForTest(dir);
 const [stopped]=flow.snapshot('s').inputs;
 assert.equal(stopped.state,'cancelled');
 assert.equal(stopped.stoppedWhileQueued,true);
 assert.equal(flow.needsReview('s'),false);
 assert.deepEqual(visibleInputFlowItems([stopped]),[stopped]);
 const handlers=new Map();flow.register({handle:(key,fn)=>handlers.set(key,fn)});
 const resolve=handlers.get('dev:input-flow:resolve');
 assert.equal(resolve({},'s',inputId,'ack-draft').success,false);
 assert.equal(resolve({},'s',inputId,'restore').success,true);
 assert.equal(resolve({},'s',inputId,'restore').success,true);
 flow.configureForTest(dir);
 const pending=flow.snapshot('s'),applied=new Set(),drafts={s:'A',b:'B'};
 assert.equal(pending.inputs[0].pendingDraftRestore,true);
 assert.equal(pending.inputs[0].resolvedAt,undefined);
 assert.equal(resolve({},'s',inputId,'dismiss').success,false);
 for(const id of ['b','s','s'])applyPendingDraft(id,pending,applied,drafts[id],text=>{drafts[id]=text;});
 assert.deepEqual(drafts,{s:'A\n\ndo not lose this',b:'B'});
 assert.equal(resolve({},'s',inputId,'ack-draft').success,true);
 assert.equal(resolve({},'s',inputId,'restore').success,false);
 assert.equal(flow.snapshot('s').inputs[0].state,'cancelled');
 assert.deepEqual(visibleInputFlowItems(flow.snapshot('s').inputs),[]);
});
test('stopping an SDK handoff without queue ownership leaves delivery uncertain',async t=>{
 const {manager}=setup(t,{native:false});
 await manager.sendMessage('s','handoff');
 await manager.abortSession('s');
 const [item]=flow.snapshot('s').inputs;
 assert.equal(item.state,'interrupted');
 assert.equal(item.stoppedWhileQueued,undefined);
 assert.deepEqual(visibleInputFlowItems([item]),[]);
});
test('restart preserves an adapter-only queued input as interrupted, not delivered',async t=>{
 const {manager,dir}=setup(t);await manager.sendMessage('s','pending before restart');
 assert.equal(flow.snapshot('s').inputs[0].state,'submitted');flow.configureForTest(dir);
 assert.equal(flow.snapshot('s').inputs[0].state,'interrupted');
});

test('restart persists interruption once and lets the user restore or dismiss without replay',async t=>{
 const {manager,dir}=setup(t,{native:false});const {inputId}=await manager.sendMessage('s','ambiguous delivery');
 flow.configureForTest(dir);assert.equal(flow.snapshot('s').inputs[0].state,'interrupted');
 const saved=JSON.parse(fs.readFileSync(path.join(dir,fs.readdirSync(dir).find(f=>f.endsWith('.json'))),'utf8'));
 assert.equal(saved.inputs[0].state,'interrupted');
 flow.configureForTest(dir);assert.equal(flow.snapshot('s').inputs[0].state,'interrupted');
 const handlers=new Map();flow.register({handle:(name,fn)=>handlers.set(name,fn)});
 const restored=await handlers.get('dev:input-flow:resolve')({},'s',inputId,'restore');
 assert.equal(restored.success,true);assert.equal(restored.text,'ambiguous delivery');
 assert.equal(flow.snapshot('s').inputs[0].state,'restored');assert.equal(flow.snapshot('s').requiredRevision,1,'hiding a notice must not retract a possibly delivered requirement');
 flow.configureForTest(dir);assert.equal(flow.snapshot('s').inputs[0].state,'restored');
 const second=await manager.sendMessage('s','ambiguous delivery');
 flow.configureForTest(dir);
 assert.equal((await handlers.get('dev:input-flow:resolve')({},'s',second.inputId,'dismiss')).success,true);
 assert.equal(flow.snapshot('s').inputs.find(i=>i.id===second.inputId).state,'dismissed');
 assert.equal((await handlers.get('dev:input-flow:resolve')({},'s',second.inputId,'dismiss')).success,false);
});
test('explicit retry reuses native context instead of appending the same user message twice',async t=>{
 const {manager,adapter,calls}=setup(t);const {inputId}=await manager.sendMessage('s','retry exactly once');
 const attempt=flow.beginRequest('s',{messages:[{role:'user',content:calls[0]}]});flow.requestFailed('s',attempt);
 let retries=0;const native=adapter.sessions.get('s');native.contextManager={getMessages:()=>[{role:'user',content:calls[0]}]};native.agentLoop={getState:()=> 'error',retryLastTurn:async()=>{retries++;}};adapter.emit=()=>{};
 const handlers=new Map();flow.register({handle:(name,fn)=>handlers.set(name,fn)});
 assert.equal((await handlers.get('dev:input-flow:retry')({},'s',inputId)).success,true);
 assert.equal(retries,1);assert.equal(calls.length,1);
});
test('plan acknowledgement does not allow child completion to mark revised tasks finished',async t=>{
 const {manager,calls,session}=setup(t);await manager.sendMessage('s','new requirements');flow.beginRequest('s',{messages:[{role:'user',content:calls[0]}]});flow.review('s',1);
 manager.maybeCompleteSessionTodosOnAgentCompletion('s');assert.equal(session.autoCompleted,undefined);
});
test('SDK adapters expose only unconfirmed submission, while ordinary idle messages stay unchanged',async t=>{
 const {manager,session,calls}=setup(t,{native:false,hasPlan:false});await manager.sendMessage('s','supplement');
 assert.equal(flow.snapshot('s').inputs[0].transport,'sdk');assert.equal(flow.snapshot('s').inputs[0].state,'submitted');
 session.status='waiting_input';await manager.sendMessage('s','ordinary');assert.equal(calls[1],'ordinary');
});

test('finished answer with unfinished plan starts a direct send; preprocessing is not a running queue',async t=>{
 let release;const gate=new Promise(resolve=>release=resolve);
 const {manager,session,calls}=setup(t,{beforeDispatch:()=>gate});session.status='waiting_input';
 const pending=manager.sendMessage('s','下一条问题');
 assert.equal(flow.snapshot('s').inputs[0].state,'dispatching');
 assert.equal(calls.length,0);
 release();const result=await pending;
 assert.equal(result.dispatched,true);assert.equal(result.scheduled,false);
 assert.equal(calls.length,1);assert.equal(flow.strip(calls[0]),'下一条问题');
 flow.beginRequest('s',{messages:[{role:'user',content:calls[0]}]});
 assert.equal(flow.snapshot('s').inputs[0].state,'sent');
});

test('idle direct send becomes queued only when the scheduler actually defers it',async t=>{
 const {manager,session,calls}=setup(t,{beforeDispatch:async()=>({dispatched:false,scheduled:true,reason:'provider_quota_hold'})});session.status='idle';
 await manager.sendMessage('s','额度恢复后发送');
 assert.equal(flow.snapshot('s').inputs[0].state,'queued');assert.equal(calls.length,0);
});

test('restart during direct-send preprocessing keeps the input interrupted and retryable',async t=>{
 let release;const gate=new Promise(resolve=>release=resolve);
 const {manager,session,dir}=setup(t,{beforeDispatch:()=>gate});session.status='waiting_input';
 const pending=manager.sendMessage('s','重启时尚未发出的消息');
 assert.equal(flow.snapshot('s').inputs[0].state,'dispatching');
 flow.configureForTest(dir);assert.equal(flow.snapshot('s').inputs[0].state,'interrupted');
 release();await pending;
});
test('actual native update_plan accepts cancellation, requires matching input revision, and re-emits unchanged reviewed plans',async t=>{
 const {manager,calls}=setup(t);await manager.sendMessage('s','new request');flow.beginRequest('s',{messages:[{role:'user',content:calls[0]}]});
 const source=fs.readFileSync(path.join(root,'src/main/index.js'),'utf8');
 const start=source.indexOf('["registerUpdatePlanTool"](a02,a03){'),end=source.indexOf('["registerAgentLoopTools"]',start);
 const obj=vm.runInNewContext('({'+source.slice(start,end)+'})',{a7z(){},a01(){},require:()=>flow});
 let handler;const emitted=[];obj.emit=(event,id,todos)=>emitted.push(todos);
 const adapterSession={toolExecutor:{registerHandler(name,fn){handler=fn;}}};obj.registerUpdatePlanTool('s',adapterSession);
 const steps=[{step:'old task',status:'cancelled'},{step:'new task',status:'in_progress'}];
 await handler({steps},{});assert.equal(flow.needsReview('s'),true);
 await handler({steps,input_revision:1},{});assert.equal(flow.needsReview('s'),false);assert.equal(emitted.length,2);assert.equal(emitted[1].items[0].status,'cancelled');
});
test('patches remain idempotent on the current source and layout no longer floats into the plan',()=>{
 const main=fs.readFileSync(path.join(root,'src/main/index.js'),'utf8'),renderer=fs.readFileSync(path.join(root,'src/renderer/assets/index-0LVJEr5c.js'),'utf8'),preload=fs.readFileSync(path.join(root,'src/preload/index.js'),'utf8');
 assert.equal(patchRunningInputMain(main),main);assert.equal(patchRunningInputRenderer(renderer),renderer);assert.equal(patchRunningInputPreload(preload),preload);
 const prior=renderer.replace('useSendPreview(sessionId,messages2,reloadConversation)','useSendPreview(sessionId,messages2)')
    .replace('The AI is running. You can still send a message and it will be queued.', 'The AI is running; you can insert a new message directly. It is queued and inserted at the next tool-round boundary.')
    .replace('AI 正在执行中，仍可发送新消息，消息将排队等待处理。', 'AI 正在执行中，可直接插入新消息，消息会排队并在工具轮边界插入执行。');
 assert.notEqual(prior,renderer);assert.equal(patchRunningInputRenderer(prior),renderer);
 assert.doesNotMatch(renderer,/absolute -top-10 left-0 right-0 flex justify-center/);
});

test('internal queue notifications show summaries without exposing transport text or user controls',()=>{
 const internal={id:'notice',source:'agent',coalescedCount:2,text:'[SYSTEM][AGENT_COMPLETION_COALESCED]\nsourceAgentId=private-id',displayText:'已合并 2 条子智能体通知'};
 const user={id:'user',source:'user',text:'[SYSTEM][AGENT_FAILED] 是我要讨论的文字'};
 assert.equal(isInternalQueuedMessage(internal),true);
 assert.equal(isInternalQueuedMessage(user),false);
 assert.equal(describeQueuedMessage(internal),'已合并 2 条子智能体通知');
 assert.doesNotMatch(describeQueuedMessage({...internal,displayText:internal.text}),/SYSTEM|sourceAgentId/);
 assert.equal(describeQueuedMessage(user),user.text);
 assert.equal(queuedMessageSummary([internal]),'子智能体通知 · 2 条待处理');
 assert.equal(queuedMessageSummary([internal,user]),'待发送 · 1 条 · 子智能体通知 · 2 条待处理');
 const renderer=fs.readFileSync(path.join(root,'src/renderer/assets/index-0LVJEr5c.js'),'utf8');
 const queue=renderer.slice(renderer.indexOf('                queuedMessages.length > 0 && (() => {'),renderer.indexOf('                (sessionExpertSeats.length > 0'));
 assert.doesNotMatch(queue,/role: "tooltip"|group-hover\/item:block|absolute bottom-full/);
 assert.match(queue,/data-testid":"queue-inline-details/);
 assert.match(queue,/const canEditQueueText = !internalNotice/);
});
test('composer identity separates existing sessions and new-session drafts',()=>{
 const source=fs.readFileSync(path.join(root,'src/renderer/assets/index-0LVJEr5c.js'),'utf8');
 const wrapper=source.match(/const MessageInput = \(props\) => ([^\n]+);/);
 assert.ok(wrapper,'Composer must bind its internal state to a draft owner');
 const render=vm.runInNewContext('(props) => '+wrapper[1],{jsxRuntimeExports:{jsx:(type,props,key)=>({type,props,key})},SessionMessageInput:'composer'});
 assert.notEqual(render({sessionId:'a'}).key,render({sessionId:'b'}).key);
 assert.equal(render({sessionId:'a',draft:{draftKey:'new'}}).key,'a');
 assert.notEqual(render({draft:{draftKey:'new-a'}}).key,render({draft:{draftKey:'new-b'}}).key);
});
test('late send failure persists to its original owner without overwriting newer text',()=>{
 const source=fs.readFileSync(path.join(root,'src/renderer/assets/index-0LVJEr5c.js'),'utf8');
 const start=source.indexOf('      if (draftKey) {',source.indexOf('console.warn("[MessageInput] onSend failed'));
 const end=source.indexOf('\n    } finally {',start);
 assert.ok(start>0&&end>start);
 for(const newer of ['', 'newer A draft']){
  const drafts={a:newer,b:'B must stay'},events=[];
  const context={draftKey:'a',fullMessage:'failed A',useUIStore:{getState:()=>({draftInputs:drafts})},setDraftInput:(id,text)=>{drafts[id]=text;},window:{dispatchEvent:e=>events.push(e)},CustomEvent:class{constructor(type,options){this.type=type;Object.assign(this,options);}},draftMountedRef:{current:false},setText:()=>assert.fail('Detached input must not receive state')};
  vm.runInNewContext(source.slice(start,end),context);
  assert.equal(drafts.a,newer||'failed A');assert.equal(drafts.b,'B must stay');
  assert.equal(events[0].detail.key,'a');assert.equal(events[0].detail.text,newer||'failed A');
 }
});

test('withdrawal removes only the exact input from every local queue and preserves other work',async t=>{
 const {manager,session,adapter,calls}=setup(t);
 const first=await manager.sendMessage('s','撤回这一条'),second=await manager.sendMessage('s','保留这一条');
 session.pendingMessages=[{text:calls[0],source:'user'}];session.runningInputQueue=[{id:'q',text:calls[0],source:'user'}];
 assert.equal(flow.snapshot('s').inputs[0].canCancel,true);
 assert.deepEqual(flow.cancelInput('s',first.inputId),{success:true,removed:true,text:'撤回这一条',inputId:first.inputId});
 assert.equal(session.pendingMessages.length,0);assert.equal(session.runningInputQueue.length,0);
 assert.deepEqual(adapter.sessions.get('s').pendingMessages,[calls[1]]);assert.equal(session.status,'running');
 assert.equal(flow.snapshot('s').inputs[0].state,'cancelled');assert.equal(flow.snapshot('s').requiredRevision,2);
 assert.equal(flow.snapshot('s').inputs[1].id,second.inputId);
 assert.equal(flow.cancelInput('s',first.inputId).removed,false);
});

test('a stale withdraw button cannot claim success once native input is consumed or sent',async t=>{
 const {manager,adapter,calls}=setup(t);const {inputId}=await manager.sendMessage('s','too late');
 assert.equal(flow.snapshot('s').inputs[0].canCancel,true);
 adapter.sessions.get('s').pendingMessages.shift();
 assert.equal(flow.cancelInput('s',inputId).success,false);
 assert.equal(flow.snapshot('s').inputs[0].state,'submitted');
 flow.beginRequest('s',{messages:[{role:'user',content:calls[0]}]});
 adapter.sessions.get('s').pendingMessages.push(calls[0]);
 assert.equal(flow.cancelInput('s',inputId).reason,'sent');
 assert.equal(adapter.sessions.get('s').pendingMessages.length,1);
});

test('SDK handoff and bulk clear never invent withdrawal, while Codex delayed input can be removed',async t=>{
 const {manager,adapter,calls}=setup(t,{native:false});const {inputId}=await manager.sendMessage('s','sdk input');
 assert.equal(flow.snapshot('s').inputs[0].canCancel,false,'unknown SDK pendingMessages has no proven queue contract');
 assert.equal(flow.cancelInput('s',inputId).success,false);manager.clearScheduledMessages('s');
 assert.equal(flow.snapshot('s').inputs[0].state,'submitted');
 const a=adapter.sessions.get('s');a.pendingMessages=[];a.delayedInputQueue=[calls[0]];
 assert.equal(flow.cancelInput('s',inputId).removed,true);assert.equal(a.delayedInputQueue.length,0);
});

test('real Claude async iterator distinguishes buffered input from immediate SDK handoff',async t=>{
 const source=fs.readFileSync(path.join(root,'src/main/index.js'),'utf8');
 const start=source.indexOf('class TJe{'),end=source.indexOf('class xJe',start);
 const Stream=vm.runInNewContext('('+source.slice(start,end)+')',{a7z(){}});
 const rows=[];const database={getConversationMessages:()=>rows};
 const {manager,adapter,dir}=setup(t,{native:false,database});const a=adapter.sessions.get('s');a.pendingMessages=[];a.messages=[];
 const stream=new Stream();adapter.inputStreams=new Map([['s',stream]]);
 adapter.sendMessage=async(id,text)=>{stream.enqueue({type:'user',message:{role:'user',content:[{type:'text',text}]}});rows.push({role:'user',content:text});a.messages.push(rows.at(-1));};
 const first=await manager.sendMessage('s','buffered');
 assert.equal(flow.snapshot('s').inputs[0].canCancel,true);assert.equal(flow.cancelInput('s',first.inputId).removed,true);
 assert.equal(stream.queue.length,0);assert.equal(manager.getConversation('s').length,0);assert.equal(database.getConversationMessages('s').length,0);
 // Retained disk audit rows must remain excluded after ledger reload as well.
 flow.configureForTest(dir);assert.equal(database.getConversationMessages('s').length,0);
 // Use a fresh isolated setup for the immediate-resolver branch.
 const next=setup(t,{native:false});const stream2=new Stream();next.adapter.inputStreams=new Map([['s',stream2]]);
 const waiting=stream2[Symbol.asyncIterator]().next();
 next.adapter.sendMessage=async(id,text)=>stream2.enqueue({type:'user',message:{role:'user',content:text}});
 const second=await next.manager.sendMessage('s','immediate');await waiting;
 assert.equal(flow.snapshot('s').inputs[0].canCancel,false);assert.equal(flow.cancelInput('s',second.inputId).success,false);
});

test('merged recovery prompts and non-user queued data cannot be deleted as one input',async t=>{
 const {manager,adapter,calls}=setup(t);const {inputId}=await manager.sendMessage('s','one input');
 adapter.sessions.get('s').pendingMessages=['rebuild context\n'+calls[0]];
 assert.equal(flow.cancelInput('s',inputId).success,false);
 adapter.sessions.get('s').pendingMessages=[];
 adapter.inputStreams=new Map([['s',{queue:[{type:'user',message:{role:'user',content:[{type:'text',text:calls[0]},{type:'image',source:{}}]}}]}]]);
 assert.equal(flow.cancelInput('s',inputId).success,false);assert.equal(adapter.inputStreams.get('s').queue.length,1);
});

test('withdrawal survives a switch and ledger reload, and appends only once to the original draft',async t=>{
 const {manager,dir}=setup(t);
 const {inputId}=await manager.sendMessage('s','撤回原文');
 const handlers=new Map();flow.register({handle:(name,fn)=>handlers.set(name,fn)});
 handlers.get('dev:input-flow:cancel')({},'s',inputId);
 flow.configureForTest(dir);
 const state=flow.snapshot('s'),applied=new Set(),drafts={s:'A草稿',b:'B草稿'};
 const restore=(id,snapshot)=>applyPendingDraft(id,snapshot,applied,drafts[id],text=>{drafts[id]=text;});
 assert.deepEqual(restore('b',state),[]);
 assert.equal(drafts.b,'B草稿');
 assert.deepEqual(restore('s',state),[inputId]);
 assert.deepEqual(restore('s',state),[inputId]);
 assert.equal(drafts.s,'A草稿\n\n撤回原文');
 assert.equal(handlers.get('dev:input-flow:resolve')({},'s',inputId,'ack-draft').success,true);
 assert.deepEqual(restore('s',flow.snapshot('s')),[]);
});
test('failed items stay actionable beyond the four-row queue preview',()=>{
 const failed={id:'f',state:'failed'},queue=Array.from({length:6},(_,i)=>({id:String(i),state:'queued'}));
 assert.deepEqual(visibleInputFlowItems([failed,...queue]),[failed,...queue.slice(-4)]);
});
test('overlapping retries release only their own row and block duplicate clicks',async()=>{
 const tracker=createRetryTracker();let endA,endB,calls=0;
 const first=tracker.run('a',()=>new Promise(resolve=>{endA=resolve;}),'failed');
 const second=tracker.run('b',()=>new Promise(resolve=>{endB=resolve;}),'failed');
 await tracker.run('a',()=>{calls++;},'failed');
 assert.equal(calls,0);assert.equal(tracker.snapshot().get('b').busy,true);
 endB({success:false,error:'B failed'});await second;
 assert.equal(tracker.snapshot().get('a').busy,true);
 endA({success:true});await first;
 assert.equal(tracker.snapshot().has('a'),false);assert.equal(tracker.snapshot().get('b').error,'B failed');
});
test('cancel IPC validates the target and never cancels a different chat',async t=>{
 const {manager}=setup(t);const {inputId}=await manager.sendMessage('s','keep target scoped');
 const handlers=new Map();flow.register({handle:(name,fn)=>handlers.set(name,fn)});
 assert.equal(handlers.get('dev:input-flow:cancel')({},'other',inputId).removed,false);
 assert.equal(flow.snapshot('s').inputs[0].state,'submitted');
 assert.equal(handlers.get('dev:input-flow:cancel')({},'s',{}).success,false);
 assert.equal(handlers.get('dev:input-flow:cancel')({},'s',inputId).removed,true);
});

test('a late adapter failure cannot revive a withdrawn message as retryable',async t=>{
 const {manager,adapter}=setup(t);let reject;
 adapter.sendMessage=(id,text)=>{adapter.sessions.get(id).pendingMessages.push(text);return new Promise((_resolve,r)=>reject=r);};
 const sending=manager.sendMessage('s','withdraw while adapter waits');
 const item=flow.snapshot('s').inputs[0];assert.equal(flow.cancelInput('s',item.id).removed,true);
 reject(Error('late failure'));await assert.rejects(sending,/late failure/);
 assert.equal(flow.snapshot('s').inputs[0].state,'cancelled');
});

test('old failed and stopped rows remain actionable past the recent-input limit',async t=>{
 const {manager,calls,dir}=setup(t);
 const failed=await manager.sendMessage('s','retry me');
 flow.requestFailed('s',flow.beginRequest('s',{messages:[{role:'user',content:calls.at(-1)}]}));
 const stopped=await manager.sendMessage('s','restore me');
 await manager.abortSession('s');
 for(let i=0;i<42;i++){
  await manager.sendMessage('s','delivered '+i);
  flow.beginRequest('s',{messages:[{role:'user',content:calls.at(-1)}]});
 }
 flow.configureForTest(dir);
 const {inputs}=flow.snapshot('s');
 assert.equal(inputs.length,40);
 assert.deepEqual(visibleInputFlowItems(inputs).map(i=>i.id),[failed.inputId,stopped.inputId]);
});

test('withdrawal replay protection survives the recent-input limit and a restart',async t=>{
 const rows=[];const database={getConversationMessages:()=>rows};
 const {manager,calls,dir}=setup(t,{database});
 for(let i=0;i<42;i++){
  const sent=await manager.sendMessage('s','withdraw '+i);if(i===0)rows.push({role:'user',content:calls[0]});
  assert.equal(flow.cancelInput('s',sent.inputId).removed,true);
 }
 assert.equal(flow.snapshot('s').inputs.length,40);assert.equal(database.getConversationMessages('s').length,0);
 flow.configureForTest(dir);assert.equal(database.getConversationMessages('s').length,0);
});

test('Claude buffered thinking suffix remains withdrawable without deleting a rebuild prompt',async t=>{
 const {manager,adapter,calls}=setup(t,{native:false});const {inputId}=await manager.sendMessage('s','with thinking');
 adapter.sessions.get('s').pendingMessages=[];
 adapter.inputStreams=new Map([['s',{queue:[{type:'user',message:{role:'user',content:[{type:'text',text:calls[0]+'\nultrathink'}]}}]}]]);
 assert.equal(flow.cancelInput('s',inputId).removed,true);assert.equal(adapter.inputStreams.get('s').queue.length,0);
});

test('legacy queued notices are removed by exact input id, preserving identical text for another input',()=>{
 const notices=[{inputId:'one',text:'same'},{inputId:'two',text:'same'},{text:'untracked'}];
 assert.equal(pruneWithdrawnNotices(notices,[]),notices);
 assert.deepEqual(pruneWithdrawnNotices(notices,[{id:'one',state:'cancelled'}]),[notices[1],notices[2]]);
});

test('restart reconciles SDK inputs that the saved conversation proves were delivered',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shine-input-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const at=s=>new Date(Date.parse('2026-10-31T10:00:00Z')+s*1000).toISOString();
 const ledger={sessionId:'s',revision:5,reviewedRevision:0,requestRevision:0,version:1,inputs:[
  {id:'00000000-0000-4000-8000-000000000001',revision:1,text:'继续',state:'submitted',transport:'sdk',createdAt:at(0)},
  {id:'00000000-0000-4000-8000-000000000002',revision:2,text:'继续',state:'interrupted',transport:'sdk',createdAt:at(1)},
  {id:'00000000-0000-4000-8000-000000000003',revision:3,text:'改成"已作废"',state:'interrupted',transport:'sdk',createdAt:at(10)},
  {id:'00000000-0000-4000-8000-000000000004',revision:4,text:'还没有回复的消息',state:'submitted',transport:'sdk',createdAt:at(20)},
  {id:'00000000-0000-4000-8000-000000000005',revision:5,text:'从未入库',state:'interrupted',transport:'sdk',createdAt:at(30)}
 ]};
 const history=[
  {role:'user',content:'继续',timestamp:at(-600)},          // older identical text must not count
  {role:'assistant',content:'旧回复',timestamp:at(-590)},
  {role:'user',content:'继续',timestamp:at(0)},
  {role:'assistant',content:'好的',timestamp:at(2)},
  {role:'user',content:'\n\n改成"已作废"',timestamp:at(10)}, // SDK may prepend whitespace
  {role:'assistant',content:'已改',timestamp:at(12)},
  {role:'user',content:'还没有回复的消息',timestamp:at(20)}
 ];
 flow.configureForTest(dir,{history:()=>history});
 fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,require('node:crypto').createHash('sha256').update('s').digest('hex')+'.json');
 fs.writeFileSync(file,JSON.stringify(ledger));
 const states=Object.fromEntries(flow.snapshot('s').inputs.map(i=>[i.revision,i.state]));
 assert.equal(states[1],'sent');          // first "继续" matched the row at its own time
 assert.equal(states[2],'interrupted');   // second "继续" has no second saved row: stays unconfirmed
 assert.equal(states[3],'sent');
 assert.equal(states[4],'interrupted');   // saved but no reply yet: not proof of delivery
 assert.equal(states[5],'interrupted');
 const saved=JSON.parse(fs.readFileSync(file,'utf8'));
 assert.equal(saved.inputs[0].confirmedBy,'conversation-history');
 assert.ok(saved.inputs[0].sentAt);
 assert.deepEqual(visibleInputFlowItems(flow.snapshot('s').inputs).map(i=>i.revision),[]);
});

test('live input-flow reads reconcile SDK history once without consuming an old identical receipt again',async t=>{
 const rows=[],database={getConversationMessages:()=>rows};
 const {manager,calls}=setup(t,{native:false,database});
 const sender={isDestroyed:()=>false,send(){},once(){}},handlers=new Map();flow.register({handle:(name,fn)=>handlers.set(name,fn)});
 const get=()=>handlers.get('dev:input-flow:get')({sender},'s');
 const first=await manager.sendMessage('s','继续');
 rows.push({role:'user',content:calls[0],timestamp:Date.now()},{role:'assistant',content:'完成',timestamp:Date.now()+1});
 assert.equal(get().inputs[0].state,'sent');assert.equal(get().inputs[0].confirmedBy,'conversation-history');
 const next=await manager.sendMessage('s','继续');
 assert.equal(get().inputs.find(i=>i.id===next.inputId).state,'submitted');
 assert.equal(get().inputs.find(i=>i.id===first.inputId).state,'sent');
 rows.push({role:'user',content:calls[1],timestamp:Date.now()+2},{role:'assistant',content:'第二次完成',timestamp:Date.now()+3});
 assert.equal(get().inputs.find(i=>i.id===next.inputId).state,'sent');
});
test('a saved local SDK row cannot confirm input while its physical queue still owns it',async t=>{
 const rows=[],database={getConversationMessages:()=>rows};
 const {manager,adapter,calls}=setup(t,{native:false,database});
 const {inputId}=await manager.sendMessage('s','仍在队列');
 adapter.inputStreams=new Map([['s',{queue:[{type:'user',message:{role:'user',content:calls[0]}}]}]]);
 rows.push({role:'user',content:calls[0],timestamp:Date.now()},{role:'assistant',content:'上一轮回复',timestamp:Date.now()+1});
 const handlers=new Map();flow.register({handle:(name,fn)=>handlers.set(name,fn)});
 const sender={isDestroyed:()=>false,send(){},once(){}},get=()=>handlers.get('dev:input-flow:get')({sender},'s');
 assert.equal(get().inputs.find(i=>i.id===inputId).state,'submitted');assert.equal(get().inputs[0].canCancel,true);
 adapter.inputStreams.get('s').queue=[];assert.equal(get().inputs[0].state,'sent');
});
test('history matching reserves IDs, exact text and all prior ledger inputs across polling passes',()=>{
 const createdAt=10000,items=[{id:'00000000-0000-4000-8000-000000000001',revision:1,text:'继续',createdAt},{id:'00000000-0000-4000-8000-000000000002',revision:2,text:'继续',createdAt}];
 const marked=`<context-reminder data-shine-input="${items[1].id}" revision="2">policy</context-reminder>\n继续`;
 const answer={role:'assistant',timestamp:11000,content:'完成'};
 assert.deepEqual(flow.reconcileDelivered('s',items,[{role:'user',content:marked,timestamp:10000},answer]).map(r=>r.item.id),[items[1].id]);
 assert.deepEqual(flow.reconcileDelivered('s',items,[{role:'user',content:'继续',timestamp:9999},answer]),[]);
 assert.deepEqual(flow.reconcileDelivered('s',[{...items[0],text:'a  b'}],[{role:'user',content:'a b',timestamp:10000},answer]),[]);
 assert.deepEqual(flow.reconcileDelivered('s',items,[{role:'user',content:'继续',timestamp:10000},answer]).map(r=>r.item.id),[items[0].id]);
 assert.deepEqual(flow.reconcileDelivered('s',items,[{role:'user',content:'继续',timestamp:10000},{role:'user',content:'另一个问题',timestamp:10500},answer]),[]);
});

test('history reconciliation ignores native inputs and tolerates a broken history reader',()=>{
 const at=s=>new Date(Date.parse('2026-10-31T10:00:00Z')+s*1000).toISOString();
 const items=[{id:'a',text:'x',createdAt:at(0),transport:'native-api'}];
 assert.deepEqual(flow.reconcileDelivered('s',items,[]),[]);
 assert.deepEqual(flow.reconcileDelivered('s',items,null),[]);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shine-input-'));
 try{
  flow.configureForTest(dir,{history:()=>{throw Error('db closed');}});
  const file=path.join(dir,require('node:crypto').createHash('sha256').update('n').digest('hex')+'.json');
  fs.writeFileSync(file,JSON.stringify({sessionId:'n',revision:1,reviewedRevision:0,requestRevision:0,version:1,inputs:[{id:'00000000-0000-4000-8000-00000000000a',revision:1,text:'x',state:'submitted',transport:'native-api',createdAt:at(0)}]}));
  assert.equal(flow.snapshot('n').inputs[0].state,'interrupted');
 }finally{fs.rmSync(dir,{recursive:true,force:true});flow.configureForTest(os.tmpdir());}
});

test('an unconfirmed SDK handoff becomes recoverable once its turn is over',async t=>{
 const {manager,session}=setup(t,{native:false,hasPlan:false});
 const first=await manager.sendMessage('s','继续写');
 assert.equal(flow.snapshot('s').inputs[0].state,'submitted');
 assert.equal(flow.snapshot('s').inputs[0].canCancel,false,'handed-off input is not cancellable');
 // While the session really runs, the handoff is still legitimately in flight.
 session.status='running';
 assert.equal(flow.settleOrphans('s',Date.now()+600000),false);
 assert.equal(flow.snapshot('s').inputs[0].state,'submitted');
 // The turn ended (model failed or the reply finished) with no receipt ever
 // arriving. Inside the grace window it still waits.
 session.status='waiting_input';
 assert.equal(flow.settleOrphans('s'),false);
 assert.equal(flow.snapshot('s').inputs[0].state,'submitted');
 // Past the grace window the row surfaces as recoverable instead of vanishing
 // from the queue forever, so the user can restore or retry it deliberately.
 assert.equal(flow.settleOrphans('s',Date.now()+31000),true);
 const settled=flow.snapshot('s').inputs[0];
 assert.equal(settled.state,'interrupted');
 assert.equal(settled.id,first.inputId);
 assert.equal(settled.text,'继续写');
 // A delivered input is never downgraded to "unconfirmed".
 session.status='running';
 const second=await manager.sendMessage('s','已经送达');
 const revision=flow.snapshot('s').inputs.at(-1).revision;
 flow.beginRequest('s',{messages:[{role:'user',content:`<context-reminder data-shine-input="${second.inputId}" revision="${revision}">p</context-reminder>\n已经送达`}]});
 assert.equal(flow.snapshot('s').inputs.at(-1).state,'sent');
 // Even after the turn ends, a confirmed delivery keeps its receipt.
 session.status='waiting_input';
 assert.equal(flow.settleOrphans('s',Date.now()+600000),false);
 assert.equal(flow.snapshot('s').inputs.at(-1).state,'sent');
});

test('a failed turn settles its handed-off input immediately instead of queuing the next one',async t=>{
 const {manager,session}=setup(t,{native:false,hasPlan:false});
 const first=await manager.sendMessage('s','把密码重置');
 assert.equal(flow.snapshot('s').inputs[0].state,'submitted');
 // The provider failed: the session drops out of "running" with no receipt.
 session.status='error';
 // No grace window is needed: a failed turn will never deliver this input.
 assert.equal(flow.settleOrphans('s'),true);
 const settled=flow.snapshot('s').inputs[0];
 assert.equal(settled.state,'interrupted');
 assert.equal(settled.id,first.inputId);
 assert.equal(settled.orphanReason,'turn_failed');
 // It is now visible and recoverable rather than an invisible submitted row.
 assert.equal(settled.canCancel,false);
 assert.equal(flow.settleOrphans('s'),false,'settling is idempotent');
});
test('an abandoned running turn is sent directly instead of being parked',async t=>{
 const {manager,adapter,calls,session}=setup(t,{native:false,hasPlan:false});
 const native=adapter.sessions.get('s');
 // API Error 499: the turn is gone but the status still claims "running".
 session.status='running';native.status='running';
 native.lastServerEventAt=Date.now()-120000;
 const result=await manager.sendMessage('s','继续');
 // The new message reaches the transport now; it is not left in a queue that
 // no turn will ever drain.
 assert.equal(calls.length,1);
 assert.equal(flow.strip(calls[0]),'继续');
 assert.notEqual(result.scheduled,true,'must not report the message as queued');
 assert.equal(session.status,'waiting_input','the dead turn is no longer reported as running');
});
test('a live turn keeps its running status and is never treated as abandoned',async t=>{
 const {manager,adapter,session}=setup(t,{native:false,hasPlan:false});
 const native=adapter.sessions.get('s');
 session.status='running';native.status='running';
 // A turn with an active id is alive even after a long silence.
 native.activeTurnId='turn-live';
 native.lastServerEventAt=Date.now()-300000;
 await manager.sendMessage('s','等这轮结束再发');
 assert.equal(session.status,'running','a live turn must not be marked idle');
 assert.equal(native.status,'running','the adapter status is untouched');
});
test('active tools also keep a turn alive',async t=>{
 const {manager,adapter,session}=setup(t,{native:false,hasPlan:false});
 const native=adapter.sessions.get('s');
 session.status='running';native.status='running';
 native.activeToolUseIds=new Set(['tool-1']);
 native.lastServerEventAt=Date.now()-300000;
 await manager.sendMessage('s','继续');
 assert.equal(session.status,'running','a running tool is real evidence');
});

// Claude Code 的 SDK 输入流只服务"当前轮"：轮次正在收尾时把消息推进去，
// SDK 不会再读，而管理层队列已移除它 → 消息静默消失（用户看到"发出但没响应"）。
// 与 WorkBuddy 的 drainLeftoverQueue 对齐：运行中的消息只在轮次结束的安全边界发送。
test('messages sent during a live Claude turn wait for the next turn boundary', () => {
  const source = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  const claude = source.slice(source.indexOf('"claude-code",{'), source.indexOf('["codex",{'));
  assert.ok(
    claude.includes("'liveRunningInput':!0x1"),
    'claude-code must not hand mid-turn messages to the running SDK input stream',
  );
  assert.ok(
    !claude.includes("'liveRunningInput':!0x0"),
    'the live running-input capability must stay off for claude-code',
  );
  // The capability gate itself must still route to the scheduled queue when off.
  assert.ok(source.includes('if(!this["shouldUseLiveRunningInputQueue"](a02))return!0x1;'));
  // The scheduled queue is drained at every safe boundary.
  assert.ok(source.includes('await this["flushScheduledMessages"](a02);'));
});

test('the running-input patch is idempotent for the capability change', () => {
  const source = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  assert.equal(patchRunningInputMain(source), source);
});

test('status-change to waiting_input reconciles or settles SDK submitted rows immediately', async t => {
  const rows = [], database = { getConversationMessages: () => rows };
  const { manager, session, calls } = setup(t, { native: false, hasPlan: false, database });
  const first = await manager.sendMessage('s', '你好');
  assert.equal(flow.snapshot('s').inputs[0].state, 'submitted');
  // Turn finishes with a saved reply -> status-change reconciles immediately as sent.
  rows.push({ role: 'user', content: calls[0], timestamp: Date.now() }, { role: 'assistant', content: '你好！', timestamp: Date.now() + 10 });
  session.status = 'waiting_input';
  manager.emit('status-change', 's', 'waiting_input');
  assert.equal(flow.snapshot('s').inputs.find(i => i.id === first.inputId).state, 'sent');
  // Turn finishes without matching history -> settles immediately without 30s orphan wait.
  session.status = 'running';
  const second = await manager.sendMessage('s', '未命中历史的消息');
  assert.equal(flow.snapshot('s').inputs.find(i => i.id === second.inputId).state, 'submitted');
  session.status = 'waiting_input';
  manager.emit('status-change', 's', 'waiting_input');
  assert.equal(flow.snapshot('s').inputs.find(i => i.id === second.inputId).state, 'interrupted');
});

test('clearQueue removes only cancellable local queue entries via IPC', async t => {
  const { manager, session, calls } = setup(t);
  const first = await manager.sendMessage('s', '第一条待发送');
  const second = await manager.sendMessage('s', '第二条待发送');
  session.scheduledMessages = [
    { id: 'q1', text: calls[0], source: 'user' },
    { id: 'q2', text: calls[1], source: 'user' },
  ];
  const handlers = new Map();
  flow.register({ handle: (name, fn) => handlers.set(name, fn) });
  const result = handlers.get('dev:input-flow:clear')({}, 's');
  assert.equal(result.success, true);
  assert.equal(result.removed, 2);
  assert.equal(session.scheduledMessages.length, 0);
  const states = flow.snapshot('s').inputs.map(i => [i.id, i.state]);
  assert.deepEqual(states, [[first.inputId, 'cancelled'], [second.inputId, 'cancelled']]);
});

test('sendNow aborts current turn, waits for agentLoop settle, dispatches the promoted item immediately, and preserves remaining queued items', async t => {
  const { manager, adapter, session, calls } = setup(t);
  let abortCount = 0;
  let settled = false;
  let resetCalls = 0;
  adapter.sessions.get('s').agentLoop = {
    waitForSettled: async () => { await new Promise(resolve => setTimeout(resolve, 15)); settled = true; },
    resetToIdle: () => { resetCalls++; },
  };
  manager.__shineRawAbortSession = async () => { abortCount++; session.status = 'waiting_input'; };
  const first = await manager.sendMessage('s', '普通排队一');
  const second = await manager.sendMessage('s', '紧急插队二');
  const third = await manager.sendMessage('s', '普通排队三');
  session.scheduledMessages = [
    { id: 'q1', text: calls[0], source: 'user' },
    { id: 'q2', text: calls[1], source: 'user' },
    { id: 'q3', text: calls[2], source: 'user' },
  ];
  // Clear adapter.pendingMessages mirrors so scheduledMessages is the sole queue source to inspect cleanly.
  adapter.sessions.get('s').pendingMessages = [];
  const handlers = new Map();
  flow.register({ handle: (name, fn) => handlers.set(name, fn) });
  const promoted = await handlers.get('dev:input-flow:send-now')({}, 's', second.inputId);
  assert.equal(promoted.success, true);
  assert.equal(promoted.promotedFrom, second.inputId);
  assert.equal(abortCount, 1);
  assert.equal(settled, true);
  assert.equal(resetCalls, 1);
  // The promoted text was sent immediately as the latest adapter call.
  assert.equal(flow.strip(calls.at(-1)), '紧急插队二');
  // The other two queued items stay intact in order.
  assert.deepEqual(session.scheduledMessages.map(m => flow.strip(m.text)), ['普通排队一', '普通排队三']);
  assert.equal(flow.snapshot('s').inputs.find(i => i.id === second.inputId).state, 'cancelled');
  // Promoting a non-cancellable or unknown id fails safely.
  const invalid = await handlers.get('dev:input-flow:send-now')({}, 's', 'missing-id');
  assert.equal(invalid.success, false);
});

test('auto-recall prefixed dispatches stay cancellable, movable, editable, and notify subscribers after push', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-input-prefix-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  flow.configureForTest(dir);
  const calls = [];
  const session = {
    status: 'running',
    provider: {},
    latestTodos: { items: [] },
    runningInputQueue: [],
    scheduledMessages: [],
    pendingMessages: [],
  };
  const adapter = {
    sessions: new Map([['s', { pendingMessages: [] }]]),
    takeRoundInput() {},
    sendMessage: async (id, text) => {
      calls.push(text);
      adapter.sessions.get(id).pendingMessages.push(text);
    },
  };
  const manager = {
    sessions: new Map([['s', session]]),
    resolveAdapter: () => adapter,
    dispatchMessageToAdapter: async (id, _session, rawText) => {
      const outbound = `[MEMORY]\n用户偏好\n\n${rawText}`;
      await manager.resolveAdapter().sendMessage(id, outbound);
    },
    sendMessage: async (id, text) => {
      await manager.dispatchMessageToAdapter(id, session, text);
      return { dispatched: false, scheduled: true, strategy: 'enqueue_while_running' };
    },
    getScheduledMessages: () => session.scheduledMessages,
    emit() {},
  };
  flow.installManager(manager);

  const pushedSnapshots = [];
  const handlers = new Map();
  flow.register({ handle: (name, fn) => handlers.set(name, fn) });
  handlers.get('dev:input-flow:get')(
    { sender: { isDestroyed: () => false, once: () => {}, send: (ch, val) => { if (ch === 'dev:input-flow:changed') pushedSnapshots.push(val); } } },
    's',
  );

  const first = await manager.sendMessage('s', '你是谁');
  const second = await manager.sendMessage('s', '你你好');
  const third = await manager.sendMessage('s', '第三条');
  const snap = flow.snapshot('s');
  assert.equal(snap.inputs.length, 3);
  assert.equal(snap.inputs[0].canCancel, true);
  assert.equal(snap.inputs[1].canCancel, true);
  assert.equal(snap.inputs[2].canCancel, true);
  assert.ok(pushedSnapshots.some(s => s.inputs.some(i => i.id === first.inputId && i.canCancel === true)));

  assert.equal(flow.moveInput('s', second.inputId, 'up').success, true);
  assert.equal(flow.updateInput('s', third.inputId, '第三条改写').success, true);
  assert.equal(flow.cancelInput('s', first.inputId).success, true);

  let aborted = 0;
  manager.__shineRawAbortSession = async () => { aborted++; session.status = 'waiting_input'; };
  const promoted = await handlers.get('dev:input-flow:send-now')({}, 's', second.inputId);
  assert.equal(promoted.success, true);
  assert.equal(aborted, 1);
  assert.equal(flow.strip(calls.at(-1)), '[MEMORY]\n用户偏好\n\n你你好');

  // Manually merged recovery prompts (never dispatched as a single tracked input) stay non-cancellable.
  session.status = 'running';
  const fourth = await manager.sendMessage('s', '第四条');
  const pending = adapter.sessions.get('s').pendingMessages;
  const idx = pending.findIndex(v => v.includes(fourth.inputId));
  pending[idx] = 'rebuild context\n' + pending[idx];
  assert.equal(flow.snapshot('s').inputs.find(i => i.id === fourth.inputId).canCancel, false);
});
