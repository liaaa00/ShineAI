// 流式正文与最终渲染对齐。
//
// 问题：流式阶段把整段内容塞进一个 <pre>，空行占满一整行行高；流结束后切成
// Markdown 渲染器，段落之间是 p 的外边距。同一段文字在两条路径下的总高度不同，
// 切换瞬间整块内容会向上收缩——观感上就是「回答完的一刻跳一下、不流畅」。
//
// 做法：流式阶段不再用单个 <pre>，改为按空行切段、每段一个 div，行高与外边距
// 都与最终渲染的 .markdown-body p 对齐（1.65 行高、0.6em 段距）。只是把同样的
// 纯文本换个容器排布，不解析 Markdown、不加语法高亮，渲染成本基本不变。
//
// 幂等：以 wb-stream-para 是否存在判断。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ANCHOR = `                ) : isStreamingDraft ? /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "pre",
                  {
                    className: \`\${isTeamWorkspace ? "markdown-renderer markdown-renderer--team-workspace markdown-renderer--plain markdown-renderer--stream team-doc-plain " : ""}m-0 whitespace-pre-wrap font-sans text-sm leading-[1.7]\`,
                    style: { fontSize: \`\${fontSize}px\` },
                    children: displayStreamContent
                  }
                ) : /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [`;

const REPLACEMENT = `                ) : isStreamingDraft ? /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "div",
                  {
                    className: \`\${isTeamWorkspace ? "markdown-renderer markdown-renderer--team-workspace markdown-renderer--plain markdown-renderer--stream team-doc-plain " : ""}wb-stream-body\`,
                    style: { fontSize: \`\${fontSize * 1.0714}px\` },
                    children: (/^ {0,3}(?:\`{3,}|~{3,})/m.test(displayStreamContent) ? [displayStreamContent] : String(displayStreamContent || "").split(/\\n[ \\t]*\\n/)).map((paragraph, paragraphIndex) => /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "p",
                      { className: "wb-stream-para", children: paragraph },
                      "stream-para-" + paragraphIndex
                    ))
                  }
                ) : /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [`;

export function patchChatStreamLayout(source) {
  if (source.includes('wb-stream-para')) return source;
  const count = source.split(ANCHOR).length - 1;
  if (count !== 1) throw Error(`Streaming branch anchor matched ${count} times`);
  return source.replace(ANCHOR, REPLACEMENT);
}

export function patchChatStreamLayoutFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const target = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  fs.writeFileSync(target, patchChatStreamLayout(fs.readFileSync(target, 'utf8')));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchChatStreamLayoutFiles();
