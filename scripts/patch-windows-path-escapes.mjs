import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Windows 路径里的反斜杠被 Markdown 当转义符吃掉，路径变形成不存在的地址，点开报 ENOENT。
//   D:\projects\lite-hr-open-site\_dist\a.zip
//   渲染成 D:\projects\lite-hr-open-site_dist\a.zip   ← `\_` 的转义被 Markdown 吃掉
//
// 上游已有 escapeWindowsPathEscapes 专门兜这件事，但判据写窄了：
//   return filePath.replace(/\\(?=\.)/g, "\\\\");
//   `\\(?=\.)` 只处理「反斜杠后紧跟点号」，所以 `\_dist`、`\_incoming` 这类
//   「反斜杠后跟下划线」全部漏网（marked 15 实测确认）。
//
// 修复：Windows 路径里反斜杠只有分隔符语义，不存在需要交给 Markdown 转义的场景，
// 因此路径内反斜杠一律换成 HTML 实体 &#92;：Markdown 层看不到可转义的反斜杠，
// 浏览器最终显示仍是 \。实测 7 组用例（含 UNC、含 * 和 [] 的路径）全部还原正确，
// 且不影响普通路径与行内格式。
const once = (s, from, to, label) => {
  if (s.includes(to)) return s;
  if (s.split(from).length !== 2) throw new Error('Windows path anchor changed: ' + label);
  return s.replace(from, to);
};
export function patchWindowsPathEscapes(s) {
  s = s.replace(/\r\n/g, '\n');
  s = once(
    s,
    String.raw`      return filePath.replace(/\\(?=\.)/g, "\\\\");`,
    String.raw`      return filePath.replace(/\\/g, "&#92;");`,
    'windows path backslash escape',
  );
  return s;
}
export function patchWindowsPathEscapesFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const file = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  fs.writeFileSync(file, patchWindowsPathEscapes(fs.readFileSync(file, 'utf8')));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchWindowsPathEscapesFiles();
