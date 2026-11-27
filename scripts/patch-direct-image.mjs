import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Registers a provider-independent image-generation channel plus a readiness probe
// the settings page can call, so "configured" can be checked against reality
// instead of being assumed.
export function patchDirectImage() {
  const mainFile = path.join(root, 'src/main/index.js');
  let main = fs.readFileSync(mainFile, 'utf8');
  const anchor = 'require("./extensions/project-run.cjs").register(a02);';
  if (!main.includes('extensions/direct-image.cjs')) {
    if (!main.includes(anchor)) throw new Error('Direct image anchor missing');
    main = main.replace(anchor, anchor + 'require("./extensions/direct-image.cjs").register(a02);');
    fs.writeFileSync(mainFile, main);
  }

  const preloadFile = path.join(root, 'src/preload/index.js');
  let preload = fs.readFileSync(preloadFile, 'utf8');
  const hasBlock = preload.includes('"imageChannel"');
  if (!hasBlock) {
    const api = `
// 生图：与 provider 无关的直连通道。设置页可以先用 check 确认配置真的能用。
electron.contextBridge.exposeInMainWorld("imageChannel", {
  generate: (options) => electron.ipcRenderer.invoke("image-channel:generate", options),
  check: () => electron.ipcRenderer.invoke("image-channel:check"),
});
`;
    const blockAnchor = '\nelectron.contextBridge.exposeInMainWorld("development", {';
    if (!preload.includes(blockAnchor)) throw new Error('Direct image preload anchor missing');
    preload = preload.replace(blockAnchor, api + blockAnchor);
    fs.writeFileSync(preloadFile, preload);
  }
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchDirectImage();
