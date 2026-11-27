// 把对话生图（内置 MCP）接到本地异步适配层。
//
// 背景：RelayImageMcpServer 是混淆产物，按 OpenAI 2024 的同步语义读
// `data:[{b64_json|url}]`。而不少聚合网关（如只代理 seedream 的站）是异步的：
// POST 立刻回 { id, status:"queued" }，图要再查 /v1/media/tasks/{id} 才有；
// 并且只认 aspect_ratio + resolution，收到 size:1024x1024 会报「像素不足」。
// 结果就是：设置里地址密钥都填对了，对话里画图仍然每次都失败。
//
// 这里不改 MCP，只把主进程注入给它的 RELAY_IMAGE_BASE_URL 换成
// http://127.0.0.1:<port>/v1，由 extensions/image-async-adapter.cjs 负责
// 「同步请求 → 异步提交 → 轮询 → b64_json」的翻译。真实上游地址与密钥通过
// RELAY_IMAGE_UPSTREAM_* 传进去，MCP 自己的 key 只用于访问本机适配层。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function patchImageAsyncMCP() {
  const mainFile = path.join(root, 'src/main/index.js');
  let main = fs.readFileSync(mainFile, 'utf8');
  let changed = false;

  // 1) 在 direct-image 注册之后挂上适配层（同样在 obe() 里，主进程启动时执行）。
  //    两个步骤各自判断，避免其中一步已完成就把另一步也跳过。
  const registerCall = 'require("./extensions/image-async-adapter.cjs").register(a02);';
  if (!main.includes(registerCall)) {
    const anchor = 'require("./extensions/direct-image.cjs").register(a02);';
    if (!main.includes(anchor)) throw new Error('image async adapter anchor missing');
    main = main.replace(anchor, anchor + registerCall);
    changed = true;
  }

  // 2) 改写注入给 relay-image MCP 的环境变量：baseUrl 指向本地适配层，
  //    真实地址与密钥另用 RELAY_IMAGE_UPSTREAM_* 传给适配层。
  //    注意 MCP 会优先读 RELAY_IMAGE_LIVE_CREDS_PATH 指向的凭据文件而不是环境变量，
  //    所以也要把这个路径换成适配层自己写的文件，否则真实上游地址会绕过适配层。
  const injected = 'image-async-adapter.cjs").mcpEnvFor';
  if (main.includes(injected)) return { changed: false };
  // 兼容上一版注入（originForSync 版本）：先把它换掉，避免两段并存。
  const previousInjection = `,...function(){try{const y=require("./extensions/image-async-adapter.cjs").originForSync(a05);if(!y)return{};return{'RELAY_IMAGE_BASE_URL':y+'/v1','RELAY_IMAGE_UPSTREAM_BASE_URL':a06['RELAY_IMAGE_BASE_URL'],'RELAY_IMAGE_UPSTREAM_API_KEY':a06['RELAY_IMAGE_API_KEY']};}catch{return{};}}()`;
  const nextInjection = `,...function(){try{return require("./extensions/image-async-adapter.cjs").mcpEnvFor(a05)||{};}catch{return{};}}()`;
  if (main.includes(previousInjection)) {
    main = main.replace(previousInjection, nextInjection);
    changed = true;
  } else if (main.includes(nextInjection)) {
    // 已经是新版本
  } else {
    const oldReturn = "return{...a03,...a06,'RELAY_IMAGE_OUTPUT_DIR':a07,'RELAY_IMAGE_STATE_DIR':a08,'RELAY_IMAGE_REQUEST_TIMEOUT_MS':\"540000\",...a09?{'RELAY_IMAGE_LIVE_CREDS_PATH':a09}:{},...a0b?{'RELAY_IMAGE_PROXY_URL':a0b}:{}};";
    if (!main.includes(oldReturn)) throw new Error('relay image env injection not found');
    // mcpEnvFor 放在最后展开，才能覆盖掉前面的 RELAY_IMAGE_BASE_URL 与凭据路径。
    const newReturn = "return{...a03,...a06,'RELAY_IMAGE_OUTPUT_DIR':a07,'RELAY_IMAGE_STATE_DIR':a08,'RELAY_IMAGE_REQUEST_TIMEOUT_MS':\"540000\",...a09?{'RELAY_IMAGE_LIVE_CREDS_PATH':a09}:{},...a0b?{'RELAY_IMAGE_PROXY_URL':a0b}:{}}" + nextInjection + ';';
    main = main.replace(oldReturn, newReturn);
    changed = true;
  }

  if (!changed) return { changed: false };
  fs.writeFileSync(mainFile, main);
  return { changed: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { changed } = patchImageAsyncMCP();
  console.log(changed ? 'image async MCP adapter wired' : 'image async MCP adapter already wired');
}
