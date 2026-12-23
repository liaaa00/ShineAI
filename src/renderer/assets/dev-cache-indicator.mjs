// Real-time Prompt Cache (KV-cache) telemetry pill & popover for the top canvas toolbar.
// Reads live per-round contextInfo.metadata.tokenUsage (OpenAI, Claude SDK, Codex) and
// cumulative session tokenUsageBySession / session totals.

function safeNum(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function formatCompactTokens(value) {
  const n = safeNum(value);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return String(n);
}

/**
 * Compute live (latest API call) and cumulative prompt cache metrics without double-counting.
 * All three ShineAI adapters normalize `inputTokens` as uncached input tokens and report
 * `cacheReadTokens` + `cacheCreationTokens` separately, so total prompt = input + read + write.
 */
export function computePromptCacheMetrics({ liveUsage, contextInfo, session } = {}) {
  const metaUsage = contextInfo?.metadata?.tokenUsage || null;

  // Latest single API request / turn delta (updated mid-turn on every round)
  const hasExplicitRound = metaUsage != null && (
    metaUsage.lastRoundInputTokens != null ||
    metaUsage.lastRoundCacheReadTokens != null ||
    metaUsage.lastRoundCacheCreationTokens != null
  );
  const hasExplicitLastTurn = metaUsage != null && (
    metaUsage.lastTurnInputTokens != null ||
    metaUsage.lastTurnCacheReadTokens != null ||
    metaUsage.lastTurnCacheCreationTokens != null
  );
  const hasLiveContextUsage = metaUsage != null &&
    contextInfo?.metadata?.usageMode === 'live_context' &&
    !contextInfo?.metadata?.tokenUsageIsCumulativeSnapshot;

  let latest = null;
  if (hasExplicitRound) {
    const uncached = safeNum(metaUsage.lastRoundInputTokens);
    const cacheRead = safeNum(metaUsage.lastRoundCacheReadTokens);
    const cacheWrite = safeNum(metaUsage.lastRoundCacheCreationTokens);
    const totalPrompt = uncached + cacheRead + cacheWrite;
    if (totalPrompt > 0) {
      latest = {
        uncached,
        cacheRead,
        cacheWrite,
        totalPrompt,
        hitPct: Math.min(100, Math.round((cacheRead / totalPrompt) * 100)),
        writePct: Math.min(100, Math.round((cacheWrite / totalPrompt) * 100)),
        roundCount: safeNum(metaUsage.roundCount),
        estimated: Boolean(metaUsage.estimated),
      };
    }
  } else if (hasExplicitLastTurn) {
    const uncached = safeNum(metaUsage.lastTurnInputTokens);
    const cacheRead = safeNum(metaUsage.lastTurnCacheReadTokens);
    const cacheWrite = safeNum(metaUsage.lastTurnCacheCreationTokens);
    const totalPrompt = uncached + cacheRead + cacheWrite;
    if (totalPrompt > 0) {
      latest = {
        uncached,
        cacheRead,
        cacheWrite,
        totalPrompt,
        hitPct: Math.min(100, Math.round((cacheRead / totalPrompt) * 100)),
        writePct: Math.min(100, Math.round((cacheWrite / totalPrompt) * 100)),
        roundCount: safeNum(metaUsage.roundCount),
        estimated: false,
      };
    }
  } else if (hasLiveContextUsage) {
    const uncached = safeNum(metaUsage.inputTokens);
    const cacheRead = safeNum(metaUsage.cacheReadTokens);
    const cacheWrite = safeNum(metaUsage.cacheCreationTokens);
    const totalPrompt = uncached + cacheRead + cacheWrite;
    if (totalPrompt > 0) {
      latest = {
        uncached,
        cacheRead,
        cacheWrite,
        totalPrompt,
        hitPct: Math.min(100, Math.round((cacheRead / totalPrompt) * 100)),
        writePct: Math.min(100, Math.round((cacheWrite / totalPrompt) * 100)),
        roundCount: safeNum(metaUsage.roundCount),
        estimated: false,
      };
    }
  }

  // Cumulative session totals
  const cumUncached = safeNum(
    liveUsage?.inputTokens ??
    metaUsage?.cumulativeInputTokens ??
    (metaUsage?.cumulativeCacheReadTokens != null ? metaUsage.inputTokens : 0),
  );
  const cumCacheRead = safeNum(
    liveUsage?.cacheReadTokens ??
    metaUsage?.cumulativeCacheReadTokens ??
    session?.cacheReadTokens,
  );
  const cumCacheWrite = safeNum(
    liveUsage?.cacheCreationTokens ??
    metaUsage?.cumulativeCacheCreationTokens ??
    session?.cacheCreationTokens,
  );
  // If cumulative hasn't settled yet mid-turn (OpenAI emits turn_complete at end), reflect live turn totals too.
  const turnUncached = safeNum(metaUsage?.turnInputTokens);
  const turnCacheRead = safeNum(metaUsage?.turnCacheReadTokens);
  const turnCacheWrite = safeNum(metaUsage?.turnCacheCreationTokens);
  const effCumUncached = Math.max(cumUncached, turnUncached, latest?.uncached || 0);
  const effCumRead = Math.max(cumCacheRead, turnCacheRead, latest?.cacheRead || 0);
  const effCumWrite = Math.max(cumCacheWrite, turnCacheWrite, latest?.cacheWrite || 0);
  const cumTotalPrompt = effCumUncached + effCumRead + effCumWrite;
  const cumulative = cumTotalPrompt > 0
    ? {
      uncached: effCumUncached,
      cacheRead: effCumRead,
      cacheWrite: effCumWrite,
      totalPrompt: cumTotalPrompt,
      hitPct: Math.min(100, Math.round((effCumRead / cumTotalPrompt) * 100)),
      writePct: Math.min(100, Math.round((effCumWrite / cumTotalPrompt) * 100)),
    }
    : null;

  const primary = latest || cumulative;
  const hitPct = primary ? primary.hitPct : null;
  const writePct = primary ? primary.writePct : 0;
  const hasAnyCacheActivity = Boolean(
    (primary && (primary.cacheRead > 0 || primary.cacheWrite > 0)) ||
    (cumulative && (cumulative.cacheRead > 0 || cumulative.cacheWrite > 0)),
  );
  const hasData = Boolean(primary && primary.totalPrompt > 0);

  let tier = 'idle';
  if (hasData) {
    if (hitPct >= 65) tier = 'high';
    else if (hitPct >= 25) tier = 'medium';
    else if (hitPct > 0) tier = 'low';
    else if (writePct > 0 || (cumulative?.cacheWrite || 0) > 0) tier = 'warming';
    else tier = 'cold';
  }

  return {
    hasData,
    hasAnyCacheActivity,
    tier,
    hitPct,
    writePct,
    latest,
    cumulative,
  };
}

export function createLiveCacheIndicatorUI({ reactExports, jsxRuntimeExports, useSessionStore, createPortal }) {
  const { useState, useEffect, useRef, useCallback, useMemo } = reactExports;
  const { jsx, jsxs } = jsxRuntimeExports;

  const TIER_DOT_COLORS = {
    high: 'var(--color-accent-green, #22c55e)',
    medium: 'var(--color-accent-blue, #3b82f6)',
    low: 'var(--color-accent-yellow, #f59e0b)',
    warming: 'var(--color-accent-yellow, #f59e0b)',
    cold: 'var(--color-text-muted, #94a3b8)',
    idle: 'var(--color-text-muted, #94a3b8)',
  };

  function LiveCacheIndicator({ sessionId: explicitSessionId, language = 'zh', placement = 'auto' }) {
    const selectedSessionId = useSessionStore((s) => s.selectedSessionId);
    const sessionId = explicitSessionId || selectedSessionId || '';
    const liveUsage = useSessionStore((s) => (sessionId ? s.tokenUsageBySession?.[sessionId] : null));
    const contextInfo = useSessionStore((s) => (sessionId ? s.contextInfos?.[sessionId] : null));
    const session = useSessionStore((s) => (sessionId ? s.sessions?.find((item) => item.id === sessionId) : null));
    const isStreaming = useSessionStore((s) => Boolean(sessionId && s.streamingSessions?.has(sessionId)));

    const [pinned, setPinned] = useState(false);
    const [hovered, setHovered] = useState(false);
    const [popoverPos, setPopoverPos] = useState(null);
    const triggerRef = useRef(null);
    const popoverRef = useRef(null);
    const closeTimerRef = useRef(null);

    const zh = String(language || 'zh').startsWith('zh');
    const isRunning = Boolean(isStreaming || session?.status === 'running' || session?.status === 'starting');
    const metrics = useMemo(
      () => computePromptCacheMetrics({ liveUsage, contextInfo, session }),
      [liveUsage, contextInfo, session],
    );

    const open = pinned || hovered;

    const clearCloseTimer = useCallback(() => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    }, []);

    const scheduleHoverClose = useCallback(() => {
      clearCloseTimer();
      closeTimerRef.current = setTimeout(() => setHovered(false), 140);
    }, [clearCloseTimer]);

    useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);
    useEffect(() => {
      setPinned(false);
      setHovered(false);
    }, [sessionId]);

    const updatePos = useCallback(() => {
      const btn = triggerRef.current;
      if (!btn || typeof window === 'undefined') return;
      const rect = btn.getBoundingClientRect();
      const width = Math.min(300, Math.max(240, window.innerWidth - 24));
      const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
      const openDown = placement === 'bottom' || (placement !== 'top' && rect.top < window.innerHeight * 0.45);
      if (openDown) {
        const top = Math.min(rect.bottom + 6, Math.max(12, window.innerHeight - 260));
        setPopoverPos({ left, top, width, direction: 'down' });
      } else {
        const bottom = Math.max(12, window.innerHeight - rect.top + 8);
        setPopoverPos({ left, bottom, width, direction: 'up' });
      }
    }, [placement]);

    useEffect(() => {
      if (!open) return;
      updatePos();
      const onDown = (e) => {
        if (triggerRef.current?.contains(e.target) || popoverRef.current?.contains(e.target)) return;
        setPinned(false);
        setHovered(false);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          setPinned(false);
          setHovered(false);
          triggerRef.current?.focus?.();
        }
      };
      window.addEventListener('resize', updatePos);
      window.addEventListener('scroll', updatePos, true);
      document.addEventListener('mousedown', onDown);
      document.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('resize', updatePos);
        window.removeEventListener('scroll', updatePos, true);
        document.removeEventListener('mousedown', onDown);
        document.removeEventListener('keydown', onKey);
      };
    }, [open, updatePos]);

    if (!sessionId) return null;
    if (!metrics.hasData && !isRunning) return null;

    const dotColor = TIER_DOT_COLORS[metrics.tier] || TIER_DOT_COLORS.idle;
    const shortText = !metrics.hasData
      ? (zh ? '缓存 --' : 'Cache --')
      : metrics.tier === 'warming'
        ? (zh ? '缓存 写入' : 'Cache write')
        : (zh ? `缓存 ${metrics.hitPct}%` : `Cache ${metrics.hitPct}%`);

    const statusBadgeText = (() => {
      if (!metrics.hasData) return zh ? '等待首轮统计' : 'Waiting for usage';
      if (metrics.tier === 'high') return zh ? '高命中' : 'High hit';
      if (metrics.tier === 'medium') return zh ? '部分命中' : 'Partial hit';
      if (metrics.tier === 'warming') return zh ? '建立缓存中' : 'Warming cache';
      if (metrics.tier === 'low') return zh ? '低命中' : 'Low hit';
      return zh ? '暂未命中' : 'No cache hit';
    })();

    const primary = metrics.latest || metrics.cumulative;
    const readShare = primary && primary.totalPrompt > 0 ? Math.min(100, (primary.cacheRead / primary.totalPrompt) * 100) : 0;
    const writeShare = primary && primary.totalPrompt > 0 ? Math.min(100 - readShare, (primary.cacheWrite / primary.totalPrompt) * 100) : 0;

    const metricRow = (label, value, color) => jsxs('div', {
      style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11px', lineHeight: 1.5 },
      children: [
        jsxs('span', {
          style: { display: 'inline-flex', alignItems: 'center', gap: '5px', opacity: 0.78 },
          children: [
            color && jsx('span', {
              style: { width: '6px', height: '6px', borderRadius: '999px', background: color, flexShrink: 0 },
            }),
            label,
          ],
        }),
        jsx('span', {
          style: { fontVariantNumeric: 'tabular-nums', fontWeight: 500 },
          children: value,
        }),
      ],
    });

    const popoverNode = open && jsxs('div', {
      ref: popoverRef,
      role: 'dialog',
      'aria-label': zh ? '实时提示词缓存' : 'Live Prompt Cache',
      'data-shine-cache-popover': 'true',
      className: 'shine-cache-popover',
      onMouseEnter: () => { clearCloseTimer(); setHovered(true); },
      onMouseLeave: scheduleHoverClose,
      style: popoverPos && typeof createPortal === 'function'
        ? {
          position: 'fixed',
          left: `${popoverPos.left}px`,
          ...(popoverPos.direction === 'down'
            ? { top: `${popoverPos.top}px` }
            : { bottom: `${popoverPos.bottom}px` }),
          width: `${popoverPos.width}px`,
          zIndex: 95,
        }
        : {
          position: 'absolute',
          right: 0,
          ...(placement === 'top'
            ? { bottom: 'calc(100% + 8px)' }
            : { top: 'calc(100% + 6px)' }),
          width: '280px',
          zIndex: 95,
        },
      children: [
        jsxs('div', {
          style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
          children: [
            jsxs('div', {
              style: { display: 'flex', alignItems: 'center', gap: '6px' },
              children: [
                jsx('span', { style: { fontSize: '12.5px', fontWeight: 560, color: 'var(--color-text-primary)' }, children: zh ? '提示词缓存' : 'Prompt Cache' }),
                isRunning && jsx('span', {
                  style: {
                    fontSize: '10px',
                    padding: '1px 6px',
                    borderRadius: '999px',
                    background: 'var(--shine-status-running-bg, rgba(16, 185, 129, 0.12))',
                    color: 'var(--shine-status-running-fg, #047857)',
                    fontWeight: 500,
                  },
                  children: zh ? '实时' : 'Live',
                }),
              ],
            }),
            jsx('span', {
              style: {
                fontSize: '10.5px',
                padding: '1px 7px',
                borderRadius: '999px',
                background: 'var(--ag-tonal-bg, color-mix(in srgb, currentColor 7%, transparent))',
                color: metrics.hasData ? dotColor : 'var(--color-text-muted)',
                fontWeight: 500,
              },
              children: statusBadgeText,
            }),
          ],
        }),
        jsxs('div', {
          style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginTop: '8px' },
          children: [
            jsxs('div', {
              style: { display: 'flex', alignItems: 'baseline', gap: '5px' },
              children: [
                jsx('span', {
                  style: { fontSize: '22px', fontWeight: 600, fontVariantNumeric: 'tabular-nums', lineHeight: 1, color: dotColor },
                  children: metrics.hitPct != null ? `${metrics.hitPct}%` : '--',
                }),
                jsx('span', {
                  style: { fontSize: '11px', opacity: 0.65 },
                  children: metrics.latest
                    ? (zh ? `最近请求命中率${metrics.latest.roundCount > 1 ? ` · 第 ${metrics.latest.roundCount} 步` : ''}` : `Latest request${metrics.latest.roundCount > 1 ? ` · step ${metrics.latest.roundCount}` : ''}`)
                    : (zh ? '累计命中率' : 'Session hit rate'),
                }),
              ],
            }),
            primary && jsx('span', {
              style: { fontSize: '11px', opacity: 0.65, fontVariantNumeric: 'tabular-nums' },
              children: `${formatCompactTokens(primary.totalPrompt)} tokens`,
            }),
          ],
        }),
        jsxs('div', {
          className: 'shine-cache-bar',
          style: { marginTop: '7px' },
          children: [
            readShare > 0 && jsx('span', {
              style: { width: `${readShare}%`, background: 'var(--color-accent-green, #22c55e)' },
            }),
            writeShare > 0 && jsx('span', {
              style: { width: `${writeShare}%`, background: 'var(--color-accent-yellow, #f59e0b)' },
            }),
          ],
        }),
        metrics.latest && jsxs('div', {
          style: {
            marginTop: '10px',
            paddingTop: '8px',
            borderTop: '1px solid var(--shine-border-hairline, rgba(128,128,128,0.16))',
            display: 'flex',
            flexDirection: 'column',
            gap: '3px',
          },
          children: [
            jsx('div', { style: { fontSize: '10.5px', fontWeight: 600, opacity: 0.6, marginBottom: '2px' }, children: zh ? '最近一次请求' : 'Latest request' }),
            metricRow(zh ? '缓存命中读取' : 'Cache read', formatCompactTokens(metrics.latest.cacheRead), 'var(--color-accent-green, #22c55e)'),
            metrics.latest.cacheWrite > 0 && metricRow(zh ? '新建缓存写入' : 'Cache write', formatCompactTokens(metrics.latest.cacheWrite), 'var(--color-accent-yellow, #f59e0b)'),
            metricRow(zh ? '未缓存新输入' : 'Uncached input', formatCompactTokens(metrics.latest.uncached), 'var(--color-text-muted, #94a3b8)'),
          ],
        }),
        metrics.cumulative && jsxs('div', {
          style: {
            marginTop: '8px',
            paddingTop: '8px',
            borderTop: '1px solid var(--shine-border-hairline, rgba(128,128,128,0.16))',
            display: 'flex',
            flexDirection: 'column',
            gap: '3px',
          },
          children: [
            jsxs('div', {
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '10.5px', fontWeight: 600, opacity: 0.6, marginBottom: '2px' },
              children: [
                jsx('span', { children: zh ? '本会话累计' : 'Session cumulative' }),
                jsx('span', { style: { fontVariantNumeric: 'tabular-nums' }, children: `${metrics.cumulative.hitPct}%` }),
              ],
            }),
            metricRow(zh ? '累计命中读取' : 'Total cache read', formatCompactTokens(metrics.cumulative.cacheRead), 'var(--color-accent-green, #22c55e)'),
            metrics.cumulative.cacheWrite > 0 && metricRow(zh ? '累计缓存写入' : 'Total cache write', formatCompactTokens(metrics.cumulative.cacheWrite), 'var(--color-accent-yellow, #f59e0b)'),
            metricRow(zh ? '累计未缓存输入' : 'Total uncached', formatCompactTokens(metrics.cumulative.uncached), 'var(--color-text-muted, #94a3b8)'),
          ],
        }),
        (!metrics.hasAnyCacheActivity) && jsx('div', {
          style: {
            marginTop: '8px',
            paddingTop: '7px',
            borderTop: '1px solid var(--shine-border-hairline, rgba(128,128,128,0.14))',
            fontSize: '10.5px',
            lineHeight: 1.45,
            opacity: 0.65,
          },
          children: zh
            ? (metrics.hasData
              ? '当前尚未看到缓存命中。首轮请求后若多步仍为 0%，通常是所选模型或中转接口未返回缓存统计字段。'
              : '发送请求并完成第一步模型调用后，这里会实时显示提示词缓存命中率。')
            : (metrics.hasData
              ? 'No cache reads reported yet. If later steps stay at 0%, the model or gateway may not return cache telemetry.'
              : 'Live prompt cache hit rate appears here as soon as the first model step reports usage.'),
        }),
      ],
    });

    return jsxs('div', {
      'data-shine-cache-indicator': 'true',
      className: 'relative flex-shrink-0',
      onMouseEnter: () => { clearCloseTimer(); setHovered(true); },
      onMouseLeave: scheduleHoverClose,
      children: [
        jsxs('button', {
          ref: triggerRef,
          type: 'button',
          'data-shine-cache-pill': 'true',
          'data-cache-tier': metrics.tier,
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': zh ? `提示词缓存：${shortText}` : `Prompt cache: ${shortText}`,
          title: zh ? '点击或悬停查看实时提示词缓存明细' : 'Hover or click to inspect live prompt cache details',
          onClick: () => setPinned((p) => !p),
          className: `shine-cache-pill is-${metrics.tier} ${open ? 'is-open' : ''}`,
          children: [
            jsx('span', {
              className: `shine-cache-dot ${isRunning && !metrics.hasData ? 'animate-pulse' : ''}`,
              style: { background: dotColor },
              'aria-hidden': true,
            }),
            jsx('span', { className: 'shine-cache-label', children: shortText }),
          ],
        }),
        popoverNode && (typeof createPortal === 'function' && typeof document !== 'undefined' && document.body
          ? createPortal(popoverNode, document.body)
          : popoverNode),
      ],
    });
  }

  return { LiveCacheIndicator };
}
