import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Registers the cross-window chat relay and exposes it on the bridge.
export function patchChatSync() {
  const mainFile = path.join(root, 'src/main/index.js');
  let main = fs.readFileSync(mainFile, 'utf8');
  const anchor = 'require("./extensions/project-run.cjs").register(a02);';
  if (!main.includes('extensions/chat-sync.cjs')) {
    if (!main.includes(anchor)) throw new Error('Chat sync anchor missing');
    main = main.replace(anchor, anchor + 'require("./extensions/chat-sync.cjs").register(a02);');
    fs.writeFileSync(mainFile, main);
  }

  const preloadFile = path.join(root, 'src/preload/index.js');
  let preload = fs.readFileSync(preloadFile, 'utf8');
  if (!preload.includes('"chatSync"')) {
    const api = `
// 宠物聊天跨窗口同步：任一窗口发消息后，其它窗口重新读取同一份线程。
electron.contextBridge.exposeInMainWorld("chatSync", {
  snapshot: (options) => electron.ipcRenderer.invoke("resident-chat:snapshot", options),
  broadcastChanged: (payload) => electron.ipcRenderer.invoke("resident-chat:broadcast-changed", payload),
  broadcastMessage: (payload) => electron.ipcRenderer.invoke("resident-chat:broadcast-message", payload),
  onChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    electron.ipcRenderer.on("resident-chat:thread-changed", listener);
    return () => electron.ipcRenderer.removeListener("resident-chat:thread-changed", listener);
  },
  onMessage: (callback) => {
    const listener = (_event, payload) => callback(payload);
    electron.ipcRenderer.on("resident-chat:message", listener);
    return () => electron.ipcRenderer.removeListener("resident-chat:message", listener);
  },
});
`;
    const blockAnchor = '\nelectron.contextBridge.exposeInMainWorld("development", {';
    if (!preload.includes(blockAnchor)) throw new Error('Chat sync preload anchor missing');
    preload = preload.replace(blockAnchor, api + blockAnchor);
    fs.writeFileSync(preloadFile, preload);
  }
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchChatSync();
