import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const {
  DEFAULT_DELTA_DELAY_MS,
  SCOPED_SESSION_CHANNELS,
  createChannelCoalescer,
  shouldDeliverSessionBroadcast
} = require(path.join(root, 'src/main/extensions/delta-coalescer.cjs'));
const {
  getScopedWindowSessionId,
  shouldAcceptSessionEvent,
  resolveAdaptiveDeltaFlushDelay
} = await import(new URL('../src/renderer/assets/dev-stream-isolation.mjs', import.meta.url).href);
const {
  shouldScheduleOcclusion
} = await import(new URL('../src/renderer/assets/dev-occlusion.js', import.meta.url).href);

test('main delta coalescer batches rapid thinking chunks per session without cross-talk', async () => {
  const sent = [];
  const coalescer = createChannelCoalescer({
    delayMs: 25,
    onFlush: (sessionId, msg) => sent.push({ sessionId, msg })
  });

  coalescer.queue('sess-a', { id: 'thinking-sess-a', role: 'assistant', isThinking: true, isDelta: true, content: 'Step 1 ' });
  coalescer.queue('sess-a', { id: 'thinking-sess-a', role: 'assistant', isThinking: true, isDelta: true, content: 'Step 2' });
  coalescer.queue('sess-b', { id: 'thinking-sess-b', role: 'assistant', isThinking: true, isDelta: true, content: 'Other' });

  assert.equal(coalescer.pendingCount(), 2);
  await new Promise((r) => setTimeout(r, 45));

  assert.equal(sent.length, 2);
  const a = sent.find((x) => x.sessionId === 'sess-a');
  const b = sent.find((x) => x.sessionId === 'sess-b');
  assert.equal(a.msg.content, 'Step 1 Step 2');
  assert.equal(b.msg.content, 'Other');
  assert.equal(DEFAULT_DELTA_DELAY_MS, 32);
});

test('main delta coalescer clear discards queued draft before flush', async () => {
  const sent = [];
  const coalescer = createChannelCoalescer({
    delayMs: 25,
    onFlush: (sessionId, msg) => sent.push({ sessionId, msg })
  });

  coalescer.queue('sess-discard', { id: 'thinking-sess-discard', isThinking: true, isDelta: true, content: 'discard me' });
  coalescer.clear('sess-discard');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sent.length, 0);
});

test('shouldDeliverSessionBroadcast drops unrelated session traffic for standalone SessionChatWindow', () => {
  assert.equal(shouldDeliverSessionBroadcast('session:conversation-message', ['sess-a', {}], null), true);
  assert.equal(shouldDeliverSessionBroadcast('session:conversation-message', ['sess-a', {}], 'sess-b'), false);
  assert.equal(shouldDeliverSessionBroadcast('session:conversation-message', ['sess-b', {}], 'sess-b'), true);
  assert.equal(shouldDeliverSessionBroadcast('session:activity', ['sess-a', {}], 'sess-b'), false);
  assert.equal(shouldDeliverSessionBroadcast('session:token-update', ['sess-a', {}], 'sess-b'), false);
  assert.equal(shouldDeliverSessionBroadcast('session:status-change', ['sess-a', 'running'], 'sess-b'), true);
  assert.ok(SCOPED_SESSION_CHANNELS.has('session:conversation-message'));
  assert.ok(SCOPED_SESSION_CHANNELS.has('session:activity'));
});

test('renderer stream isolation scopes standalone windows and adapts delta flush delay', () => {
  assert.equal(getScopedWindowSessionId(''), null);
  assert.equal(getScopedWindowSessionId('#/'), null);
  assert.equal(getScopedWindowSessionId('#/session-chat-window?sessionId=s%2D123'), 's-123');

  assert.equal(shouldAcceptSessionEvent('s-1', null), true);
  assert.equal(shouldAcceptSessionEvent('s-1', 's-2'), false);
  assert.equal(shouldAcceptSessionEvent('s-2', 's-2'), true);

  assert.equal(resolveAdaptiveDeltaFlushDelay({ activeStreamCount: 1, isHidden: false }), 60);
  assert.equal(resolveAdaptiveDeltaFlushDelay({ activeStreamCount: 2, isHidden: false }), 110);
  assert.equal(resolveAdaptiveDeltaFlushDelay({ activeStreamCount: 2, isHidden: true }), 180);
});

test('dev-occlusion skips streaming churn when no overlay is active and triggers on overlay changes', () => {
  const makeNode = ({ matchesFn = () => false, childCount = 0, queryFn = () => null, closestFn = () => null } = {}) => ({
    nodeType: 1,
    childElementCount: childCount,
    matches: matchesFn,
    querySelector: queryFn,
    closest: closestFn
  });

  // 1. Material disabled and nothing currently occluded -> always false
  assert.equal(
    shouldScheduleOcclusion([{ type: 'childList', addedNodes: [makeNode({ matchesFn: () => true })], removedNodes: [] }], {
      materialOn: false,
      hasActive: false
    }),
    false
  );

  // 2. Streaming paragraph added inside body when no overlay is active -> false
  const streamParagraph = makeNode({ matchesFn: () => false, closestFn: () => ({}) });
  assert.equal(
    shouldScheduleOcclusion([{ type: 'childList', addedNodes: [streamParagraph], removedNodes: [], target: streamParagraph }], {
      materialOn: true,
      hasActive: false
    }),
    false
  );

  // 3. Only --dev-occlusion-clip / --dev-inline-background style var mutation -> false
  const clippedTarget = {
    ...makeNode({ matchesFn: () => true }),
    getAttribute: () => 'color: red; --dev-occlusion-clip: path("M0 0Z"); --dev-inline-background: #fff;'
  };
  assert.equal(
    shouldScheduleOcclusion([
      {
        type: 'attributes',
        attributeName: 'style',
        oldValue: 'color: red;',
        target: clippedTarget
      }
    ], {
      materialOn: true,
      hasActive: true
    }),
    false
  );

  // 4. Overlay dialog inserted -> true
  const dialogNode = makeNode({ matchesFn: (sel) => sel.includes('[role="dialog"]') });
  assert.equal(
    shouldScheduleOcclusion([{ type: 'childList', addedNodes: [dialogNode], removedNodes: [] }], {
      materialOn: true,
      hasActive: false
    }),
    true
  );

  // 5. While an overlay IS active, streaming text mutations inside message list still skip -> false
  assert.equal(
    shouldScheduleOcclusion([{ type: 'childList', addedNodes: [streamParagraph], removedNodes: [], target: streamParagraph }], {
      materialOn: true,
      hasActive: true
    }),
    false
  );
});

test('renderer bundle enforces hidden-tab visibility, useShallow selectors, and streaming Markdown guard', () => {
  const src = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.match(src, /jsxRuntimeExports\.jsx\(TerminalPanel,\s*\{\s*sessionId:\s*session2\.id,\s*isVisible:\s*session2\.id === currentTabId/);
  assert.match(src, /const \{ sessions: sessions2, selectedSessionId, selectSession \} = useSessionStore\(useShallow\(/);
  assert.match(src, /useUIStore\(useShallow\(\(state2\) => \(\{\s*focusedProjectKey:/);
  assert.match(src, /const EMPTY_REHYPE_PLUGINS = \[\];/);
  assert.match(src, /const activeRehypePlugins = streaming && normalizedContent\.length >= 1200 \? EMPTY_REHYPE_PLUGINS : rehypePlugins\$1;/);
});
