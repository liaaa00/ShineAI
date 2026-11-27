import test from 'node:test';
import assert from 'node:assert/strict';
import {createConversationPaging} from '../src/renderer/assets/dev-conversation-paging.mjs';

test('counts overlap, duplicate rows and external changes according to the merged store', async () => {
  const row = (id,role = 'tool_use') => ({id,timestamp:id,role});
  const pages = [[row('2'),row('2')],[row('2'),row('3','tool_result')],[row('3','tool_result'),row('4')],[row('5')]];
  let index = 0;
  const state = {conversations:{s:[row('0')]},bulkAddConversationMessages(id,rows){
    const prior = state.conversations[id];
    const known = new Set(prior.map(item=>item.id));
    state.conversations[id] = [...prior,...rows.filter(item=>!known.has(item.id))];
  }};
  const store = {getState:()=>state,setState:f=>Object.assign(state,f(state))};
  const paging = createConversationPaging(store,()=>({getConversationTurnTools(){
    const messages = pages[index++];
    return {messages, hasMore:index<pages.length, nextCursor:messages.at(-1)};
  }}));
  paging.ingest('s',{turnToolSummaries:[{turnId:'t',startTimestamp:'1',endTimestamp:'9',totalToolRows:5}]});
  const summary = () => paging.meta('s').summaries.t;
  await paging.loadTurn('s','t'); assert.equal(summary().loadedToolRows,1);
  await paging.loadTurn('s','t'); assert.equal(summary().loadedToolRows,2);
  state.conversations.s = [...state.conversations.s,row('7','tool_result')];
  await paging.loadTurn('s','t'); assert.equal(summary().loadedToolRows,4);
  await paging.loadTurn('s','t'); assert.equal(summary().totalToolRows,5);
  assert.equal(summary().toolUseCount,3);
  assert.equal(summary().complete,true);
});
