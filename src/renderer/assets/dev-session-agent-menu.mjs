export function createSessionAgentMenu({ React, jsx, jsxs, createPortal, store, filterAgents, openChild, statusLabel, useTranslation, Users, ChevronDown, ChevronRight }) {
  return React.memo(function SessionAgentMenu({ sessionId }) {
    const { t, i18n } = useTranslation('conversationConversationAgentStatusBar');
    const rawAgents = store(state => state.agents[sessionId]);
    const agents = React.useMemo(() => filterAgents(rawAgents), [rawAgents]);
    const [position, setPosition] = React.useState(null);
    const trigger = React.useRef(null);
    const panel = React.useRef(null);
    const panelId = React.useId();
    const open = position !== null && agents.length > 0;

    function toggle() {
      if (open) {
        setPosition(null);
        return;
      }
      const anchor = trigger.current.getBoundingClientRect();
      const width = Math.min(360, window.innerWidth - 16);
      const top = anchor.bottom + 6;
      setPosition({ top, width, left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)), maxHeight: Math.min(440, window.innerHeight - top - 8) });
    }

    React.useEffect(() => {
      if (!open) return;
      panel.current?.focus();
      function onPointer(event) {
        if (!trigger.current?.contains(event.target) && !panel.current?.contains(event.target)) setPosition(null);
      }
      function onFocus(event) {
        if (!trigger.current?.contains(event.target) && !panel.current?.contains(event.target)) setPosition(null);
      }
      function onKey(event) {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        setPosition(null);
        trigger.current?.focus();
      }
      const onResize = () => setPosition(null);
      document.addEventListener('pointerdown', onPointer);
      document.addEventListener('focusin', onFocus);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('resize', onResize);
      return () => {
        document.removeEventListener('pointerdown', onPointer);
        document.removeEventListener('focusin', onFocus);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('resize', onResize);
      };
    }, [open]);
    React.useEffect(() => {
      if (!agents.length) setPosition(null);
    }, [agents.length]);

    if (!agents.length) return null;
    const chinese = (i18n.resolvedLanguage || i18n.language || '').startsWith('zh');
    const kind = chinese ? '个子智能体' : agents.length === 1 ? 'subagent' : 'subagents';
    const label = `${agents.length} ${kind}`;
    return jsxs('div', {
      className: 'shine-agent-menu',
      children: [
        jsxs('button', {
          ref: trigger, type: 'button', className: 'shine-agent-trigger',
          'data-shine-agent-trigger': '', 'aria-expanded': open, 'aria-controls': open ? panelId : undefined,
          'aria-label': label, title: label, onClick: toggle,
          children: [jsx(Users, { size: 14, 'aria-hidden': true }), jsx('span', { className: 'shine-agent-count', children: agents.length }), jsx('span', {
            className: 'shine-agent-label', children: kind
          }), jsx(ChevronDown, { size: 12, 'aria-hidden': true })]
        }),
        open && createPortal(jsx('div', {
          id: panelId, ref: panel, tabIndex: -1, role: 'region', 'aria-label': label,
          className: 'shine-agent-list', 'data-shine-agent-list': '', style: position,
          // A portal still bubbles React events through the parent session panel.
          onClick: event => event.stopPropagation(),
          children: agents.map(agent => {
            const name = agent.name?.trim() || t('agent.unnamed');
            const detail = agent.status === 'failed'
              ? agent.failureSummary?.trim() || agent.failureReason?.trim()
              : agent.prompt?.split('\n').map(line => line.trim()).find(Boolean);
            return jsxs('button', {
              type: 'button', className: 'shine-agent-row', 'data-agent-status': agent.status, 'data-agent-child': agent.childSessionId || undefined,
              disabled: !agent.childSessionId, title: detail || name,
              onClick: () => { setPosition(null); openChild(agent.childSessionId, name); },
              children: [
                jsx('span', { className: 'shine-agent-dot', 'aria-hidden': true }),
                jsxs('span', { className: 'shine-agent-description', children: [
                  jsx('span', { className: 'shine-agent-name', children: name }),
                  detail && jsx('span', { className: 'shine-agent-detail', children: detail })
                ] }),
                jsx('span', { className: 'shine-agent-status', children: statusLabel(agent.status) }),
                agent.childSessionId && jsx(ChevronRight, { size: 13, 'aria-hidden': true })
              ]
            }, agent.agentId || agent.childSessionId);
          })
        }), document.body)
      ]
    });
  });
}
