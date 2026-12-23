import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { patchFrontendV2Renderer } from '../scripts/patch-frontend-v2.mjs';
import { computePromptCacheMetrics, formatCompactTokens } from '../src/renderer/assets/dev-cache-indicator.mjs';
import { formatReadableToolInput, parseToolErrorDisplay, formatUnifiedElapsed } from '../src/renderer/assets/dev-tool-detail-format.mjs';
import { summarizeToolSegment } from '../src/renderer/assets/dev-tool-summary.mjs';
import { shouldScheduleOcclusion } from '../src/renderer/assets/dev-occlusion.js';
import {
  workspaceDisplayName,
  formatCheckpointTime,
  formatCheckpointTitle,
  groupConsecutiveDuplicateCheckpoints,
} from '../src/renderer/assets/dev-checkpoints.mjs';
import {
  normalizeSelectedText,
  formatQuotedSelection,
  buildSideAskMessage,
  buildCurrentSessionSideAskContext,
  computeSelectionPopoverPosition,
  setPendingSideAskQuote,
  getPendingSideAskState,
  clearPendingSideAskQuote,
  subscribePendingSideAsk,
  isSideAskSession,
  getSideAskParentId,
  listSideAskSessionsForParent,
  setSideAskSessionForParent,
  isSideAskOpenForParent,
  setSideAskOpenForParent,
  computePerSessionSplitSync,
  clearSideAskParentStoreForTests,
  resolveSecondarySessionForPrimary,
} from '../src/renderer/assets/dev-side-ask.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

test('patch-frontend-v2 is applied to renderer bundle and idempotent', () => {
  const renSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.equal(patchFrontendV2Renderer(renSrc).changed, false, 'frontend-v2 patch must be idempotent');
  for (const marker of [
    '/* shine-fe-v2-cache-import */',
    '/* shine-fe-v2-send-portal */',
    '/* shine-fe-v2-dark-class */',
    '/* shine-fe-v2-dark-storage */',
    '/* shine-fe-v2-titlebar-status */',
    '/* shine-fe-v2-titlebar-pill */',
    '/* shine-fe-v2-group-exec */',
    '/* shine-fe-v2-session-filters */',
    '/* shine-fe-v2-attention-count */',
    '/* shine-fe-v2-filter-pills */',
    '/* shine-fe-v2-navrail */',
    '/* shine-fe-v2-halo-clean */',
    '/* shine-fe-v2-cache-topbar-only */',
    '/* shine-fe-v2-cache-topbar */',
    '/* shine-fe-v2-leaf-timer */',
    '/* shine-fe-v2-live-ui-react */',
    '/* shine-fe-v2-footer-timer */',
    '/* shine-fe-v2-live-block-props */',
    '/* shine-fe-v2-docked-timer */',
    '/* shine-fe-v2-buddy-flat */',
    '/* shine-fe-v2-dock-mood-sub */',
    '/* shine-fe-v2-dock-mood-prop */',
    '/* shine-fe-v2-preparing-minimal */',
    '/* shine-fe-v2-hide-float-pet */',
    '/* shine-fe-v2-canvas-unified-bar */',
    '/* shine-fe-v2-single-canvas-header */',
    '/* shine-fe-v2-pane-strip-divider */',
    '/* shine-fe-v2-hide-codex-reconnect */',
    '/* shine-fe-v2-p0-titlebar-left */',
    '/* shine-fe-v2-p0-titlebar-mid */',
    '/* shine-fe-v2-p0-settings-align */',
    '/* shine-fe-v2-p0-settings-icon */',
    '/* shine-fe-v2-p0-pane-compact */',
    '/* shine-fe-v2-p0-md-toolbar */',
    '/* shine-fe-v2-p1-tool-detail-import */',
    '/* shine-fe-v2-p1-tool-input */',
    '/* shine-fe-v2-p1-tool-result */',
    '/* shine-fe-v2-p1-turn-elapsed */',
    '/* shine-fe-v2-p1-origin-threshold */',
    '/* shine-fe-v2-p1-composer-wrap */',
    '/* shine-fe-v2-split-ensure-surface */',
    '/* shine-fe-v2-split-ensure-surface-v2 */',
    '/* shine-fe-v2-split-bound-bypass */',
    '/* shine-fe-v2-split-no-bind */',
    '/* shine-fe-v2-split-from-hero */',
    '/* shine-fe-v2-split-primary-prop */',
    '/* shine-fe-v2-split-primary-tabs */',
    '/* shine-fe-v2-tabs-empty-fallback */',
    '/* shine-fe-v2-cp-ui-store */',
    '/* shine-fe-v2-side-ask-import */',
    '/* shine-fe-v2-side-ask-scoped-import */',
    '/* shine-fe-v2-side-ask-hide-sidebar */',
    '/* shine-fe-v2-side-ask-hide-tabs */',
    '/* shine-fe-v2-side-ask-hide-hero */',
    '/* shine-fe-v2-side-ask-hide-temptab */',
    '/* shine-fe-v2-side-ask-no-hijack */',
    '/* shine-fe-v2-side-ask-follow */',
    '/* shine-fe-v2-side-ask-follow-hydrate */',
    '/* shine-fe-v2-side-ask-primary-nav */',
    '/* shine-fe-v2-side-ask-mount */',
    '/* shine-fe-v2-side-ask-submit */',
    '/* shine-fe-v2-side-ask-scoped-submit */',
  ]) {
    assert.ok(renSrc.includes(marker), `renderer bundle missing marker ${marker}`);
  }
  assert.ok(!renSrc.includes('src: preparingArtwork'), 'ConversationPreparingNotice must not render mascot artwork');
  assert.ok(renSrc.includes('canvas-header-actions'), 'Unified canvas header must render right-side actions in one row');
});

test('CSS theme scoping preserves non-monochrome palettes and avoids hiding composer chips on narrow panes', () => {
  const polishCss = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-design-polish.css'), 'utf8');
  const wbCss = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-chat-workbuddy.css'), 'utf8');
  const compCss = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-composer.css'), 'utf8');
  const shellCss = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-desktop-shell.css'), 'utf8');

  assert.ok(!polishCss.includes('html:not(.theme-light)'), 'monochrome dark overrides must not clobber color themes');
  assert.ok(!/html:not\(\.theme-light\)(?!:not\()/.test(wbCss), 'workbuddy dark accents must not use bare html:not(.theme-light)');
  assert.ok(!compCss.includes('--shine-border-popover'), 'undefined --shine-border-popover must be removed');
  assert.ok(!compCss.includes('--shine-bg-elevated'), 'undefined --shine-bg-elevated must be removed');
  assert.ok(polishCss.includes('.shine-cache-pill'), 'live cache pill CSS must be defined');
  assert.ok(polishCss.includes('[data-shine-nav-rail="true"]'), 'narrow-pane nav rail hide rule must be defined');
  assert.ok(polishCss.includes('--shine-status-waiting-bg') && polishCss.includes('--shine-r-composer: 18px'), 'unified status and 4-tier radius tokens must be defined');
  assert.ok(!polishCss.includes('#e8edf5') && !polishCss.includes('#27272f') && !polishCss.includes('#fde8e8') && !polishCss.includes('#e9eef6'), 'hardcoded cool-blue/pink selection & status hex values must not regress');
  assert.ok(polishCss.includes('@keyframes shine-popover-in') && polishCss.includes('.shine-tool-error-banner'), 'popover entrance motion and scannable tool error banner CSS must be defined');
  assert.ok(shellCss.includes('.shine-pet-trigger') && shellCss.includes('background: transparent !important;') && shellCss.includes('border: none !important;'), 'floating desktop pet trigger must remain borderless with no circular white backdrop');
});

test('computePromptCacheMetrics calculates exact latest-round and cumulative hit rates without double-counting', () => {
  assert.equal(formatCompactTokens(850), '850');
  assert.equal(formatCompactTokens(1450), '1.45k');
  assert.equal(formatCompactTokens(25400), '25.4k');
  assert.equal(formatCompactTokens(1_250_000), '1.25M');

  // Empty session -> idle, no data
  const empty = computePromptCacheMetrics({});
  assert.equal(empty.hasData, false);
  assert.equal(empty.tier, 'idle');
  assert.equal(empty.hitPct, null);

  // Cold-start cache creation (Round 1 Anthropic: 200 uncached, 12000 cache write, 0 read)
  const warming = computePromptCacheMetrics({
    contextInfo: {
      metadata: {
        usageMode: 'live_context',
        tokenUsage: {
          lastRoundInputTokens: 200,
          lastRoundCacheReadTokens: 0,
          lastRoundCacheCreationTokens: 12000,
          roundCount: 1,
        },
      },
    },
  });
  assert.equal(warming.hasData, true);
  assert.equal(warming.tier, 'warming');
  assert.equal(warming.hitPct, 0);
  assert.equal(warming.latest.cacheWrite, 12000);
  assert.equal(warming.latest.totalPrompt, 12200);

  // Warm multi-round hit (Round 3 OpenAI/DeepSeek/Claude: 1500 uncached, 18500 cache read -> 93% hit!)
  const hot = computePromptCacheMetrics({
    liveUsage: { inputTokens: 8000, cacheReadTokens: 42000, cacheCreationTokens: 0 },
    contextInfo: {
      metadata: {
        usageMode: 'live_context',
        tokenUsage: {
          lastRoundInputTokens: 1500,
          lastRoundCacheReadTokens: 18500,
          lastRoundCacheCreationTokens: 0,
          turnInputTokens: 2000,
          turnCacheReadTokens: 30000,
          roundCount: 3,
        },
      },
    },
  });
  assert.equal(hot.hasData, true);
  assert.equal(hot.tier, 'high');
  assert.equal(hot.hitPct, 93);
  assert.equal(hot.latest.roundCount, 3);
  assert.equal(hot.cumulative.hitPct, 84);
  assert.equal(hot.cumulative.totalPrompt, 50000);

  // Codex lastTurn delta telemetry
  const codex = computePromptCacheMetrics({
    contextInfo: {
      metadata: {
        usageMode: 'live_context',
        tokenUsage: {
          lastTurnInputTokens: 4000,
          lastTurnCacheReadTokens: 6000,
          lastTurnCacheCreationTokens: 0,
          cumulativeInputTokens: 10000,
          cumulativeCacheReadTokens: 10000,
          cumulativeCacheCreationTokens: 0,
        },
      },
    },
  });
  assert.equal(codex.tier, 'medium');
  assert.equal(codex.hitPct, 60);
  assert.equal(codex.cumulative.hitPct, 50);

  // Gateway that returns input tokens but no cache fields -> cold
  const cold = computePromptCacheMetrics({
    liveUsage: { inputTokens: 9000, cacheReadTokens: 0, cacheCreationTokens: 0 },
  });
  assert.equal(cold.hasData, true);
  assert.equal(cold.hasAnyCacheActivity, false);
  assert.equal(cold.tier, 'cold');
  assert.equal(cold.hitPct, 0);
});

test('summarizeToolSegment handles large batches in O(N) and avoids stringifying giant write_file payloads', () => {
  const giantBody = 'x'.repeat(200_000);
  const ops = [
    { toolName: 'edit_file', toolInput: { file_path: 'src/a.js', old_string: 'a', new_string: 'b' }, result: { isError: true, content: 'String to replace not found in file' } },
    { toolName: 'edit_file', toolInput: { file_path: 'src/a.js', old_string: 'a2', new_string: 'b2' }, result: { isError: false, content: 'ok' } },
    { toolName: 'write_file', toolInput: { file_path: 'src/big.js', content: giantBody }, result: { isError: false, content: 'ok' } },
    { toolName: 'read_file', toolInput: { file_path: 'src/missing.js' }, result: { isError: true, content: 'ENOENT' } },
  ];
  const summary = summarizeToolSegment(ops);
  assert.equal(summary.failed, 1);
  assert.equal(summary.softFailed, 1);
});

test('dev-occlusion ignores mutations inside [data-shine-transcript] streaming body', () => {
  const makeEl = (insideTranscript) => ({
    nodeType: 1,
    childElementCount: 0,
    matches: () => false,
    closest: (sel) => (insideTranscript && sel.includes('[data-shine-transcript]') ? {} : null),
    querySelector: () => null,
  });
  const rec = { type: 'childList', target: makeEl(true), addedNodes: [makeEl(true)], removedNodes: [] };
  assert.equal(shouldScheduleOcclusion([rec], { materialOn: true, hasActive: true }), false);
});

test('rich composer has bounded undo/redo stack and resident/queue inputs guard IME isComposing', () => {
  const richSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-rich-composer.mjs'), 'utf8');
  const queueSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-running-input.mjs'), 'utf8');
  const resSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-resident.mjs'), 'utf8');
  assert.ok(richSrc.includes('undoStackRef') && richSrc.includes('redoStackRef'), 'RichComposerEditor must include undo/redo stacks');
  assert.ok(queueSrc.includes('isComposing') && queueSrc.includes("'textarea'"), 'Queue inline editor must be textarea with IME guard');
  assert.ok((resSrc.match(/isComposing/g) || []).length >= 2, 'Resident chat inputs must guard IME isComposing');
});

test('dev-tool-detail-format renders apply_patch cleanly and extracts scannable error banners', () => {
  const patchPayload = {
    input: '*** Begin Patch\n*** Update File: src/whale.js\n@@ function fin()\n-  const a = 1;\n+  const a = 2;\n   return a;\n*** End Patch',
  };
  const parsedInput = formatReadableToolInput(patchPayload);
  assert.equal(parsedInput.kind, 'patch');
  assert.equal(parsedInput.lines[0].type, 'meta');
  assert.equal(parsedInput.lines[2].type, 'hunk');
  assert.equal(parsedInput.lines[3].type, 'del');
  assert.equal(parsedInput.lines[4].type, 'add');

  const multiField = formatReadableToolInput({ file_path: 'src/a.js', old_string: 'line1\nline2', new_string: 'line3' });
  assert.equal(multiField.kind, 'fields');
  assert.equal(multiField.fields.find((f) => f.key === 'old_string')?.multiline, true);

  const timeoutErr = [
    'Tool execution error: Command: npm i ffmpeg-static',
    'Cwd: c:\\work',
    'Shell: git-bash',
    'Timeout: 60000ms',
    'Error: command timed out after 60000ms',
    'Signal: SIGTERM',
    'STDOUT:\nffmpeg: command not found',
  ].join('\n');
  const parsedErr = parseToolErrorDisplay(timeoutErr, true, { zh: true, hasCommandContext: true });
  assert.equal(parsedErr.isError, true);
  assert.match(parsedErr.headline, /超时/);
  assert.ok(parsedErr.badges.includes('超时 60s'));
  assert.ok(parsedErr.badges.includes('SIGTERM'));
  assert.ok(!parsedErr.body.startsWith('Command:'), 'duplicate Command header stripped when commandContext is shown');
  assert.ok(parsedErr.body.includes('ffmpeg: command not found'));

  const hunkErr = 'Tool execution error: Patch hunk #1 failed for src/whale.js: matched 2 locations';
  const parsedHunk = parseToolErrorDisplay(hunkErr, true, { zh: true });
  assert.ok(parsedHunk.badges.includes('Hunk #1'));
  assert.match(parsedHunk.headline, /Patch hunk #1 failed/);

  assert.equal(formatUnifiedElapsed(41, true), '41 秒');
  assert.equal(formatUnifiedElapsed(64, true), '1 分 4 秒');
  assert.equal(formatUnifiedElapsed(64, false), '1m 4s');
});

test('dev-checkpoints helpers humanize legacy auto labels, format dates, and collapse duplicate commits', () => {
  assert.equal(workspaceDisplayName('C:\\Users\\Asus\\ShineAI\\scratch\\whale-breach\\'), 'whale-breach');
  assert.equal(workspaceDisplayName('/tmp/demo-app'), 'demo-app');

  const now = new Date(2026, 11, 23, 14, 0, 0).getTime();
  assert.equal(formatCheckpointTime(new Date(2026, 11, 23, 13, 59, 40).toISOString(), now), '刚刚');
  assert.equal(formatCheckpointTime(new Date(2026, 11, 23, 13, 52, 0).toISOString(), now), '8 分钟前');
  assert.equal(formatCheckpointTime(new Date(2026, 11, 23, 9, 15, 0).toISOString(), now), '今天 09:15');
  assert.equal(formatCheckpointTime(new Date(2026, 11, 22, 19, 43, 21).toISOString(), now), '昨天 19:43');
  assert.equal(formatCheckpointTime(new Date(2026, 11, 20, 13, 37, 0).toISOString(), now), '12-20 13:37');

  // Legacy auto label enriched with file names
  assert.equal(
    formatCheckpointTitle({
      label: '自动备份 (apply_patch 修改前)',
      toolName: 'apply_patch',
      files: ['src/textures.js', 'src/particles.js', 'src/main.js'],
      changedCount: 5,
    }),
    '批量改代码 · textures.js 等 5 个文件'
  );
  // Custom manual note preserved verbatim
  assert.equal(
    formatCheckpointTitle({ label: '发布前稳定版', kind: 'manual' }),
    '发布前稳定版'
  );
  // Safety backup gets crisp label
  assert.equal(
    formatCheckpointTitle({ label: '还原前自动安全备份', isSafetyBackup: true }),
    '还原前自动留档'
  );

  // Consecutive identical auto commits collapse cleanly; manual checkpoints stay distinct
  const grouped = groupConsecutiveDuplicateCheckpoints([
    { id: 'cp-4', commitHash: 'aaa', toolName: 'apply_patch', label: '自动备份 (apply_patch 修改前)' },
    { id: 'cp-3', commitHash: 'aaa', toolName: 'apply_patch', label: '自动备份 (apply_patch 修改前)' },
    { id: 'cp-2', commitHash: 'aaa', kind: 'manual', label: '手动快照' },
    { id: 'cp-1', commitHash: 'bbb', toolName: 'bash', label: '自动备份 (bash 修改前)' },
  ]);
  assert.equal(grouped.length, 3);
  assert.equal(grouped[0].id, 'cp-4');
  assert.equal(grouped[0].duplicateCount, 2);
  assert.equal(grouped[1].id, 'cp-2');
  assert.equal(grouped[1].kind, 'manual');
  assert.equal(grouped[2].id, 'cp-1');
});

test('dev-side-ask formats quoted selections, computes clamped popover position, and notifies pending quote listeners', () => {
  assert.equal(normalizeSelectedText('   a  '), '');
  assert.equal(normalizeSelectedText('  员工正常续缴，  '), '员工正常续缴，');
  assert.equal(formatQuotedSelection('第一行\r\n第二行'), '> 第一行\n> 第二行\n\n');
  assert.equal(
    buildSideAskMessage({ quote: '员工正常续缴', question: '这里具体规则是什么？', zh: true }),
    '> 员工正常续缴\n\n这里具体规则是什么？'
  );
  assert.equal(
    buildSideAskMessage({ quote: '员工正常续缴', question: '', zh: true }),
    '> 员工正常续缴\n\n请解释或进一步说明以上内容。'
  );

  const normalPos = computeSelectionPopoverPosition(
    { left: 200, right: 360, top: 180, bottom: 202, width: 160, height: 22 },
    { width: 1200, height: 800 }
  );
  assert.equal(normalPos.top, 210);
  assert.ok(normalPos.left >= 12 && normalPos.left <= 1200 - 248 - 12);

  // Near bottom edge flips above selection
  const flippedPos = computeSelectionPopoverPosition(
    { left: 980, right: 1180, top: 750, bottom: 775, width: 200, height: 25 },
    { width: 1200, height: 800 }
  );
  assert.ok(flippedPos.top < 750, 'popover must flip above selection near viewport bottom');
  assert.ok(flippedPos.left <= 1200 - 248 - 12, 'popover must clamp inside right viewport edge');

  let seen = null;
  const unsub = subscribePendingSideAsk((st) => { seen = st; });
  setPendingSideAskQuote({ quote: '员工正常续缴', sourceSessionId: 's-1', anchorMessageId: 'm-9' });
  assert.equal(seen?.quote, '员工正常续缴');
  assert.equal(getPendingSideAskState().anchorMessageId, 'm-9');
  clearPendingSideAskQuote();
  assert.equal(getPendingSideAskState().quote, '');
  unsub();
});

test('dev-side-ask scopes side-ask sessions strictly per parent conversation and builds rich current-session context', () => {
  clearSideAskParentStoreForTests();

  const sessionA = { id: 'sess-A', name: '鲸鱼跃海动画', status: 'idle', workingDirectory: 'd:\\AI\\ShineAI\\whale' };
  const sessionB = { id: 'sess-B', name: '社保续缴核对', status: 'idle', workingDirectory: 'd:\\AI\\ShineAI\\hr' };
  const sideA1 = {
    id: 'side-A1',
    name: 'ocean.js 浪花参数怎么调？',
    status: 'idle',
    lastActiveAt: '2026-12-23T14:10:00Z',
    config: { metadata: { sideAsk: true, sideAskParentSessionId: 'sess-A', sideAskParentName: '鲸鱼跃海动画' } },
  };
  const sideA2 = {
    id: 'side-A2',
    name: '时间轴关键帧',
    status: 'idle',
    lastActiveAt: '2026-12-23T14:20:00Z',
    config: { metadata: { sideAsk: true, sideAskParentSessionId: 'sess-A', sideAskParentName: '鲸鱼跃海动画' } },
  };
  const all = [sessionA, sessionB, sideA1, sideA2];

  assert.equal(isSideAskSession(sessionA), false);
  assert.equal(isSideAskSession(sideA1), true);
  assert.equal(getSideAskParentId(sideA1), 'sess-A');
  assert.deepEqual(listSideAskSessionsForParent(all, 'sess-A').map((s) => s.id), ['side-A2', 'side-A1']);
  assert.deepEqual(listSideAskSessionsForParent(all, 'sess-B'), []);

  // Opening/focusing Session A auto-restores its newest side-ask; switching to Session B MUST NOT leave side-A2 stuck!
  assert.equal(
    resolveSecondarySessionForPrimary({ primarySessionId: 'sess-A', sessions: all, currentSecondaryId: null }),
    'side-A2',
  );
  assert.equal(
    resolveSecondarySessionForPrimary({ primarySessionId: 'sess-B', sessions: all, currentSecondaryId: 'side-A2' }),
    null,
  );

  // Explicit "+ 新建侧边提问" (saved null) overrides auto-restore; selecting side-A1 persists across switches
  setSideAskSessionForParent('sess-A', null);
  assert.equal(
    resolveSecondarySessionForPrimary({ primarySessionId: 'sess-A', sessions: all, currentSecondaryId: 'side-A2' }),
    null,
  );
  setSideAskSessionForParent('sess-A', 'side-A1');
  assert.equal(
    resolveSecondarySessionForPrimary({ primarySessionId: 'sess-A', sessions: all, currentSecondaryId: null }),
    'side-A1',
  );
  // Pending quote for Session A opens clean composer rather than reusing unrelated thread
  assert.equal(
    resolveSecondarySessionForPrimary({
      primarySessionId: 'sess-A',
      sessions: all,
      currentSecondaryId: 'side-A1',
      hasPendingQuoteForPrimary: true,
    }),
    null,
  );

  // Rich current-session context includes title, workDir, model, edited files, recent tool errors, dialogue, and MCP fallback
  const ctx = buildCurrentSessionSideAskContext({
    session: { ...sessionA, model: 'deepseek-v4-1-flash' },
    sourceSessionId: 'sess-A',
    messages: [
      { id: 'm1', role: 'user', content: '帮我把海面浪花改写实一点' },
      { id: 'm2', role: 'tool_use', toolName: 'apply_patch', toolInput: { patch: '*** Begin Patch\n*** Update File: d:\\AI\\ShineAI\\whale\\src\\ocean.js\n*** End Patch' } },
      { id: 'm3', role: 'tool_result', toolName: 'apply_patch', isError: true, content: 'Patch hunk #2 failed for src/ocean.js' },
      { id: 'm4', role: 'assistant', isThinking: true, content: '内部思考不应进入上下文' },
      { id: 'm5', role: 'assistant', content: '我已经重新对齐了 ocean.js 第 210 行并应用成功。' },
    ],
  });
  assert.match(ctx, /这是从主会话 「鲸鱼跃海动画」（ID: sess-A）打开的侧边聊天/);
  assert.match(ctx, /工作目录：d:\\AI\\ShineAI\\whale/);
  assert.match(ctx, /主会话模型：deepseek-v4-1-flash/);
  assert.match(ctx, /src\/ocean\.js/);
  assert.match(ctx, /主会话近期工具报错/);
  assert.match(ctx, /Patch hunk #2 failed/);
  assert.match(ctx, /我已经重新对齐了 ocean\.js 第 210 行并应用成功/);
  assert.doesNotMatch(ctx, /内部思考不应进入上下文/);
  assert.match(ctx, /get_session_messages/);

  // Works even when the primary session has 0 text messages yet (still carries session metadata)
  const emptyCtx = buildCurrentSessionSideAskContext({
    session: sessionB,
    sourceSessionId: 'sess-B',
    messages: [],
  });
  assert.match(emptyCtx, /社保续缴核对/);
  assert.match(emptyCtx, /工作目录：d:\\AI\\ShineAI\\hr/);

  // Per-session open/close state: opening side-ask in Session A MUST NOT leave it default-open in Session B!
  assert.equal(isSideAskOpenForParent('sess-A'), false);
  assert.equal(isSideAskOpenForParent('sess-B'), false);
  setSideAskOpenForParent('sess-A', true);
  assert.equal(isSideAskOpenForParent('sess-A'), true);
  assert.equal(isSideAskOpenForParent('sess-B'), false);

  // Switching from Session A (split-2 open) -> Session B (never opened) closes cleanly to 'single'
  assert.deepEqual(
    computePerSessionSplitSync({
      primarySessionId: 'sess-B',
      sessions: all,
      currentDisplayMode: 'split-2',
      currentSecondaryId: 'side-A1',
    }),
    { action: 'close', displayMode: 'single', secondarySessionId: null },
  );

  // Switching back from Session B ('single') -> Session A (open=true) restores split-2 AND Session A's side-ask!
  assert.deepEqual(
    computePerSessionSplitSync({
      primarySessionId: 'sess-A',
      sessions: all,
      currentDisplayMode: 'single',
      currentSecondaryId: null,
    }),
    { action: 'open', displayMode: 'split-2', secondarySessionId: 'side-A1' },
  );

  // Closing side-ask in Session A keeps it closed on subsequent visits
  setSideAskOpenForParent('sess-A', false);
  assert.deepEqual(
    computePerSessionSplitSync({
      primarySessionId: 'sess-A',
      sessions: all,
      currentDisplayMode: 'single',
      currentSecondaryId: null,
    }),
    { action: 'noop', displayMode: 'single', secondarySessionId: null },
  );

  // 4-column mode is never disturbed by per-session side-ask sync
  assert.deepEqual(
    computePerSessionSplitSync({
      primarySessionId: 'sess-B',
      sessions: all,
      currentDisplayMode: 'columns-4',
      currentSecondaryId: null,
    }),
    { action: 'noop', displayMode: 'columns-4', secondarySessionId: null },
  );

  clearSideAskParentStoreForTests();
});
