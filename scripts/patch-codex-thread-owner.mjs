import fs from 'node:fs';
const file = new URL('../src/main/index.js', import.meta.url);
export function patchCodexThreadOwner(s) {
  const ext = 'require("./extensions/codex-thread-owner.cjs")';
  const lifecycle = /'thread\/(?:started|status\/changed)':\(e,t,r,a\)=>\{[^}]+?void this\["syncProviderSessionId"\]\(e,t,s\);\}/g;
  if (!s.includes(ext+'.observe(')) {
    if ((s.match(lifecycle)||[]).length !== 2) throw Error('Unexpected Codex lifecycle handlers');
    s = s.replace(lifecycle, match => match.split('=>')[0]+'=>{'+ext+'.observe(t,this["resolveThreadId"](a));}');
  }
  const before = 'const a0m=await this["rpc"](a02,"turn/start",{\'threadId\':a05["threadId"]';
  const after = 'const a0m=await '+ext+'.sendTurn(this,a02,a05,{\'threadId\':a05["threadId"]';
  if (!s.includes(after)) {
    if (s.split(before).length !== 2) throw Error('Unexpected Codex send boundary');
    s=s.replace(before,after);
  }
  const bind='const a07=a03[\'threadId\']!==a06||a03["adapter"]["providerSessionId"]!==a06;';
  const unignore='a03._ignoredIsolatedThreadIds?.delete(a06);'+bind;
  if(!s.includes(unignore)) {
    if(s.split(bind).length!==2)throw Error('Unexpected Codex binding');
    s=s.replace(bind,unignore);
  }
  return s;
}
export function applyThreadOwner() {const s=fs.readFileSync(file,'utf8'), next=patchCodexThreadOwner(s); if(next!==s)fs.writeFileSync(file,next);}
