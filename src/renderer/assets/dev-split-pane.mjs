// Enhanced Split Pane ("副栏") helpers and UI components.
// Makes the secondary pane actually useful: quick session picker, context-aware
// side-chat launch without spawning junk sessions on toggle, and one-click
// "Send conclusion to primary composer" handoff.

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
    .filter((s) => s && s.id && !exclude.has(s.id) && s.status !== 'terminated' && !isPrototype(s))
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
  if (uiState.sessionDisplayMode === 'split-2') {
    uiState.setSecondarySessionId(null);
    uiState.setSessionDisplayMode('single');
    return 'closed';
  }
  const hasPrimary = Boolean(sessionState?.selectedSessionId);
  if (uiState.newSessionEntryActive && hasPrimary && typeof uiState.closeNewSessionEntryView === 'function') {
    uiState.closeNewSessionEntryView();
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

export function createSplitPaneUI({ React, jsxRuntime, icons }) {
  const { jsx, jsxs } = jsxRuntime;

  function SplitEmptyWorkspace({
    zh,
    primarySession,
    candidates,
    onSelectSession,
    onCreateContextSideChat,
    onCreateBlankSideChat,
    canCreateContextSideChat,
  }) {
    const [creating, setCreating] = React.useState(null);

    const runCreate = async (mode, fn) => {
      if (creating || typeof fn !== 'function') return;
      setCreating(mode);
      try {
        await fn();
      } finally {
        setCreating(null);
      }
    };

    const primaryTitle = primarySession?.name || primarySession?.config?.name || '';

    return jsxs('div', {
      'data-shine-split-empty': 'true',
      className: 'shine-split-empty',
      children: [
        jsxs('div', {
          className: 'shine-split-empty-hero',
          children: [
            jsx('div', {
              className: 'shine-split-empty-badge',
              children: jsx(icons.SplitSideChatIcon, { size: 18, active: true }),
            }),
            jsx('h3', {
              className: 'shine-split-empty-title',
              children: zh ? '并排副栏' : 'Side-by-side Pane',
            }),
            jsx('p', {
              className: 'shine-split-empty-desc',
              children: zh
                ? '用来对照另一个会话、临时查资料或推演方案，不打断左侧主线。'
                : 'Compare another session or brainstorm in parallel without interrupting the main thread.',
            }),
          ],
        }),
        jsxs('div', {
          className: 'shine-split-empty-actions',
          children: [
            canCreateContextSideChat && jsxs('button', {
              type: 'button',
              'data-shine-split-start-context': 'true',
              disabled: Boolean(creating),
              onClick: () => void runCreate('context', onCreateContextSideChat),
              className: 'shine-split-action-primary',
              children: [
                jsx('span', {
                  className: 'shine-split-action-title',
                  children: creating === 'context'
                    ? (zh ? '正在准备侧边聊天…' : 'Opening side chat…')
                    : (zh ? '带主会话上下文开侧边聊天' : 'Start side chat with main context'),
                }),
                jsx('span', {
                  className: 'shine-split-action-sub',
                  children: primaryTitle
                    ? (zh ? `自动同步「${primaryTitle}」的背景，结论可一键送回主栏` : `Syncs context from "${primaryTitle}" and hands off notes back`)
                    : (zh ? '自动同步当前会话背景，不污染主线历史' : 'Inherits current context without polluting main history'),
                }),
              ],
            }),
            jsxs('button', {
              type: 'button',
              'data-shine-split-start-blank': 'true',
              disabled: Boolean(creating),
              onClick: () => void runCreate('blank', onCreateBlankSideChat),
              className: 'shine-split-action-secondary',
              children: [
                jsx('span', {
                  className: 'shine-split-action-title',
                  children: creating === 'blank'
                    ? (zh ? '正在新建对照会话…' : 'Creating conversation…')
                    : (zh ? '开启空白对照会话' : 'Start fresh parallel chat'),
                }),
                jsx('span', {
                  className: 'shine-split-action-sub',
                  children: zh ? '独立空白对话，适合临时查命令或对比思路' : 'Clean independent thread for quick lookups',
                }),
              ],
            }),
          ],
        }),
        candidates.length > 0 && jsxs('div', {
          className: 'shine-split-picker-section',
          children: [
            jsx('div', {
              className: 'shine-split-picker-heading',
              children: zh ? '或直接选择已有会话并排查看' : 'Or open an existing session here',
            }),
            jsx('div', {
              className: 'shine-split-picker-list',
              children: candidates.map((item) => {
                const name = item.name || item.config?.name || (zh ? '未命名会话' : 'Untitled');
                const running = item.status === 'running';
                const waiting = item.status === 'waiting_input';
                return jsxs('button', {
                  type: 'button',
                  'data-shine-split-pick-session': item.id,
                  onClick: () => onSelectSession(item.id),
                  className: 'shine-split-picker-item',
                  children: [
                    jsx('span', {
                      className: `shine-split-picker-dot ${running ? 'is-running' : waiting ? 'is-waiting' : ''}`,
                      'aria-hidden': true,
                    }),
                    jsx('span', { className: 'shine-split-picker-name', title: name, children: name }),
                    jsx('span', {
                      className: 'shine-split-picker-meta',
                      children: running ? (zh ? '运行中' : 'Running') : waiting ? (zh ? '等待输入' : 'Waiting') : '',
                    }),
                  ],
                }, item.id);
              }),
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
    candidates,
    canSendToPrimary,
    onSendToPrimary,
    onSelectSession,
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

    return jsxs('div', {
      'data-shine-split-toolbar': 'true',
      className: 'shine-split-toolbar',
      children: [
        contextInfo && jsx('span', {
          'data-shine-split-context-pill': 'true',
          className: 'shine-split-context-pill',
          title: contextInfo.sourceName
            ? (zh ? `已继承主会话「${contextInfo.sourceName}」上下文` : `Synced context from "${contextInfo.sourceName}"`)
            : (zh ? '已继承主会话上下文' : 'Synced main session context'),
          children: zh ? '已同步主线' : 'Context synced',
        }),
        secondarySession && primarySessionId && primarySessionId !== secondarySession.id && jsx('button', {
          type: 'button',
          'data-shine-split-handoff': 'true',
          disabled: !canSendToPrimary,
          onClick: handleSendBack,
          className: `shine-split-handoff-btn ${sentFeedback ? 'is-sent' : ''}`,
          title: canSendToPrimary
            ? (zh ? '把副栏最新 AI 结论插入主栏输入框' : 'Insert latest side-chat reply into primary composer')
            : (zh ? '副栏产生 AI 回复后，可一键送回主栏' : 'Available once side chat has an assistant reply'),
          children: sentFeedback
            ? (zh ? '已送入主栏' : 'Inserted')
            : (zh ? '送入主栏' : 'To main'),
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
              title: zh ? '切换副栏会话或新建侧边聊天' : 'Switch secondary session',
              children: zh ? '切换' : 'Switch',
            }),
            menuOpen && jsxs('div', {
              'data-shine-split-switcher-menu': 'true',
              className: 'shine-split-switcher-menu',
              children: [
                canCreateContextSideChat && jsx('button', {
                  type: 'button',
                  className: 'shine-split-menu-item is-accent',
                  onClick: () => {
                    setMenuOpen(false);
                    void onCreateContextSideChat?.();
                  },
                  children: zh ? '+ 基于主会话新开侧边聊天' : '+ New side chat with context',
                }),
                candidates.length > 0 && jsx('div', { className: 'shine-split-menu-sep' }),
                candidates.length === 0
                  ? jsx('div', {
                    className: 'shine-split-menu-empty',
                    children: zh ? '暂无其他可切换会话' : 'No other sessions',
                  })
                  : candidates.map((item) => {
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
        secondarySession && jsx('button', {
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
