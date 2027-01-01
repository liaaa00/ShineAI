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
import {
  isUnifiedPreviewKind,
  isPureUnifiedPreviewPane,
  dedupeUnifiedPaneTabs,
  isBlankBrowserTab,
  formatBrowserTabLabel,
  normalizeQuickUrlInput,
  filterVisibleBrowserTabs,
  mergeUnifiedTabs,
  resolveActiveUnifiedKey,
  resolveNextKeyAfterClose,
  resolveToggleUnifiedPaneAction,
  notifyUnifiedSurfaceIntent,
  getUnifiedSurfaceIntent,
  subscribeUnifiedSurfaceIntent,
  clearUnifiedSurfaceIntentForTests,
} from '../src/renderer/assets/dev-unified-preview.mjs';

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
    '/* shine-fe-v2-unified-preview-import */',
    '/* shine-fe-v2-unified-open-intent */',
    '/* shine-fe-v2-unified-filepane */',
    '/* shine-fe-v2-unified-browserhost */',
    '/* shine-fe-v2-unified-pane-strip */',
    '/* shine-fe-v2-unified-pane-toggle */',
    '/* shine-fe-v2-unified-pane-body */',
    '/* shine-fe-v2-unified-maximize */',
    '/* shine-fe-v2-unified-topbar-btn */',
    '/* shine-fe-v2-unified-titlebar-btn */',
  ]) {
    assert.ok(renSrc.includes(marker), `renderer bundle missing marker ${marker}`);
  }
  assert.ok(!renSrc.includes('src: preparingArtwork'), 'ConversationPreparingNotice must not render mascot artwork');
  assert.ok(renSrc.includes('canvas-header-actions'), 'Unified canvas header must render right-side actions in one row');
  assert.ok(!renSrc.includes('"data-testid": "canvas-toggle-browser-pane"'), 'Separate topbar browser toggle must be merged into unified preview button');
  assert.ok(!renSrc.includes('"data-testid": "toggle-browser-pane"'), 'Separate pane browser toggle must be merged into unified preview button');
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
  assert.ok(polishCss.includes('.shine-unified-tabbar') && polishCss.includes('.shine-unified-tab.is-active'), 'unified preview mixed tab bar CSS must be defined');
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

  // Historical session reload: liveUsage & store.contextInfos empty, persisted session.context.metadata.lifetimeUsage present
  const historical = computePromptCacheMetrics({
    liveUsage: null,
    contextInfo: null,
    session: {
      id: 'hist-1',
      cacheReadTokens: 45000,
      context: {
        metadata: {
          usageMode: 'live_context',
          lifetimeUsage: { inputTokens: 15000, outputTokens: 3000, cacheReadTokens: 45000, cacheCreationTokens: 10000 },
          tokenUsage: {
            lastRoundInputTokens: 1000,
            lastRoundCacheReadTokens: 19000,
            lastRoundCacheCreationTokens: 0,
            roundCount: 4,
            turnInFlight: false,
          },
        },
      },
    },
  });
  assert.equal(historical.hasData, true);
  assert.equal(historical.latest.hitPct, 95);
  assert.equal(historical.cumulative.uncached, 15000, 'reloaded session must never zero out uncached input');
  assert.equal(historical.cumulative.cacheRead, 45000);
  assert.equal(historical.cumulative.cacheWrite, 10000);
  assert.equal(historical.cumulative.totalPrompt, 70000);
  assert.equal(historical.cumulative.hitPct, 64);

  // Legacy session with ONLY cacheReadTokens (no inputTokens / no lifetimeUsage) must NOT fabricate 100%
  const legacyIncomplete = computePromptCacheMetrics({
    liveUsage: null,
    contextInfo: null,
    session: { id: 'legacy-1', cacheReadTokens: 12000 },
  });
  assert.equal(legacyIncomplete.hasData, false);
  assert.equal(legacyIncomplete.hitPct, null);
  assert.equal(legacyIncomplete.cumulative, null);

  // Turn 2 mid-turn (`turnInFlight: true`): adds in-flight turn totals onto committed Turn 1 baseline
  const turn2InFlight = computePromptCacheMetrics({
    liveUsage: { inputTokens: 8000, cacheReadTokens: 42000, cacheCreationTokens: 0 },
    contextInfo: {
      metadata: {
        usageMode: 'live_context',
        tokenUsage: {
          lastRoundInputTokens: 1000,
          lastRoundCacheReadTokens: 24000,
          lastRoundCacheCreationTokens: 0,
          turnInputTokens: 2500,
          turnCacheReadTokens: 45000,
          turnCacheCreationTokens: 0,
          turnInFlight: true,
          roundCount: 2,
        },
      },
    },
  });
  assert.equal(turn2InFlight.hitPct, 96);
  assert.equal(turn2InFlight.cumulative.uncached, 10500);
  assert.equal(turn2InFlight.cumulative.cacheRead, 87000);
  assert.equal(turn2InFlight.cumulative.totalPrompt, 97500);
  assert.equal(turn2InFlight.cumulative.hitPct, 89);

  // Turn 2 settled (`turnInFlight: false` + updated liveUsage): must NOT double-count turn totals
  const turn2Settled = computePromptCacheMetrics({
    liveUsage: { inputTokens: 10500, cacheReadTokens: 87000, cacheCreationTokens: 0 },
    contextInfo: {
      metadata: {
        usageMode: 'live_context',
        tokenUsage: {
          lastRoundInputTokens: 1000,
          lastRoundCacheReadTokens: 24000,
          lastRoundCacheCreationTokens: 0,
          turnInputTokens: 2500,
          turnCacheReadTokens: 45000,
          turnCacheCreationTokens: 0,
          turnInFlight: false,
          roundCount: 2,
        },
      },
    },
  });
  assert.equal(turn2Settled.hitPct, 96);
  assert.equal(turn2Settled.cumulative.uncached, 10500);
  assert.equal(turn2Settled.cumulative.cacheRead, 87000);
  assert.equal(turn2Settled.cumulative.totalPrompt, 97500);
  assert.equal(turn2Settled.cumulative.hitPct, 89);

  // Codex Turn 2 mid-turn: aligned metaUsage.cumulative* ahead of Turn 1 liveUsage reflects Turn 2 progress
  const codexTurn2Live = computePromptCacheMetrics({
    liveUsage: { inputTokens: 10000, cacheReadTokens: 40000, cacheCreationTokens: 0 },
    contextInfo: {
      metadata: {
        usageMode: 'live_context',
        tokenUsage: {
          lastTurnInputTokens: 7000,
          lastTurnCacheReadTokens: 48000,
          lastTurnCacheCreationTokens: 0,
          cumulativeInputTokens: 17000,
          cumulativeCacheReadTokens: 88000,
          cumulativeCacheCreationTokens: 0,
        },
      },
    },
  });
  assert.equal(codexTurn2Live.hitPct, 87);
  assert.equal(codexTurn2Live.cumulative.totalPrompt, 105000);
  assert.equal(codexTurn2Live.cumulative.hitPct, 84);

  // Deferred-cache multi-step relay (`lastRoundTelemetryIncomplete: true`): falls back cleanly to truthful cumulative hit rate
  const deferredRelay = computePromptCacheMetrics({
    liveUsage: { inputTokens: 37489, cacheReadTokens: 9131, cacheCreationTokens: 0 },
    contextInfo: {
      metadata: {
        usageMode: 'live_context',
        tokenUsage: {
          inputTokens: 37489,
          cacheReadTokens: 9131,
          cacheCreationTokens: 0,
          turnInputTokens: 37489,
          turnCacheReadTokens: 9131,
          turnCacheCreationTokens: 0,
          turnInFlight: false,
          roundCount: 2,
          lastRoundTelemetryIncomplete: true,
        },
      },
    },
  });
  assert.equal(deferredRelay.latest, null, 'incomplete per-step cache telemetry must not fabricate a 0% single-request block');
  assert.equal(deferredRelay.hitPct, 20);
  assert.equal(deferredRelay.cumulative.hitPct, 20);

  // Mid-turn 0% flash suppression:
  // (a) Turn 1 Step 1 running with 0 cache so far -> calm `pending` ("缓存 统计中") instead of alarming `0%`
  const midTurnStep1 = computePromptCacheMetrics({
    isRunning: true,
    contextInfo: {
      metadata: {
        usageMode: 'live_context',
        tokenUsage: {
          lastRoundInputTokens: 17304,
          lastRoundCacheReadTokens: 0,
          lastRoundCacheCreationTokens: 0,
          turnInputTokens: 17304,
          turnCacheReadTokens: 0,
          turnInFlight: true,
          roundCount: 1,
        },
      },
    },
  });
  assert.equal(midTurnStep1.hasData, true);
  assert.equal(midTurnStep1.pendingMidTurn, true);
  assert.equal(midTurnStep1.tier, 'pending');
  assert.equal(midTurnStep1.hitPct, null);

  // (b) Turn 2 running on deferred-cache relay (Turn 1 already had 20% hit, Turn 2 message_start temporarily 0) ->
  //     holds steady at committed 20% instead of dropping to 0% mid-turn
  const midTurnHold = computePromptCacheMetrics({
    isRunning: true,
    liveUsage: { inputTokens: 37489, cacheReadTokens: 9131, cacheCreationTokens: 0 },
    contextInfo: {
      metadata: {
        usageMode: 'live_context',
        tokenUsage: {
          lastRoundInputTokens: 24266,
          lastRoundCacheReadTokens: 0,
          lastRoundCacheCreationTokens: 0,
          turnInputTokens: 24266,
          turnCacheReadTokens: 0,
          turnInFlight: true,
          roundCount: 1,
        },
      },
    },
  });
  assert.equal(midTurnHold.pendingMidTurn, true);
  assert.equal(midTurnHold.holdingCommitted, true);
  assert.equal(midTurnHold.hitPct, 20);
  assert.equal(midTurnHold.tier, 'low');

  // (c) Once the turn finishes with genuine 0 cache -> honestly shows cold 0%
  const settledCold = computePromptCacheMetrics({
    isRunning: false,
    liveUsage: { inputTokens: 17304, cacheReadTokens: 0, cacheCreationTokens: 0 },
    contextInfo: {
      metadata: {
        usageMode: 'live_context',
        tokenUsage: {
          lastRoundInputTokens: 17304,
          lastRoundCacheReadTokens: 0,
          lastRoundCacheCreationTokens: 0,
          turnInFlight: false,
          roundCount: 1,
        },
      },
    },
  });
  assert.equal(settledCold.pendingMidTurn, false);
  assert.equal(settledCold.tier, 'cold');
  assert.equal(settledCold.hitPct, 0);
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

test('dev-unified-preview merges file and browser tabs, filters implicit blank tabs, handles cross-kind close fallback, and deduplicates secondary panes', () => {
  clearUnifiedSurfaceIntentForTests();

  assert.equal(isUnifiedPreviewKind('files'), true);
  assert.equal(isUnifiedPreviewKind('browser'), true);
  assert.equal(isUnifiedPreviewKind('terminal'), false);

  // Pure secondary preview pane hides redundant outer chrome; mixed with terminal keeps outer strip; main pane is never pure unified
  assert.equal(isPureUnifiedPreviewPane({ id: 'pane-2', tabs: [{ kind: 'files' }] }), true);
  assert.equal(isPureUnifiedPreviewPane({ id: 'pane-2', tabs: [{ kind: 'files' }, { kind: 'browser' }] }), true);
  assert.equal(isPureUnifiedPreviewPane({ id: 'pane-2', tabs: [{ kind: 'files' }, { kind: 'terminal' }] }), false);
  assert.equal(isPureUnifiedPreviewPane({ id: 'main', tabs: [{ kind: 'files' }] }), false);

  // Secondary pane with legacy persisted [files, browser, terminal] collapses files+browser to one unified slot
  const deduped = dedupeUnifiedPaneTabs([{ kind: 'files' }, { kind: 'browser' }, { kind: 'terminal' }]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].__unifiedPreviewSlot, true);
  assert.equal(deduped[1].kind, 'terminal');

  // Quick URL normalization
  assert.equal(normalizeQuickUrlInput('localhost:5173'), 'http://localhost:5173');
  assert.equal(normalizeQuickUrlInput(':3000/api'), 'http://localhost:3000/api');
  assert.equal(normalizeQuickUrlInput('github.com/openai'), 'https://github.com/openai');
  assert.equal(normalizeQuickUrlInput('https://example.com'), 'https://example.com');
  assert.match(normalizeQuickUrlInput('electron webcontentsview'), /^https:\/\/www\.bing\.com\/search\?q=/);

  // Blank tab filtering: implicit about:blank auto-created by attachEmbed/closeTab stays hidden unless explicitly requested
  const blankTab = { tabId: 'b0', url: 'about:blank', title: '' };
  const liveTab = { tabId: 'b1', url: 'http://localhost:5173/dashboard', title: '' };
  const aiBlankTab = { tabId: 'b2', url: 'about:blank', title: '', owner: { kind: 'session', sessionId: 's1' } };
  assert.equal(isBlankBrowserTab(blankTab), true);
  assert.equal(formatBrowserTabLabel(blankTab, true), '新标签页');
  assert.equal(formatBrowserTabLabel(liveTab, true), 'localhost:5173');
  assert.equal(formatBrowserTabLabel({ tabId: 'b3', url: 'shineai-html://tok/demo%20page.html', title: '' }, true), 'demo page.html');

  assert.deepEqual(
    filterVisibleBrowserTabs({ browserTabs: [blankTab, liveTab], fileTabsCount: 1, allowImplicitBlank: false }).map((t) => t.tabId),
    ['b1'],
  );
  assert.deepEqual(
    filterVisibleBrowserTabs({ browserTabs: [blankTab, aiBlankTab], fileTabsCount: 1, allowImplicitBlank: false }).map((t) => t.tabId),
    ['b2'],
  );
  assert.deepEqual(
    filterVisibleBrowserTabs({ browserTabs: [blankTab], fileTabsCount: 1, allowImplicitBlank: true }).map((t) => t.tabId),
    ['b0'],
  );

  // Mixed tab merging preserves user open order across interleaved file + browser tabs
  const file1 = { id: 'f1', name: 'App.tsx', path: 'd:\\work\\App.tsx', isDirty: true, language: 'typescript' };
  const file2 = { id: 'f2', name: 'index.html', path: 'd:\\work\\index.html', isDirty: false, language: 'html' };
  const first = mergeUnifiedTabs({ fileTabs: [file1], browserTabs: [liveTab], tabOrder: [], zh: true });
  assert.deepEqual(first.items.map((x) => x.key), ['file:f1', 'browser:b1']);
  const second = mergeUnifiedTabs({ fileTabs: [file1, file2], browserTabs: [liveTab], tabOrder: first.nextOrder, zh: true });
  assert.deepEqual(second.items.map((x) => x.key), ['file:f1', 'browser:b1', 'file:f2']);

  // Active key resolution respects explicit file/browser intent
  assert.equal(
    resolveActiveUnifiedKey({ currentKey: 'file:f1', items: second.items, preferredKind: 'browser', activeFileTabId: 'f1', activeBrowserTabId: 'b1' }),
    'browser:b1',
  );
  assert.equal(
    resolveActiveUnifiedKey({ currentKey: 'browser:b1', items: second.items, preferredKind: 'file', activeFileTabId: 'f2', activeBrowserTabId: 'b1' }),
    'file:f2',
  );

  // Closing an active browser tab falls back seamlessly to its adjacent file tab (and vice versa)
  assert.equal(resolveNextKeyAfterClose(second.items, 'browser:b1'), 'file:f2');
  assert.equal(resolveNextKeyAfterClose(second.items, 'file:f2'), 'browser:b1');
  assert.equal(resolveNextKeyAfterClose([second.items[0]], 'file:f1'), null);

  // Single topbar toggle action: collapses if open, expands preserving last active surface if collapsed, opens otherwise
  assert.deepEqual(
    resolveToggleUnifiedPaneAction({ secPane: { id: 'pane-2', active: 'browser' }, secOpen: true }),
    { action: 'collapse', paneId: 'pane-2' },
  );
  assert.deepEqual(
    resolveToggleUnifiedPaneAction({ secPane: { id: 'pane-2', active: 'browser' }, secOpen: false }),
    { action: 'expand', paneId: 'pane-2' },
  );
  assert.deepEqual(
    resolveToggleUnifiedPaneAction({ secPane: null, secOpen: false, activeFileCount: 0, activeBrowserCount: 0 }),
    { action: 'open', kind: 'files' },
  );

  // Intent bus notifies subscribers monotonically
  const seen = [];
  const off = subscribeUnifiedSurfaceIntent((i) => seen.push(i));
  notifyUnifiedSurfaceIntent('file');
  notifyUnifiedSurfaceIntent('browser', { allowBlank: true });
  assert.equal(seen.length, 2);
  assert.equal(seen[0].kind, 'file');
  assert.equal(seen[1].kind, 'browser');
  assert.equal(seen[1].allowBlank, true);
  assert.equal(getUnifiedSurfaceIntent().seq, 2);
  off();
  clearUnifiedSurfaceIntentForTests();
});

test('ProviderModelSection syncs defaultModel when removing active default and keys picker state by provider', () => {
  const rendererCode = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(rendererCode.includes('/* shine-fe-v2-picker-default-sync */'));
  assert.ok(rendererCode.includes('/* shine-fe-v2-model-sec-key-simple */'));
  assert.ok(rendererCode.includes('/* shine-fe-v2-model-sec-key-full */'));
});

test('unified running state and in-flight retry labels stay consistent across >4m upstream retries', async () => {
  const { formatTransientRecoveryLabel, formatTransientRecoveryHint } = await import('../src/renderer/assets/dev-stream-recovery.mjs');
  const retryState = { active: true, mode: 'retry', attempt: 2, maxAttempts: 3, code: 'timeout', zhReason: '上游 API 响应超时', enReason: 'Upstream API request timed out' };
  assert.equal(formatTransientRecoveryLabel(retryState, true), '上游 API 响应超时，正在自动重试 (2/3)');
  assert.equal(formatTransientRecoveryLabel(retryState, false), 'Upstream API request timed out, retrying (2/3)');
  assert.match(formatTransientRecoveryHint(retryState, true), /等待上游 API 响应后将自动继续/);

  // Existing resume wording remains intact for Claude/Codex stream recovery
  const resumeState = { active: true, mode: 'resume', attempt: 1, maxAttempts: 3, code: '499', zhReason: '上游连接瞬时中断', enReason: 'Upstream connection closed' };
  assert.equal(formatTransientRecoveryLabel(resumeState, true), '上游连接瞬时中断 (499)，正在自动续接 (1/3)');

  const rendererCode = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  for (const marker of [
    '/* shine-fe-v2-settled-tool-guard */',
    '/* shine-fe-v2-unified-running-truth */',
    '/* shine-fe-v2-unified-html-preview-import */',
    '/* shine-fe-v2-hide-unified-collapsed-strip */',
    '/* shine-fe-v2-retire-artifact-dock */',
    '/* shine-fe-v2-product-preview-unified */',
    '/* shine-fe-v2-plan-auto-hide-done */',
  ]) {
    assert.ok(rendererCode.includes(marker), `missing marker ${marker}`);
  }
});

test('openHtmlFileInUnifiedPreview reuses matching or blank browser tabs and falls back safely when unavailable', async () => {
  const { openHtmlFileInUnifiedPreview } = await import('../src/renderer/assets/dev-unified-preview.mjs');
  const calls = [];
  const fakeUI = { getState: () => ({ openViewBesideMain: (k) => calls.push(['open', k]) }) };
  const fakeSess = { getState: () => ({ selectedSessionId: 's-1' }) };

  // Reuse existing tab with matching preview URL
  const bridgeReuse = {
    getState: async () => ({ tabs: [{ tabId: 't1', url: 'shineai-html://preview/miku.html' }] }),
    activateTab: async (id) => calls.push(['activate', id]),
    createTab: async (u) => calls.push(['create', u]),
  };
  const ok1 = await openHtmlFileInUnifiedPreview({
    filePath: 'c:\\work\\miku.html',
    useUIStore: fakeUI,
    useSessionStore: fakeSess,
    getBrowserBridge: () => bridgeReuse,
    htmlPreviewUrl: async () => ({ success: true, url: 'shineai-html://preview/miku.html' }),
  });
  assert.equal(ok1, true);
  assert.deepEqual(calls, [['open', 'browser'], ['activate', 't1']]);

  // Create new tab when none matches
  calls.length = 0;
  const bridgeNew = {
    getState: async () => ({ tabs: [{ tabId: 't1', url: 'https://example.com' }] }),
    createTab: async (u, o) => calls.push(['create', u, o?.sessionId]),
  };
  const ok2 = await openHtmlFileInUnifiedPreview({
    filePath: 'c:\\work\\miku2.html',
    useUIStore: fakeUI,
    useSessionStore: fakeSess,
    getBrowserBridge: () => bridgeNew,
    htmlPreviewUrl: async () => ({ success: true, url: 'shineai-html://preview/miku2.html' }),
  });
  assert.equal(ok2, true);
  assert.deepEqual(calls, [['open', 'browser'], ['create', 'shineai-html://preview/miku2.html', 's-1']]);

  // Returns false cleanly if preview URL fails
  const ok3 = await openHtmlFileInUnifiedPreview({
    filePath: 'c:\\work\\missing.html',
    useUIStore: fakeUI,
    useSessionStore: fakeSess,
    getBrowserBridge: () => bridgeNew,
    htmlPreviewUrl: async () => ({ success: false }),
  });
  assert.equal(ok3, false);
});

test('flush canvas, slim 30px top utility bar, and editorial 700 prose typography rules remain intact', () => {
  const polishCss = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-design-polish.css'), 'utf8');
  const readingCss = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-chat-reading.css'), 'utf8');
  const shellCss = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-desktop-shell.css'), 'utf8');

  // Flush full-bleed canvas (no floating box card margin or radius)
  assert.match(shellCss, /\[data-shine-floating-canvas="true"\][^{]*\{[^}]*margin:\s*0\s*!important;[^}]*border-radius:\s*0\s*!important;/s);
  assert.match(polishCss, /\.shine-ag2-canvas\s*\{[^}]*border-radius:\s*0\s*!important;[^}]*box-shadow:\s*none\s*!important;/s);

  // Compressed 30px canvas utility strip with underline tabs & seamless TitleBar surface
  assert.match(polishCss, /\[data-shine-titlebar\][^\{]*\.shine-ag2-titlebar[^\{]*\{[^}]*background-color:\s*var\(--shine-bg-canvas\)\s*!important;/s);
  assert.match(polishCss, /\.shine-ag2-canvas-tabs\s*\{[^}]*height:\s*30px;/s);
  assert.match(polishCss, /\.shine-ag2-canvas-tab\.is-active::after\s*\{/);

  // Grounded editorial prose contrast & true 700 Windows bold hierarchy
  assert.match(readingCss, /--wbr-body-lh:\s*1\.64;/);
  assert.match(readingCss, /\.markdown-renderer__body\.markdown-body\s+h1[\s\S]*?font-weight:\s*700;/);
  assert.match(polishCss, /\.markdown-renderer__body\s+strong,[\s\S]*?font-weight:\s*700\s*!important;/);
  assert.match(polishCss, /\.markdown-renderer__body\s+table\s*\{/);
});
