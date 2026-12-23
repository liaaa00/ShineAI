// A transport receipt means inclusion in a request, never model comprehension.
export function pruneWithdrawnNotices(entries,inputs=[]) {
 const ids=new Set(inputs.filter(i=>i.state==='cancelled').map(i=>i.id));
 const next=entries.filter(entry=>!ids.has(entry.inputId));
 return next.length===entries.length?entries:next;
}
// Internal lifecycle payloads are transport data, not editable user drafts.
export function isInternalQueuedMessage(message) {
 if(message.source && message.source !== 'user')return true;
 if(message.source === 'user')return false;
 return Boolean(message.sourceAgentId || /^\[SYSTEM\]\[AGENT_[A-Z_]+\]/.test(String(message.text || '').trimStart()));
}
export function describeQueuedMessage(message, chinese=true) {
 if(!isInternalQueuedMessage(message))return String(message.displayText ?? message.text ?? '');
 const safe=value=>String(value||'').split(/\r?\n/).map(line=>line.trim()).filter(line=>line && !/\[SYSTEM\]|sourceAgentId|queuedAt|displayText:|^text:|agentId:/.test(line)).join('\n');
 const preview=String(message.displayText||'');
 if(preview && !/\[SYSTEM\]|sourceAgentId|queuedAt/.test(preview))return safe(preview);
 return chinese?'子智能体状态通知，等待主会话处理':'Agent status notification awaiting processing';
}
export function queuedMessageSummary(messages, chinese=true) {
 const internal=messages.filter(isInternalQueuedMessage).reduce((n,m)=>n+Math.max(1,Number(m.coalescedCount)||1),0);
 const users=messages.filter(m=>!isInternalQueuedMessage(m)).length;
 return [users?(chinese?`待发送 · ${users} 条`:`Queued · ${users}`):'',internal?(chinese?`子智能体通知 · ${internal} 条待处理`:`Agent notifications · ${internal} pending`):''].filter(Boolean).join(' · ');
}
export function createQueueDetailsUI({jsx,language}) {
 const {jsx:h,jsxs:hs}=jsx;
 return function QueueMessageDetails({message}) {
  const chinese=language().startsWith('zh'),internal=isInternalQueuedMessage(message);
  const text=describeQueuedMessage(message,chinese);
  const names=internal?String(message.text||'').split(/\r?\n/).filter(line=>/^子 (?:Agent|智能体).*[：:]/.test(line.trim())).map(line=>line.trim()):[];
  return hs('div',{'data-testid':'queue-message-content',children:[
   h('div',{className:'shine-queue-readable',children:names.length?[...new Set(names)].join('\n'):text}),
   internal&&hs('details',{className:'shine-queue-technical',children:[
    h('summary',{children:chinese?'技术详情':'Technical details'}),
    h('pre',{children:String(message.text||'')})
   ]})
  ]});
 };
}
const queuePreviewSize = 4;
// Only messages still held in a cancellable local queue belong in the queue tray.
// Handed-off SDK submissions (canCancel === false) are already in flight or finished
// and must not masquerade as "queued" or "waiting for send confirmation".
const isQueueItem = item => (item.state === 'queued' && item.canCancel !== false) || ((item.state === 'submitted' || item.state === 'dispatching') && item.canCancel === true);
const compareQueueOrder = (a, b) => {
 const pa = Number.isFinite(a.queuePosition) ? a.queuePosition : Number.MAX_SAFE_INTEGER;
 const pb = Number.isFinite(b.queuePosition) ? b.queuePosition : Number.MAX_SAFE_INTEGER;
 return pa !== pb ? pa - pb : (a.revision || 0) - (b.revision || 0);
};
export function visibleInputFlowItems(inputs=[], expanded=false) {
 // SDK submission records remain in the ledger for recovery, but leave the
 // queue UI as soon as they are no longer owned by a cancellable local queue.
 // Interrupted rows are deliberately excluded: a restart cannot prove delivery
 // either way, so surfacing them only produced stale "unconfirmed" banners for
 // messages that were handled days ago. They stay in the ledger, hidden.
 const queue=inputs.filter(isQueueItem);
 const preview=new Set(expanded ? queue : queue.slice(-queuePreviewSize));
 const active=inputs.filter(i=>i.state==='failed'||preview.has(i));
 const stopped=inputs.filter(i=>i.state==='cancelled'&&i.stoppedWhileQueued&&!i.pendingDraftRestore&&!i.resolvedAt);
 return [...active,...stopped];
}
// A failed turn cannot deliver a handed-off input. Before the composer sends,
// settle those rows so the message is not queued behind a stale running state.
export function settleBeforeSend(api,sessionId) {
 return api?.settle?.(sessionId).then(value=>value).catch(()=>undefined);
}
// Write synchronously to the mounted session's draft before acknowledging its ledger entries.
export function applyPendingDraft(sessionId, snapshot, applied, text, write) {
 if (!sessionId || snapshot?.sessionId !== sessionId) return [];
 const pending = snapshot.inputs.filter(item => item.state === 'cancelled' && item.pendingDraftRestore);
 const fresh = pending.filter(item => !applied.has(item.id));
 if (fresh.length) {
  write([text, ...fresh.map(item => item.text)].filter(Boolean).join('\n\n'));
  for (const item of fresh) applied.add(item.id);
 }
 return pending.map(item => item.id);
}
export function createRetryTracker(){
 let states=new Map();
 const listeners=new Set();
 function update(id,value){
  states=new Map(states);
  if(value)states.set(id,value);else states.delete(id);
  for(const listener of listeners)listener();
 }
 return {
  snapshot:()=>states,
  subscribe:listener=>{listeners.add(listener);return ()=>listeners.delete(listener);},
  async run(id,request,fallback){
   if(states.get(id)?.busy)return;
   update(id,{busy:true});
   try{
    const result=await request();
    update(id,result?.success?null:{error:result?.error||fallback});
   }catch{update(id,{error:fallback});}
  }
 };
}
export function createInputFlowUI({React,jsx,language}) {
 const retries=createRetryTracker();
 const cache=new Map(),listeners=new Map();let unsubscribe;
 const zh=()=>language().startsWith('zh');
 function accept(value){if(!value?.sessionId)return;const old=cache.get(value.sessionId);if(old&&old.version>value.version)return;cache.delete(value.sessionId);cache.set(value.sessionId,value);while(cache.size>128)cache.delete(cache.keys().next().value);listeners.get(value.sessionId)?.forEach(fn=>fn(value));}
 function useInputFlow(sessionId){
  const [value,setValue]=React.useState(()=>cache.get(sessionId));
  React.useEffect(()=>{
   let live=true;setValue(cache.get(sessionId));
   if(!sessionId)return;
   if(!unsubscribe)unsubscribe=window.development?.inputFlow?.onChanged(accept);
   if(!listeners.has(sessionId))listeners.set(sessionId,new Set());
   const listener=v=>{if(live)setValue(v);};listeners.get(sessionId).add(listener);
   window.development?.inputFlow?.get(sessionId).then(v=>{if(live)accept(v);}).catch(()=>{});
   return()=>{live=false;listeners.get(sessionId)?.delete(listener);if(!listeners.get(sessionId)?.size)listeners.delete(sessionId);};
  },[sessionId]);return value?.sessionId===sessionId?value:undefined;
 }
 const appliedDrafts = new Set();
 function useWithdrawnDraft(sessionId,text,write){
  const state=useInputFlow(sessionId);
  React.useEffect(()=>{
   if(!state)return;
   for(const item of state.inputs)if(!item.pendingDraftRestore)appliedDrafts.delete(item.id);
   const ids=applyPendingDraft(sessionId,state,appliedDrafts,text,write);
   if(!ids.length)return;
   let live=true,timer;
   const confirm=async pending=>{
    const failed=[];
    for(const id of pending){
     if(!live)return;
     try{await window.development.inputFlow.resolve(sessionId,id,'ack-draft');}
     catch{failed.push(id);}
    }
    if(live&&failed.length)timer=setTimeout(()=>confirm(failed),2000);
   };
   void confirm(ids);
   return()=>{live=false;clearTimeout(timer);};
  },[sessionId,state?.version]);
 }
 function InputFlowStatus({sessionId,onRestore}){
  const retryStates=React.useSyncExternalStore(retries.subscribe,retries.snapshot);
  const state=useInputFlow(sessionId),[error,setError]=React.useState(''),[cancelling,setCancelling]=React.useState(null),[notice,setNotice]=React.useState('');
  const current=React.useRef(sessionId);current.current=sessionId;
  React.useEffect(()=>()=>{current.current=null;},[]);
  React.useEffect(()=>{setError('');setCancelling(null);setNotice('');},[sessionId]);
  React.useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),5000);return()=>clearTimeout(timer);},[notice]);
  const [collapsedQueue,setCollapsedQueue]=React.useState(null);
  const [openText,setOpenText]=React.useState(null);
  const expanded=!!sessionId && collapsedQueue!==sessionId;
  const inputs=state?.inputs||[],rows=visibleInputFlowItems(inputs,expanded);
  const queueItems=inputs.filter(isQueueItem);
  const queueCount=queueItems.length;
  const [editing,setEditing]=React.useState(null);
  const [busyAction,setBusyAction]=React.useState(null);
  const [confirmClear,setConfirmClear]=React.useState(false);
  // Queue ownership changes without a ledger revision when an SDK consumes an
  // iterator, or is briefly unknown before sendMessage enqueues it. Refresh
  // hidden submissions too; UI visibility must not stop queue discovery.
  // The main process still re-checks ownership on click.
  const hasInFlightInput=inputs.some(i=>['queued','submitted','dispatching'].includes(i.state));
  React.useEffect(()=>{
   if(!hasInFlightInput)return;
   const quick=setTimeout(()=>window.development?.inputFlow?.get(sessionId).then(accept).catch(()=>{}),1200);
   const timer=setInterval(()=>window.development?.inputFlow?.get(sessionId).then(accept).catch(()=>{}),4000);
   return()=>{clearTimeout(quick);clearInterval(timer);};
  },[sessionId,hasInFlightInput]);
  React.useEffect(()=>{if(!queueCount){setCollapsedQueue(null);setOpenText(null);setEditing(null);setConfirmClear(false);}},[sessionId,queueCount]);
  React.useEffect(()=>{if(!confirmClear)return;const t=setTimeout(()=>setConfirmClear(false),4000);return()=>clearTimeout(t);},[confirmClear]);
  if(!rows.length&&!error&&!notice)return null;
  const labels=zh()?{dispatching:'正在准备发送',queued:'待发送',failed:'发送失败',interrupted:'上次关闭时未确认送达'}:{dispatching:'Preparing to send',queued:'Queued',failed:'Send failed',interrupted:'Delivery unconfirmed when app closed'};
  const retry=item=>retries.run(item.id,()=>window.development.inputFlow.retry(sessionId,item.id),zh()?'重试失败':'Retry failed');
  const mutate=async(item,action,...args)=>{
   const target=sessionId;setCancelling(item.id);setBusyAction(action);setError('');setNotice('');
   try{
    const result=await window.development.inputFlow[action](target,item.id,...args);
    if(current.current!==target)return;
    if(!result.success)setError(result.error||(zh()?'处理失败':'Could not update message'));
    accept(await window.development.inputFlow.get(target));
   }catch{if(current.current===target)setError(zh()?'处理失败，请检查消息状态':'Could not update message');}
   finally{if(current.current===target){setCancelling(null);setBusyAction(null);}}
  };
  const clearAll=async()=>{
   const target=sessionId;setCancelling('__clear__');setBusyAction('clear');setError('');setNotice('');
   try{
    const result=await window.development.inputFlow.clear(target);
    if(current.current!==target)return;
    if(!result?.success)setError(result?.error||(zh()?'清空失败':'Could not clear queue'));
    accept(await window.development.inputFlow.get(target));
   }catch{if(current.current===target)setError(zh()?'清空失败，请检查队列状态':'Could not clear queue');}
   finally{if(current.current===target){setCancelling(null);setBusyAction(null);}}
  };
  const sendNow=item=>mutate(item,'sendNow');
  const cancel=item=>mutate(item,'cancel');
  const move=(item,direction)=>mutate(item,'move',direction);
  const submitEdit=async item=>{
   const text=editing?.id===item.id?editing.text:'';
   if(!text.trim())return;
   await mutate(item,'update',text.trim());setEditing(null);
  };
  const resolve=async(item,action)=>{
   const target=sessionId;setCancelling(item.id);setBusyAction(action);setError('');setNotice('');
   try{
    const result=await window.development.inputFlow.resolve(target,item.id,action);
    if(current.current!==target)return;
    if(!result.success){setError(result.error|| (zh()?'处理失败':'Could not resolve message'));return;}
    if(action==='restore' && typeof result.text==='string'){
     onRestore?.(result.text,item.id);
     setNotice(zh()?'已放回输入框；再次发送可能造成重复':'Restored to composer; sending again may duplicate it');
    }
    accept(await window.development.inputFlow.get(target));
   }catch{if(current.current===target)setError(zh()?'处理失败，请检查消息状态':'Could not resolve message');}
   finally{if(current.current===target){setCancelling(null);setBusyAction(null);}}
  };
  const stoppedRows=rows.filter(item=>item.stoppedWhileQueued);
  const failedRows=rows.filter(item=>item.state==='failed');
  const activeRows=queueItems.slice().sort(compareQueueOrder);
  const isBusy=cancelling!==null;
  const renderQueueRow=(item,index,total)=>jsx.jsxs('div',{'data-input-id':item.id,'data-input-state':item.state,className:'shine-queue-row flex min-w-0 items-center gap-2',children:[
   jsx.jsx('span',{className:'shine-queue-index shrink-0',children:`${index+1}.`}),
   editing?.id===item.id?jsx.jsx('textarea',{rows:2,className:'shine-queue-edit min-w-0 flex-1 resize-y rounded border px-2 py-1 text-xs leading-relaxed',value:editing.text,onChange:e=>setEditing({id:item.id,text:e.target.value}),onKeyDown:e=>{if(e.nativeEvent?.isComposing||e.keyCode===229)return;if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();void submitEdit(item);}if(e.key==='Escape')setEditing(null);},autoFocus:true}):jsx.jsx('button',{
    type:'button',className:'shine-input-summary min-w-0 flex-1 text-left',
    'aria-expanded':openText===item.id,
    title:zh()?'展开或收起消息全文':'Expand or collapse full message',
    onClick:()=>setOpenText(previous=>previous===item.id?null:item.id),children:item.text
   }),
   jsx.jsxs('div',{className:'shine-queue-actions flex shrink-0 items-center gap-1',children:[
    editing?.id===item.id?jsx.jsxs(React.Fragment,{children:[
     jsx.jsx('button',{type:'button',disabled:isBusy,onClick:()=>void submitEdit(item),className:'shine-queue-action shine-queue-action--primary shrink-0',children:zh()?'保存':'Save'}),
     jsx.jsx('button',{type:'button',disabled:isBusy,onClick:()=>setEditing(null),className:'shine-queue-action shrink-0',children:zh()?'取消':'Cancel'})
    ]}):jsx.jsxs(React.Fragment,{children:[
     jsx.jsx('button',{type:'button',disabled:isBusy,onClick:()=>void sendNow(item),className:'shine-queue-action shine-queue-action--send-now shrink-0',title:zh()?'中止当前轮次并立即发送此消息；留在队列中则会保留当前进度并在本轮结束后结合上下文继续分析':'Stop current turn and send now; leaving it queued preserves progress and continues with context','aria-label':zh()?'打断并立即发':'Stop & send',children:cancelling===item.id&&busyAction==='sendNow'?(zh()?'发送中…':'Sending…'):(zh()?'打断并立即发':'Stop & send')}),
     jsx.jsx('button',{type:'button',disabled:isBusy,onClick:()=>setEditing({id:item.id,text:item.text}),className:'shine-queue-action shine-queue-action--icon shrink-0',title:zh()?'编辑排队内容':'Edit queued message','aria-label':zh()?'编辑':'Edit',children:'✎'}),
     jsx.jsx('button',{type:'button',disabled:isBusy||index===0,onClick:()=>move(item,'up'),className:'shine-queue-action shine-queue-action--icon shrink-0',title:zh()?'上移':'Move up','aria-label':zh()?'上移':'Move up',children:'↑'}),
     jsx.jsx('button',{type:'button',disabled:isBusy||index===total-1,onClick:()=>move(item,'down'),className:'shine-queue-action shine-queue-action--icon shrink-0',title:zh()?'下移':'Move down','aria-label':zh()?'下移':'Move down',children:'↓'}),
     jsx.jsx('button',{type:'button',disabled:isBusy,onClick:()=>cancel(item),className:'shine-queue-action shrink-0',title:zh()?'撤回并恢复到输入框':'Withdraw and restore','aria-label':zh()?'撤回':'Withdraw',children:cancelling===item.id&&busyAction==='cancel'?(zh()?'撤回中…':'…'):(zh()?'撤回':'Withdraw')})
    ]})
   ]})
  ]},item.id);
  const renderNoticeRow=(item,index)=>jsx.jsxs('div',{'data-input-id':item.id,'data-input-state':item.state,className:'shine-queue-row shine-queue-row--notice flex min-w-0 flex-wrap items-center gap-2',children:[
   jsx.jsx('span',{className:'shine-queue-badge shrink-0',children:item.stoppedWhileQueued?(zh()?'停止时未发送':'Unsent when stopped'):(labels[item.state]||item.state)}),
   jsx.jsx('button',{
    type:'button',className:'shine-input-summary min-w-0 flex-1 text-left',
    'aria-expanded':openText===item.id,
    title:zh()?'展开或收起消息全文':'Expand or collapse full message',
    onClick:()=>setOpenText(previous=>previous===item.id?null:item.id),children:item.text
   }),
   jsx.jsxs('div',{className:'shine-queue-actions flex shrink-0 items-center gap-1',children:[
    item.stoppedWhileQueued&&jsx.jsx('button',{type:'button',disabled:isBusy,onClick:()=>resolve(item,'restore'),className:'shine-queue-action shine-queue-action--primary shrink-0',children:zh()?'放回输入框':'Restore'}),
    item.stoppedWhileQueued&&jsx.jsx('button',{type:'button',disabled:isBusy,onClick:()=>resolve(item,'dismiss'),className:'shine-queue-action shrink-0',children:zh()?'忽略':'Dismiss'}),
    item.state==='failed'&&jsx.jsx('button',{type:'button',disabled:!!retryStates.get(item.id)?.busy||isBusy,onClick:()=>retry(item),className:'shine-queue-action shine-queue-action--primary shrink-0',children:retryStates.get(item.id)?.busy?(zh()?'重试中…':'Retrying…'):(zh()?'重试':'Retry')}),
    item.state==='failed'&&retryStates.get(item.id)?.error&&jsx.jsx('span',{role:'alert',className:'shine-queue-inline-error',children:retryStates.get(item.id).error})
   ]})
  ]},item.id);
  const queuedTitle=zh()?`待发送 · ${queueCount} 条`:`Queued · ${queueCount}`;
  const queuedSub=zh()?'保留当前进度，本轮结束后结合上下文继续分析':'Keeps progress and continues with context after this turn';
  const collapsedPreview=!expanded&&activeRows.length>0?activeRows[0].text:'';
  return jsx.jsxs('div',{'data-testid':'input-flow-status',className:'shine-queue-status text-xs text-text-secondary',role:'status','aria-live':'polite',children:[
   queueCount>0&&jsx.jsxs('div',{'data-testid':'input-flow-card',className:'shine-queue-card','data-expanded':expanded?'true':'false',children:[
    jsx.jsxs('div',{className:'shine-queue-header',children:[
     jsx.jsxs('button',{type:'button',className:'shine-queue-card-title','aria-expanded':expanded,title:zh()?'展开或收起待发送队列':'Expand or collapse queued messages',onClick:()=>setCollapsedQueue(expanded?sessionId:null),children:[
      jsx.jsx('span',{'aria-hidden':true,className:'shine-queue-dot'}),
      jsx.jsx('span',{className:'shine-queue-title-main',children:queuedTitle}),
      jsx.jsx('span',{className:'shine-queue-title-sub',children:expanded?queuedSub:(collapsedPreview||queuedSub)})
     ]}),
     jsx.jsxs('div',{className:'shine-queue-header-actions',children:[
      jsx.jsx('button',{type:'button',disabled:isBusy,className:'shine-queue-clear',title:zh()?(confirmClear?'再次点击确认清空全部待发送消息':'清空全部待发送消息'):(confirmClear?'Click again to confirm clearing all':'Clear all queued messages'),onClick:()=>{if(queueCount>1&&!confirmClear){setConfirmClear(true);return;}setConfirmClear(false);void clearAll();},onBlur:()=>setConfirmClear(false),children:cancelling==='__clear__'?(zh()?'清空中…':'Clearing…'):confirmClear?(zh()?`确认清空 (${queueCount})`:`Confirm (${queueCount})`):(zh()?'清空':'Clear')}),
      jsx.jsx('button',{type:'button',className:'shine-queue-chevron-btn','aria-expanded':expanded,'aria-label':expanded?(zh()?'收起队列':'Collapse queue'):(zh()?'展开队列':'Expand queue'),onClick:()=>setCollapsedQueue(expanded?sessionId:null),children:expanded?'⌄':'›'})
     ]})
    ]}),
    expanded&&jsx.jsx('div',{'data-input-queue':true,className:'shine-queue-list',children:activeRows.map((item,index)=>renderQueueRow(item,index,activeRows.length))})
   ]}),
   failedRows.length>0&&jsx.jsx('div',{'data-testid':'input-flow-failed',className:'shine-queue-notice shine-queue-failed max-h-24 overflow-y-auto',children:failedRows.map((item,index)=>renderNoticeRow(item,index))}),
   stoppedRows.length>0&&jsx.jsx('div',{'data-testid':'input-flow-stopped',className:'shine-queue-notice shine-queue-stopped max-h-24 overflow-y-auto',children:stoppedRows.map((item,index)=>renderNoticeRow(item,index))}),
   error&&jsx.jsx('div',{role:'alert',className:'shine-queue-alert',children:error}),
   notice&&jsx.jsxs('div',{className:'shine-queue-toast',children:[notice,jsx.jsx('button',{type:'button',className:'ml-2 text-accent-blue',onClick:()=>setNotice(''),children:zh()?'关闭':'Dismiss'})]})
  ]});
 }
 return {InputFlowStatus,useInputFlow,useWithdrawnDraft,pruneWithdrawnNotices};
}
