// 对话区 WorkBuddy 形态的回归测试：
//   1. 工具行不跨正文合并，进行中一轮完整显示「说一句、做一步」；
//   2. 工具行是一行「图标 + 动作」，失败行带红色标记；
//   3. 轮次头：处理中「已处理」、结束「已完成」；
//   4. 补丁可重复应用，且不改既有隐藏判断与轮次总结识别。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { patchChatNoiseRenderer } from '../scripts/patch-chat-noise.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-chat-workbuddy.css'), 'utf8');

test('tool groups separated by assistant text are no longer merged', () => {
  assert.ok(bundle.includes('break; /* wb-no-bridge-merge:'));
});

test('the in-progress turn shows every step instead of a light collapse', () => {
  assert.ok(bundle.includes('if (lightCollapseLastTurn) continue; /* wb-show-live-turn */'));
  assert.ok(
    !bundle.includes('collapseHeaders.get(gKey).turnId) && group2.type === "message"'),
    'the old guard that hid short process narration must be gone',
  );
});

test('a tool segment renders as one line with an icon and a red failure mark', () => {
  for (const marker of ['wb-tool-line', 'ToolSegmentIcon', 'wb-tool-failed']) assert.ok(bundle.includes(marker), marker);
  assert.match(css, /\.wb-tool-group\[data-failed="true"\][^{]*\{[^}]*accent-red/);
  assert.match(css, /\.wb-tool-group \.wb-tool-pills\s*\{\s*display:\s*none\s*!important;/);
});

test('turn headers read 已处理 while running and 已完成 when finished', () => {
  assert.ok(bundle.includes('processed: "已完成",\n  processing: "已处理"'));
});

test('a waiting placeholder and live tip follow WorkBuddy style without conversation logo clutter', () => {
  // 对话流末尾的占位：无 ShineAI 标志，首包前显示「正在运行 · 等待模型响应」，运行中显示左竖线贴士。
  const liveStatusCard = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-live-status-card.mjs'), 'utf8');
  const liveSurface = bundle + '\n' + liveStatusCard;
  assert.ok(liveSurface.includes('wb-waiting-placeholder'), 'placeholder class in bundle');
  assert.ok(liveSurface.includes('等待模型响应'), 'zh waiting subline');
  assert.ok(liveSurface.includes('live-process-tip'), 'live tip testid in bundle');
  assert.ok(!bundle.includes('wb-waiting-avatar'), 'no waiting avatar/logo inside conversation pane');
  assert.ok(!bundle.includes('shine-hero-emblem'), 'no hero emblem inside conversation welcome pane');
  assert.ok(bundle.includes('wb-thinking-block'), 'WorkBuddy thinking toggle class');
  assert.ok(bundle.includes('wb-thinking-live'), 'live thinking without purple dot');
  assert.ok(bundle.includes('wb-file-stats'), 'WorkBuddy file +N -M stats');
  assert.ok(bundle.includes('thinkingProcess: "深度思考"'), 'WorkBuddy thinking label');
  assert.ok(bundle.includes('waitingPlaceholder,\n                  /* @__PURE__ */ jsxRuntimeExports.jsx(\n                    SubAgentRoster,'), 'rendered after the message list');
  assert.match(css, /\.wb-waiting-placeholder\s*\{[^}]*flex-direction:\s*column/);
  assert.match(css, /\.wb-live-tip-bar\s*\{[^}]*width:\s*2px/);
  assert.match(css, /\.wb-live-spinner\s*\{[^}]*wb-live-spin/, 'live spinner animation defined');
  assert.match(css, /\.wb-shimmer-text\s*\{[\s\S]*?wb-text-shimmer/, 'shimmer text animation defined');
  assert.match(css, /html:not\(\.theme-light\)[^\{]*\{[\s\S]*?--wbc-bubble:/, 'dark theme defines WorkBuddy tokens');
  assert.ok(bundle.includes('wbRenderLiveSpinner'), 'live spinner SVG helper in bundle');
  assert.ok(bundle.includes('deriveLiveFooterStatus('), 'phase-aware live footer status in bundle');
  assert.ok(bundle.includes('wb-live-window-fold'), 'live sliding window fold control in bundle');
  assert.ok(bundle.includes('formatCompactFileChangePath(filePath, workingDirectory)'), 'file card uses compact relative path');
});

test('the patch is idempotent and keeps existing render decisions', () => {
  const once = patchChatNoiseRenderer(bundle);
  assert.equal(once, bundle, 'the committed bundle must already contain the patch');
  assert.equal(patchChatNoiseRenderer(once), once);
  assert.ok(bundle.includes('if (turnCollapseData?.hiddenGroupKeys.has(gKey) && !backgroundResults.preservedAnswers.has(group2.message?.id)) return elements;'));
  assert.ok(bundle.includes('isLastAssistantTextInTurn'));
});

test('an expanded tool group is flat: no card shell, no per-row arrows, linear icons', () => {
  // 对齐 WorkBuddy 的展开态：只有「标题行 + 若干灰字行」，没有外框、没有分割线。
  const expandedBlock = css.slice(css.indexOf('.wb-tool-group[data-expanded="true"] {'));
  assert.match(expandedBlock, /border:\s*0\s*!important/, 'no border shell');
  assert.match(expandedBlock, /background:\s*transparent\s*!important/, 'no card background');
  assert.match(expandedBlock, />[^{]*div\s*\{[^}]*border-top:\s*0\s*!important/, 'no divider');
  assert.match(css, /\[data-expanded="true"\]\s*\.wb-tool-row\s*>\s*span:first-child\s*\{[^}]*display:\s*none/);
  // emoji 图标换成了线性图标组件，避免一列灰字里夹杂彩色表情。
  assert.ok(bundle.includes('function wbToolIconOf('), 'linear icon resolver');
  assert.ok(bundle.includes('jsxRuntimeExports.jsx(wbToolIcon, { size: 13'), 'row uses the resolver');
});

test('the collapsed header ends with a chevron that flips when expanded', () => {
  assert.ok(bundle.includes('wb-tool-caret'), 'caret class');
  assert.ok(bundle.includes('transform: expanded ? "rotate(180deg)" : "none"'), 'caret flips');
});

test('images inside tool results render inline in the expanded group', () => {
  // 读图/截图类工具的结果本身就是图片，展开后直接铺成图片；
  // 必须挂在「组」这一层，挂到单个工具卡片里等于藏了两层。
  assert.ok(bundle.includes('const groupImages = reactExports.useMemo('), 'group image memo');
  assert.ok(bundle.includes('wb-tool-group-images'), 'group image slot');
  // 自动运行时 jsx(type, props, key) 的第三参是 key，写成 jsx("div", {...}, child) 会丢子节点。
  assert.ok(bundle.includes('className: "wb-tool-group-images", children:'), 'children passed through props');
  assert.ok(bundle.includes('jsxRuntimeExports.jsx(ChatToolResultImages, { paths: groupImages })'), 'images rendered from group paths');
  // 结果文本有两个来源：消息的 content 与规范化后的 toolResult，只读其一都会漏。
  assert.ok(bundle.includes('op2.result?.toolResult, op2.result?.content'), 'reads both result channels');
});

test('image extraction from plain tool output keeps paths and drops prose', async () => {
  const { extractImagePathsFromText } = await import('../src/renderer/assets/dev-chat-images.mjs');
  assert.deepEqual(
    extractImagePathsFromText('已读取截图：D:/work/shots/a.png').map((i) => i.path),
    ['D:/work/shots/a.png'],
  );
  assert.deepEqual(extractImagePathsFromText('no pictures here').map((i) => i.path), []);
  assert.deepEqual(extractImagePathsFromText('see D:/a.png and D:/a.png again').map((i) => i.path), ['D:/a.png']);
});


