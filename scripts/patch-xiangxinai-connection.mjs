import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function once(source, from, to, label) {
  if (source.includes(to)) return source;
  if (source.split(from).length !== 2) throw new Error(`Upstream layout changed: ${label}`);
  return source.replace(from, to);
}

export function patchXiangxinaiMain(source) {
  const legacy = 'function rK(a02){const bzA=a7z,{database:a03,briefingManager:a04}=a02;require("./extensions/xiangxinai-connection.cjs").register({ipcMain:r["ipcMain"],userData:r["app"]["getPath"]("userData"),safeStorage:r["safeStorage"],provider:a03});const a05=()=>{';
  const base = 'function rK(a02){const bzA=a7z,{database:a03,briefingManager:a04}=a02,a05=()=>{';
  if (source.includes(legacy)) {
    source = source.replace(legacy, base);
  }
  const from = 'catch(a07){console[\'warn\']("[IPC] PROVIDER_CHANGED broadcast failed:",a07);}};r["ipcMain"]["handle"]("provider:get-all"';
  const to = 'catch(a07){console[\'warn\']("[IPC] PROVIDER_CHANGED broadcast failed:",a07);}};require("./extensions/xiangxinai-connection.cjs").register({ipcMain:r["ipcMain"],userData:r["app"]["getPath"]("userData"),safeStorage:r["safeStorage"],provider:a03,onProviderChanged:a05});r["ipcMain"]["handle"]("provider:get-all"';
  return once(source, from, to, 'XiangxinAI Provider IPC registration');
}

export function patchXiangxinaiPreload(source) {
  return source;
}

export function patchXiangxinaiRenderer(source) {
  source = source.replace(/\r\n/g, '\n');
  if (!source.includes('from "./dev-xiangxinai-connection.mjs"')) {
    source = 'import { createXiangxinaiConnection } from "./dev-xiangxinai-connection.mjs";\n' + source;
  }
  if (!source.includes('function getXiangxinaiCard()')) {
    source = once(source,
      'var jsxRuntimeExports = jsxRuntime.exports;\n',
      'var jsxRuntimeExports = jsxRuntime.exports;\nlet __shineXiangxinaiCard;\nfunction getXiangxinaiCard() { return __shineXiangxinaiCard || (__shineXiangxinaiCard = createXiangxinaiConnection({ React: reactExports, jsx: jsxRuntimeExports.jsx, jsxs: jsxRuntimeExports.jsxs, Fragment: reactExports.Fragment }).Card); }\n',
      'XiangxinAI connection card cache');
  }
  source = once(source,
    'function ProviderManagerShell({\n',
    'function ProviderManagerShell({\n',
    'XiangxinAI Provider manager anchor');
  const anchor = '    jsxRuntimeExports.jsxs("div", { className: "px-4 py-2 text-caption text-text-muted flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border flex-shrink-0", "data-testid":"provider-setup-guide", children: [';
  if (!source.includes('data-testid":"xiangxinai-connection-slot"')) {
    source = once(source, anchor, '    jsxRuntimeExports.jsx("div", { className: "px-4 pt-3", "data-testid":"xiangxinai-connection-slot", children: jsxRuntimeExports.jsx(getXiangxinaiCard(), {}) }),\n' + anchor, 'XiangxinAI connection card slot');
  }
  return source;
}

export function patchXiangxinaiFiles(root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')) {
  const mainFile = path.join(root, 'src/main/index.js');
  const rendererFile = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  fs.writeFileSync(mainFile, patchXiangxinaiMain(fs.readFileSync(mainFile, 'utf8')));
  fs.writeFileSync(rendererFile, patchXiangxinaiRenderer(fs.readFileSync(rendererFile, 'utf8')));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  patchXiangxinaiFiles();
}
