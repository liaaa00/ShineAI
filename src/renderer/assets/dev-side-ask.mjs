// Per-session Side-Ask ("当前会话侧边提问") state, rich live context builder,
// and text-selection floating pill ("引用 Ctrl+L" | "侧边提问 Ctrl+E").

const MAX_QUOTE_CHARS = 1200;
const SIDE_ASK_MAP_STORAGE_KEY = 'shineai-side-ask-by-parent-v1';
const SIDE_ASK_OPEN_STORAGE_KEY = 'shineai-side-ask-open-v1';
const SIDE_CHAT_PARENT_RE = /这是从主会话\s*(?:「([^」]+)」)?（ID:\s*([^）]+)）打开的侧边聊天/;

export function isMacPlatform(nav = typeof navigator !== 'undefined' ? navigator : null) {
  const platform = String(nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || '');
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function normalizeSelectedText(raw) {
  const text = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.replace(/\s+/g, '').length < 2) return '';
  return text;
}

export function formatQuotedSelection(rawText, { maxChars = MAX_QUOTE_CHARS } = {}) {
  const cleaned = normalizeSelectedText(rawText);
  if (!cleaned) return '';
  const body = cleaned.length > maxChars ? `${cleaned.slice(0, maxChars).trimEnd()}…` : cleaned;
  const quoted = body
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  return `${quoted}\n\n`;
}

export function buildSideAskMessage({ quote = '', question = '', zh = true } = {}) {
  const q = String(question || '').trim();
  const quoted = formatQuotedSelection(quote);
  if (quoted && q) return `${quoted}${q}`;
  if (q) return q;
  if (quoted) {
    return `${quoted}${zh ? '请解释或进一步说明以上内容。' : 'Please explain or elaborate on the quoted text above.'}`;
  }
  return '';
}

export function computeSelectionPopoverPosition(
  rect,
  viewport = { width: 1200, height: 800 },
  pillSize = { width: 248, height: 38 }
) {
  const margin = 12;
  const vw = Math.max(320, Number(viewport?.width) || 1200);
  const vh = Math.max(240, Number(viewport?.height) || 800);
  const pw = Number(pillSize?.width) || 248;
  const ph = Number(pillSize?.height) || 38;
  const r = rect || { left: vw / 2, right: vw / 2, top: vh / 2, bottom: vh / 2, width: 0, height: 0 };

  const preferredLeft = r.left + Math.min(r.width * 0.5, 160);
  const left = Math.max(margin, Math.min(preferredLeft, vw - pw - margin));
  const belowTop = r.bottom + 8;
  const aboveTop = r.top - ph - 8;
  const top = belowTop + ph + margin <= vh
    ? belowTop
    : Math.max(margin, aboveTop);
  return { left: Math.round(left), top: Math.round(top) };
}

// ============================================================================
// Per-Primary-Session Side-Ask Ownership & Persistence
// ============================================================================

export function isSideAskSession(session) {
  if (!session || typeof session !== 'object') return false;
  const meta = session.config?.metadata;
  if (meta && typeof meta === 'object' && meta.sideAsk === true) return true;
  const prompt = session.config?.systemPromptAppend;
  if (typeof prompt === 'string' && SIDE_CHAT_PARENT_RE.test(prompt)) return true;
  return false;
}

export function getSideAskParentId(session) {
  if (!session || typeof session !== 'object') return '';
  const metaParent = session.config?.metadata?.sideAskParentSessionId;
  if (typeof metaParent === 'string' && metaParent.trim()) return metaParent.trim();
  const prompt = session.config?.systemPromptAppend;
  if (typeof prompt === 'string') {
    const m = prompt.match(SIDE_CHAT_PARENT_RE);
    if (m?.[2]) return m[2].trim();
  }
  return '';
}

export function listSideAskSessionsForParent(sessions = [], parentSessionId = '') {
  if (!parentSessionId) return [];
  return (Array.isArray(sessions) ? sessions : [])
    .filter((s) => s && s.id && s.id !== parentSessionId && s.status !== 'terminated' && getSideAskParentId(s) === parentSessionId)
    .sort((a, b) => {
      const tb = Date.parse(b.lastActiveAt || b.updatedAt || b.startedAt || 0) || 0;
      const ta = Date.parse(a.lastActiveAt || a.updatedAt || a.startedAt || 0) || 0;
      return tb - ta;
    });
}

const sideAskByParent = new Map(); // parentSessionId -> sideSessionId | null
let sideAskMapLoaded = false;

function ensureSideAskMapLoaded() {
  if (sideAskMapLoaded) return;
  sideAskMapLoaded = true;
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(SIDE_ASK_MAP_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof k === 'string' && k && (typeof v === 'string' || v === null)) {
          sideAskByParent.set(k, v);
        }
      }
    }
  } catch {}
}

function persistSideAskMap() {
  try {
    if (typeof localStorage === 'undefined') return;
    while (sideAskByParent.size > 60) {
      const first = sideAskByParent.keys().next().value;
      if (first !== undefined) sideAskByParent.delete(first);
      else break;
    }
    const obj = {};
    for (const [k, v] of sideAskByParent.entries()) obj[k] = v;
    localStorage.setItem(SIDE_ASK_MAP_STORAGE_KEY, JSON.stringify(obj));
  } catch {}
}

export function getSideAskSessionForParent(parentSessionId) {
  if (!parentSessionId) return undefined;
  ensureSideAskMapLoaded();
  return sideAskByParent.has(parentSessionId) ? sideAskByParent.get(parentSessionId) : undefined;
}

export function setSideAskSessionForParent(parentSessionId, sideSessionId) {
  if (!parentSessionId) return;
  ensureSideAskMapLoaded();
  sideAskByParent.set(parentSessionId, sideSessionId || null);
  persistSideAskMap();
}

export function clearSideAskParentStoreForTests() {
  sideAskByParent.clear();
  sideAskMapLoaded = true;
  sideAskOpenByParent.clear();
  sideAskOpenLoaded = true;
}

const sideAskOpenByParent = new Map(); // parentSessionId -> boolean
let sideAskOpenLoaded = false;

function ensureSideAskOpenLoaded() {
  if (sideAskOpenLoaded) return;
  sideAskOpenLoaded = true;
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(SIDE_ASK_OPEN_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof k === 'string' && k && k !== '__new_session__' && typeof v === 'boolean') {
          sideAskOpenByParent.set(k, v);
        }
      }
    }
  } catch {}
}

function persistSideAskOpenMap() {
  try {
    if (typeof localStorage === 'undefined') return;
    while (sideAskOpenByParent.size > 60) {
      const first = sideAskOpenByParent.keys().next().value;
      if (first !== undefined) sideAskOpenByParent.delete(first);
      else break;
    }
    const obj = {};
    for (const [k, v] of sideAskOpenByParent.entries()) {
      if (k !== '__new_session__' && v === true) obj[k] = true;
    }
    localStorage.setItem(SIDE_ASK_OPEN_STORAGE_KEY, JSON.stringify(obj));
  } catch {}
}

export function isSideAskOpenForParent(parentSessionId) {
  if (!parentSessionId) return false;
  ensureSideAskOpenLoaded();
  return sideAskOpenByParent.get(parentSessionId) === true;
}

export function setSideAskOpenForParent(parentSessionId, isOpen) {
  if (!parentSessionId) return;
  ensureSideAskOpenLoaded();
  if (isOpen) {
    sideAskOpenByParent.set(parentSessionId, true);
  } else {
    sideAskOpenByParent.delete(parentSessionId);
  }
  persistSideAskOpenMap();
}

/**
 * Pure per-session split-pane transition resolver.
 * Opening a side-ask in Session A must NOT make the side-ask pane default-open in Session B;
 * switching A -> B collapses to 'single' if B never opened one, and switching back B -> A
 * restores A's open side-ask pane and its bound side-ask thread.
 */
export function computePerSessionSplitSync({
  primarySessionId = '',
  sessions = [],
  currentDisplayMode = 'single',
  currentSecondaryId = null,
  hasPendingQuoteForPrimary = false,
} = {}) {
  if (currentDisplayMode !== 'single' && currentDisplayMode !== 'split-2') {
    return { action: 'noop', displayMode: currentDisplayMode, secondarySessionId: currentSecondaryId };
  }
  if (!primarySessionId) {
    return { action: 'noop', displayMode: currentDisplayMode, secondarySessionId: currentSecondaryId };
  }

  const shouldOpen = hasPendingQuoteForPrimary || isSideAskOpenForParent(primarySessionId);
  if (!shouldOpen) {
    if (currentDisplayMode === 'split-2' || currentSecondaryId) {
      return { action: 'close', displayMode: 'single', secondarySessionId: null };
    }
    return { action: 'noop', displayMode: 'single', secondarySessionId: null };
  }

  const nextSecondary = primarySessionId === '__new_session__'
    ? null
    : resolveSecondarySessionForPrimary({
        primarySessionId,
        sessions,
        currentSecondaryId,
        hasPendingQuoteForPrimary,
      });

  if (currentDisplayMode !== 'split-2' || nextSecondary !== currentSecondaryId) {
    return { action: 'open', displayMode: 'split-2', secondarySessionId: nextSecondary };
  }
  return { action: 'noop', displayMode: 'split-2', secondarySessionId: nextSecondary };
}

/**
 * Resolves which secondary session should be shown for `primarySessionId`
 * when opening split mode or switching main conversations.
 * Ensures switching Session A -> Session B never leaves Session A's side-ask stuck on screen.
 */
export function resolveSecondarySessionForPrimary({
  primarySessionId = '',
  sessions = [],
  currentSecondaryId = null,
  hasPendingQuoteForPrimary = false,
} = {}) {
  if (!primarySessionId) return null;
  if (hasPendingQuoteForPrimary) return null;

  const list = Array.isArray(sessions) ? sessions : [];
  const validById = new Map();
  for (const s of list) {
    if (s && s.id && s.status !== 'terminated') validById.set(s.id, s);
  }

  // 1. Honor explicit per-parent binding if saved (including explicit `null` for "+ 新建侧边提问").
  const saved = getSideAskSessionForParent(primarySessionId);
  if (saved === null) return null;
  if (typeof saved === 'string' && saved && saved !== primarySessionId && validById.has(saved)) {
    return saved;
  }

  // 2. Keep current secondary ONLY if it already belongs to this exact primary session.
  if (currentSecondaryId && currentSecondaryId !== primarySessionId) {
    const cur = validById.get(currentSecondaryId);
    if (cur && getSideAskParentId(cur) === primarySessionId) {
      return currentSecondaryId;
    }
  }

  // 3. Otherwise restore the newest side-ask thread belonging strictly to this primary session (if any).
  const ownSideAsks = listSideAskSessionsForParent(list, primarySessionId);
  if (ownSideAsks.length > 0) return ownSideAsks[0].id;

  return null;
}

// ============================================================================
// Rich Current-Session Context Builder for Side-Ask
// ============================================================================

function shortenRelPath(rawPath, workDir) {
  const clean = String(rawPath || '').trim().replace(/\\/g, '/');
  if (!clean) return '';
  const wd = String(workDir || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (wd && clean.toLowerCase().startsWith(`${wd.toLowerCase()}/`)) {
    return clean.slice(wd.length + 1);
  }
  const parts = clean.split('/').filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : clean;
}

function collectRecentFilesAndErrors(messages, workDir) {
  const files = [];
  const seenFiles = new Set();
  const pushFile = (p) => {
    const rel = shortenRelPath(p, workDir);
    if (!rel || seenFiles.has(rel)) return;
    seenFiles.add(rel);
    if (files.length < 15) files.push(rel);
  };

  const recentErrors = [];
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!m) continue;
    if (m.fileChange?.filePath) pushFile(m.fileChange.filePath);
    if (m.role === 'tool_use' && m.toolInput) {
      let inp = m.toolInput;
      if (typeof inp === 'string') {
        try { inp = JSON.parse(inp); } catch { inp = null; }
      }
      if (inp && typeof inp === 'object') {
        for (const k of ['file_path', 'path', 'filePath', 'target_file']) {
          if (typeof inp[k] === 'string') pushFile(inp[k]);
        }
        const patch = typeof inp.patch === 'string' ? inp.patch : (typeof inp.input === 'string' ? inp.input : '');
        if (patch && patch.includes('*** ')) {
          const re = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+)$/gm;
          let match;
          while ((match = re.exec(patch)) !== null) pushFile(match[1]);
        }
      }
    }
    if (m.role === 'tool_result' && m.isError && recentErrors.length < 4) {
      const text = String(m.toolResult || m.content || '').replace(/\s+/g, ' ').trim();
      if (text) {
        const tool = m.toolName ? `[${m.toolName}] ` : '';
        recentErrors.push(`${tool}${text.slice(0, 220)}${text.length > 220 ? '…' : ''}`);
      }
    }
  }
  recentErrors.reverse();
  return { files, recentErrors };
}

export function buildCurrentSessionSideAskContext({
  session = null,
  sourceSessionId = '',
  sourceSessionName = '',
  messages = [],
  anchorMessageId = '',
} = {}) {
  const MAX_MESSAGES = 60;
  const MAX_CHARS = 36000;
  const PREVIEW_CHARS = 1200;

  const sid = String(sourceSessionId || session?.id || '').trim();
  const sName = String(sourceSessionName || session?.name || session?.config?.name || '').trim();
  const workDir = String(session?.workingDirectory || session?.config?.workingDirectory || '').trim();
  const model = String(session?.model || session?.config?.model || session?.config?.builtinModelId || '').trim();

  const rawList = Array.isArray(messages) ? messages : [];
  const anchorIndex = anchorMessageId ? rawList.findIndex((m) => String(m?.id) === String(anchorMessageId)) : -1;
  const scoped = anchorIndex >= 0 ? rawList.slice(0, anchorIndex + 1) : rawList;

  const textRoles = new Set(['user', 'assistant', 'system']);
  const usable = scoped.filter(
    (m) => m && textRoles.has(m.role) && typeof m.content === 'string' && m.content.trim() && !m.isThinking && !m.fileChange
  );

  const tail = usable.slice(-MAX_MESSAGES);
  let budget = MAX_CHARS;
  let startIdx = tail.length;
  while (startIdx > 0) {
    const len = Math.min(PREVIEW_CHARS, (tail[startIdx - 1].content || '').length);
    if (budget < len) break;
    budget -= len;
    startIdx -= 1;
  }
  let kept = tail.slice(startIdx);
  if (kept.length === 0 && tail.length > 0) kept = [tail[tail.length - 1]];

  const head = usable.find((m) => m.role === 'user');
  const headCovered = !head || kept.some((m) => String(m.id) === String(head.id));
  const roleLabel = (m) => (m.role === 'user' ? '用户' : m.role === 'assistant' ? 'AI助手' : '系统');
  const renderMsg = (m) => `[${roleLabel(m)}]: ${String(m.content || '').slice(0, PREVIEW_CHARS).trimEnd()}`;

  const dialogueParts = [];
  if (!headCovered && head) {
    dialogueParts.push(renderMsg(head));
    const omitted = usable.length - kept.length - 1;
    if (omitted > 0) {
      dialogueParts.push(`…（此处省略较早的 ${omitted} 条对话，已保留最初目标与最近进展）…`);
    }
  }
  for (const m of kept) dialogueParts.push(renderMsg(m));

  const { files, recentErrors } = collectRecentFilesAndErrors(scoped, workDir);
  const nameTag = sName ? `「${sName}」` : '';
  const anchorLabel = anchorMessageId ? `到消息 ${anchorMessageId} 为止` : '截至当前最新进展';

  const metaLines = [];
  if (workDir) metaLines.push(`- 工作目录：${workDir}`);
  if (model) metaLines.push(`- 主会话模型：${model}`);
  if (files.length > 0) metaLines.push(`- 近期涉及/修改的文件：${files.join('、')}`);

  const sections = [
    '---',
    `这是从主会话 ${nameTag}（ID: ${sid}）打开的侧边聊天，隶属当前主会话的专属侧边提问，继承${anchorLabel}的实时上下文。`,
    '请直接把下面的主会话信息当作当前任务的既有上下文回答用户提问：不要声称自己看不到主会话内容，也不要主动复述整段历史；侧边提问的回复不会写入或打断主会话。',
  ];

  if (metaLines.length > 0) {
    sections.push('', '【当前主会话概况】', ...metaLines);
  }

  if (recentErrors.length > 0) {
    sections.push('', '【主会话近期工具报错】', ...recentErrors.map((e) => `- ${e}`));
  }

  sections.push(
    '',
    '【主会话对话上下文】',
    dialogueParts.length > 0 ? dialogueParts.join('\n\n') : '（当前主会话尚未产生文本对话，可结合上述工作目录直接协助回答）'
  );

  if (sid) {
    sections.push(
      '',
      '如果用户问题涉及更早或被截断的工具输出/代码细节，请优先调用 shineai-agent MCP 的 `get_session_messages`，参数 `{ "sessionId": "' + sid + '", "limit": 120, "includeToolMessages": true }` 查证后再回答。'
    );
  }
  sections.push('---');
  return sections.join('\n');
}

// ============================================================================
// Pending Quote & Focus Signal Pub/Sub
// ============================================================================

let pendingSideAskState = {
  quote: '',
  sourceSessionId: '',
  anchorMessageId: '',
  focusTick: 0,
};
const sideAskListeners = new Set();

function emitPendingSideAsk() {
  for (const listener of sideAskListeners) {
    try { listener(pendingSideAskState); } catch {}
  }
}

export function getPendingSideAskState() {
  return pendingSideAskState;
}

export function setPendingSideAskQuote({ quote = '', sourceSessionId = '', anchorMessageId = '' } = {}) {
  pendingSideAskState = {
    quote: normalizeSelectedText(quote),
    sourceSessionId: String(sourceSessionId || ''),
    anchorMessageId: String(anchorMessageId || ''),
    focusTick: pendingSideAskState.focusTick + 1,
  };
  emitPendingSideAsk();
}

export function requestSideAskFocus() {
  pendingSideAskState = {
    ...pendingSideAskState,
    focusTick: pendingSideAskState.focusTick + 1,
  };
  emitPendingSideAsk();
}

export function clearPendingSideAskQuote() {
  if (!pendingSideAskState.quote && !pendingSideAskState.anchorMessageId) return;
  pendingSideAskState = {
    ...pendingSideAskState,
    quote: '',
    anchorMessageId: '',
  };
  emitPendingSideAsk();
}

export function subscribePendingSideAsk(listener) {
  if (typeof listener !== 'function') return () => {};
  sideAskListeners.add(listener);
  return () => sideAskListeners.delete(listener);
}

function isEditableElement(node) {
  const el = node && node.nodeType === 1 ? node : node?.parentElement;
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(el.closest('input, textarea, [contenteditable="true"], .monaco-editor, [data-shine-side-ask-input]'));
}

function readTranscriptSelection() {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return null;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const text = normalizeSelectedText(sel.toString());
  if (!text) return null;

  const anchorNode = sel.anchorNode;
  const focusNode = sel.focusNode;
  if (isEditableElement(anchorNode) || isEditableElement(focusNode)) return null;

  const anchorEl = anchorNode?.nodeType === 1 ? anchorNode : anchorNode?.parentElement;
  const focusEl = focusNode?.nodeType === 1 ? focusNode : focusNode?.parentElement;
  const transcriptA = anchorEl?.closest?.('[data-shine-transcript]');
  const transcriptB = focusEl?.closest?.('[data-shine-transcript]');
  if (!transcriptA || !transcriptB || transcriptA !== transcriptB) return null;

  const range = sel.getRangeAt(0);
  const rects = range.getClientRects ? Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0) : [];
  const rawRect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
  if (!rawRect || (rawRect.width === 0 && rawRect.height === 0)) return null;

  const scopeEl = transcriptA.closest('[data-conversation-scope][data-session-id]');
  const sessionId = scopeEl?.getAttribute('data-session-id') || '';
  const inSecondaryPane = Boolean(transcriptA.closest('[data-shine-split-pane="secondary"]'));
  const msgEl = focusEl?.closest?.('[data-message-id]') || anchorEl?.closest?.('[data-message-id]');
  const anchorMessageId = msgEl?.getAttribute('data-message-id') || '';

  return {
    text,
    sessionId,
    inSecondaryPane,
    anchorMessageId,
    rect: {
      left: rawRect.left,
      right: rawRect.right,
      top: rawRect.top,
      bottom: rawRect.bottom,
      width: rawRect.width,
      height: rawRect.height,
    },
  };
}

export function createSideAskSelectionUI({
  React,
  jsxRuntime,
  createPortal,
  useUIStore,
  useSessionStore,
  activateSessionsMainPane,
  language,
}) {
  const { jsx, jsxs } = jsxRuntime;

  function SelectionAskPopover() {
    const [selState, setSelState] = React.useState(null);
    const pillRef = React.useRef(null);
    const isMac = React.useMemo(() => isMacPlatform(), []);
    const zh = (typeof language === 'function' ? language() : 'zh')?.startsWith?.('zh') !== false;

    const clearDomSelection = React.useCallback(() => {
      try { window.getSelection()?.removeAllRanges?.(); } catch {}
      setSelState(null);
    }, []);

    const handleQuote = React.useCallback((snapshot) => {
      const info = snapshot || readTranscriptSelection();
      if (!info?.text) return false;
      const ss = useSessionStore?.getState?.();
      const targetSessionId = info.sessionId || ss?.selectedSessionId || '';
      if (!targetSessionId) return false;
      const quoted = formatQuotedSelection(info.text);
      if (!quoted) return false;
      useUIStore?.getState?.()?.requestComposerInsert?.(targetSessionId, quoted);
      clearDomSelection();
      return true;
    }, [clearDomSelection]);

    const handleSideAsk = React.useCallback((snapshot) => {
      const info = snapshot || readTranscriptSelection();
      const uiBefore = useUIStore?.getState?.();
      const ssBefore = useSessionStore?.getState?.();
      if (!uiBefore) return false;

      if (typeof activateSessionsMainPane === 'function') {
        activateSessionsMainPane();
      }

      const uiNow = useUIStore.getState();
      const ssNow = useSessionStore.getState();
      const primaryId = (!info?.inSecondaryPane && info?.sessionId)
        ? info.sessionId
        : (ssNow?.selectedSessionId || info?.sessionId || '');

      if (primaryId && ssNow?.selectedSessionId !== primaryId && typeof ssNow?.selectSession === 'function') {
        ssNow.selectSession(primaryId);
      }
      if (uiNow.newSessionEntryActive && primaryId && typeof uiNow.closeNewSessionEntryView === 'function') {
        uiNow.closeNewSessionEntryView();
      }

      // If an active side-ask belonging strictly to THIS primary session is already open,
      // insert the quote right into that ongoing side conversation!
      const currentSec = uiNow.secondarySessionId
        ? (ssNow?.sessions || []).find((s) => s && s.id === uiNow.secondarySessionId)
        : null;
      const secBelongsToPrimary = Boolean(
        uiNow.sessionDisplayMode === 'split-2'
        && currentSec
        && primaryId
        && getSideAskParentId(currentSec) === primaryId
      );

      if (secBelongsToPrimary && info?.text) {
        const quoted = formatQuotedSelection(info.text);
        if (quoted) {
          uiNow.requestComposerInsert?.(currentSec.id, quoted);
        }
        uiNow.setFocusedSplitPane?.('secondary');
        clearDomSelection();
        return true;
      }

      // Open the current session's minimalist "新建侧边提问" pane with the quote attached!
      if (info?.text) {
        if (primaryId) setSideAskSessionForParent(primaryId, null);
        setPendingSideAskQuote({
          quote: info.text,
          sourceSessionId: primaryId,
          anchorMessageId: info.anchorMessageId || '',
        });
        uiNow.setSecondarySessionId?.(null);
      } else {
        const resolved = resolveSecondarySessionForPrimary({
          primarySessionId: primaryId,
          sessions: ssNow?.sessions || [],
          currentSecondaryId: uiNow.secondarySessionId,
        });
        uiNow.setSecondarySessionId?.(resolved);
        if (!resolved) requestSideAskFocus();
      }

      if (primaryId) setSideAskOpenForParent(primaryId, true);
      uiNow.setSessionDisplayMode?.('split-2');
      uiNow.setFocusedSplitPane?.('secondary');
      clearDomSelection();
      return true;
    }, [clearDomSelection]);

    // Per-session side-ask open/close synchronization (permanently mounted in MainPanel).
    // Ensures opening a side-ask in Session A stays scoped strictly to Session A:
    // switching to Session B collapses the side-ask pane unless Session B also opened one,
    // and switching back to Session A restores A's side-ask pane automatically.
    const selectedSessionId = useSessionStore((s) => s.selectedSessionId);
    const sessionsAll = useSessionStore((s) => s.sessions);
    const sessionDisplayMode = useUIStore((s) => s.sessionDisplayMode);
    const secondarySessionId = useUIStore((s) => s.secondarySessionId);
    const newSessionEntryActive = useUIStore((s) => s.newSessionEntryActive);
    const prevSyncRef = React.useRef({ primaryId: undefined, displayMode: undefined });

    React.useEffect(() => {
      const effectivePrimaryId = newSessionEntryActive ? '__new_session__' : (selectedSessionId || '');
      if (effectivePrimaryId && effectivePrimaryId !== '__new_session__' && (!Array.isArray(sessionsAll) || sessionsAll.length === 0)) {
        return;
      }

      const prev = prevSyncRef.current;
      const uiNow = useUIStore?.getState?.();
      if (!uiNow) return;

      // Case 1: Same primary session, user toggled display mode (副栏 / × / Ctrl+Shift+S / Ctrl+E).
      if (prev.primaryId !== undefined && prev.primaryId === effectivePrimaryId) {
        if (prev.displayMode !== sessionDisplayMode) {
          prevSyncRef.current = { primaryId: effectivePrimaryId, displayMode: sessionDisplayMode };
          if (effectivePrimaryId) {
            if (sessionDisplayMode === 'split-2') {
              setSideAskOpenForParent(effectivePrimaryId, true);
            } else if (sessionDisplayMode === 'single') {
              setSideAskOpenForParent(effectivePrimaryId, false);
            }
          }
        }
        return;
      }

      // Case 2: Initial hydration or switched to a different main session (or New Session entry).
      const pendingNow = getPendingSideAskState();
      const hasPendingQuoteForPrimary = Boolean(
        pendingNow.quote
        && effectivePrimaryId
        && effectivePrimaryId !== '__new_session__'
        && (!pendingNow.sourceSessionId || pendingNow.sourceSessionId === effectivePrimaryId)
      );
      if (
        prev.primaryId !== undefined
        && prev.primaryId !== effectivePrimaryId
        && pendingNow.sourceSessionId
        && pendingNow.sourceSessionId !== effectivePrimaryId
      ) {
        clearPendingSideAskQuote();
      }

      const decision = computePerSessionSplitSync({
        primarySessionId: effectivePrimaryId,
        sessions: sessionsAll,
        currentDisplayMode: sessionDisplayMode,
        currentSecondaryId: secondarySessionId,
        hasPendingQuoteForPrimary,
      });

      prevSyncRef.current = { primaryId: effectivePrimaryId, displayMode: decision.displayMode };

      if (decision.action === 'close') {
        if (secondarySessionId !== null) uiNow.setSecondarySessionId?.(null);
        if (sessionDisplayMode !== 'single') uiNow.setSessionDisplayMode?.('single');
      } else if (decision.action === 'open') {
        if (secondarySessionId !== decision.secondarySessionId) {
          uiNow.setSecondarySessionId?.(decision.secondarySessionId);
        }
        if (sessionDisplayMode !== 'split-2') {
          uiNow.setSessionDisplayMode?.('split-2');
        }
      }
    }, [selectedSessionId, sessionsAll, sessionDisplayMode, secondarySessionId, newSessionEntryActive]);

    React.useEffect(() => {
      let timer = null;
      const syncSelection = () => {
        const next = readTranscriptSelection();
        if (!next) {
          setSelState(null);
          return;
        }
        const pos = computeSelectionPopoverPosition(next.rect, {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        setSelState({ ...next, ...pos });
      };

      const scheduleSync = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(syncSelection, 30);
      };

      const onMouseUp = (ev) => {
        if (pillRef.current?.contains(ev.target)) return;
        scheduleSync();
      };

      const onMouseDown = (ev) => {
        if (pillRef.current?.contains(ev.target)) return;
        setSelState(null);
      };

      const onScrollOrResize = () => {
        setSelState(null);
      };

      const onKeyUp = (ev) => {
        if (ev.key === 'Shift' || ev.key.startsWith('Arrow')) {
          scheduleSync();
        }
      };

      const onKeyDown = (ev) => {
        if (ev.key === 'Escape') {
          setSelState(null);
          return;
        }
        const mod = isMac ? ev.metaKey : ev.ctrlKey;
        if (!mod || ev.shiftKey || ev.altKey) return;
        const k = String(ev.key || '').toLowerCase();
        if (k !== 'l' && k !== 'e') return;
        if (isEditableElement(ev.target)) return;

        const live = readTranscriptSelection();
        if (k === 'l') {
          if (!live) return;
          ev.preventDefault();
          ev.stopPropagation();
          handleQuote(live);
          return;
        }
        if (k === 'e') {
          ev.preventDefault();
          ev.stopPropagation();
          handleSideAsk(live);
        }
      };

      document.addEventListener('mouseup', onMouseUp, true);
      document.addEventListener('mousedown', onMouseDown, true);
      document.addEventListener('keyup', onKeyUp, true);
      document.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('scroll', onScrollOrResize, true);
      window.addEventListener('resize', onScrollOrResize);
      return () => {
        if (timer) clearTimeout(timer);
        document.removeEventListener('mouseup', onMouseUp, true);
        document.removeEventListener('mousedown', onMouseDown, true);
        document.removeEventListener('keyup', onKeyUp, true);
        document.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('scroll', onScrollOrResize, true);
        window.removeEventListener('resize', onScrollOrResize);
      };
    }, [handleQuote, handleSideAsk, isMac]);

    if (!selState) return null;

    const modLabel = isMac ? '⌘' : 'Ctrl+';
    const node = jsxs('div', {
      ref: pillRef,
      role: 'toolbar',
      'aria-label': zh ? '划词操作' : 'Selection actions',
      'data-shine-selection-pill': 'true',
      className: 'shine-selection-pill',
      style: {
        position: 'fixed',
        left: `${selState.left}px`,
        top: `${selState.top}px`,
      },
      onMouseDown: (ev) => ev.preventDefault(),
      children: [
        jsxs('button', {
          type: 'button',
          'data-shine-sel-quote': 'true',
          className: 'shine-selection-pill-btn',
          onClick: () => handleQuote(selState),
          children: [
            jsx('span', { className: 'shine-selection-pill-label', children: zh ? '引用' : 'Quote' }),
            jsx('span', { className: 'shine-selection-pill-kbd', children: `${modLabel}L` }),
          ],
        }),
        jsx('span', { className: 'shine-selection-pill-sep', 'aria-hidden': true }),
        jsxs('button', {
          type: 'button',
          'data-shine-sel-side-ask': 'true',
          className: 'shine-selection-pill-btn',
          onClick: () => handleSideAsk(selState),
          children: [
            jsx('span', { className: 'shine-selection-pill-label', children: zh ? '侧边提问' : 'Side ask' }),
            jsx('span', { className: 'shine-selection-pill-kbd', children: `${modLabel}E` }),
          ],
        }),
      ],
    });

    return typeof createPortal === 'function' && typeof document !== 'undefined' && document.body
      ? createPortal(node, document.body)
      : node;
  }

  return { SelectionAskPopover };
}
