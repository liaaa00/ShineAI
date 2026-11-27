import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { patchWindowsPathEscapes } from '../scripts/patch-windows-path-escapes.mjs';

// 从真实源码抽出打完补丁的 escapeWindowsPathEscapes，直接执行。
// 只断言"字符串存在"测不出实质变更：把判据从 `\\(?=\.)` 放宽成 `\\` 属于语义变化，
// 必须跑真实用例才能证明。
function loadEscape(src) {
  const start = src.indexOf('function escapeWindowsPathEscapes(');
  assert.ok(start > 0, 'escapeWindowsPathEscapes must exist');
  const open = src.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.ok(end > open, 'function body must be balanced');
  return new Function(src.slice(start, end) + '\nreturn escapeWindowsPathEscapes;')();
}

const readRenderer = () => fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');

test('a Windows path keeps every backslash after Markdown rendering', () => {
  const escape = loadEscape(readRenderer());
  const paths = [
    String.raw`D:\projects\lite-hr-open-site\_dist\a.zip`,
    String.raw`D:\projects\lite-hr-open-site\_dist\x\修改点清单-2026-11-09.md`,
    String.raw`D:\projects\lite-hr-open-site\_incoming\a.zip`,
    String.raw`D:\projects\my_project\dist\a.zip`,
    String.raw`C:\Users\Asus\a-b\c.txt`,
    String.raw`\\server\share\_x\a.zip`,
    String.raw`D:\a\*b\c[1].zip`,
  ];
  for (const p of paths) {
    const escaped = escape(p);
    // 反斜杠必须全部转成实体，不能再留给 Markdown 当转义符
    assert.ok(!escaped.includes('\\'), 'no raw backslash may survive: ' + p);
    // 还原实体后必须与原路径逐字相同
    assert.equal(escaped.replace(/&#92;/g, '\\'), p);
  }
});

test('the upstream predicate only covered a backslash followed by a dot', () => {
  // 回归护栏：旧写法 \\(?=\.) 会漏掉 \_dist，这正是用户看到的路径变形
  const src = readRenderer();
  assert.ok(!src.includes(String.raw`filePath.replace(/\\(?=\.)/g`), 'the narrow predicate must be gone');
  assert.ok(src.includes(String.raw`filePath.replace(/\\/g, "&#92;")`), 'all separators must be escaped');
});

test('Markdown punctuation inside ordinary prose is untouched', () => {
  const escape = loadEscape(readRenderer());
  // 反斜杠只在「盘符路径」或「UNC 前缀」被识别，普通文本里的反斜杠不碰
  assert.equal(escape('a_b_c 变量名'), 'a_b_c 变量名');
  assert.equal(escape('**粗体** 与 `code`'), '**粗体** 与 `code`');
  assert.equal(escape('/d/projects/x/_dist/a.zip'), '/d/projects/x/_dist/a.zip');
});

test('the patch is idempotent and refuses an unrecognised layout', () => {
  const src = readRenderer();
  assert.equal(patchWindowsPathEscapes(src), src);
  assert.throws(() => patchWindowsPathEscapes('const nothingHere = 1;'), /Windows path anchor changed/);
});
