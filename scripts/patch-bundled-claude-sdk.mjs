import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function replaceOnce(source, before, after, label) {
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw new Error(`Bundled Claude SDK anchor changed: ${label}`);
  return source.replace(before, after);
}

export function patchBundledClaudeSdkMain(source) {
  source = replaceOnce(
    source,
    '["resolveSdkBundledCliPath"](){const bvu=a7z;try{const a02=require[\'resolve\']("@anthropic-ai/claude-agent-sdk"),a03=fe["dirname"](a02);',
    '["resolveSdkBundledCliPath"](){const bvu=a7z;const _bundledCli=require("./extensions/claude-bundled-cli.cjs").resolveSdkBundledCliPath({dirname:__dirname});if(_bundledCli)return hr["info"]("[executableResolver] SDK bundled CLI resolved: "+_bundledCli),_bundledCli;try{const a02=require[\'resolve\']("@anthropic-ai/claude-agent-sdk"),a03=fe["dirname"](a02);',
    'resolveSdkBundledCliPath'
  );

  source = replaceOnce(
    source,
    'async["loadSdk"](){const fWr=a7z;if(!this["sdkModule"])try{this["sdkModule"]=await Promise["resolve"]()["then"](()=>require("./chunks/sdk-DAw9noIr.js"));}catch(a02){throw new Error("Failed to load @anthropic-ai/claude-agent-sdk. Please install: npm install @anthropic-ai/claude-agent-sdk\\nOriginal error: "+a02);}return this["sdkModule"];}',
    'async["loadSdk"](){const fWr=a7z;if(!this["sdkModule"])try{this["sdkModule"]=await require("./extensions/claude-bundled-cli.cjs").loadBundledClaudeSdk(()=>require("./chunks/sdk-DAw9noIr.js"),{dirname:__dirname});}catch(a02){throw new Error("Failed to load @anthropic-ai/claude-agent-sdk. Please install: npm install @anthropic-ai/claude-agent-sdk\\nOriginal error: "+a02);}return this["sdkModule"];}',
    'loadSdk'
  );

  source = replaceOnce(
    source,
    'let a0b;return process["versions"]["electron"]?(a0b=ON()||process["execPath"],a0a["ELECTRON_RUN_AS_NODE"]=\'1\'):a0b=process["execPath"],new Promise(a0f=>{const bAa=bA7;let a0g=!0x1;const a0h=a0m=>{a0g||(a0g=!0x0,clearTimeout(a0l),a0f(a0m));},a0i=a06[\'spawn\'](a0b,function(a0m){const bA8=a01;return[a0m,"auth","login"];}(a09),{\'name\':"xterm-256color",\'cols\':0x50,\'rows\':0x18,\'env\':a0a,\'useConpty\':\'win32\'===process[\'platform\']});',
    'const _loginSpec=require("./extensions/claude-bundled-cli.cjs").buildCliSpawnSpec(a09,["auth","login"],{env:a0a,nodeExecutable:process["versions"]["electron"]?(ON()||process["execPath"]):process["execPath"],electronAsNode:Boolean(process["versions"]["electron"])});return new Promise(a0f=>{const bAa=bA7;let a0g=!0x1;const a0h=a0m=>{a0g||(a0g=!0x0,clearTimeout(a0l),a0f(a0m));},a0i=a06[\'spawn\'](_loginSpec.command,_loginSpec.args,{\'name\':"xterm-256color",\'cols\':0x50,\'rows\':0x18,\'env\':_loginSpec.env,\'useConpty\':\'win32\'===process[\'platform\']});',
    'authLoginSpawn'
  );

  return source;
}

export function patchBundledClaudeSdkFiles() {
  const file = new URL('../src/main/index.js', import.meta.url);
  const before = fs.readFileSync(file, 'utf8');
  const after = patchBundledClaudeSdkMain(before);
  if (after !== before) fs.writeFileSync(file, after);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  patchBundledClaudeSdkFiles();
}
