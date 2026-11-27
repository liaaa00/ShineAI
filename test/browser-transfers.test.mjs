import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {projectFiles,executeTransfer} from '../src/main/runtime/browser-file-transfers.mjs';
import {patchTransferProvider,patchTransferClient,patchTransferTools} from '../scripts/patch-browser-transfers.mjs';

test('upload checks real project paths, regular files and bounds',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shine-transfer-unit-'));
 try{const base=path.join(dir,'project');await fs.mkdir(base);await fs.writeFile(path.join(base,'proof.txt'),'proof');await fs.writeFile(path.join(dir,'outside.txt'),'private');
 assert.equal((await projectFiles(['proof.txt'],base))[0].size,5);
 await assert.rejects(projectFiles(['../outside.txt'],base),/inside the current project/);
 await assert.rejects(projectFiles(['.'],base));await assert.rejects(projectFiles([],base));await assert.rejects(projectFiles(Array(33).fill('proof.txt'),base));
 await fs.symlink(dir,path.join(base,'escape'),'junction');await assert.rejects(projectFiles(['escape/outside.txt'],base),/inside the current project/);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
function fixture(state='completed',href='https://fixture/download'){
 let current;const commands=[];
 class Session{constructor(){current=this;}async send(method){commands.push(method);if(method==='Page.getFrameTree')return{frameTree:{frame:{id:'page'}}};if(method==='Runtime.evaluate')return{result:{value:href}};return{};}close(){this.closed=true;}}
 const provider={resolveTarget:async()=>({targetId:'page',webSocketDebuggerUrl:'ws://fixture'}),defaultTimeoutMs:100,
 executeAction:async()=>{const event=(m,p)=>current.onEvent(m,p);event('Page.downloadWillBegin',{frameId:'other',guid:'wrong',url:href});event('Page.downloadProgress',{guid:'wrong',state:'completed'});event('Page.downloadWillBegin',{frameId:'page',guid:'unrelated',url:'https://other/download'});event('Page.downloadProgress',{guid:'unrelated',state:'completed'});
 if(state!=='timeout'){event('Network.requestWillBeSent',{redirectResponse:{url:href},request:{url:'https://fixture/file'}});event('Page.downloadWillBegin',{frameId:'page',guid:'right',url:'https://fixture/file',suggestedFilename:'proof.txt'});event('Page.downloadProgress',{guid:'right',state,receivedBytes:5,totalBytes:5});}return{ok:false};}};
 return{provider,Session,commands,current:()=>current};
}
test('download matches frame, redirect chain and guid; completion overrides page-mutation heuristic',async()=>{
 const f=fixture(),r=await executeTransfer(f.provider,{type:'download',selector:{css:'#download'}},null,f.Session);
 assert.equal(r.ok,true);assert.equal(r.verification.guid,'right');assert.equal(r.verification.receivedBytes,5);assert.ok(f.current().closed);assert.equal(f.current().onEvent,undefined);assert.ok(!f.commands.includes('Browser.setDownloadBehavior'));
});
test('canceled and timed-out downloads never report successful verification',async()=>{
 for(const state of ['canceled','timeout']){const f=fixture(state),r=await executeTransfer(f.provider,{type:'download',selector:{css:'#download'},timeoutMs:100},null,f.Session);assert.equal(r.ok,false);assert.equal(r.verification.status,state==='timeout'?'unconfirmed':'canceled');assert.ok(f.current().closed);}
});
test('transfer patches remain idempotent and reject unknown bundles',async()=>{
 const base=new URL('../resources/builtin-mcps/shineai-claw/dist/computer-use/providers/browser/',import.meta.url);
 for(const [name,patch]of [['provider.js',patchTransferProvider],['cdp-client.js',patchTransferClient],['tools.js',patchTransferTools]]){const s=await fs.readFile(new URL(name,base),'utf8');assert.equal(patch(patch(s)),patch(s));assert.throws(()=>patch('unexpected bundle'),/anchor changed/);}
});
