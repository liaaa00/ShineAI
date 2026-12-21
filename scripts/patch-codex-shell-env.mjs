import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 1. Prepend Git Bash's bin directory to Codex CLI's PATH on Windows so `bash` calls
//    never hit the broken C:\Windows\System32\bash.exe WSL stub.
// 2. Treat clean exit-code-1 ripgrep (`rg`) searches (0 matches / empty dir) as non-error
//    instead of marking the tool row red "失败".
const MARKER_ENV = '/* shine-codex-shell-env */';
const MARKER_ERR = '/* shine-codex-shell-error */';

const ENV_FROM = `a0b=wT({...process.env,...a03["envOverrides"]},a03["nodeVersion"]),`;
const ENV_TO = `a0b=require("./extensions/codex-shell-env.cjs").prependGitBashToEnv(wT({...process.env,...a03["envOverrides"]},a03["nodeVersion"])),${MARKER_ENV}`;

const ERR_FROM = `a09=a05['exitCode']??a07?.["exitCode"]??0x0;if(!0x0){const a0d={'id':Ur(),'sessionId':a02,'role':"tool_result",'content':a08['slice'](0x0,0x1f4),'timestamp':a04,'toolResult':a08,'isError':0x0!==a09,'toolUseId':a06};this["pushSessionMessage"](a02,a03,a0d),this["emit"]("conversation-message",a02,a0d),this["triggerCompressionForToolResult"](a02,a0d,'bash',{'command':String(a05["command"]||'')});}this["emitEvent"](a02,{'type':"tool_use_end",'sessionId':a02,'timestamp':a04,'data':{'toolName':"bash",'toolResult':a08["slice"](0x0,0x1f4),'isError':0x0!==a09,'toolUseId':a06}});`;
const ERR_TO = `a09=a05['exitCode']??a07?.["exitCode"]??0x0;${MARKER_ERR}const __isShellErr=require("./extensions/codex-shell-env.cjs").isCodexShellCommandError(String(a05["command"]||''),a09,a08);if(!0x0){const a0d={'id':Ur(),'sessionId':a02,'role':"tool_result",'content':a08['slice'](0x0,0x1f4),'timestamp':a04,'toolResult':a08,'isError':__isShellErr,'toolUseId':a06};this["pushSessionMessage"](a02,a03,a0d),this["emit"]("conversation-message",a02,a0d),this["triggerCompressionForToolResult"](a02,a0d,'bash',{'command':String(a05["command"]||'')});}this["emitEvent"](a02,{'type':"tool_use_end",'sessionId':a02,'timestamp':a04,'data':{'toolName':"bash",'toolResult':a08["slice"](0x0,0x1f4),'isError':__isShellErr,'toolUseId':a06}});`;

export function patchCodexShellEnv() {
  const mainFile = new URL('../src/main/index.js', import.meta.url);
  let source = fs.readFileSync(mainFile, 'utf8');
  let changed = false;
  if (!source.includes(MARKER_ENV)) {
    if (source.indexOf(ENV_FROM) === -1 || source.indexOf(ENV_FROM) !== source.lastIndexOf(ENV_FROM)) {
      throw new Error('Codex shell env anchor changed');
    }
    source = source.replace(ENV_FROM, () => ENV_TO);
    changed = true;
  }
  if (!source.includes(MARKER_ERR)) {
    if (source.indexOf(ERR_FROM) === -1 || source.indexOf(ERR_FROM) !== source.lastIndexOf(ERR_FROM)) {
      throw new Error('Codex shell error classification anchor changed');
    }
    source = source.replace(ERR_FROM, () => ERR_TO);
    changed = true;
  }
  if (changed) fs.writeFileSync(mainFile, source);
  return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchCodexShellEnv() ? 'patched codex shell env and rg exit classification' : 'already patched');
}
