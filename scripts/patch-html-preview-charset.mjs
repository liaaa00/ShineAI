import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The shineai-html:// handler forwards file:// responses unchanged, and file:// carries
// `text/html` without a charset. Chromium then falls back to windows-1252 and every UTF-8
// Chinese character in the preview turns into mojibake. Declare UTF-8 on text responses.
const ANCHOR = `return a04&&a04['isFile']()?r['net']["fetch"](u["pathToFileURL"](a03)["toString"](),{'method':a02["method"],'headers':a02['headers'],'bypassCustomProtocolHandlers':!0x0}):new Response(null,{'status':0x194});`;
const REPLACEMENT = `if(!a04||!a04['isFile']())return new Response(null,{'status':0x194});/* shine-html-preview-charset */const __hp=await r['net']["fetch"](u["pathToFileURL"](a03)["toString"](),{'method':a02["method"],'headers':a02['headers'],'bypassCustomProtocolHandlers':!0x0});const __hpt=__hp['headers']?.['get']?.('content-type')||'';if(!/charset=/i.test(__hpt)&&/^(?:text\\/|application\\/(?:javascript|json|xml)|image\\/svg)/i.test(__hpt)){const __hph=new Headers(__hp['headers']);__hph['set']('content-type',__hpt+'; charset=utf-8');return new Response(__hp['body'],{'status':__hp['status'],'headers':__hph});}return __hp;`;

export function patchHtmlPreviewCharset() {
  const mainFile = new URL('../src/main/index.js', import.meta.url);
  let source = fs.readFileSync(mainFile, 'utf8');
  if (source.includes('/* shine-html-preview-charset */')) return false;
  if (source.indexOf(ANCHOR) === -1 || source.indexOf(ANCHOR) !== source.lastIndexOf(ANCHOR)) {
    throw new Error('HTML preview protocol handler anchor changed');
  }
  source = source.replace(ANCHOR, () => REPLACEMENT);
  fs.writeFileSync(mainFile, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchHtmlPreviewCharset() ? 'patched shineai-html charset' : 'already patched');
}
