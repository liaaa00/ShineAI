import test from 'node:test';
import assert from 'node:assert/strict';
import {ToolRoundRecovery} from '../src/main/extensions/tool-round-recovery.cjs';
const methods = {
  resolveToolFailureIdentity(name,args){return {trackKey:name==='gateway'?JSON.parse(args).tool:name,displayName:name};},
  isSoftToolFailure(text){return text==='denied';}
};
function result(name, isError=true, text='file missing', tool=name){return {toolName:name,toolCall:{function:{arguments:JSON.stringify({tool})}},toolResult:text,isError};}
test('count rounds not parallel failures and isolate logical tools',()=>{
  const guard=new ToolRoundRecovery(), failure=result('gateway',true,'missing','read');
  for(let n=0;n<3;n++)assert.equal(guard.observe(methods,[failure,failure]),false);
  assert.equal(guard.blocked(methods,'gateway','{"tool":"read"}'),true);
  assert.equal(guard.blocked(methods,'gateway','{"tool":"list"}'),false);
  // First attempt on a paused tool gives the model one grace turn to pivot; second ignored attempt stops.
  assert.equal(guard.observe(methods,[failure]),false);
  assert.equal(guard.observe(methods,[failure]),true);
  assert.equal(new ToolRoundRecovery().blocked(methods,'gateway',failure.toolCall.function.arguments),false);
});
test('success interrupts a streak, soft failures do not increment the global breaker',()=>{
  const guard=new ToolRoundRecovery();
  for(let n=0;n<2;n++)guard.observe(methods,[result('read')]);
  guard.observe(methods,[result('read'),result('read',false)]);
  guard.observe(methods,[result('read')]);
  assert.equal(guard.blocked(methods,'read','{}'),false);
  for(let n=0;n<20;n++)assert.equal(guard.observe(methods,[result('edit',true,'denied')]),false);
  for(let n=0;n<10;n++)assert.equal(guard.observe(methods,[result('tool'+n)]),n===9);
});
function harness(respond){
  const messages=[], events=[], calls=[];
  const loop={...methods, systemPromptBuilder:{buildAsMessage:()=>({role:'system',content:'original'})},turnSystemInstruction:'turn rule',contextManager:{getCompressedMessages:()=>[{role:'user',content:'task'}],addMessage:m=>messages.push(m)},apiClient:{async chatCompletionStream(context,tools){calls.push({context,tools});return respond(loop);}},recordRoundUsage(){},setState(){},emit:(name,payload)=>events.push({name,payload}),buildTurnCompletePayload:p=>p};
  return {loop,messages,events,calls};
}
test('one tool-free request retains context and reports the actual failed tool',async()=>{
  const guard=new ToolRoundRecovery();guard.observe(methods,[result('edit',true,'Bearer secret123')]);
  const h=harness(()=>({content:'已有结果',toolCalls:[]}));await guard.finish(h.loop);
  assert.equal(h.calls.length,1);assert.deepEqual(h.calls[0].tools,[]);assert.match(h.calls[0].context[0].content,/turn rule/);assert.match(h.messages[0].content,/已有结果/);assert.match(h.messages[0].content,/edit/);assert.doesNotMatch(h.messages[0].content,/secret123/);assert.equal(h.events.length,1);
});
test('API failure and unsolicited tool calls produce a local notice',async()=>{
  for(const respond of [()=>{throw Error('offline');},()=>({content:'我改好了',toolCalls:[{}]})]){
    const h=harness(respond);await new ToolRoundRecovery().finish(h.loop);assert.equal(h.calls.length,1);assert.match(h.messages[0].content,/已停止自动重试/);assert.doesNotMatch(h.messages[0].content,/我改好了/);
  }
});
test('user stop before or during summary suppresses terminal messages',async()=>{
  for(const before of [false,true]){
    const h=harness(loop=>{loop.userInitiatedAbort=true;return {content:'late'};});h.loop.userInitiatedAbort=before;await new ToolRoundRecovery().finish(h.loop);assert.equal(h.calls.length,before?0:1);assert.deepEqual(h.messages,[]);assert.deepEqual(h.events,[]);
  }
});
