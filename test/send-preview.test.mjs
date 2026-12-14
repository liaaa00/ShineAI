import test from 'node:test';
import assert from 'node:assert/strict';
import {createSendPreviewStore,createSendPreviewUI,formatSendError,isRecoverableSendError} from '../src/renderer/assets/dev-send-preview.mjs';
const message=(id,content)=>({id,role:'user',content,timestamp:new Date().toISOString()});

test('withdrawn inputs remove only their own preview, including cancellation before send acknowledgement',()=>{
 const s=createSendPreviewStore(),a=s.begin('s','same',[]),b=s.begin('s','same',[]);
 s.settle('s',a,{inputId:'one',scheduled:true});s.settle('s',b,{inputId:'two',scheduled:true});
 s.withdraw('s',[{id:'one',state:'cancelled'},{id:'two',state:'submitted'}]);
 assert.deepEqual(s.read('s').map(i=>i.inputId),['two']);
 const c=s.begin('s','cancel during send',[]);s.withdraw('s',[{id:'three',state:'cancelled'}]);
 s.settle('s',c,{inputId:'three',scheduled:true});assert.deepEqual(s.read('s').map(i=>i.inputId),['two']);
});
test('preview shows before dispatch, survives a remount, and only a new matching user echo replaces it',()=>{
 const s=createSendPreviewStore(),old=message('old','same'),id=s.begin('a','same',[old]);
 assert.equal(s.visible('a',[old])[0].state,'sending');
 s.settle('a',id,{dispatched:true,scheduled:false});
 assert.equal(s.read('a')[0].state,'confirming');assert.equal(s.visible('b',[]).length,0);
 assert.equal(s.visible('a',[old,{...message('assistant','same'),role:'assistant'}]).length,1);
 assert.equal(s.visible('a',[old,message('new','same')]).length,0);
 s.reconcile('a',[old,message('new','same')]);assert.equal(s.read('a').length,0);
});
test('two identical pending messages require two distinct echoes across reconciliation passes',()=>{
 const s=createSendPreviewStore(),a=s.begin('a','same',[]),b=s.begin('a','same',[]);s.settle('a',a,{dispatched:true});s.settle('a',b,{dispatched:true});
 const one=message('one','same');s.reconcile('a',[one]);assert.equal(s.read('a').length,1);
 s.reconcile('a',[one]);assert.equal(s.visible('a',[one]).length,1);
 s.reconcile('a',[one,message('two','same')]);assert.equal(s.read('a').length,0);
});
test('queueing, failure and late acceptance retain content without inventing delivery',()=>{
 const s=createSendPreviewStore(),id=s.begin('a','keep file [文件: D:/test.md]',[]);
 s.settle('a',id,{scheduled:true});assert.equal(s.read('a')[0].state,'queued');
 s.fail('a',id);assert.equal(s.read('a')[0].state,'failed');assert.match(s.read('a')[0].text,/test.md/);
 s.reconcile('a',[message('actual','keep file [文件: D:/test.md]')]);assert.equal(s.read('a').length,0);
});
test('a delayed history reload cannot acknowledge the current message with an old identical message',()=>{
 const s=createSendPreviewStore();s.begin('a','again',[]);
 const old={...message('history','again'),timestamp:new Date(Date.now()-60000).toISOString()};
 assert.equal(s.visible('a',[old]).length,1);
});
test('a numeric timestamp echo settles the preview just like an ISO timestamp',()=>{
 const s=createSendPreviewStore(),id=s.begin('a','继续',[]);s.settle('a',id,{dispatched:true});
 assert.equal(s.visible('a',[{...message('echo','继续'),timestamp:Date.now()}]).length,0);
});
test('a duplicate acknowledgement for the same local input has one preview',()=>{
 const s=createSendPreviewStore(),a=s.begin('s','继续',[]),b=s.begin('s','继续',[]);
 s.settle('s',a,{scheduled:true,inputId:'same'});s.settle('s',b,{scheduled:true,inputId:'same'});
 assert.equal(s.read('s').length,1);
});
test('input ID evidence settles its own preview independently of display timestamp or text wrappers',()=>{
 const s=createSendPreviewStore(),id=s.begin('s','继续',[]);
 s.settle('s',id,{scheduled:true,inputId:'target'});
 const marker=value=>`<context-reminder data-shine-input="${value}" revision="1">policy</context-reminder>\n继续`;
 assert.equal(s.visible('s',[message('other',marker('other'))]).length,1);
 assert.equal(s.visible('s',[{...message('target',marker('target')),timestamp:1}]).length,0);
});
test('SDK handoff stops claiming queued; real transport receipt removes preview',()=>{
 const s=createSendPreviewStore(),id=s.begin('s','继续',[]);
 s.settle('s',id,{scheduled:true,inputId:'target'});
 s.updateInputs('s',[{id:'target',state:'submitted',canCancel:true}]);assert.equal(s.read('s')[0].state,'queued');
 s.updateInputs('s',[{id:'target',state:'submitted',canCancel:false}]);assert.equal(s.read('s')[0].state,'confirming');
 s.updateInputs('s',[{id:'target',state:'sent'}]);assert.equal(s.read('s').length,0);
});

test('echo before settle waits for identity then reconciles without another message event',()=>{
 const s=createSendPreviewStore(),id=s.begin('s','继续',[]);
 const marker=value=>`<context-reminder data-shine-input="${value}" revision="1">policy</context-reminder>\n继续`;
 s.reconcile('s',[message('other',marker('other'))]);assert.equal(s.read('s').length,1);
 s.settle('s',id,{inputId:'target',scheduled:true});assert.equal(s.read('s').length,1);
 const next=createSendPreviewStore(),key=next.begin('s','继续',[]);
 next.reconcile('s',[message('own',marker('target'))]);assert.equal(next.read('s').length,1);
 next.settle('s',key,{inputId:'target',scheduled:true});assert.equal(next.read('s').length,0);
});
test('receipt events before settle are retained, and stale snapshots cannot overwrite them',()=>{
 const s=createSendPreviewStore(),id=s.begin('s','继续',[]);
 s.updateInputs('s',[{id:'target',state:'sent'}],3);
 s.updateInputs('s',[{id:'target',state:'submitted',canCancel:false}],2);
 s.settle('s',id,{inputId:'target',scheduled:true});assert.equal(s.read('s').length,0);
});
test('a duplicate acknowledgement after its input receipt cannot recreate a hanging preview',()=>{
 const s=createSendPreviewStore(),a=s.begin('s','继续',[]),b=s.begin('s','继续',[]);
 s.settle('s',a,{inputId:'target',scheduled:true});
 s.updateInputs('s',[{id:'target',state:'sent'}]);assert.equal(s.read('s').length,1);
 s.settle('s',b,{inputId:'target',scheduled:true});assert.equal(s.read('s').length,0);
});
test('an echo claimed before a duplicate acknowledgement cannot leave its twin confirming',()=>{
 const s=createSendPreviewStore(),a=s.begin('s','继续',[]),b=s.begin('s','继续',[]);
 s.settle('s',a,{inputId:'target',scheduled:true});
 s.reconcile('s',[message('row','<context-reminder data-shine-input="target" revision="1">policy</context-reminder>\n继续')]);
 s.settle('s',b,{inputId:'target',scheduled:true});assert.equal(s.read('s').length,0);
});
test('a failed transport with old sentAt is not a successful delivery receipt',()=>{
 const s=createSendPreviewStore(),id=s.begin('s','继续',[]);s.settle('s',id,{inputId:'target',scheduled:true});
 s.updateInputs('s',[{id:'target',state:'failed',sentAt:new Date().toISOString()}]);assert.equal(s.read('s')[0].state,'failed');
});
test('a no-inputId acknowledgement matches only unmarked new exact history',()=>{
 const s=createSendPreviewStore(),id=s.begin('s','a  b',[]);s.settle('s',id,{dispatched:true});
 assert.equal(s.visible('s',[message('spaces','a b')]).length,1);
 assert.equal(s.visible('s',[message('other','<context-reminder data-shine-input="other" revision="1">policy</context-reminder>\na  b')]).length,1);
 s.reconcile('s',[message('own','a  b')]);assert.equal(s.read('s').length,0);
});
test('a recent old identical row and a previously claimed row cannot clear a new preview',()=>{
 const s=createSendPreviewStore(),old={...message('old','继续'),timestamp:Date.now()-1000},a=s.begin('s','继续',[]);
 s.settle('s',a,{dispatched:true});s.reconcile('s',[old]);assert.equal(s.read('s').length,1);
 const row=message('new','继续');s.reconcile('s',[row]);assert.equal(s.read('s').length,0);
 const b=s.begin('s','继续',[]);s.settle('s',b,{dispatched:true});s.reconcile('s',[row]);assert.equal(s.read('s').length,1);
});
test('send hook settles against an echo already rendered before its IPC acknowledgement',async()=>{
 const previous=globalThis.window;globalThis.window={development:{inputFlow:{settle:async()=>({inputs:[]})}}};
 try{
  const refs=[],React={cursor:0,useState:()=>[0,()=>{}],useRef(current){const i=this.cursor++;return refs[i]||(refs[i]={current});},useEffect(){},useCallback:fn=>fn};
  const ui=createSendPreviewUI({React,jsx:{},language:()=> 'zh-CN'});
  let release;React.cursor=0;const first=ui.useSendPreview('s',[]);
  const pending=first.run('继续',{},()=>new Promise(r=>release=r));await Promise.resolve();await Promise.resolve();
  const echo=message('echo','继续');React.cursor=0;ui.useSendPreview('s',[echo]);
  release({dispatched:true});await pending;
  React.cursor=0;assert.equal(ui.useSendPreview('s',[echo]).items.length,0);
 }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});
test('a late acknowledgement after switching sessions cannot match the other session history',async()=>{
 const previous=globalThis.window;globalThis.window={development:{inputFlow:{settle:async()=>({inputs:[]})}}};
 try{
  const refs=[],React={cursor:0,useState:()=>[0,()=>{}],useRef(current){const i=this.cursor++;return refs[i]||(refs[i]={current});},useEffect(){},useCallback:fn=>fn};
  const ui=createSendPreviewUI({React,jsx:{},language:()=> 'zh-CN'});
  let release;React.cursor=0;const first=ui.useSendPreview('a',[]);
  const pending=first.run('继续',{},()=>new Promise(r=>release=r));
  // Settling is an awaited IPC hop, so the send stub starts a few microtasks later.
  for(let i=0;i<10&&!release;i++)await Promise.resolve();
  React.cursor=0;ui.useSendPreview('b',[message('other-session','继续')]);
  release({dispatched:true});await pending;
  React.cursor=0;assert.equal(ui.useSendPreview('a',[]).items.length,1);
 }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});
test('manual check button is limited to unconfirmed previews and never reports delivery',async()=>{
 const React={useState:initial=>[initial,()=>{}],useRef:current=>({current}),useEffect(){}},jsx={jsx:(type,props)=>({type,...props}),jsxs:(type,props)=>({type,...props})};
 const ui=createSendPreviewUI({React,jsx,language:()=> 'zh-CN'});let checked=0;
 const rows=ui.SendPreview({sessionId:'s',flow:{items:[{id:'a',text:'继续',state:'confirming'},{id:'b',text:'排队',state:'queued'}],check:async()=>{checked++;}}});
 const buttons=row=>row.children.children[1].children.filter(value=>value?.type==='button');
 assert.equal(buttons(rows[0])[0].children,'核对会话');assert.equal(buttons(rows[1]).length,0);
 await buttons(rows[0])[0].onClick();assert.equal(checked,1);
 assert.doesNotMatch(JSON.stringify(rows),/已送达|发送成功/);
});
test('manual conversation check forces history reload without invoking send, even without inputFlow',async()=>{
 const previous=globalThis.window;globalThis.window={development:{inputFlow:{settle:async()=>({inputs:[]})}}};
 try{
  const calls=[],React={useState:()=>[0,()=>{}],useRef:current=>({current}),useEffect(){},useCallback:fn=>fn};
  const ui=createSendPreviewUI({React,jsx:{},language:()=> 'zh-CN'});
  const flow=ui.useSendPreview('s',[],async options=>calls.push(options));
  await flow.check();assert.deepEqual(calls,[{force:true}]);
 }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

test('formatSendError translates internal disconnect errors while preserving unknown reasons',()=>{
 assert.equal(formatSendError("Error invoking remote method 'session:send-message': Error: Session s1 is not ready: missing threadId", true), 'Codex 会话尚未就绪（缺少线程标识）');
 assert.equal(formatSendError('Session s1 not found', true), '会话连接已断开（未找到活跃会话）');
 assert.equal(formatSendError('RPC timeout: turn/start', true), '等待模型启动回合超时，请核对会话状态后重试');
 assert.equal(formatSendError('Cannot call write after a stream was destroyed', true), '底层进程连接已断开');
 assert.equal(formatSendError('Session s1 is in completed state and cannot accept messages', true), '当前会话已结束');
 assert.equal(formatSendError('LOCAL_PREPROCESS_FAILURE', true), 'LOCAL_PREPROCESS_FAILURE');
});

test('isRecoverableSendError matches only pre-delivery disconnects and excludes timeouts and business errors',()=>{
 assert.equal(isRecoverableSendError('Session s1 not found'), true);
 assert.equal(isRecoverableSendError('Session s1 is not ready: missing threadId'), true);
 assert.equal(isRecoverableSendError('Session s1 is in error state and cannot accept messages'), true);
 assert.equal(isRecoverableSendError('会话已挂起，请点击恢复按钮重新激活'), true);
 assert.equal(isRecoverableSendError('Session restarting'), true);
 assert.equal(isRecoverableSendError('Cannot call write after a stream was destroyed'), true);
 assert.equal(isRecoverableSendError('write EPIPE'), true);
 assert.equal(isRecoverableSendError('RPC timeout: turn/start'), false);
 assert.equal(isRecoverableSendError('LOCAL_PREPROCESS_FAILURE'), false);
 assert.equal(isRecoverableSendError('API Error: 400 invalid_request_error'), false);
 assert.equal(isRecoverableSendError('Empty message'), false);
 assert.equal(isRecoverableSendError('AbortError: UserAbort'), false);
});

test('failed preview renders compact reason bar without repeating full message body and wires retry',async()=>{
 const previous=globalThis.window;globalThis.window={development:{inputFlow:{settle:async()=>({inputs:[]})}}};
 try{
  const refs=[],React={cursor:0,useState:initial=>[initial,()=>{}],useRef(current){const i=this.cursor++;return refs[i]||(refs[i]={current});},useEffect(){},useCallback:fn=>fn};
  const jsx={jsx:(type,props)=>({type,...props}),jsxs:(type,props)=>({type,...props})};
  const ui=createSendPreviewUI({React,jsx,language:()=>'zh-CN'});
  React.cursor=0;
  const flow=ui.useSendPreview('s',[]);
  await assert.rejects(()=>flow.run('什么意思？',{deepThinking:true},async ctx=>{
   ctx.markRecovering();
   throw new Error('RPC timeout: turn/start');
  }));
  React.cursor=0;
  const after=ui.useSendPreview('s',[]);
  assert.equal(after.items.length,1);
  assert.equal(after.items[0].state,'failed');
  assert.equal(after.items[0].error,'等待模型启动回合超时，请核对会话状态后重试');
  const retried=[];
  const rows=ui.SendPreview({sessionId:'s',flow:after,onRetry:async(text,opts)=>retried.push({text,opts})});
  const json=JSON.stringify(rows);
  assert.match(json,/等待模型启动回合超时/);
  assert.doesNotMatch(json,/什么意思？/);
  const buttons=rows[0].children.children.filter(v=>v?.type==='button');
  assert.equal(buttons[0].children,'重试');
  assert.equal(buttons[1].children,'关闭提示');
  await buttons[0].onClick();
  assert.deepEqual(retried,[{text:'什么意思？',opts:{deepThinking:true}}]);
 }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

test('unsettled sending preview hides once unmarked user echo renders during slow send IPC',async()=>{
 const s=createSendPreviewStore(),id=s.begin('web','做个初音未来.html',[]);
 assert.equal(s.visible('web',[]).length,1);
 const echo=message('web-user-1','做个初音未来.html');
 assert.equal(s.visible('web',[echo]).length,0);
 assert.equal(s.read('web').length,1);
 s.settle('web',id,{dispatched:true,scheduled:false});
 s.reconcile('web',[echo]);
 assert.equal(s.read('web').length,0);
});
