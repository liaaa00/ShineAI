import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
export function patchMcpDiscovery(source){
 const scope=source.indexOf('async function VOt({app:a02,sendToRenderer:a03,dataDir:a04})');
 if(scope<0)throw Error('MCP bootstrap scope missing');
 const head='function a0d(a0h){',tail='}function a0f(){';
 const start=source.indexOf(head,scope),end=source.indexOf(tail,start);
 if(start<0||end<start)throw Error('MCP discovery status anchor missing');
 source=source.slice(0,start)+'function a0d(a0h){/* shine-on-demand-discovery */const state=require("./extensions/mcp-discovery.cjs").install(a0h).snapshot();return {servers:a0h.listServers(),...state};'+source.slice(end);
 const search='try{const a0q=a0i["searchTools"](a0o,a0p),a0r=a0d(a0i);a0n({\'id\':a0l[\'id\'],\'result\':{\'tools\':a0q,\'warnings\':a0r[\'warnings\'],\'discovery\':a0r["discovery"]}});}catch(a0s){a0n({\'id\':a0l[\'id\'],\'error\':a0s?.["message"]||"MCP search_tools failed"});}return;';
 if(source.includes('void require("./extensions/mcp-discovery.cjs").install(a0i).search(a0o,a0p)'))return source;
 if(source.split(search).length!==2)throw Error('MCP search callback anchor not unique');
 return source.replace(search,'void require("./extensions/mcp-discovery.cjs").install(a0i).search(a0o,a0p).then(result=>a0n({id:a0l.id,result}),error=>a0n({id:a0l.id,error:"MCP search_tools failed"}));return;');
}
export function patchDiscoveryAgent(source){
 const marker='/* shine-search-discovery-budget */';if(source.includes(marker))return source;
 const anchor='function Se(_0x61afc7,_0x3281f1){';if(source.split(anchor).length!==2)throw Error('Agent discovery bridge anchor not unique');
 return source.replace(anchor,anchor+marker+'if(_0x61afc7==="mcp:search_tools")return Ie(_0x61afc7,_0x3281f1,20000,1000);');
}
export function patchMcpDiscoveryFiles(){const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');for(const [relative,patch]of [['src/main/index.js',patchMcpDiscovery],['src/main/agent/AgentMCPServer.js',patchDiscoveryAgent]]){const file=path.join(root,relative),source=fs.readFileSync(file,'utf8'),next=patch(source);if(next!==source)fs.writeFileSync(file,next);}}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))patchMcpDiscoveryFiles();
