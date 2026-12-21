import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
function once(source,before,after){if(source.includes(after))return source;if(source.split(before).length!==2)throw Error('Performance import anchor changed: '+before.slice(0,100));return source.replace(before,after);}
function change(file,transform){const location=new URL('../'+file,import.meta.url);const source=fs.readFileSync(location,'utf8'),result=transform(source);if(result!==source)fs.writeFileSync(location,result);}
export function patchPerformanceImportFiles(){
 change('src/main/bootstrap.cjs',s=>once(s,'registerRuntimeInfo({ ipcMain, config });',"registerRuntimeInfo({ ipcMain, config });\nrequire('./extensions/performance-diagnostics.cjs').registerPerformanceDiagnostics(ipcMain,config.userData);"));
 change('src/preload/index.js',s=>{
  s=once(s,'  // ==================== Log API ====================','  performance: { report: sample => electron.ipcRenderer.invoke("dev:performance:report", sample) },\n  // ==================== Log API ====================');
  return once(s,'    getConversationPaged: (sessionId, options) => electron.ipcRenderer.invoke(IPC.SESSION_CONVERSATION_HISTORY_PAGED, sessionId, options),','    getConversationPaged: (sessionId, options) => electron.ipcRenderer.invoke(IPC.SESSION_CONVERSATION_HISTORY_PAGED, sessionId, options),\n    getConversationTurnTools: (sessionId, options) => electron.ipcRenderer.invoke("session:conversation-turn-tools", sessionId, options),');
 });
 change('src/renderer/index.html',s=>once(s,'    <script type="module" src="./assets/dev-startup.js"></script>','    <script type="module" src="./assets/dev-startup.js"></script>\n    <script type="module" src="./assets/dev-performance.mjs"></script>'));
 change('src/main/index.js',s=>{
  const prefix='"session:conversation-history-paged",async(a0c,a0d,a0f)=>{const bsT=bsj;';
  const branch='if(a0f?.mode==="dialogue")return require("./extensions/conversation-paging.cjs").dialogueHistory(a04,a02.sessionManagerV2,a0d,a0f,gE);';
  if(!s.includes(prefix+branch+'try{')){
   s=s.replace(prefix+'try{'+branch,prefix+'try{');
   s=once(s,prefix+'try{',prefix+branch+'try{');
  }
  const anchor='r["ipcMain"]["handle"]("session:search-content",';
  s=once(s,anchor,'r["ipcMain"]["handle"]("session:conversation-turn-tools",async(_event,sessionId,options)=>require("./extensions/conversation-paging.cjs").turnTools(a04,sessionId,options)),\n'+anchor);
  if(!s.includes('/* shine-chunked-ttl */')){
   const start=s.indexOf('const a0i=a0n=>{const hph=hpd;try{const a0o=Date["now"](),a0p=XRt["cleanupOldLogs"]');
   if(start<0)throw Error('TTL startup anchor changed');const end=s.indexOf(';return setTimeout',start);if(end<0 || end-start>1800)throw Error('TTL end anchor changed');
   s=s.slice(0,start)+'/* shine-chunked-ttl */ const a0i=async label=>{try{const result=await require("./extensions/background-cleanup.cjs").runBackgroundCleanup(XRt,30);console.warn("[Database] "+label+" background cleanup:",result);}catch(error){console.warn("[Database] background cleanup failed:",error);}}'+s.slice(end);
  }
  return s;
 });
 change('src/renderer/assets/index-0LVJEr5c.js',s=>{
  const imp='import { createConversationPaging, createTurnToolsControl, EMPTY_PAGING_META } from "./dev-conversation-paging.mjs";\n';if(!s.includes(imp))s=imp+s;
  s=once(s,'          conversations: restConversations,','          conversations: restConversations,\n          conversationPagingMeta:Object.fromEntries(Object.entries(state2.conversationPagingMeta || {}).filter(([key])=>key!==id2)),');
  s=once(s,'          conversations: filterMap(state2.conversations),','          conversations: filterMap(state2.conversations),\n          conversationPagingMeta:filterMap(state2.conversationPagingMeta || {}),');
  s=once(s,'function useConversation(sessionId) {','const conversationPaging = createConversationPaging(useSessionStore);\nconst TurnToolsControl = createTurnToolsControl({React:reactExports,jsx:jsxRuntimeExports,store:useSessionStore,paging:conversationPaging,language:()=>instance.language});\nfunction useConversation(sessionId) {');
  s=once(s,'const result2 = await getConversationPaged(sid, { limit: 500 });','const result2 = await getConversationPaged(sid, { mode:"dialogue", limit:100, recentToolLimit:200 });\n        conversationPaging.ingest(sid,result2);');
  s=once(s,'const cursor = store2.conversations[targetSessionId]?.[0];','const cursor = conversationPaging.meta(targetSessionId).oldestCursor || store2.conversations[targetSessionId]?.[0];');
  s=once(s,'        beforeTimestamp: cursor.timestamp,\n        beforeId: cursor.id,\n        limit: 200','        beforeTimestamp: cursor.timestamp,\n        beforeId: cursor.id,\n        mode: "dialogue",\n        limit: 100,\n        recentToolLimit: 0');
  s=once(s,'      store2.prependConversationMessages(targetSessionId, result2?.messages || [], !!result2?.hasMore);','      conversationPaging.ingest(targetSessionId,result2,{older:true});\n      store2.prependConversationMessages(targetSessionId, result2?.messages || [], !!result2?.hasMore);');
  s=once(s,'nowMs = Date.now()) {\n  const turnStartGroupIndex','nowMs = Date.now(), turnToolSummaries) {\n  const turnStartGroupIndex');
  s=once(s,'    const hasCollapsibleContent = turnGroups.length > 1;','    const hasCollapsibleContent = turnGroups.length > 1 || (turnToolSummaries?.[turn.userGroupIdx >= 0 ? turn.turnId : "__orphan__"]?.totalToolRows || 0) > 0;');
  const conv='const ConversationView = ({ sessionId, isFocusMode = false, suppressInlinePrototypeCanvas = false, hideTopBars = false, jumpRequest, aboveInput }) => {';
  s=once(s,conv,conv+'\n  const pagingMeta = useSessionStore(state=>state.conversationPagingMeta?.[sessionId] || EMPTY_PAGING_META);');
  const manual = s.includes('const [turnOpenOverrides, setTurnOpenOverrides]');
  const disclosure = manual ? 'turnOpenOverrides' : 'expandedTurns';
  const deps = `\n    );\n  }, [displayMessageGroups, settings3.collapseProcessMessages, isStreaming, sessionLive, sessionSettled, statusLive, ${disclosure}, turnDurationMetaByMessageId`;
  s=once(s,'      Date.now()'+deps+']);','      Date.now(), pagingMeta.summaries'+deps+', pagingMeta]);');
  if (!manual) s=once(s,'  const handleToggleTurnCollapse = reactExports.useCallback((turnId) => {\n    setExpandedTurns','  const handleToggleTurnCollapse = reactExports.useCallback((turnId) => {\n    if(!expandedTurns.has(turnId)) void conversationPaging.loadTurn(sessionId,turnId.startsWith("orphan-") ? "__orphan__" : turnId);\n    setExpandedTurns');
  if (!manual) s=once(s,'      return next2;\n    });\n  }, []);\n  const approxTokenCount','      return next2;\n    });\n  }, [sessionId,expandedTurns]);\n  const approxTokenCount');
  const after='if (backgroundResults.hiddenNotices.has(group2.message?.id)) return elements;';
  s=once(s,after,'                       if(showCollapseHeader && collapseHeader?.expanded) elements.push(jsxRuntimeExports.jsx(TurnToolsControl,{sessionId,turnId:collapseHeader.turnId.startsWith("orphan-") ? "__orphan__" : collapseHeader.turnId},"tools-control-"+collapseHeader.turnId));\n'+after);
  const tail=s.slice(s.indexOf('visibleMessageWindow.groups.flatMap')).match(/return elements;\n\s+\}\)\n\s+\] \}\),/)?.[0];if(!tail)throw Error('Conversation map end changed');
  if(s.includes('tools-fallback-'))return s;
  return once(s,tail,'                       if(msg.role === "user" && ![...(turnCollapseData?.collapseHeaders.values() || [])].some(header=>header.turnId===msg.id)) elements.push(jsxRuntimeExports.jsx(TurnToolsControl,{sessionId,turnId:msg.id},"tools-fallback-"+msg.id));\n'+tail);
 });
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url))patchPerformanceImportFiles();
