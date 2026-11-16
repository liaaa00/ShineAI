// 把 ChatV2 挂载产物注入真实 renderer 的 index.html。
//
// 为什么这么注入，而不是改旧 bundle：
//   旧会话页在 src/renderer/assets/index-0LVJEr5c.js 里是压缩产物，没有可依赖的入口；
//   新界面是独立构建（chatv2-mount.js），以覆盖层挂在 body 上，旧 #root 只在显示期间被 CSS 隐藏，
//   所以「退回旧界面」不需要复原任何代码，也不存在旧 React 树被卸载后回不来的问题。
//
// 注入内容全部来自 assets/next/mount.html —— 那是 vite 自己写的，CSS/预载文件名带 hash，
// 这里读它的 <link>/<script>，绝不硬编码 hash，重新构建后自动跟上。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rendererIndex = path.join(root, 'src/renderer/index.html');
const mountHtml = path.join(root, 'src/renderer/assets/next/mount.html');
const MARKER = '<!-- chatv2-mount -->';

/** 从 vite 产出的 mount.html 里抽出要注入的标签（保持原顺序：CSS 在前，入口脚本最后）。
 *  mount.html 里的相对路径是相对 assets/next/ 的，注入到 renderer/index.html 后要补上前缀。 */
export function collectMountTags(html) {
  const rebase = (tag) => tag.replace(/(src|href)="\.\//g, '$1="./assets/next/');
  const tags = [...html.matchAll(/<link\b[^>]*>/g)].map((match) => rebase(match[0]));
  const entry = html.match(/<script\b[^>]*src="\.\/chatv2-mount\.js"[^>]*><\/script>/);
  if (!entry) throw new Error('mount.html 里找不到 ./chatv2-mount.js 入口');
  return [...tags, rebase(entry[0])];
}

export function injectIntoRenderer(html, tags) {
  const block = `${MARKER}\n    ${tags.join('\n    ')}`;
  if (html.includes(MARKER)) {
    // 幂等：整体替换上一次注入的块（重建后 hash 会变）
    return html.replace(new RegExp(`${MARKER}[\\s\\S]*?(?=\\n\\s*</head>)`), block);
  }
  return html.replace(/\n?\s*<\/head>/, `\n    ${block}\n  </head>`);
}

/** 从 index.html 里摘掉注入块（收缩决策后默认走这条）。 */
export function removeFromRenderer(html) {
  if (!html.includes(MARKER)) return html;
  return html.replace(new RegExp(`\\s*${MARKER}[\\s\\S]*?(?=\\n\\s*</head>)`), '');
}

/**
 * 默认**不注入**：整页替换已按决策收缩，界面保持现有会话页。
 * 需要临时验证挂载时用 `CHATV2_MOUNT=1 node scripts/patch-chat-v2-mount.mjs`。
 */
export function patchChatV2Mount(env = process.env) {
  const wantMount = env.CHATV2_MOUNT === '1';
  const before = fs.readFileSync(rendererIndex, 'utf8');
  if (!wantMount) {
    const after = removeFromRenderer(before);
    if (after === before) return { changed: false, mode: 'off', tags: [] };
    fs.writeFileSync(rendererIndex, after);
    return { changed: true, mode: 'off', tags: [] };
  }
  if (!fs.existsSync(mountHtml)) {
    throw new Error('缺少 src/renderer/assets/next/mount.html —— 先跑 npm run build:chatv2');
  }
  const tags = collectMountTags(fs.readFileSync(mountHtml, 'utf8'));
  const after = injectIntoRenderer(before, tags);
  if (after === before) return { changed: false, mode: 'on', tags };
  fs.writeFileSync(rendererIndex, after);
  return { changed: true, mode: 'on', tags };
}

if (process.argv[1] && process.argv[1].endsWith('patch-chat-v2-mount.mjs')) {
  const result = patchChatV2Mount();
  if (result.mode === 'off') console.log(result.changed ? 'chatv2 mount removed (default off)' : 'chatv2 mount not present');
  else console.log(result.changed ? `chatv2 mount injected (${result.tags.length} tags)` : 'chatv2 mount already current');
}
