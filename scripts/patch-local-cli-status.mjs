import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function once(source, from, to, label) {
  if (source.includes(to)) return source;
  if (source.split(from).length !== 2) throw new Error('Local CLI status anchor changed: ' + label);
  return source.replace(from, to);
}
// Readable local-CLI probe. Registered next to the existing local feature
// bridge so it receives the same database facade and inherits the existing
// IPC origin check installed in bootstrap.cjs.
export function patchLocalCliStatusFiles() {
  const mainFile = path.join(root, 'src/main/index.js');
  let main = fs.readFileSync(mainFile, 'utf8');
  main = once(
    main,
    'require("./extensions/upstream108.cjs").register(a02,{facades:()=>AOt,syncMcp:g8,createChat:_5});',
    'require("./extensions/upstream108.cjs").register(a02,{facades:()=>AOt,syncMcp:g8,createChat:_5});require("./extensions/local-cli-status.cjs").register(a02);',
    'register local CLI status'
  );
  fs.writeFileSync(mainFile, main);

  const preloadFile = path.join(root, 'src/preload/index.js');
  let preload = fs.readFileSync(preloadFile, 'utf8');
  const anchor = '    checkCli: (command, nodeVersion) => electron.ipcRenderer.invoke(IPC.PROVIDER_CHECK_CLI, command, nodeVersion),';
  const addition = anchor + `
    /** 本机 CLI 状态（可用 / 未安装 / 路径无效 / 超时 + 路径与版本）。payload { providerIds?, force? } */
    getLocalCliStatus: (payload) => electron.ipcRenderer.invoke("provider:local-cli-status", payload),
    /** 弹系统文件框选择 CLI 可执行文件，写入该 Provider 的 executablePath 并重检 */
    selectLocalCliExecutable: (providerId) => electron.ipcRenderer.invoke("provider:local-cli-select-executable", providerId),`;
  preload = once(preload, anchor, addition, 'preload local CLI bridge');
  fs.writeFileSync(preloadFile, preload);
  return { main: true, preload: true };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchLocalCliStatusFiles();
