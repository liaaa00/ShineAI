'use strict';
const paging = require('../upstream113/conversation-paging.cjs');
const isTool = message => message.role === 'tool_use' || message.role === 'tool_result';
function validateRequest(sessionId, options = {}) {
  if(typeof sessionId !== 'string' || !sessionId || sessionId.length > 256 || !options || typeof options !== 'object' || Array.isArray(options)) throw Error('Invalid conversation request');
  for(const key of ['beforeTimestamp','startTimestamp','endTimestamp','afterTimestamp','beforeId','startId','endId','afterId']) if(options[key] != null && (typeof options[key] !== 'string' || options[key].length > 512)) throw Error('Invalid conversation cursor');
  for(const key of ['limit','recentToolLimit']) if(options[key] != null && (!Number.isFinite(options[key]) || options[key] < 0)) throw Error('Invalid conversation limit');
  return options;
}
function inRange(message, summary) {
  const point={timestamp:summary.startTimestamp,id:summary.startId || ''};
  return (!summary.startTimestamp || paging.compareMessages(message,point) >= 0) && (!summary.endTimestamp || paging.compareMessages(message,{timestamp:summary.endTimestamp,id:summary.endId || ''}) < 0);
}
function dialogueHistory(database, manager, sessionId, options, normalize = value => value) {
  validateRequest(sessionId, options);
  const result = paging.dialoguePage(database.conversationRepo,sessionId,options);
  if(result.error) throw Error(result.error);
  result.messages = normalize(result.messages);
  if(options.beforeTimestamp || !manager) return result;
  const live=normalize(manager.getConversation(sessionId) || []);
  const known = new Set(result.messages.map(message=>message.id));
  const first=result.oldestCursor;
  const summaries=result.turnToolSummaries || [];
  const latest=summaries.at(-1);
  const candidates=live.filter(message=>message.id && !known.has(message.id) && (!result.hasMore || !first || paging.compareMessages(message,first)>=0));
  const liveTools=candidates.filter(message=>isTool(message) && (!latest || inRange(message,latest)));
  const selectedTools=liveTools.slice(-Math.min(200, options.recentToolLimit ?? 200));
  const additions=[...candidates.filter(message=>!isTool(message)),...selectedTools];
  // Exclude persisted IDs before adding live counts; manager snapshots also contain old rows.
  const repo=database.conversationRepo;
  for(const message of liveTools) {
    const exists=repo.findConversationRow(sessionId,message.id);
    if(!exists && !(repo.pendingMessages || []).some(pending=>pending.sessionId===sessionId && pending.id===message.id)) {
      const summary=[...summaries].reverse().find(summary=>inRange(message,summary));
      if(summary) {summary.totalToolRows++; if(message.role==='tool_use') summary.toolUseCount++;}
    }
  }
  const merged=new Map([...result.messages,...additions].map(message=>[message.id,message]));
  result.messages=[...merged.values()].sort(paging.compareMessages);
  for(const summary of summaries) summary.loadedToolRows=result.messages.filter(message=>isTool(message) && inRange(message,summary)).length;
  return result;
}
function turnTools(database, sessionId, options) {
  validateRequest(sessionId,options);
  const result = paging.turnTools(database.conversationRepo,sessionId,options);
  if(result.error) throw Error(result.error);
  return result;
}
module.exports={validateRequest,dialogueHistory,turnTools};
