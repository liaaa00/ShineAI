import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function once(s,a,b){if(s.split(a).length!==2)throw Error('Browser transfer anchor changed: '+a);return s.replace(a,()=>b);}
export function patchTransferProvider(s){
 if(s.includes('/* shine-browser-transfers */'))return s;
 s='import { executeTransfer } from "./shine-file-transfers.mjs";\n'+s;
 s=once(s,"        const normalizedInput = coerceBrowserAction(action);","        const normalizedInput = coerceBrowserAction(action);\n        /* shine-browser-transfers */ if (normalizedInput.type === 'upload' || normalizedInput.type === 'download') return executeTransfer(this, normalizedInput, target, CdpSession);");
 s=once(s,"upload: 'fallback',","upload: 'project-files',\n                download: 'completion-event',");
 s=once(s,'File upload requires explicit local file permission and DOM.setFileInputFiles; the current provider returns a fallback suggestion.','Upload uses DOM.setFileInputFiles only for regular files within the current project (real paths checked). Existing browser action approval still applies.');
 s=once(s,'Thin interface is modeled as action=upload with files[], but the safe implementation is intentionally deferred to a permission-aware path.','Use browser_execute_action with action={type:upload,selector:{css:input[type=file]},files:[projectFile]}. It verifies selected file names and sizes; separately submit and verify server acceptance. For downloads use type:download with the download button selector and timeoutMs (max30000). It waits for a completed/canceled browser event, preserves save dialogs, and never infers file path or content hash.');
 return s;
}
export function patchTransferClient(s){if(s.includes('/* shine-transfer-events */'))return s;return once(s,"            if (typeof message.id !== 'number') {","            /* shine-transfer-events */ if (typeof message.method === 'string') { this.onEvent?.(message.method, message.params ?? {}); continue; }\n            if (typeof message.id !== 'number') {");}
export function patchTransferTools(s){
 if(!s.includes('Upload selects project files')) s=once(s,'execute DOM/CDP semantic browser actions such as click, setValue/type, select, scroll, hover, contextMenu, navigate, reload, back and forward.','execute DOM/CDP semantic browser actions such as click, setValue/type, select, scroll, hover, contextMenu, navigate, reload, back and forward. Upload selects project files: action={type:upload,selector:{css:input[type=file]},files:[path]}; then submit and check website acceptance separately. Download verification: action={type:download,selector:{css:downloadButton},timeoutMs:15000} waits for a browser completion event. On timeout check save prompts before retrying.');
 if(s.includes('/* shine-transfer-schema */'))return s;
 return once(s,"                'upload',","                'upload',\n                /* shine-transfer-schema */ 'download',");
}
export function patchTransferTypes(s){
 if(s.includes('/* shine-transfer-types */'))return s;
 s=once(s,"| 'upload' | 'navigate'","| 'upload' | 'download' | 'navigate'");
 s=once(s,"status: 'passed' | 'failed' | 'not_requested' | 'best_effort';","status: 'passed' | 'failed' | 'not_requested' | 'best_effort' | 'completed' | 'canceled' | 'unconfirmed';\n    /* shine-transfer-types */ scope?: 'file-input-selection';\n    files?: Array<{name:string;size:number}>;\n    guid?: string;\n    url?: string;\n    suggestedFilename?: string;\n    receivedBytes?: number;\n    totalBytes?: number;");
 s=once(s,"| 'internal_error';","| 'internal_error' | 'transfer_unconfirmed';");
 s=once(s,"method: 'dom' | 'cdp-input' | 'cdp-dom' | 'not-supported';","method: 'dom' | 'cdp-input' | 'cdp-dom' | 'not-supported' | 'cdp-file-input' | 'cdp-download-event';\n    targetId?: string;\n    click?: BrowserActionResult;");
 s=once(s,"'native' | 'thin' | 'fallback' | 'unsupported'>;","'native' | 'thin' | 'fallback' | 'unsupported' | 'project-files' | 'completion-event'>;");
 return s;
}
export function patchTransferClientTypes(s){if(s.includes('onEvent?:'))return s;return once(s,'export declare class CdpSession {','export declare class CdpSession {\n    onEvent?: (method: string, params: Record<string, unknown>) => void;');}
export function patchBrowserTransferFiles(){
 const dir=path.join(root,'resources/builtin-mcps/shineai-claw/dist/computer-use/providers/browser');
 // Bundled MCP resources have no source tree; generate these narrow changes from the readable src module.
 for(const [file,fn] of [['provider.js',patchTransferProvider],['cdp-client.js',patchTransferClient],['tools.js',patchTransferTools],['types.d.ts',patchTransferTypes],['cdp-client.d.ts',patchTransferClientTypes]]){const dest=path.join(dir,file),before=fs.readFileSync(dest,'utf8'),after=fn(before);if(before!==after)fs.writeFileSync(dest,after);}
 fs.copyFileSync(path.join(root,'src/main/runtime/browser-file-transfers.mjs'),path.join(dir,'shine-file-transfers.mjs'));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))patchBrowserTransferFiles();
