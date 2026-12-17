// Analysis details start closed and remain toggleable during streaming,
// and a block folded during streaming must stay folded once thinking completes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');

const hookDecl = 'const [thinkingFolded, setThinkingFolded] = reactExports.useState(true);';
const streamingBranch = 'if (message2.isThinking) {';
const componentStart = bundle.indexOf('const MessageBubble$1 = React$1.memo(function MessageBubble2(');
const componentEnd = bundle.indexOf('const ThinkingBlock = ({ text: text2', componentStart);
const bubble = bundle.slice(componentStart, componentEnd);

test('live thinking header is a toggle bound to the fold state', () => {
  assert.ok(componentStart > 0 && componentEnd > componentStart, 'MessageBubble and ThinkingBlock are found');
  const header = 'onClick: canFold ? () => setThinkingFolded((folded) => !folded) : void 0';
  assert.equal(bubble.split(header).length - 1, 1, 'exactly one live thinking toggle');
  assert.match(bubble, /className: "wb-thinking-block my-1 flex flex-col items-start", "data-expanded": thinkingFolded \? "false" : "true"/);
  assert.match(bubble, /"aria-expanded": canFold \? !thinkingFolded : void 0/);
});

test('folding the live block removes its reasoning text', () => {
  assert.match(bubble, /!thinkingFolded && liveThinkingText && \/\* @__PURE__ \*\/ jsxRuntimeExports\.jsx\(\s*"div",\s*\{\s*className: "wb-thinking-body/);
});

test('the fold state is a top-level hook, so hook order never changes between renders', () => {
  const hookIndex = bubble.indexOf(hookDecl);
  const branchIndex = bubble.indexOf(streamingBranch);
  assert.ok(hookIndex > 0, 'fold state is declared inside MessageBubble');
  assert.ok(branchIndex > hookIndex, 'fold state is declared before any early return');
  assert.equal(bundle.split(hookDecl).length - 1, 1, 'fold state is declared exactly once');
});

test('the chevron and live labels are kept on the header', () => {
  const header = bubble.slice(bubble.indexOf('const canFold = Boolean(liveThinkingText);'), bubble.indexOf('!thinkingFolded && liveThinkingText &&'));
  assert.match(header, /className: "wb-thinking-toggle group inline-flex items-center gap-1\.5 text-caption text-text-muted hover:text-text-primary transition-colors"/);
  assert.match(header, /className: "wb-thinking-live", children: t2\("bubble\.thinking"\)/);
  assert.doesNotMatch(header, /wb-shimmer-text|wbRenderLiveSpinner|animate-spin|tabular-nums/);
  assert.match(header, /canFold && \/\* @__PURE__ \*\/ jsxRuntimeExports\.jsx\(ChevronDown/);
  assert.match(header, /transform: thinkingFolded \? "none" : "rotate\(180deg\)"/);
});

test('the completed block honours initialExpanded and is seeded from the fold state at both call sites', () => {
  assert.match(bundle, /const ThinkingBlock = \(\{ text: text2, fontSize, durationMs, initialExpanded = false \}\) => \{/);
  assert.match(bundle, /const \[expanded, setExpanded\] = reactExports\.useState\(initialExpanded !== false\);/);
  assert.ok(bundle.slice(componentEnd, componentEnd + 2000).includes('"aria-expanded": expanded'));
  const seeded = 'durationMs: message2.thinkingDurationMs, initialExpanded: !thinkingFolded })';
  assert.equal(bundle.split(seeded).length - 1, 2, 'both ThinkingBlock call sites are seeded');
});

test('agent footer and dock show one action, while recovery retains priority', async () => {
  const { createLiveStatusUI } = await import('../src/renderer/assets/dev-live-status-card.mjs');
  const jsx = (type, props) => ({ type, ...props });
  const ui = createLiveStatusUI({ jsxRuntimeExports: { jsx, jsxs: jsx }, deriveTaskProgress: () => ({}) });
  const text = node => typeof node === 'string' ? node : (Array.isArray(node) ? node.map(text).join('') : text(node?.children || ''));
  const props = { zh: true, liveStatus: { phase: 'thinking', label: '正在分析任务' }, elapsedShort: '8s' };
  assert.equal(text(ui.LiveTurnStatusBlock(props)), '正在分析任务· 8s');
  assert.equal(text(ui.DockedRunningPill({ ...props, label: props.liveStatus.label })), '正在分析任务· 8s回到底部 ↓');
  assert.equal(text(ui.LiveTurnStatusBlock({ ...props, recoveringActive: true, recoveryLabel: '正在续接 (1/3)' })), '正在续接 (1/3)· 8s');
});
