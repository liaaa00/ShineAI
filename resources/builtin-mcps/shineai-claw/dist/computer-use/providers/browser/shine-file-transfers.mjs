import fs from 'node:fs/promises';
import path from 'node:path';

export async function projectFiles(files, root = process.cwd()) {
  if (!Array.isArray(files) || !files.length || files.length > 32) throw Error('Select 1–32 project files for upload.');
  const base = await fs.realpath(root); let total = 0; const found = [];
  for (const name of files) {
    if (typeof name !== 'string' || !name.trim() || name.includes('\0')) throw Error('Invalid upload path.');
    const actual = await fs.realpath(path.resolve(base, name)), relative = path.relative(base, actual);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('Upload requires files inside the current project; select or copy the authorized file into the project first.');
    const stat = await fs.stat(actual);
    if (!stat.isFile() || stat.size > 256 * 1024 * 1024 || (total += stat.size) > 512 * 1024 * 1024) throw Error('Upload requires regular project files, at most 256 MiB each and 512 MiB total.');
    found.push({path: actual, name: path.basename(actual), size: stat.size});
  }
  return found;
}
function elementExpression(selector = {}) {
  const css = selector.css ?? (selector.kind === 'css' ? selector.value : undefined);
  if (typeof css !== 'string' || !css.trim()) throw Error('File transfers require an explicit CSS selector on the current page.');
  const frames = selector.framePath ?? [];
  if (!Array.isArray(frames) || frames.length > 8 || frames.some(v => typeof v !== 'string')) throw Error('Invalid framePath.');
  const index = selector.index ?? 0;
  if (!Number.isInteger(index) || index < 0 || index > 10000) throw Error('Invalid element index.');
  return `(()=>{let d=document;for(const p of ${JSON.stringify(frames)}){const f=/^\\d+$/.test(p)?d.querySelectorAll('iframe')[Number(p)]:d.querySelector(p);d=f?.contentDocument;if(!d)throw Error('Frame unavailable or cross-origin');}return d.querySelectorAll(${JSON.stringify(css)})[${index}]??null})()`;
}
async function inputState(session, objectId) {
  const result = await session.send('Runtime.callFunctionOn', {objectId, returnByValue:true, functionDeclaration:'function(){return {tag:this.tagName,type:this.type,disabled:this.disabled,multiple:this.multiple,files:Array.from(this.files||[],f=>({name:f.name,size:f.size}))}}'});
  if (result.exceptionDetails) throw Error('Unable to inspect file input.');
  return result.result?.value;
}
export async function executeTransfer(provider, action, target, CdpSession) {
  const resolved = await provider.resolveTarget(target ?? action.selector);
  const session = new CdpSession(resolved.webSocketDebuggerUrl, provider.defaultTimeoutMs);
  try {
    if (action.type === 'upload') {
      const files = await projectFiles(action.files);
      const element = await session.send('Runtime.evaluate', {expression:elementExpression(action.selector),returnByValue:false});
      if (element.exceptionDetails || !element.result?.objectId || element.result.subtype === 'null') throw Error('File input not found; refresh the page selectors.');
      const objectId = element.result.objectId, before = await inputState(session,objectId);
      if (before?.tag !== 'INPUT' || before.type !== 'file' || before.disabled || (!before.multiple && files.length > 1)) throw Error('Target must be an enabled file input with compatible multiple selection.');
      await session.send('DOM.setFileInputFiles',{objectId,files:files.map(f=>f.path)});
      const after = await inputState(session,objectId);
      const ok = after.files.length === files.length && files.every((f,i)=>f.name === after.files[i].name && f.size === after.files[i].size);
      return {ok,provider:'browser',action:'upload',method:'cdp-file-input',targetId:resolved.targetId,verification:{ok,status:ok?'passed':'failed',checks:[{name:'selectedFiles',ok,actual:after.files}],scope:'file-input-selection',files:after.files},warnings:['Files selected in the page. Submit if required and verify the website response separately; selection does not prove server acceptance.']};
    }
    const frame = await session.send('Page.getFrameTree');
    let expectedUrl;
    if (action.selector?.css) {
      const href = await session.send('Runtime.evaluate',{expression:`(${elementExpression(action.selector)})?.href ?? null`,returnByValue:true});
      if (typeof href.result?.value === 'string') expectedUrl=href.result.value;
    }
    const timeout = Math.max(100,Math.min(30000,Number(action.timeoutMs)||15000));
    let receipt, finish, timer;
    const completion = new Promise(resolve=>{finish=resolve;timer=setTimeout(()=>resolve({ok:false,status:'unconfirmed',message:'No completed download was observed within the timeout. Check the save dialog or download state before retrying.'}),timeout)});
    const downloadUrls = new Set(expectedUrl ? [expectedUrl] : []);
    session.onEvent = (method,params)=>{
      if (method === 'Network.requestWillBeSent' && downloadUrls.has(params.redirectResponse?.url) && params.request?.url) downloadUrls.add(params.request.url);
      if (method === 'Page.downloadWillBegin' && params.frameId === frame.frameTree?.frame?.id && (!expectedUrl || downloadUrls.has(params.url)) && !receipt) receipt={guid:params.guid,url:params.url,suggestedFilename:params.suggestedFilename};
      if (method === 'Page.downloadProgress' && receipt?.guid === params.guid && (params.state === 'completed' || params.state === 'canceled')) {clearTimeout(timer);finish({ok:params.state==='completed',status:params.state,...receipt,receivedBytes:params.receivedBytes,totalBytes:params.totalBytes})}
    };
    try {
      await session.send('Page.enable');
      if (expectedUrl) await session.send('Network.enable');
      // Keep the event session open while the original verified DOM click runs.
      const clicked = await provider.executeAction({...action,type:'click',verify:undefined},resolved);
      const verification = await completion;
      return {ok:verification.ok,provider:'browser',action:'download',method:'cdp-download-event',targetId:resolved.targetId,verification:{...verification,checks:[{name:'downloadCompleted',ok:verification.ok,actual:verification.status}]},click:clicked,warnings:['Browser completion receipt only; no destination path or content hash is inferred. Native save settings and prompts are preserved.']};
    } finally {clearTimeout(timer);session.onEvent=undefined;}
  } catch(error) {
    return {ok:false,provider:'browser',action:action.type,verification:{ok:false,status:'failed',checks:[]},warnings:[],failure:{code:'transfer_unconfirmed',message:error instanceof Error?error.message:String(error)}};
  } finally {session.close();}
}
