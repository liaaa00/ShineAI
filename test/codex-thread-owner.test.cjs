const test = require('node:test');
const assert = require('node:assert/strict');
const {sendTurn} = require('../src/main/extensions/codex-thread-owner.cjs');
const denial = 'direct app-server input is not allowed for multi-agent v2 sub-agents';
function fixture(readable, reason = denial) {
  const session = {threadId:'child', adapter:{status:'running',messages:[{role:'user',content:'older question'}]},config:{}};
  const calls=[];
  const host = {sessions:new Map([['s',session]]), resolveThreadId:r=>r.thread.id, buildThreadStartParams:()=>({}), buildThreadResumeParams:c=>({threadId:c.resumeThreadId}),syncProviderSessionId:(k,s,id)=>{s.threadId=id;},async rpc(k,method,args){
    calls.push({method,args});
    if(method==='turn/start'){if(args.threadId==='child') throw Error(reason);return {accepted:true};}
    if(method==='thread/read') return {thread:{id:args.threadId,source:readable && args.threadId==='child'?{subAgent:{thread_spawn:{parent_thread_id:'root'}}}:'cli'}};
    if(method==='thread/resume')return {thread:{id:args.threadId}};
    if(method==='thread/start')return {thread:{id:'fresh'}};
    throw Error(method);
  }};
  return {session,calls,send:()=>sendTurn(host,'s',session,{threadId:'child',model:'chosen',input:[{type:'text',text:'follow up'}]})};
}
test('rejected legacy child resumes its proven parent and submits the follow-up once there', async()=>{
  const f=fixture(true); await f.send(); assert.equal(f.session.threadId,'root');assert.deepEqual(f.calls.map(c=>c.method),['turn/start','thread/read','thread/read','thread/resume','turn/start']);assert.deepEqual(f.calls.at(-1).args.input,f.calls[0].args.input);assert.equal(f.calls.at(-1).args.model,'chosen');
});
test('missing ancestry can rebuild with retained conversation history',async()=>{
  const f=fixture(false);await f.send();assert.equal(f.session.threadId,'fresh');assert.match(f.calls.at(-1).args.input[0].text,/older question/);assert.equal(f.calls.at(-1).args.input.at(-1).text,'follow up');
});
test('ambiguous timeout is never replayed',async()=>{const f=fixture(true,'RPC timeout: turn/start');await assert.rejects(f.send(),/timeout/);assert.equal(f.calls.length,1);});
test('no history and no proven parent preserves the old binding',async()=>{const f=fixture(false);f.session.adapter.messages=[];await assert.rejects(f.send(),/原消息已保留/);assert.equal(f.session.threadId,'child');});
