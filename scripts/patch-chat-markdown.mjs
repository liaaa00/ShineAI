// Renders the small amount of formatting the assistant actually emits in chat.
//
// The bubble used to render message text as a single pre-wrap string, so a
// generated briefing showed its own markup: "**需要你处理（5）**" reached the user
// with the asterisks. A full Markdown engine is unnecessary here — briefings and
// status reports use bold markers and hyphen bullets — so this handles exactly
// those, plus inline `code`, and leaves everything else as literal text. Anything
// it does not recognise is shown verbatim rather than swallowed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');

export function patchChatMarkdown() {
let source = fs.readFileSync(file, 'utf8');

if (source.includes('function AssistantMessageText(')) return { changed: false };

const anchor = 'function MessageBubble({ message: message2 }) {';
if (!source.includes(anchor)) throw new Error('MessageBubble not found');

function renderer() {
  return `function assistantInlineNodes(text2, keyPrefix) {
  const nodes2 = [];
  // Bold first, then inline code; both are the only inline markers the assistant
  // emits. Splitting in one pass keeps their original order.
  const pattern = /\\*\\*([^*]+)\\*\\*|\`([^\`]+)\`/g;
  let cursor = 0;
  let match2;
  let index2 = 0;
  while ((match2 = pattern.exec(text2)) !== null) {
    if (match2.index > cursor) nodes2.push(text2.slice(cursor, match2.index));
    if (match2[1] !== undefined) {
      nodes2.push(/* @__PURE__ */ jsxRuntimeExports.jsx("strong", { className: "font-semibold", children: match2[1] }, \`\${keyPrefix}-b\${index2}\`));
    } else {
      nodes2.push(/* @__PURE__ */ jsxRuntimeExports.jsx("code", { className: "rounded bg-[var(--v2-bg-surface)] px-1 py-0.5 font-mono text-[0.95em]", children: match2[2] }, \`\${keyPrefix}-c\${index2}\`));
    }
    cursor = match2.index + match2[0].length;
    index2 += 1;
  }
  if (cursor < text2.length) nodes2.push(text2.slice(cursor));
  return nodes2;
}
function AssistantMessageText({ text: text2 }) {
  // A message that is only bullets or bold still has to render as such; anything
  // else keeps its line breaks exactly as written.
  const lines2 = String(text2 || "").split("\\n");
  const blocks2 = [];
  let bullets2 = [];
  const flushBullets = () => {
    if (bullets2.length === 0) return;
    blocks2.push(/* @__PURE__ */ jsxRuntimeExports.jsx("ul", { className: "my-1 list-disc space-y-0.5 pl-4", children: bullets2.map((item, itemIndex) => /* @__PURE__ */ jsxRuntimeExports.jsx("li", { children: assistantInlineNodes(item, \`li-\${blocks2.length}-\${itemIndex}\`) }, \`li-\${blocks2.length}-\${itemIndex}\`)) }, \`ul-\${blocks2.length}\`));
    bullets2 = [];
  };
  for (const line of lines2) {
    const bullet = /^\\s*[-*]\\s+(.*)$/.exec(line);
    if (bullet) { bullets2.push(bullet[1]); continue; }
    flushBullets();
    blocks2.push(/* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: line.trim() ? "min-h-[1em]" : "h-2", children: assistantInlineNodes(line, \`l-\${blocks2.length}\`) }, \`l-\${blocks2.length}\`));
  }
  flushBullets();
  return /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "whitespace-pre-wrap break-words", children: blocks2 });
}
`;
}

source = source.replace(anchor, renderer() + anchor);

// Use it for the assistant/system text. User text is left alone: it is what the
// user typed and should be shown exactly.
const oldRender = '        text2 && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "whitespace-pre-wrap break-words", children: text2 }),';
if (!source.includes(oldRender)) throw new Error('message text render not found');
const newRender = '        text2 && /* @__PURE__ */ jsxRuntimeExports.jsx(AssistantMessageText, { text: text2 }),';
source = source.replace(oldRender, newRender);

fs.writeFileSync(file, source);
return { changed: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(patchChatMarkdown().changed ? 'assistant message renderer installed' : 'assistant message renderer already current');
}
