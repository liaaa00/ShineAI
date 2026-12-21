// Local display only. A preview never proves transport delivery or model receipt.
const NON_RECOVERABLE_RE = [
  /RPC\s+timeout/i,
  /FEATURE_RETIRED/i,
  /\bEmpty\s+message\b/i,
  /消息未进入发送流程/,
  /仍有过多消息等待/,
  /\b(?:400|401|402|403|404|422|429)\b/,
  /\b(?:invalid_request_error|authentication_error|permission_error|billing_error|insufficient_quota|unauthorized|forbidden)\b/i,
  /\b(?:AbortError|UserAbort|user_abort)\b/i,
];

const RECOVERABLE_PATTERNS = [
  /Session\s+\S+\s+not\s+found/i,
  /missing\s+threadId/i,
  /is\s+in\s+(?:completed|terminated|error)\s+state\s+and\s+cannot\s+accept\s+messages/i,
  /会话已挂起/,
  /Session\s+restarting/i,
  /Cannot\s+call\s+write\s+after\s+a\s+stream\s+was\s+destroyed/i,
  /\bwrite\s+EPIPE\b|\bEPIPE\b|stdin[^\n]*(?:closed|ended|destroyed|not\s+writable)/i,
  /\bprocess\s+(?:exited|not\s+running|already\s+exited|closed)\b/i,
];

function rawErrorMessage(error) {
  if (!error) return '';
  const text = typeof error === 'string'
    ? error
    : (typeof error.message === 'string' ? error.message : String(error));
  return text
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isRecoverableSendError(error) {
  const text = rawErrorMessage(error);
  if (!text) return false;
  for (const re of NON_RECOVERABLE_RE) if (re.test(text)) return false;
  return RECOVERABLE_PATTERNS.some(re => re.test(text));
}

export function formatSendError(error, zh = true) {
  const text = rawErrorMessage(error);
  if (!text) return '';
  const rules = [
    [/Session\s+\S+\s+not\s+found/i, '会话连接已断开（未找到活跃会话）', 'Session connection lost (not found)'],
    [/missing\s+threadId|is\s+not\s+ready:\s*missing/i, 'Codex 会话尚未就绪（缺少线程标识）', 'Codex session is not ready (missing threadId)'],
    [/Session\s+restarting/i, '会话正在重建连接，请稍后重试', 'Session is restarting; please retry shortly'],
    [/RPC\s+timeout(?::\s*turn\/start)?/i, '等待模型启动回合超时，请核对会话状态后重试', 'Timed out waiting to start turn; check session before retrying'],
    [/Cannot\s+call\s+write\s+after\s+a\s+stream\s+was\s+destroyed|\bwrite\s+EPIPE\b|\bEPIPE\b|stdin[^\n]*(?:closed|ended|destroyed|not\s+writable)|\bprocess\s+(?:exited|not\s+running|already\s+exited|closed)\b/i, '底层进程连接已断开', 'Underlying process connection closed'],
    [/is\s+in\s+(?:completed|terminated)\s+state\s+and\s+cannot\s+accept\s+messages/i, '当前会话已结束', 'Session has ended'],
    [/is\s+in\s+error\s+state\s+and\s+cannot\s+accept\s+messages/i, '当前会话处于异常状态', 'Session is in an error state'],
    [/会话已挂起/, '会话已挂起，需要恢复后继续', 'Session is suspended and needs to be resumed'],
    [/^Empty\s+message$/i, '消息内容为空', 'Message is empty'],
    [/sendMessage\s+API\s+unavailable|sdkNotInitialized|not\s+initialized/i, '会话服务尚未就绪', 'Session service is not ready'],
    [/^Failed\s+to\s+send\s+message$/i, '消息发送失败', 'Failed to send message'],
  ];
  for (const [re, zhMsg, enMsg] of rules) {
    if (re.test(text)) return zh ? zhMsg : enMsg;
  }
  return text.length > 120 ? text.slice(0, 119) + '…' : text;
}

export function createSendPreviewStore() {
 const sessions=new Map(),listeners=new Map(),claimed=new Map(),receipted=new Map(),withdrawn=new Map(),inputSnapshots=new Map(),inputVersions=new Map(),messageSnapshots=new Map();let sequence=0;
 const notify=id=>listeners.get(id)?.forEach(fn=>fn());
 const clean=text=>String(text??'').replace(/<context-reminder data-shine-input="[^"]+" revision="\d+">[\s\S]*?<\/context-reminder>\s*/g,'').trim().replace(/\r\n/g,'\n');
 function read(id){return sessions.get(id)||[];}
 const time=value=>typeof value==='number'?value:typeof value==='string'?Date.parse(value):NaN;
 const inputIds=content=>typeof content==='string'?[...content.matchAll(/<context-reminder data-shine-input="([^"]+)" revision="\d+">/g)].map(m=>m[1]):[];
 function match(id,messages,{includeUnsettledUnmarked=false}={}){
  const used=new Set(claimed.get(id));
  const remaining=read(id).filter(item=>{
   if(!item.settled&&!includeUnsettledUnmarked)return true;
   const hit=messages.find(m=>{
    if(m.role!=='user'||!m.id||used.has(m.id)||item.before.has(m.id))return false;
    const ids=inputIds(m.content);
    if(ids.length)return item.settled&&!!item.inputId&&ids.includes(item.inputId);
    return time(m.timestamp)>=item.createdAt&&clean(m.content)===clean(item.text);
   });
   if(!hit)return true;used.add(hit.id);return false;
  });
  return {remaining,used};
 }
 const visible=(id,messages)=>match(id,messages,{includeUnsettledUnmarked:true}).remaining;
 return {
  read,visible,
  subscribe(id,fn){if(!listeners.has(id))listeners.set(id,new Set());listeners.get(id).add(fn);return()=>{listeners.get(id)?.delete(fn);if(!listeners.get(id)?.size)listeners.delete(id);};},
  begin(id,text,messages){
   if(read(id).filter(i=>i.state!=='failed').length>=30)throw Error('仍有过多消息等待确认，请先检查会话状态');
   const item={id:'send-preview-'+(++sequence),text,state:'sending',error:'',createdAt:Date.now(),before:new Set(messages.map(m=>m.id))};
   sessions.set(id,[...read(id).filter(i=>i.state!=='failed'),item]);notify(id);return item.id;
  },
  setState(id,key,state){const item=read(id).find(i=>i.id===key);if(!item||item.settled||item.state===state)return;item.state=state;notify(id);},
  settle(id,key,result){const item=read(id).find(i=>i.id===key);if(!item)return;item.settled=true;item.inputId=result?.inputId;item.error='';item.state=result?.scheduled?'queued':'confirming';if(withdrawn.get(id)?.has(item.inputId)||receipted.get(id)?.has(item.inputId)||item.inputId&&read(id).some(i=>i!==item&&i.inputId===item.inputId))sessions.set(id,read(id).filter(i=>i!==item));this.updateInputs(id,inputSnapshots.get(id)||[]);this.reconcile(id,messageSnapshots.get(id)||[]);notify(id);},
  updateInputs(id,inputs,version){
   if(Number.isFinite(version)){if((inputVersions.get(id)??-1)>version)return;inputVersions.set(id,version);}
   inputSnapshots.set(id,inputs);while(inputSnapshots.size>128)inputSnapshots.delete(inputSnapshots.keys().next().value);
   this.withdraw(id,inputs);
   let changed=false;
   const rows=read(id).filter(item=>{
    const input=item.inputId&&inputs.find(i=>i.id===item.inputId);if(!input)return true;
    if(['cancelled','sent','restored','dismissed'].includes(input.state)){if(!receipted.has(id))receipted.set(id,new Set());receipted.get(id).add(input.id);changed=true;return false;}
    const next=input.state==='failed'?'failed':input.state==='interrupted'?'interrupted':input.state==='submitted'&&!input.canCancel?'confirming':item.state;
    if(next!==item.state){item.state=next;changed=true;}
    if(input.state==='failed'&&input.error&&item.error!==input.error){item.error=input.error;changed=true;}
    return true;
   });
   if(changed){sessions.set(id,rows);notify(id);}
  },
  withdraw(id,inputs){const ids=new Set(inputs.filter(i=>i.state==='cancelled').map(i=>i.id));withdrawn.set(id,ids);while(withdrawn.size>128)withdrawn.delete(withdrawn.keys().next().value);const remaining=read(id).filter(i=>!ids.has(i.inputId));if(remaining.length!==read(id).length){sessions.set(id,remaining);notify(id);}},
  fail(id,key,error){const item=read(id).find(i=>i.id===key);if(!item)return;item.settled=true;item.state='failed';if(error!==undefined)item.error=typeof error==='string'?error:rawErrorMessage(error);notify(id);},
  remove(id,key){sessions.set(id,read(id).filter(i=>i.id!==key));notify(id);},
  reconcile(id,messages){messageSnapshots.set(id,messages);while(messageSnapshots.size>128)messageSnapshots.delete(messageSnapshots.keys().next().value);const {remaining,used}=match(id,messages);if(remaining.length!==read(id).length){if(!receipted.has(id))receipted.set(id,new Set());for(const item of read(id))if(item.inputId&&!remaining.includes(item))receipted.get(id).add(item.inputId);claimed.set(id,used);sessions.set(id,remaining);notify(id);}}
 };
}
export function createSendPreviewUI({React,jsx,language}) {
 const store=createSendPreviewStore();
 const retryOptions=new Map();
 function useSendPreview(sessionId,messages,reloadConversation){
  const [,refresh]=React.useState(0),latest=React.useRef();latest.current={sessionId,messages};
  React.useEffect(()=>store.subscribe(sessionId,()=>refresh(n=>n+1)),[sessionId]);
  React.useEffect(()=>{
   const api=window.development?.inputFlow;if(!api)return;let live=true,timer=null;
   const accept=state=>{if(live&&state?.sessionId===sessionId){store.updateInputs(sessionId,state.inputs,state.version);}};
   const off=api.onChanged(accept);
   const refresh=()=>api.get(sessionId).then(accept).catch(()=>{});
   const arm=()=>{
    if(!live||timer||!store.read(sessionId).some(i=>i.inputId))return;
    timer=setTimeout(()=>{
     timer=null;
     if(!live||!store.read(sessionId).some(i=>i.inputId))return;
     refresh().finally(arm);
    },3500);
   };
   const offStore=store.subscribe(sessionId,arm);
   void refresh().finally(arm);
   return()=>{live=false;if(timer)clearTimeout(timer);offStore?.();off?.();};
  },[sessionId]);
  React.useEffect(()=>store.reconcile(sessionId,messages),[sessionId,messages]);
  const run=React.useCallback(async(text,options,send)=>{
   if(text.trimStart().startsWith('/'))return send();
   const key=store.begin(sessionId,text,latest.current.sessionId===sessionId?latest.current.messages:[]);
   const markRecovering=()=>store.setState(sessionId,key,'recovering');
   try{
    // A previous failed turn leaves unconfirmed handoffs behind. Settle them
    // first so this message is not queued behind a stale running session.
    await window.development?.inputFlow?.settle?.(sessionId).catch(()=>undefined);
    const result=await send({markRecovering});
    if(!result||result.dispatched===false&&result.scheduled===false)throw Error('消息未进入发送流程');
    retryOptions.delete(key);
    if(latest.current.sessionId===sessionId)store.reconcile(sessionId,latest.current.messages);
    store.settle(sessionId,key,result);return result;
   }
   catch(error){
    if(options!==undefined){retryOptions.set(key,options);while(retryOptions.size>64)retryOptions.delete(retryOptions.keys().next().value);}
    store.fail(sessionId,key,formatSendError(error,language().startsWith('zh')));
    throw error;
   }
  },[sessionId]);
  const check=async()=>{
   if(typeof reloadConversation!=='function')throw Error('会话核对不可用');
   await reloadConversation({force:true});
   const state=await window.development?.inputFlow?.get?.(sessionId);
   if(state?.sessionId===sessionId){store.updateInputs(sessionId,state.inputs,state.version);}
  };
  return {run,check,getRetryOptions:key=>retryOptions.get(key),items:store.visible(sessionId,messages)};
 }
 function SendPreview({flow,sessionId,onRetry}){
  const [checking,setChecking]=React.useState(false),[retryingId,setRetryingId]=React.useState(null),[notice,setNotice]=React.useState('');
  const guard=React.useRef({sessionId,live:true,pending:null});
  if(guard.current.sessionId!==sessionId)guard.current={sessionId,live:true,pending:null};
  React.useEffect(()=>{const current=guard.current;current.live=true;setNotice('');setChecking(false);setRetryingId(null);return()=>{current.live=false;};},[sessionId]);
  const zh=language().startsWith('zh'),labels=zh?{sending:'正在发送',recovering:'连接已断开，正在自动恢复并重发…',queued:'排队中',confirming:'已提交，等待会话显示',interrupted:'送达未确认，请检查会话',failed:'发送失败，内容已保留'}:{sending:'Sending',recovering:'Connection lost; recovering session and retrying…',queued:'Queued',confirming:'Submitted; awaiting conversation display',interrupted:'Delivery unconfirmed; check conversation',failed:'Send failed; text retained'};
  const check=async()=>{const current=guard.current;if(!current.live||current.pending)return;const token={};current.pending=token;const active=()=>guard.current===current&&current.live&&current.pending===token;setChecking(true);setNotice('');try{await flow.check();if(active())setNotice(zh?'已核对；仍显示的消息尚无确认依据，请查看会话，勿直接重发':'Checked; remaining messages are unconfirmed. Inspect the conversation before resending.');}catch{if(active())setNotice(zh?'核对失败，请检查会话；不要直接重发':'Check failed; inspect the conversation before resending.');}finally{if(active()){current.pending=null;setChecking(false);}}};
  const retry=async item=>{if(typeof onRetry!=='function'||retryingId)return;const current=guard.current;setRetryingId(item.id);try{const savedOptions=flow.getRetryOptions?.(item.id);await onRetry(item.text,savedOptions);}catch{}finally{if(guard.current===current&&current.live)setRetryingId(null);}};
  return flow.items.map(item=>{
   if(item.state==='queued'&&typeof window!=='undefined'&&window.development?.inputFlow)return null;
   if(item.state==='failed'){
    const reason=formatSendError(item.error,zh);
    return jsx.jsx('div',{'data-testid':'send-preview','data-send-state':'failed',className:'shine-send-failed-row my-2 flex justify-end px-4 text-xs',children:jsx.jsxs('div',{className:'shine-send-failed-bar',role:'alert',children:[
     jsx.jsx('span',{className:'shine-send-failed-label',children:labels.failed}),
     reason&&jsx.jsx('span',{'data-testid':'send-error-reason',className:'shine-send-failed-reason',children:(zh?'：':': ')+reason}),
     typeof onRetry==='function'&&jsx.jsx('button',{type:'button',className:'shine-send-failed-action shine-send-failed-retry',disabled:retryingId===item.id,onClick:()=>retry(item),children:zh?(retryingId===item.id?'重试中…':'重试'):(retryingId===item.id?'Retrying…':'Retry')}),
     jsx.jsx('button',{type:'button',className:'shine-send-failed-action',onClick:()=>{retryOptions.delete(item.id);store.remove(sessionId,item.id);},children:zh?'关闭提示':'Dismiss'})
    ]})},item.id);
   }
   return jsx.jsx('div',{'data-testid':'send-preview','data-send-state':item.state,className:'my-3 flex justify-end px-4 text-sm text-text-primary',children:jsx.jsxs('div',{className:'min-w-0 max-w-[85%]',children:[
    jsx.jsx('div',{className:'whitespace-pre-wrap break-words',children:item.text}),
    jsx.jsxs('div',{className:'mt-1 flex items-center gap-2 text-xs text-text-muted',role:'status',children:[labels[item.state],['confirming','interrupted'].includes(item.state)&&jsx.jsx('button',{type:'button',disabled:checking,onClick:check,title:zh?'重新读取会话和发送回执，不会重新发送':'Reload conversation and receipts without resending',children:zh?(checking?'核对中…':'核对会话'):'Check conversation'})]}),
    notice&&['confirming','interrupted'].includes(item.state)&&jsx.jsx('div',{className:'mt-1 text-xs text-text-muted',role:'status',children:notice})
   ]})},item.id);
  });
 }
 return {useSendPreview,SendPreview};
}
