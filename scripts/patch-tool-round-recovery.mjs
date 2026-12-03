import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

export function patchToolRoundRecovery(source) {
  if (source.includes('const shineRecovery=new (require("./extensions/tool-round-recovery.cjs").ToolRoundRecovery)();')) return source;
  const change = (before, after) => {
    if (source.split(before).length !== 2) throw Error('Tool recovery anchor changed: '+before.slice(0,90));
    source=source.replace(before,()=>after);
  };
  change('async["runLoop"](){const gcj=a7z;', 'async["runLoop"](){const gcj=a7z;const shineRecovery=new (require("./extensions/tool-round-recovery.cjs").ToolRoundRecovery)();');
  change('this[\'aborted\']||this["startEarlyToolExecutionIfEligible"](a0y);','this[\'aborted\']||shineRecovery.blocked(this,a0y?.name,a0y?.arguments)||this["startEarlyToolExecutionIfEligible"](a0y);');
  change('let a0H,a0I;try{a0H=', 'if(shineRecovery.blocked(this,a0E,a0F)){this.emit("tool_use_start",{toolName:a0E,toolInput:{},toolUseId:a0C.id});return a0G("本轮已暂停此工具，请改用其他方法或直接文字回复。",true);}let a0H,a0I;try{a0H=');
  const start=source.indexOf('a0j?a04=0x0:a0k&&a04++;const a0n=');
  const end=source.indexOf('for(let a0E=0x0;a0E<a0h',start);
  if(start<0||end<start||end-start>1600) throw Error('Hard failure counter anchor changed');
  source=source.slice(0,start)+'const a0n=shineRecovery.observe(this,a0i);'+source.slice(end);
  change('if(this["injectToolResultImages"](a0l),a0n)return this[\'setState\']("turn_complete"),void this["emit"]("turn_complete",this["buildTurnCompletePayload"]({\'content\':"Agent loop circuit-breaker: "+a04+(" consecutive hard tool-failure rounds exceeded limit")}));','if(this["injectToolResultImages"](a0l),a0n)return await shineRecovery.finish(this);');
  change('const a0r=this["frozenTurnTools"]', 'if(shineRecovery.paused.size)a0o.content+="\\n本轮已暂停以下反复失败的工具，请换用其他方法或直接回答："+Array.from(shineRecovery.paused,k=>k.split("\\x00").join("/")).join(", ");const a0r=this["frozenTurnTools"]');
  return source;
}
export function patchToolRoundRecoveryFiles(){
  const file=new URL('../src/main/index.js',import.meta.url), source=fs.readFileSync(file,'utf8');
  const result=patchToolRoundRecovery(source);
  if(result!==source) fs.writeFileSync(file,result);
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) patchToolRoundRecoveryFiles();
