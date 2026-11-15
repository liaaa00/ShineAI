// 会话流 ChatV2 预览：把 src/next/chat/preview 用本地静态服务跑起来，浏览器打开即可看。
// 为什么不用 file:// 直接开：ES module 在 file:// 下被 CORS 拦，import 会失败。
// 服务根是 src/，但只放行两处：
//   next/                  —— 预览页与纯核（render.mjs 要 import ../core/*.mjs）
//   renderer/assets/       —— 只读复用已有的 dev-tool-summary.mjs（工具文案不复制一份）
// 不写任何数据，不启动 Electron，不碰真实会话。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'src');
// renderer/ 也放行：要看「挂进真页面」的效果，得能打开 renderer/index.html。
const ALLOWED = ['next/', 'renderer/'];
const ENTRY = '/next/chat/preview/index.html';
const types = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const rel = (url.pathname === '/' ? ENTRY.slice(1) : decodeURIComponent(url.pathname).replace(/^\/+/, ''));
  const file = path.resolve(dir, rel);
  const inside = file.startsWith(dir + path.sep);
  const allowed = ALLOWED.some((prefix) => path.relative(dir, file).replaceAll('\\', '/').startsWith(prefix));
  if (!inside || !allowed || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end(`not found: ${rel}`);
    return;
  }
  response.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(response);
});

const port = Number(process.argv[2] ?? 17999);
server.listen(port, '127.0.0.1', () => {
  console.log(`ChatV2 preview: http://127.0.0.1:${port}${ENTRY}`);
});
