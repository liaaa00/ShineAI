// The live "深度思考" block must be foldable while reasoning is still streaming,
// and a block folded during streaming must stay folded once thinking completes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');

const hookDecl = 'const [thinkingFolded, setThinkingFolded] = reactExports.useState(false);';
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
  assert.match(header, /className: "wb-thinking-live wb-shimmer-text", children: t2\("bubble\.thinking"\)/);
  assert.match(header, /canFold && \/\* @__PURE__ \*\/ jsxRuntimeExports\.jsx\(ChevronDown/);
  assert.match(header, /transform: thinkingFolded \? "none" : "rotate\(180deg\)"/);
});

test('the completed block honours initialExpanded and is seeded from the fold state at both call sites', () => {
  assert.match(bundle, /const ThinkingBlock = \(\{ text: text2, fontSize, durationMs, initialExpanded = true \}\) => \{/);
  assert.match(bundle, /const \[expanded, setExpanded\] = reactExports\.useState\(initialExpanded !== false\);/);
  const seeded = 'durationMs: message2.thinkingDurationMs, initialExpanded: !thinkingFolded })';
  assert.equal(bundle.split(seeded).length - 1, 2, 'both ThinkingBlock call sites are seeded');
});
