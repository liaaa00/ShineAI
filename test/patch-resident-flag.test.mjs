import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { injectResidentFlag, countAnchors } from '../scripts/patch-resident-flag.mjs';
const REGISTER = 'const residentRuntime=require("./extensions/resident.cjs").register(residentCtx);';
const TIMERS = 'if(residentRuntime&&residentRuntime.tick){start("routine")}if(residentRuntime&&residentRuntime.watcher){start("watcher")}';
const BUNDLE = REGISTER + TIMERS;
function execute(source, enabled) {
  const state = { registrations: 0, timers: [] };
  vm.runInNewContext(source, {process:{env:{SHINEAI_RESIDENT:enabled}}, residentCtx:{},console:{log(){}},start:name=>state.timers.push(name),require:()=>({register:()=>{state.registrations++;return {tick(){},watcher:{}};}})});
  return state;
}
test('resident pages register without enabling periodic tasks', () => {
  const { source, changed } = injectResidentFlag(BUNDLE);
  assert.equal(changed,true);
  assert.deepEqual(execute(source,undefined),{registrations:1,timers:[]});
  assert.deepEqual(execute(source,'1'),{registrations:1,timers:['routine','watcher']});
});
test('resident registration migration repairs existing default-off builds', () => {
  const old='const __shineaiResidentEnabled=process.env.SHINEAI_RESIDENT==="1";const residentRuntime=__shineaiResidentEnabled?require("./extensions/resident.cjs").register(residentCtx):null;if(!__shineaiResidentEnabled)console.log("[resident] disabled (set SHINEAI_RESIDENT=1 to enable)");'+TIMERS;
  assert.deepEqual(execute(injectResidentFlag(old).source,undefined),{registrations:1,timers:[]});
});
test('resident flag is idempotent and rejects missing/ambiguous anchors', () => {
  const first=injectResidentFlag(BUNDLE).source;
  assert.equal(injectResidentFlag(first).changed,false);
  assert.equal(countAnchors(first),1);
  assert.throws(()=>injectResidentFlag('var a=1;'),/锚点数量异常/);
  assert.throws(()=>injectResidentFlag(BUNDLE+BUNDLE),/锚点数量异常/);
});
