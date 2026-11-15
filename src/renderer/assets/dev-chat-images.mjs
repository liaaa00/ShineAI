const imageExtension = /\.(?:png|jpe?g|gif|webp|bmp|svg|ico|tiff?|avif)(?:[?#][^\s]*)?$/i;

function imagePath(value) {
  let path = value.trim();
  if (path.startsWith('<') && path.endsWith('>')) path = path.slice(1, -1);
  for (const [open, close] of [['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’']]) {
    if (path.startsWith(open) && path.endsWith(close)) path = path.slice(1, -1);
  }
  if (!imageExtension.test(path) || /[`\r\n<>]/.test(path)) return null;
  if (!/^(?:https?:\/\/|file:\/\/|blob:|data:image\/|[A-Za-z]:[\\/]|\/(?!\/)|\\\\)/i.test(path)) return null;
  // Two drive prefixes cannot describe one file, even when prose ends in .png.
  if ((path.match(/[A-Za-z]:[\\/]/g) || []).length > 1) return null;
  return path;
}

// Use the same Markdown parser as the chat renderer: code spans are independent
// paths, while fenced examples and ordinary links do not become extra pictures.
export function extractChatImagePaths(raw, parseMarkdown, seen = new Set()) {
  const paths = [];
  const add = value => {
    const path = imagePath(value);
    if (path && !seen.has(path)) { seen.add(path); paths.push(path); }
  };
  const visit = node => {
    if (['code', 'html', 'link', 'linkReference', 'image', 'imageReference'].includes(node.type)) return;
    if (node.type === 'inlineCode') add(node.value);
    if (node.type === 'paragraph' && node.children.every(child => child.type === 'text')) {
      for (const line of node.children.map(child => child.value).join('').split('\n')) {
        const value = line.trim().replace(/^(?:图片|截图|image|screenshot|路径|path|文件|file)\s*(?:是|为)?\s*[:：]\s*/i, '');
        add(value);
      }
    }
    for (const child of node.children || []) visit(child);
  };
  visit(parseMarkdown(raw || ''));
  return paths;
}

export function chatImageError(error, chinese = true) {
  const detail = String(error || '');
  if (/ENOENT|ENOTDIR/.test(detail)) return chinese ? '图片文件不存在，且没有可用的会话副本' : 'Image file is missing and no saved session copy is available';
  return chinese ? '图片加载失败' : 'Failed to load image';
}

// 工具输出是纯文本（日志、路径清单、JSON 摘要都会混在一起），没有 Markdown 结构可用。
// 这里按词边界扫出「像图片路径」的片段：允许引号包裹、允许路径里带空格，
// 但拒绝夹带换行/尖括号，也拒绝一行里出现两个盘符（说明那行是两段话不是路径）。
//
// 注意本函数只负责「文本里像不像路径」，判断不了文件是否存在。命令源码、日志里
// 出现 `d:/x/1.png` 这种片段是常事（本次事故），所以真正取舍放在渲染层：
// 拿不到图片数据就不渲染，绝不把「图片加载失败」留在正文里（见 ToolResultImages）。
// 这里只排除明显是脚本变量/控制符的文件名，别做过严的文件名判断——
// `登录 (1).png`、`D:/a.png` 都是合法图片。
export function extractImagePathsFromText(raw, limit = 6, seen = new Set()) {
  const paths = [];
  const pattern = /(?:https?:\/\/|file:\/\/|[A-Za-z]:[\\/]|\/(?!\/)|\\\\)[^\r\n<>"'`|]*?\.(?:png|jpe?g|gif|webp|bmp|svg|ico|tiff?|avif)\b/gi;
  for (const match of String(raw || '').matchAll(pattern)) {
    const path = imagePath(match[0]);
    if (!path || seen.has(path)) continue;
    const fileName = path.split(/[\\/]/).pop() || '';
    // `$name.png`、`.tmp.png` 这类是脚本片段，不是文件。
    if (!fileName || /^[.$]/.test(fileName)) continue;
    seen.add(path);
    paths.push({ path, name: fileName });
    if (paths.length >= limit) break;
  }
  return paths;
}
