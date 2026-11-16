// 把会话管理器的句柄暴露给插件宿主（P2 的服务边界，路径 A：注入式）。
//
// 为什么必须注入：`src/main/index.js` 是压缩产物，`sessionManagerV2` 只在内部流转，
// 没有任何 exports。想在主进程里拿到它，只能在装配点把引用挂到全局。
//
// 锚点选择：`function obe(a02,a03)` 是 IPC 注册中枢（里面连着 require 一串 extensions），
// 它的第一个参数就是上下文对象，`a02["sessionManagerV2"]` 正是我们需要的那一个。
// 这个锚点在整个产物里**唯一**，且只要它消失就说明产物换了版本 —— 那就必须报错，不能静默。
//
// 三条纪律：
//   1. 只写一行赋值，不改任何原有逻辑、不改控制流；
//   2. 注入用 try/catch 包住，取值失败绝不影响本轮 IPC 装配；
//   3. 幂等：已注入就直接返回；锚点数量不等于 1 立即抛错。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundleFile = path.join(root, 'src/main/index.js');
const ANCHOR = 'function obe(a02,a03){';
const MARKER = 'globalThis.__shineaiSessionManager=';
const INJECTION = `${ANCHOR}try{globalThis.__shineaiSessionManager=a02["sessionManagerV2"],globalThis.__shineaiAppContext=a02;}catch{}`;

export function countAnchors(source, anchor = ANCHOR) {
  return source.split(anchor).length - 1;
}

/** 纯函数：注入并返回新源码；已注入则原样返回。 */
export function injectSessionHandle(source) {
  if (source.includes(MARKER)) return { source, changed: false };
  const count = countAnchors(source);
  if (count !== 1) throw new Error(`会话服务锚点数量异常：期望 1，实际 ${count}（压缩产物可能已更换版本）`);
  return { source: source.replace(ANCHOR, INJECTION), changed: true };
}

export function patchSessionService() {
  const before = fs.readFileSync(bundleFile, 'utf8');
  const { source, changed } = injectSessionHandle(before);
  if (changed) fs.writeFileSync(bundleFile, source);
  return { changed };
}

if (process.argv[1] && process.argv[1].endsWith('patch-session-service.mjs')) {
  const result = patchSessionService();
  console.log(result.changed ? 'session manager handle injected' : 'session manager handle already present');
}
