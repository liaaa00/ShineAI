import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function once(source, before, after, label) {
  if (source.includes(after)) return source;
  const parts = source.split(before);
  if (parts.length !== 2) {
    throw new Error(`Renderer perf anchor mismatch (${label}): found ${parts.length - 1}`);
  }
  return parts[0] + after + parts[1];
}

export function patchRendererPerf(source) {
  let out = source;

  // 1. Coalesce adjacent delta chunks inside _pendingConversationDeltas and skip redundant
  //    Zustand set2 calls in markStreamingSessionActive when the session is already active.
  out = once(
    out,
    `  const queueConversationDelta = (sessionId, msg) => {
    if (!shouldAcceptSessionEvent(sessionId)) return;
    markStreamingSessionActive(sessionId, set2);
    if (_pendingConversationDeltas.size >= MAX_MAP_SIZE) {
      const firstKey = _pendingConversationDeltas.keys().next().value;
      if (firstKey) _pendingConversationDeltas.delete(firstKey);
    }
    const queuedMessages = _pendingConversationDeltas.get(sessionId);
    if (queuedMessages) {
      queuedMessages.push(msg);
    } else {
      _pendingConversationDeltas.set(sessionId, [msg]);
    }`,
    `  const queueConversationDelta = (sessionId, msg) => {
    if (!shouldAcceptSessionEvent(sessionId)) return;
    if (!isShineManuallyStopped(sessionId)) {
      if (get2().streamingSessions.has(sessionId)) {
        _streamingLastActiveTimestamps.set(sessionId, Date.now());
      } else {
        markStreamingSessionActive(sessionId, set2);
      }
    }
    if (_pendingConversationDeltas.size >= MAX_MAP_SIZE) {
      const firstKey = _pendingConversationDeltas.keys().next().value;
      if (firstKey) _pendingConversationDeltas.delete(firstKey);
    }
    const queuedMessages = _pendingConversationDeltas.get(sessionId);
    if (queuedMessages) {
      const prev = queuedMessages[queuedMessages.length - 1];
      if (prev && prev.role === msg.role && Boolean(prev.isThinking) === Boolean(msg.isThinking) && (prev.toolUseId ?? null) === (msg.toolUseId ?? null)) {
        if (msg.isThinking || msg.role === "assistant") {
          prev.content = (prev.content || "") + (msg.content || "");
          prev.timestamp = msg.timestamp ?? prev.timestamp;
        } else if (msg.role === "tool_result") {
          prev.toolResult = (prev.toolResult || "") + (msg.toolResult || "");
          prev.content = msg.content || prev.content || "";
          prev.timestamp = msg.timestamp ?? prev.timestamp;
          if (msg.isError !== void 0) prev.isError = msg.isError;
        } else {
          queuedMessages.push(msg);
        }
      } else {
        queuedMessages.push(msg);
      }
    } else {
      _pendingConversationDeltas.set(sessionId, [{ ...msg }]);
    }`,
    'queueConversationDelta coalescing'
  );

  // 2. Remove duplicate message hide/fence scans in onConversationMessage (addConversationMessage runs them).
  out = once(
    out,
    `          if (shouldHideAgentLifecycleSystemReportMessage(msg)) {
            return;
          }
          if (shouldHideContextRebuildMessage(msg)) {
            return;
          }
          if (shouldHideGrokSystemAckMessage(msg)) {
            return;
          }
          if (shouldHideSessionMemoryJsonMessage(msg)) {
            return;
          }
          if (hasHiddenPromptFence(msg.content)) {
            msg = {
              ...msg,
              content: stripHiddenPromptFences(msg.content || "", { hideUnclosed: !msg.isDelta })
            };
          }
          get2().addConversationMessage(sessionId, msg);`,
    `          /* shine-perf: deduplicated hide/fence filters handled inside addConversationMessage */
          get2().addConversationMessage(sessionId, msg);`,
    'onConversationMessage dedup'
  );

  // 3. Debounce MermaidBlock re-renders during streaming and attach drag listeners only while dragging.
  out = once(
    out,
    `  const dragRef = reactExports.useRef(null);
  reactExports.useEffect(() => {
    if (view !== "graph") return;
    if (!cleanSource.trim()) {
      setSvg("");
      setError(t2("mermaid.emptySource"));
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    setSvg("");
    void (async () => {
      try {
        const mermaid2 = await loadMermaid();
        const id2 = \`\${renderBaseId}-\${++attemptRef.current}\`;
        const result2 = await mermaid2.render(id2, cleanSource);
        if (alive) setSvg(result2?.svg ?? "");
      } catch (err) {
        if (alive) {
          setError(err instanceof Error ? err.message : String(err));
          setSvg("");
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [cleanSource, renderBaseId, t2, view]);`,
    `  const dragRef = reactExports.useRef(null);
  const mermaidRenderedOnceRef = reactExports.useRef(false);
  reactExports.useEffect(() => {
    if (view !== "graph") return;
    if (!cleanSource.trim()) {
      setSvg("");
      setError(t2("mermaid.emptySource"));
      setLoading(false);
      return;
    }
    let alive = true;
    const delayMs = mermaidRenderedOnceRef.current ? 260 : 0;
    const runRender = async () => {
      if (!alive) return;
      setLoading(true);
      setError(null);
      try {
        const mermaid2 = await loadMermaid();
        const id2 = \`\${renderBaseId}-\${++attemptRef.current}\`;
        const result2 = await mermaid2.render(id2, cleanSource);
        if (alive) {
          mermaidRenderedOnceRef.current = true;
          setSvg(result2?.svg ?? "");
        }
      } catch (err) {
        if (alive) {
          mermaidRenderedOnceRef.current = true;
          setError(err instanceof Error ? err.message : String(err));
          setSvg("");
        }
      } finally {
        if (alive) setLoading(false);
      }
    };
    const timerId = delayMs > 0 ? setTimeout(() => { void runRender(); }, delayMs) : null;
    if (delayMs === 0) void runRender();
    return () => {
      alive = false;
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [cleanSource, renderBaseId, t2, view]);`,
    'MermaidBlock debounced render'
  );

  out = once(
    out,
    `  reactExports.useEffect(() => {
    const onMove = (event2) => {
      const drag2 = dragRef.current;
      if (!drag2) return;
      setPan({ x: drag2.panX + event2.clientX - drag2.x, y: drag2.panY + event2.clientY - drag2.y });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, []);`,
    `  const dragCleanupRef = reactExports.useRef(null);
  reactExports.useEffect(() => () => { dragCleanupRef.current?.(); }, []);`,
    'MermaidBlock lazy drag effect'
  );

  out = once(
    out,
    `  const handlePointerDown = reactExports.useCallback((event2) => {
    if (event2.button !== 0) return;
    dragRef.current = { x: event2.clientX, y: event2.clientY, panX: pan.x, panY: pan.y };
  }, [pan.x, pan.y]);`,
    `  const handlePointerDown = reactExports.useCallback((event2) => {
    if (event2.button !== 0) return;
    dragCleanupRef.current?.();
    dragRef.current = { x: event2.clientX, y: event2.clientY, panX: pan.x, panY: pan.y };
    const onMove = (moveEvent) => {
      const drag2 = dragRef.current;
      if (!drag2) return;
      setPan({ x: drag2.panX + moveEvent.clientX - drag2.x, y: drag2.panY + moveEvent.clientY - drag2.y });
    };
    const cleanup = () => {
      dragRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  }, [pan.x, pan.y]);`,
    'MermaidBlock on-demand drag listeners'
  );

  // 4. Stabilize turnDurationMetaByMessageId object identities across streaming flushes so
  //    React.memo(MessageBubble$1) stops re-rendering historical turns every 60ms.
  out = once(
    out,
    `  const turnDurationMetaByMessageId = reactExports.useMemo(() => buildTurnDurationMetaMap(messages2), [messages2]);`,
    `  const prevTurnDurationMetaRef = reactExports.useRef(new Map());
  const turnDurationMetaByMessageId = reactExports.useMemo(() => {
    const nextMap = buildTurnDurationMetaMap(messages2);
    const prevMap = prevTurnDurationMetaRef.current;
    for (const [id2, meta2] of nextMap) {
      const prevMeta = prevMap.get(id2);
      if (
        prevMeta &&
        prevMeta.turnStartTimestamp === meta2.turnStartTimestamp &&
        prevMeta.isLastAssistantTextInTurn === meta2.isLastAssistantTextInTurn &&
        prevMeta.hasFollowingActivity === meta2.hasFollowingActivity
      ) {
        nextMap.set(id2, prevMeta);
      }
    }
    prevTurnDurationMetaRef.current = nextMap;
    return nextMap;
  }, [messages2]);`,
    'turnDurationMetaByMessageId identity stability'
  );

  // 5. Precompute Set of collapseHeader turnIds instead of O(N*M) array spread inside flatMap.
  out = once(
    out,
    `  }, [displayMessageGroups, settings3.collapseProcessMessages, isStreaming, sessionLive, sessionSettled, statusLive, turnOpenOverrides, turnDurationMetaByMessageId, pagingMeta]);`,
    `  }, [displayMessageGroups, settings3.collapseProcessMessages, isStreaming, sessionLive, sessionSettled, statusLive, turnOpenOverrides, turnDurationMetaByMessageId, pagingMeta]);
  const collapseHeaderTurnIds = reactExports.useMemo(() => {
    const ids = new Set();
    if (turnCollapseData?.collapseHeaders) {
      for (const header of turnCollapseData.collapseHeaders.values()) ids.add(header.turnId);
    }
    return ids;
  }, [turnCollapseData]);`,
    'collapseHeaderTurnIds set'
  );

  out = once(
    out,
    `if(msg.role === "user" && ![...(turnCollapseData?.collapseHeaders.values() || [])].some(header=>header.turnId===msg.id))`,
    `if(msg.role === "user" && !collapseHeaderTurnIds.has(msg.id))`,
    'collapseHeaderTurnIds O(1) lookup'
  );

  // 6. Narrow SessionsContent useUIStore subscription so sidebar does not re-render on every keystroke.
  out = once(
    out,
    `  const {
    setNewSessionDialogInitialDir,
    setNewSessionDialogInitialWorkspaceId,
    setActiveWorkspace
  } = useUIStore();`,
    `  const {
    setNewSessionDialogInitialDir,
    setNewSessionDialogInitialWorkspaceId,
    setActiveWorkspace
  } = useUIStore(
    useShallow((state2) => ({
      setNewSessionDialogInitialDir: state2.setNewSessionDialogInitialDir,
      setNewSessionDialogInitialWorkspaceId: state2.setNewSessionDialogInitialWorkspaceId,
      setActiveWorkspace: state2.setActiveWorkspace
    }))
  );`,
    'SessionsContent narrow useUIStore selector'
  );

  return out;
}

export function patchRendererPerfFiles() {
  const file = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  const source = fs.readFileSync(file, 'utf8');
  const next = patchRendererPerf(source);
  if (next !== source) fs.writeFileSync(file, next, 'utf8');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  patchRendererPerfFiles();
  console.log('Applied renderer performance patches');
}
