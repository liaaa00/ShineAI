// Composer send-shortcut switcher: lets users toggle directly from the input bar between
// "Enter to send / Shift+Enter for newline" and "Enter for newline / Ctrl+Enter (Cmd+Enter) to send",
// synced with `useSettingsStore.settings.useCtrlEnter` (persisted in SQLite `app_settings`).

export function isMacPlatform(nav = typeof navigator !== 'undefined' ? navigator : null) {
  const platform = String(nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || '');
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function resolveSendShortcutAction({
  key,
  shiftKey = false,
  ctrlKey = false,
  metaKey = false,
  altKey = false,
  isComposing = false,
  useCtrlEnter = false,
}) {
  if (key !== 'Enter' || isComposing || altKey) return 'ignore';
  const modSend = Boolean(ctrlKey || metaKey);
  if (useCtrlEnter) {
    if (modSend && !shiftKey) return 'send';
    return 'newline';
  }
  if (shiftKey) return 'newline';
  return 'send';
}

export function getSendShortcutCopy(useCtrlEnter, lang = 'zh', isMac = isMacPlatform()) {
  const zh = String(lang || '').toLowerCase().startsWith('zh');
  const mod = isMac ? '⌘+Enter' : 'Ctrl+Enter';
  const shortMod = isMac ? '⌘↵' : 'Ctrl+↵';

  if (zh) {
    return {
      header: '发送与换行',
      badge: useCtrlEnter ? shortMod : '↵',
      ariaLabel: useCtrlEnter
        ? `当前：Enter 换行，${mod} 发送（点击切换）`
        : '当前：Enter 发送，Shift+Enter 换行（点击切换）',
      sendTitle: (baseLabel) => `${baseLabel || '发送'} (${useCtrlEnter ? mod : 'Enter'})`,
      options: [
        {
          value: false,
          title: 'Enter 发送',
          desc: 'Shift+Enter 换行',
        },
        {
          value: true,
          title: `${mod} 发送`,
          desc: 'Enter 换行',
        },
      ],
    };
  }

  return {
    header: 'Send & Newline',
    badge: useCtrlEnter ? shortMod : '↵',
    ariaLabel: useCtrlEnter
      ? `Current: Enter for newline, ${mod} to send (click to change)`
      : 'Current: Enter to send, Shift+Enter for newline (click to change)',
    sendTitle: (baseLabel) => `${baseLabel || 'Send'} (${useCtrlEnter ? mod : 'Enter'})`,
    options: [
      {
        value: false,
        title: 'Enter to send',
        desc: 'Shift+Enter for newline',
      },
      {
        value: true,
        title: `${mod} to send`,
        desc: 'Enter for newline',
      },
    ],
  };
}

export function createSendModeControl(React, createPortal) {
  const h = React.createElement;

  return function ComposerSendModeButton({ useCtrlEnter = false, onChange, language = 'zh', disabled = false }) {
    const [open, setOpen] = React.useState(false);
    const [popoverPos, setPopoverPos] = React.useState(null);
    const btnRef = React.useRef(null);
    const menuRef = React.useRef(null);
    const copy = getSendShortcutCopy(Boolean(useCtrlEnter), language);

    const updatePosition = React.useCallback(() => {
      const btn = btnRef.current;
      if (!btn || typeof window === 'undefined') return;
      const rect = btn.getBoundingClientRect();
      const width = 212;
      const margin = 10;
      const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin));
      const bottom = Math.max(margin, window.innerHeight - rect.top + 8);
      setPopoverPos({ position: 'fixed', left, bottom, width, zIndex: 130 });
    }, []);

    React.useEffect(() => {
      if (!open) return;
      updatePosition();
      const onPointerDown = (ev) => {
        const target = ev.target;
        if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
        setOpen(false);
      };
      const onKeyDown = (ev) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation();
          setOpen(false);
          btnRef.current?.focus();
          return;
        }
        if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Home' || ev.key === 'End') {
          const items = Array.from(menuRef.current?.querySelectorAll('[role="menuitemradio"]') || []);
          if (!items.length) return;
          ev.preventDefault();
          ev.stopPropagation();
          const curIdx = items.indexOf(document.activeElement);
          let nextIdx = 0;
          if (ev.key === 'Home') nextIdx = 0;
          else if (ev.key === 'End') nextIdx = items.length - 1;
          else if (ev.key === 'ArrowDown') nextIdx = curIdx >= 0 ? (curIdx + 1) % items.length : 0;
          else nextIdx = curIdx >= 0 ? (curIdx - 1 + items.length) % items.length : items.length - 1;
          items[nextIdx]?.focus();
        }
      };
      window.addEventListener('resize', updatePosition);
      window.addEventListener('scroll', updatePosition, true);
      document.addEventListener('mousedown', onPointerDown, true);
      document.addEventListener('keydown', onKeyDown, true);
      const focusTimer = setTimeout(() => {
        const activeBtn = menuRef.current?.querySelector('[role="menuitemradio"][aria-checked="true"]');
        activeBtn?.focus?.();
      }, 0);
      return () => {
        clearTimeout(focusTimer);
        window.removeEventListener('resize', updatePosition);
        window.removeEventListener('scroll', updatePosition, true);
        document.removeEventListener('mousedown', onPointerDown, true);
        document.removeEventListener('keydown', onKeyDown, true);
      };
    }, [open, updatePosition]);

    const selectMode = (nextValue) => {
      setOpen(false);
      if (Boolean(nextValue) !== Boolean(useCtrlEnter)) {
        onChange?.(Boolean(nextValue));
      }
    };

    const checkIcon = h(
      'svg',
      {
        width: 13,
        height: 13,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        className: 'shine-send-mode-check',
      },
      h('path', {
        d: 'M3.2 8.4L6.5 11.6L12.8 4.8',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      })
    );

    const chevronIcon = h(
      'svg',
      {
        width: 10,
        height: 10,
        viewBox: '0 0 12 12',
        fill: 'none',
        'aria-hidden': 'true',
        className: 'shine-send-mode-caret',
      },
      h('path', {
        d: 'M3 4.5L6 7.5L9 4.5',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      })
    );

    const menuNode = open &&
      popoverPos &&
      h(
        'div',
        {
          ref: menuRef,
          role: 'menu',
          'aria-label': copy.header,
          'data-shine-composer-popover': 'send-mode',
          className: 'shine-send-mode-menu',
          style: popoverPos,
        },
        h('div', { className: 'shine-send-mode-header' }, copy.header),
        ...copy.options.map((opt) => {
          const active = Boolean(useCtrlEnter) === opt.value;
          return h(
            'button',
            {
              key: String(opt.value),
              type: 'button',
              role: 'menuitemradio',
              'aria-checked': active ? 'true' : 'false',
              'data-send-mode-option': opt.value ? 'ctrl-enter' : 'enter',
              className: `shine-send-mode-item${active ? ' is-active' : ''}`,
              onMouseDown: (e) => e.preventDefault(),
              onClick: () => selectMode(opt.value),
            },
            h(
              'span',
              { className: 'shine-send-mode-item-text' },
              h('span', { className: 'shine-send-mode-item-title' }, opt.title),
              h('span', { className: 'shine-send-mode-item-desc' }, opt.desc)
            ),
            active ? checkIcon : h('span', { className: 'shine-send-mode-check-spacer' })
          );
        })
      );

    return h(
      'div',
      { 'data-shine-send-mode-wrap': 'true', className: 'shine-send-mode-wrap' },
      h(
        'button',
        {
          ref: btnRef,
          type: 'button',
          disabled,
          'data-composer-send-mode': 'true',
          'data-ctrl-enter': useCtrlEnter ? 'true' : 'false',
          'aria-haspopup': 'menu',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': copy.ariaLabel,
          title: copy.ariaLabel,
          className: `shine-send-mode-trigger${useCtrlEnter ? ' is-ctrl-enter' : ''}`,
          onMouseDown: (e) => e.preventDefault(),
          onClick: () => setOpen((v) => !v),
        },
        h('span', { className: 'shine-send-mode-badge' }, copy.badge),
        chevronIcon
      ),
      menuNode && (typeof createPortal === 'function' && typeof document !== 'undefined' && document.body
        ? createPortal(menuNode, document.body)
        : menuNode)
    );
  };
}
