// Enhanced Split Pane ("副栏 / 当前会话侧边提问") helpers and UI components.
// Scopes side questions directly to the active main conversation with automatic
// live context inheritance, hidden from top-level sidebar clutter.

import { resolveSendShortcutAction } from './dev-composer-send-mode.mjs';
import {
  getPendingSideAskState,
  clearPendingSideAskQuote,
  subscribePendingSideAsk,
  isMacPlatform,
  isSideAskSession,
  setSideAskOpenForParent,
  resolveSecondarySessionForPrimary,
} from './dev-side-ask.mjs';

const SIDE_CHAT_CONTEXT_MARKER = '这是从主会话';

export function pickSecondaryCandidates(sessions = [], primarySessionId = null, options = {}) {
  const limit = Number.isFinite(options.limit) ? options.limit : 8;
  const exclude = new Set([primarySessionId, options.secondarySessionId].filter(Boolean));
  const isPrototype = typeof options.isPrototype === 'function' ? options.isPrototype : () => false;
  const rank = (status) => {
    if (status === 'running') return 0;
    if (status === 'waiting_input') return 1;
    if (status === 'idle') return 2;
    if (status === 'completed') return 3;
    return 4;
  };
  return (Array.isArray(sessions) ? sessions : [])
    .filter((s) => s && s.id && !exclude.has(s.id) && s.status !== 'terminated' && !isPrototype(s) && !isSideAskSession(s))
    .sort((a, b) => {
      const ra = rank(a.status);
      const rb = rank(b.status);
      if (ra !== rb) return ra - rb;
      const ta = Date.parse(b.lastActiveAt || b.updatedAt || b.startedAt || 0) || 0;
      const tb = Date.parse(a.lastActiveAt || a.updatedAt || a.startedAt || 0) || 0;
      return ta - tb;
    })
    .slice(0, limit);
}

export function extractLatestAssistantSummary(messages = [], options = {}) {
  const maxChars = Number.isFinite(options.maxChars) ? options.maxChars : 1800;
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!m || m.role !== 'assistant' || m.isThinking || m.fileChange) continue;
    const raw = typeof m.content === 'string' ? m.content.trim() : '';
    if (!raw) continue;
    const cleaned = raw.replace(/<!--\s*goal_progress[\s\S]*?-->/gi, '').trim();
    if (!cleaned) continue;
    return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars).trimEnd()}\n…` : cleaned;
  }
  return '';
}

export function formatSideChatHandoffText({ sourceName = '', summary = '', zh = true }) {
  const body = String(summary || '').trim();
  if (!body) return '';
  const title = sourceName ? (zh ? `「${sourceName}」` : `"${sourceName}"`) : (zh ? '副栏对话' : 'side chat');
  return zh
    ? `【来自副栏${title}的结论】\n${body}\n\n请结合以上结论继续处理当前主线任务：`
    : `[Conclusion from side chat ${title}]\n${body}\n\nContinue the primary task using the notes above:`;
}

export function detectSideChatSourceInfo(session) {
  const meta = session?.config?.metadata;
  if (meta && typeof meta === 'object' && meta.sideAsk && meta.sideAskParentSessionId) {
    return {
      hasContext: true,
      sourceName: String(meta.sideAskParentName || ''),
      sourceId: String(meta.sideAskParentSessionId || ''),
    };
  }
  const prompt = session?.config?.systemPromptAppend;
  if (typeof prompt !== 'string' || !prompt.includes(SIDE_CHAT_CONTEXT_MARKER)) return null;
  const match = prompt.match(/这是从主会话\s*(?:「([^」]+)」)?（ID:\s*([^）]+)）打开的侧边聊天/);
  if (!match) return { hasContext: true, sourceName: '', sourceId: '' };
  return { hasContext: true, sourceName: match[1] || '', sourceId: match[2] || '' };
}

export function invokeContextSideChat() {
  const fn = typeof window !== 'undefined' ? window.__shineNewSideChat : undefined;
  if (typeof fn === 'function') {
    fn();
    return true;
  }
  return false;
}

export function toggleSplitPaneState({ uiState, sessionState, openSideChat }) {
  if (!uiState) return 'noop';
  const primaryId = uiState.newSessionEntryActive ? '__new_session__' : (sessionState?.selectedSessionId || '');
  if (uiState.sessionDisplayMode === 'split-2') {
    if (primaryId) setSideAskOpenForParent(primaryId, false);
    uiState.setSecondarySessionId(null);
    uiState.setSessionDisplayMode('single');
    return 'closed';
  }
  const hasPrimary = Boolean(sessionState?.selectedSessionId);
  if (uiState.newSessionEntryActive && hasPrimary && typeof uiState.closeNewSessionEntryView === 'function') {
    uiState.closeNewSessionEntryView();
  }
  const activePrimaryId = sessionState?.selectedSessionId || (uiState.newSessionEntryActive ? '__new_session__' : '');
  if (activePrimaryId) {
    setSideAskOpenForParent(activePrimaryId, true);
    if (activePrimaryId !== '__new_session__' && typeof uiState.setSecondarySessionId === 'function') {
      const resolved = resolveSecondarySessionForPrimary({
        primarySessionId: activePrimaryId,
        sessions: sessionState?.sessions || [],
        currentSecondaryId: uiState.secondarySessionId,
      });
      uiState.setSecondarySessionId(resolved);
    }
  }
  uiState.setSessionDisplayMode('split-2');
  uiState.setFocusedSplitPane('secondary');
  if (optionsShouldAutoAttach(uiState, sessionState) && typeof openSideChat === 'function') {
    return 'opened-empty';
  }
  return 'opened-empty';
}

function optionsShouldAutoAttach() {
  return false;
}

function renderSideAskIcon(jsx, jsxs) {
  return jsxs('svg', {
    width: 24,
    height: 24,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    className: 'shine-side-ask-icon',
    children: [
      jsx('path', { d: 'M12 18H6l-3 3V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5' }),
      jsx('path', { d: 'M8 9h8' }),
      jsx('path', { d: 'M8 13h4' }),
      jsx('path', { d: 'M18 14v6' }),
      jsx('path', { d: 'M15 17h6' }),
    ],
  });
}

function renderSendArrowIcon(jsx, jsxs) {
  return jsxs('svg', {
    width: 14,
    height: 14,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    children: [
      jsx('path', { d: 'M12 19V5' }),
      jsx('path', { d: 'm5 12 7-7 7 7' }),
    ],
  });
}

function renderPlusIcon(jsx, jsxs, size = 13) {
  return jsxs('svg', {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round',
    'aria-hidden': true,
    children: [
      jsx('path', { d: 'M12 5v14' }),
      jsx('path', { d: 'M5 12h14' }),
    ],
  });
}

export function createSplitPaneUI({ React, jsxRuntime, icons }) {
  const { jsx, jsxs } = jsxRuntime;

  function SplitEmptyWorkspace({
    zh,
    primarySession,
    primaryMessageCount = 0,
    onSubmitSideQuestion,
    canCreateContextSideChat,
    useCtrlEnter = false,
  }) {
    const [text, setText] = React.useState('');
    const [submitting, setSubmitting] = React.useState(false);
    const [pending, setPending] = React.useState(() => getPendingSideAskState());
    const textareaRef = React.useRef(null);
    const isMac = React.useMemo(() => isMacPlatform(), []);

    React.useEffect(() => subscribePendingSideAsk((next) => setPending(next)), []);

    React.useEffect(() => {
      const id = requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
      return () => cancelAnimationFrame(id);
    }, [pending.focusTick, primarySession?.id]);

    React.useEffect(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${Math.min(160, Math.max(40, el.scrollHeight))}px`;
    }, [text]);

    // Only show a pending quote if it belongs to the currently active primary session.
    const quoteMatchesPrimary = !pending.sourceSessionId
      || !primarySession?.id
      || pending.sourceSessionId === primarySession.id;
    const quoteText = quoteMatchesPrimary ? (pending.quote || '') : '';
    const canSend = !submitting && (Boolean(text.trim()) || Boolean(quoteText));

    const handleSend = async () => {
      if (!canSend || typeof onSubmitSideQuestion !== 'function') return;
      const question = text.trim();
      const quote = quoteText;
      const anchorMessageId = quoteMatchesPrimary ? (pending.anchorMessageId || '') : '';
      setSubmitting(true);
      try {
        const ok = await onSubmitSideQuestion({
          question,
          quote,
          anchorMessageId,
          syncContext: Boolean(canCreateContextSideChat),
        });
        if (ok !== false) {
          setText('');
          clearPendingSideAskQuote();
        }
      } finally {
        setSubmitting(false);
      }
    };

    const handleKeyDown = (ev) => {
      const action = resolveSendShortcutAction({
        key: ev.key,
        shiftKey: ev.shiftKey,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
        altKey: ev.altKey,
        isComposing: ev.nativeEvent?.isComposing || ev.isComposing || ev.keyCode === 229,
        useCtrlEnter: Boolean(useCtrlEnter),
      });
      if (action === 'send') {
        ev.preventDefault();
        void handleSend();
      }
    };

    const sendHint = useCtrlEnter
      ? (isMac ? '⌘+Enter 发送' : 'Ctrl+Enter 发送')
      : (zh ? 'Enter 发送，Shift+Enter 换行' : 'Enter to send, Shift+Enter for newline');
    const primaryTitle = primarySession?.name || primarySession?.config?.name || '';
    const shortPrimaryTitle = primaryTitle.length > 18 ? `${primaryTitle.slice(0, 17)}…` : primaryTitle;

    return jsxs('div', {
      'data-shine-split-empty': 'true',
      className: 'shine-side-ask-empty',
      children: [
        jsxs('div', {
          className: 'shine-side-ask-canvas',
          children: [
            renderSideAskIcon(jsx, jsxs),
            jsx('p', {
              className: 'shine-side-ask-hint',
              children: zh
                ? '在不打断主对话的情况下提出侧边问题'
                : 'Ask a side question without interrupting the main conversation',
            }),
            canCreateContextSideChat && jsx('div', {
              className: 'shine-side-ask-scope-sub',
              'data-shine-side-ask-scope': primarySession?.id || 'current',
              title: primaryTitle
                ? (zh ? `已自动关联主会话「${primaryTitle}」的实时上下文` : `Bound to current session "${primaryTitle}"`)
                : '',
              children: shortPrimaryTitle
                ? (zh ? `已携带「${shortPrimaryTitle}」上下文` : `Context from "${shortPrimaryTitle}"`)
                : (zh ? '已自动携带当前会话上下文' : 'Carries current session context'),
            }),
          ],
        }),
        jsxs('div', {
          className: 'shine-side-ask-composer-wrap',
          children: [
            quoteText && jsxs('div', {
              className: 'shine-side-ask-quote',
              'data-shine-side-ask-quote': 'true',
              children: [
                jsx('span', { className: 'shine-side-ask-quote-bar', 'aria-hidden': true }),
                jsx('span', {
                  className: 'shine-side-ask-quote-text',
                  title: quoteText,
                  children: quoteText,
                }),
                jsx('button', {
                  type: 'button',
                  className: 'shine-side-ask-quote-clear',
                  'aria-label': zh ? '移除引用' : 'Remove quote',
                  onClick: () => clearPendingSideAskQuote(),
                  children: jsx(icons.CloseIcon, { size: 11 }),
                }),
              ],
            }),
            jsxs('div', {
              className: 'shine-side-ask-composer',
              children: [
                jsx('textarea', {
                  ref: textareaRef,
                  rows: 1,
                  value: text,
                  disabled: submitting,
                  'data-shine-side-ask-input': 'true',
                  className: 'shine-side-ask-textarea',
                  placeholder: zh
                    ? (quoteText ? '针对这段引用提问…' : '基于当前会话提出侧边问题…')
                    : (quoteText ? 'Ask about the quoted text…' : 'Ask a side question about this session…'),
                  onChange: (ev) => setText(ev.target.value),
                  onKeyDown: handleKeyDown,
                }),
                jsxs('div', {
                  className: 'shine-side-ask-footer',
                  children: [
                    jsxs('div', {
                      className: 'shine-side-ask-footer-left',
                      children: [
                        canCreateContextSideChat && jsxs('span', {
                          className: 'shine-side-ask-context-badge',
                          'data-shine-side-ask-context-bound': 'true',
                          title: primaryTitle
                            ? (zh
                              ? `发送时自动携带当前会话「${primaryTitle}」的对话记录、改动文件与工具状态`
                              : `Automatically includes live context from "${primaryTitle}"`)
                            : (zh ? '自动携带当前会话实时上下文' : 'Includes current session context'),
                          children: [
                            jsx('span', { className: 'shine-side-ask-context-dot', 'aria-hidden': true }),
                            jsx('span', {
                              children: primaryMessageCount > 0
                                ? (zh ? `当前会话上下文 · ${primaryMessageCount} 条` : `Session context · ${primaryMessageCount}`)
                                : (zh ? '当前会话上下文' : 'Current session context'),
                            }),
                          ],
                        }),
                        jsx('span', { className: 'shine-side-ask-kbd-hint', children: sendHint }),
                      ],
                    }),
                    jsx('button', {
                      type: 'button',
                      'data-shine-side-ask-send': 'true',
                      disabled: !canSend,
                      onClick: () => void handleSend(),
                      className: 'shine-side-ask-send-btn',
                      title: sendHint,
                      'aria-label': zh ? '发送侧边提问' : 'Send side question',
                      children: submitting
                        ? jsx('span', { className: 'shine-side-ask-spinner', 'aria-hidden': true })
                        : renderSendArrowIcon(jsx, jsxs),
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    });
  }

  function SecondaryHeaderToolbar({
    zh,
    secondarySession,
    primarySessionId,
    sessionSideAsks = [],
    candidates = [],
    canSendToPrimary,
    onSendToPrimary,
    onSelectSession,
    onNewSideQuestion,
    onCreateContextSideChat,
    canCreateContextSideChat,
    onSwapPosition,
    onSwapWithPrimary,
    onCloseSecondary,
    labels,
  }) {
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [sentFeedback, setSentFeedback] = React.useState(false);
    const menuRef = React.useRef(null);
    const contextInfo = detectSideChatSourceInfo(secondarySession);
    const matchesCurrentPrimary = Boolean(
      contextInfo && (!contextInfo.sourceId || !primarySessionId || contextInfo.sourceId === primarySessionId)
    );

    React.useEffect(() => {
      if (!menuOpen) return;
      const onDown = (event) => {
        if (menuRef.current && !menuRef.current.contains(event.target)) setMenuOpen(false);
      };
      const onKey = (event) => {
        if (event.key === 'Escape') setMenuOpen(false);
      };
      document.addEventListener('mousedown', onDown);
      document.addEventListener('keydown', onKey);
      return () => {
        document.removeEventListener('mousedown', onDown);
        document.removeEventListener('keydown', onKey);
      };
    }, [menuOpen]);

    const handleSendBack = () => {
      const ok = onSendToPrimary?.();
      if (!ok) return;
      setSentFeedback(true);
      setTimeout(() => setSentFeedback(false), 1600);
    };

    const otherSideAsks = (Array.isArray(sessionSideAsks) ? sessionSideAsks : []).filter(
      (s) => s && s.id && s.id !== secondarySession?.id
    );

    return jsxs('div', {
      'data-shine-split-toolbar': 'true',
      className: 'shine-split-toolbar',
      children: [
        matchesCurrentPrimary && jsx('span', {
          'data-shine-split-context-pill': 'true',
          className: 'shine-split-context-pill',
          title: contextInfo.sourceName
            ? (zh ? `已关联当前会话「${contextInfo.sourceName}」上下文` : `Bound to "${contextInfo.sourceName}" context`)
            : (zh ? '已关联当前会话上下文' : 'Current session context'),
          children: zh ? '当前会话上下文' : 'Session context',
        }),
        secondarySession && primarySessionId && primarySessionId !== secondarySession.id && jsx('button', {
          type: 'button',
          'data-shine-split-handoff': 'true',
          disabled: !canSendToPrimary,
          onClick: handleSendBack,
          className: `shine-split-handoff-btn ${sentFeedback ? 'is-sent' : ''}`,
          title: canSendToPrimary
            ? (zh ? '把侧边提问最新结论插入主对话输入框' : 'Insert latest side-ask reply into main composer')
            : (zh ? '侧边产生 AI 回复后，可一键送回主对话' : 'Available once side ask has a reply'),
          children: sentFeedback
            ? (zh ? '已送入主栏' : 'Inserted')
            : (zh ? '送入主栏' : 'To main'),
        }),
        secondarySession && typeof onNewSideQuestion === 'function' && jsx('button', {
          type: 'button',
          'data-shine-split-new-ask': 'true',
          onClick: onNewSideQuestion,
          className: 'shine-split-icon-btn',
          title: zh ? '新建侧边提问' : 'New side question',
          'aria-label': zh ? '新建侧边提问' : 'New side question',
          children: renderPlusIcon(jsx, jsxs, 13),
        }),
        jsxs('div', {
          ref: menuRef,
          className: 'relative',
          children: [
            jsx('button', {
              type: 'button',
              'data-shine-split-switcher': 'true',
              'aria-expanded': menuOpen,
              onClick: () => setMenuOpen((v) => !v),
              className: 'shine-split-switch-btn',
              title: zh ? '切换本会话历史侧边提问或对照其他会话' : 'Switch side question or compare session',
              children: otherSideAsks.length > 0 ? (zh ? `历史 (${otherSideAsks.length})` : `History (${otherSideAsks.length})`) : (zh ? '切换' : 'Switch'),
            }),
            menuOpen && jsxs('div', {
              'data-shine-split-switcher-menu': 'true',
              className: 'shine-split-switcher-menu',
              children: [
                typeof onNewSideQuestion === 'function'
                  ? jsx('button', {
                    type: 'button',
                    className: 'shine-split-menu-item is-accent',
                    onClick: () => {
                      setMenuOpen(false);
                      onNewSideQuestion();
                    },
                    children: zh ? '+ 新建侧边提问' : '+ New side question',
                  })
                  : (canCreateContextSideChat && jsx('button', {
                    type: 'button',
                    className: 'shine-split-menu-item is-accent',
                    onClick: () => {
                      setMenuOpen(false);
                      void onCreateContextSideChat?.();
                    },
                    children: zh ? '+ 基于主会话新开侧边聊天' : '+ New side chat with context',
                  })),
                otherSideAsks.length > 0 && jsxs(React.Fragment, {
                  children: [
                    jsx('div', { className: 'shine-split-menu-sep' }),
                    jsx('div', {
                      className: 'shine-split-menu-heading',
                      children: zh ? '本会话的侧边提问' : 'Side questions for this session',
                    }),
                    otherSideAsks.slice(0, 8).map((item) => {
                      const name = item.name || item.config?.name || (zh ? '侧边提问' : 'Side question');
                      return jsx('button', {
                        type: 'button',
                        'data-shine-split-pick-side': item.id,
                        className: 'shine-split-menu-item',
                        onClick: () => {
                          setMenuOpen(false);
                          onSelectSession(item.id);
                        },
                        title: name,
                        children: name,
                      }, item.id);
                    }),
                  ],
                }),
                candidates.length > 0 && jsxs(React.Fragment, {
                  children: [
                    jsx('div', { className: 'shine-split-menu-sep' }),
                    jsx('div', {
                      className: 'shine-split-menu-heading',
                      children: zh ? '并排对照其他会话' : 'Compare other sessions',
                    }),
                    candidates.map((item) => {
                      const name = item.name || item.config?.name || (zh ? '未命名会话' : 'Untitled');
                      return jsx('button', {
                        type: 'button',
                        className: 'shine-split-menu-item',
                        onClick: () => {
                          setMenuOpen(false);
                          onSelectSession(item.id);
                        },
                        title: name,
                        children: name,
                      }, item.id);
                    }),
                  ],
                }),
                otherSideAsks.length === 0 && candidates.length === 0 && jsx('div', {
                  className: 'shine-split-menu-empty',
                  children: zh ? '暂无其他可切换记录' : 'No other threads yet',
                }),
              ],
            }),
          ],
        }),
        jsx('button', {
          type: 'button',
          onClick: onSwapPosition,
          className: 'shine-split-icon-btn',
          title: labels.swapPosition,
          'aria-label': labels.swapPosition,
          children: jsx(icons.FlipHorizontal, { size: 13 }),
        }),
        secondarySession && !isSideAskSession(secondarySession) && jsx('button', {
          type: 'button',
          onClick: onSwapWithPrimary,
          className: 'shine-split-icon-btn',
          title: labels.swapWithPrimary,
          'aria-label': labels.swapWithPrimary,
          disabled: !primarySessionId || primarySessionId === secondarySession.id,
          children: jsx(icons.ArrowLeftRight, { size: 13 }),
        }),
        jsx('button', {
          type: 'button',
          onClick: onCloseSecondary,
          className: 'shine-split-icon-btn is-danger',
          title: labels.closeSecondary,
          'aria-label': labels.closeSecondary,
          children: jsx(icons.CloseIcon, { size: 13 }),
        }),
      ],
    });
  }

  return { SplitEmptyWorkspace, SecondaryHeaderToolbar };
}
