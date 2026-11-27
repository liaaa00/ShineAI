export const EMPTY_PAGING_META = Object.freeze({summaries:Object.freeze({})});
const isTool = message => message.role === 'tool_use' || message.role === 'tool_result';
const compare = (a,b) => a.timestamp === b.timestamp ? a.id === b.id ? 0 : a.id < b.id ? -1 : 1 : a.timestamp < b.timestamp ? -1 : 1;
const inRange = (message,s) => (!s.startTimestamp || compare(message,{timestamp:s.startTimestamp,id:s.startId || ''}) >= 0) && (!s.endTimestamp || compare(message,{timestamp:s.endTimestamp,id:s.endId || ''}) < 0);
export function createConversationPaging(store, api = () => window.shineAI.session) {
  const flights = new Map();
  // The store replaces message arrays on external updates. A weak key avoids retaining old sessions.
  const counts = new WeakMap();
  const meta = sid => store.getState().conversationPagingMeta?.[sid] || EMPTY_PAGING_META;
  const update = (sid,fn) => store.setState(state => ({conversationPagingMeta:{...state.conversationPagingMeta,[sid]:fn(state.conversationPagingMeta?.[sid] || EMPTY_PAGING_META)}}));
  function ingest(sid,result,{older=false}={}) {
    if(result?.error) throw Error(result.error);
    update(sid,previous => {
      const summaries={...previous.summaries};
      for(const incoming of result.turnToolSummaries || []) {
        const old=summaries[incoming.turnId];
        if(!old) {summaries[incoming.turnId]={...incoming};continue;}
        const start = !old.startTimestamp || incoming.startTimestamp && compare({timestamp:old.startTimestamp,id:old.startId || ''},{timestamp:incoming.startTimestamp,id:incoming.startId || ''})<=0 ? old : incoming;
        const end = !old.endTimestamp || incoming.endTimestamp && compare({timestamp:old.endTimestamp,id:old.endId || ''},{timestamp:incoming.endTimestamp,id:incoming.endId || ''})>=0 ? old : incoming;
        // Adjacent history pages can split one long turn; loading restarts across the union.
        const expandedRange=start.startTimestamp!==old.startTimestamp || start.startId!==old.startId || end.endTimestamp!==old.endTimestamp || end.endId!==old.endId;
        summaries[incoming.turnId]={...old,...incoming,startTimestamp:start.startTimestamp,startId:start.startId,endTimestamp:end.endTimestamp,endId:end.endId,nextToolCursor:expandedRange?null:old.nextToolCursor,complete:expandedRange?false:old.complete,countsPartial:expandedRange || old.countsPartial,totalToolRows:expandedRange ? Math.max(old.totalToolRows,incoming.totalToolRows) : incoming.totalToolRows};
      }
      return {...previous,summaries,oldestCursor:result.oldestCursor || (older ? result.messages?.[0] : previous.oldestCursor) || null};
    });
  }
  async function loadTurn(sid,turnId) {
    const key=JSON.stringify([sid,turnId]);
    if(flights.has(key)) return flights.get(key);
    const summary=meta(sid).summaries[turnId];
    if(!summary || summary.complete || summary.totalToolRows===0) return;
    const task=(async()=>{
      update(sid,m=>({...m,summaries:{...m.summaries,[turnId]:{...m.summaries[turnId],loading:true,error:null}}}));
      try {
        const result=await api().getConversationTurnTools(sid,{startTimestamp:summary.startTimestamp,startId:summary.startId,endTimestamp:summary.endTimestamp,endId:summary.endId,afterTimestamp:summary.nextToolCursor?.timestamp,afterId:summary.nextToolCursor?.id,limit:200});
        if(result?.error) throw Error(result.error);
        const last=result?.messages?.at(-1);
        const cursor=result?.nextCursor || (result?.hasMore && last ? {timestamp:last.timestamp,id:last.id}:null);
        if(result?.hasMore && (!cursor || summary.nextToolCursor && compare(cursor,summary.nextToolCursor)<=0)) throw Error('Tool page cursor did not advance');
        const page = [...new Map((result?.messages || []).map(row => [row.id, row])).values()];
        const before = store.getState().conversations[sid];
        const previous = before && counts.get(before);
        const beforeLength = before?.length || 0;
        store.getState().bulkAddConversationMessages(sid,page);
        const current=meta(sid).summaries[turnId];
        const changed=['startTimestamp','startId','endTimestamp','endId'].some(key=>current?.[key]!==summary[key]);
        const messages = store.getState().conversations[sid] || [];
        const range = current || summary;
        const rangeKey = JSON.stringify([sid,turnId,range.startTimestamp,range.startId,range.endTimestamp,range.endId]);
        const exact=!result?.hasMore && !changed;
        let loadedToolRows = 0, toolUseCount = 0;
        if (!exact && previous?.key === rangeKey && previous.length === beforeLength && page.every(row => isTool(row) && inRange(row,range))) {
          loadedToolRows = previous.rows + messages.length - beforeLength;
        } else {
          for (const row of messages) {
            if (!isTool(row) || !inRange(row,range)) continue;
            loadedToolRows++;
            if (row.role === 'tool_use') toolUseCount++;
          }
        }
        counts.set(messages,{key:rangeKey,rows:loadedToolRows,length:messages.length});
        update(sid,m=>({...m,summaries:{...m.summaries,[turnId]:{...m.summaries[turnId],loading:false,error:null,loadedToolRows,nextToolCursor:changed?null:cursor,complete:exact,...(exact?{totalToolRows:loadedToolRows,toolUseCount,countsPartial:false}:{})}}}));
      } catch(error) {
        update(sid,m=>({...m,summaries:{...m.summaries,[turnId]:{...m.summaries[turnId],loading:false,error:String(error?.message || error)}}}));
      }
    })();
    flights.set(key,task);
    try {await task;} finally {if(flights.get(key)===task) flights.delete(key);}
  }
  return {meta,ingest,loadTurn};
}
export function createTurnToolsControl({React,jsx,store,paging,language}) {
  return function TurnToolsControl({sessionId,turnId}) {
    const summary=store(state=>state.conversationPagingMeta?.[sessionId]?.summaries?.[turnId]);
    if(!summary || summary.totalToolRows===0 || summary.complete) return null;
    const zh=language().startsWith('zh');
    return jsx.jsx('button',{'data-shine-load-tools':turnId,type:'button',disabled:!!summary.loading,onClick:()=>void paging.loadTurn(sessionId,turnId),className:'my-1 text-xs text-text-muted hover:text-accent-blue disabled:opacity-60',children:summary.loading ? zh?'加载过程记录…':'Loading process details…' : summary.error ? zh?'过程记录加载失败，点击重试':'Could not load details. Retry' : summary.nextToolCursor ? zh?'继续加载过程记录':'Load more process details' : summary.countsPartial ? zh?'加载本轮过程记录':'Load process details' : zh?`加载本轮过程记录（${summary.toolUseCount} 项操作）`:`Load process details (${summary.toolUseCount} actions)`});
  };
}
