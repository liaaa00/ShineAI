// A transport receipt means inclusion in a request, never model comprehension.
export function pruneWithdrawnNotices(entries,inputs=[]) {
 const ids=new Set(inputs.filter(i=>i.state==='cancelled').map(i=>i.id));
 const next=entries.filter(entry=>!ids.has(entry.inputId));
 return next.length===entries.length?entries:next;
}
const queuePreviewSize = 4;
const isQueueItem = item => item.state === 'queued' || item.state === 'dispatching' || (item.state === 'submitted' && item.canCancel);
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
  const [openQueue,setOpenQueue]=React.useState(null);
  const [openText,setOpenText]=React.useState(null);
  const expanded=openQueue===sessionId && !!sessionId;
  const inputs=state?.inputs||[],rows=visibleInputFlowItems(inputs,expanded);
  const queueCount=inputs.filter(isQueueItem).length;
  // Queue ownership changes without a ledger revision when an SDK consumes an
  // iterator, or is briefly unknown before sendMessage enqueues it. Refresh
  // hidden submissions too; UI visibility must not stop queue discovery.
  // The main process still re-checks ownership on click.
  React.useEffect(()=>{
   if(!inputs.some(i=>['queued','submitted','dispatching'].includes(i.state)))return;
   const timer=setInterval(()=>window.development?.inputFlow?.get(sessionId).then(accept).catch(()=>{}),1000);
   return()=>clearInterval(timer);
  },[sessionId,inputs.some(i=>['queued','submitted','dispatching'].includes(i.state))]);
  const restored=inputs.filter(item=>item.cancelledAt&&!item.stoppedWhileQueued&&item.resolvedAt).at(-1)?.resolvedAt;
  React.useEffect(()=>{if(restored&&Date.now()-Date.parse(restored)<5000)setNotice(zh()?'已撤回，内容已恢复到输入框':'Withdrawn; text restored to the composer');},[sessionId,restored]);
  if(!rows.length&&!error&&!notice)return null;
  const labels=zh()?{dispatching:'正在发送',queued:'排队中',submitted:'本地排队中',failed:'发送失败',interrupted:'上次关闭时未确认送达'}:{dispatching:'Sending',queued:'Queued',submitted:'Queued locally',failed:'Send failed',interrupted:'Delivery unconfirmed when app closed'};
  const retry=item=>retries.run(item.id,()=>window.development.inputFlow.retry(sessionId,item.id),zh()?'重试失败':'Retry failed');
  const cancel=async item=>{
   const target=sessionId;setCancelling(item.id);setError('');setNotice('');
   try{
    const result=await window.development.inputFlow.cancel(target,item.id);
    if(current.current!==target)return;
    if(!result.success||!result.removed)setError(result.error||(zh()?'这条消息已撤回':'This message was already withdrawn'));
    accept(await window.development.inputFlow.get(target));
   }catch{if(current.current===target)setError(zh()?'撤回失败，请检查消息状态':'Withdrawal failed; check message status');}
   finally{if(current.current===target)setCancelling(null);}
  };
  const resolve=async(item,action)=>{
   const target=sessionId;setCancelling(item.id);setError('');setNotice('');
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
   finally{if(current.current===target)setCancelling(null);}
  };
  const stoppedRows=rows.filter(item=>item.stoppedWhileQueued);
  const failedRows=rows.filter(item=>item.state==='failed');
  const activeRows=rows.filter(item=>!item.stoppedWhileQueued&&item.state!=='failed');
  const renderRow=item=>jsx.jsxs('div',{'data-input-id':item.id,'data-input-state':item.state,className:'flex min-w-0 items-center gap-2 py-0.5',children:[
   jsx.jsx('span',{className:'shrink-0',children:item.stoppedWhileQueued?(zh()?'停止时未发送':'Unsent when stopped'):(labels[item.state]||item.state)}),
   jsx.jsx('button',{
    type:'button',className:'shine-input-summary min-w-0 flex-1 text-left text-text-muted',
    'aria-expanded':openText===item.id,
    title:zh()?'展开或收起消息全文':'Expand or collapse full message',
    onClick:()=>setOpenText(previous=>previous===item.id?null:item.id),
    children:item.text
   }),
   item.canCancel&&jsx.jsx('button',{type:'button',disabled:cancelling!==null,onClick:()=>cancel(item),className:'shrink-0 text-accent-blue disabled:opacity-50',title:zh()?'撤回并将内容恢复到输入框，不影响正在运行的任务':'Withdraw and restore text without stopping the current task',children:zh()?(cancelling===item.id?'撤回中…':'撤回'):'Withdraw'}),
   item.stoppedWhileQueued&&jsx.jsx('button',{type:'button',disabled:cancelling!==null,onClick:()=>resolve(item,'restore'),className:'shrink-0 text-accent-blue disabled:opacity-50',children:zh()?'放回输入框':'Restore to composer'}),
   item.stoppedWhileQueued&&jsx.jsx('button',{type:'button',disabled:cancelling!==null,onClick:()=>resolve(item,'dismiss'),className:'shrink-0 text-text-muted disabled:opacity-50',children:zh()?'忽略':'Dismiss'}),
   item.state==='failed'&&jsx.jsx('button',{type:'button',disabled:!!retryStates.get(item.id)?.busy||cancelling!==null,onClick:()=>retry(item),className:'shrink-0 text-accent-blue disabled:opacity-50',children:retryStates.get(item.id)?.busy?(zh()?'重试中…':'Retrying…'):(zh()?'重试':'Retry')}),
   item.state==='failed'&&retryStates.get(item.id)?.error&&jsx.jsx('span',{role:'alert',children:retryStates.get(item.id).error})
  ]},item.id);
  return jsx.jsxs('div',{'data-testid':'input-flow-status',className:'px-4 py-1 text-xs text-text-secondary',role:'status','aria-live':'polite',children:[
   failedRows.length>0&&jsx.jsx('div',{'data-testid':'input-flow-failed',className:'max-h-24 overflow-y-auto',children:failedRows.map(renderRow)}),
   queueCount>queuePreviewSize&&jsx.jsx('button',{
    type:'button','aria-expanded':expanded,className:'text-accent-blue',
    onClick:()=>setOpenQueue(expanded?null:sessionId),
    children:zh()?`排队中 ${queueCount} 条 · ${expanded?'收起':'查看全部'}`:`${queueCount} queued · ${expanded?'Show less':'View all'}`
   }),
   activeRows.length>0&&jsx.jsx('div',{'data-input-queue':true,children:activeRows.map(renderRow)}),
   stoppedRows.length>0&&jsx.jsx('div',{'data-testid':'input-flow-stopped',className:'max-h-24 overflow-y-auto',children:stoppedRows.map(renderRow)}),
   error&&jsx.jsx('div',{role:'alert',children:error}),
   notice&&jsx.jsxs('div',{children:[notice,jsx.jsx('button',{type:'button',className:'ml-2 text-accent-blue',onClick:()=>setNotice(''),children:zh()?'关闭':'Dismiss'})]})
  ]});
 }
 return {InputFlowStatus,useInputFlow,useWithdrawnDraft,pruneWithdrawnNotices};
}
