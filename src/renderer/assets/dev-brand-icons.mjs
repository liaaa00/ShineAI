// Custom refined desktop icons for the Activity Bar, Title Bar global entries,
// and Split / Side-Chat controls. Uses consistent 20x20 / 16x16 optical grids
// with subtle duotone fills on active state so the shell feels intentional and cohesive.

function svgEl(jsx, { size = 18, viewBox = '0 0 20 20', className, children, ...rest }) {
  return jsx('svg', {
    width: size,
    height: size,
    viewBox,
    fill: 'none',
    xmlns: 'http://www.w3.org/2000/svg',
    className,
    'aria-hidden': true,
    ...rest,
    children,
  });
}

export function createBrandIcons(jsxRuntime) {
  const jsx = jsxRuntime.jsx;
  const jsxs = jsxRuntime.jsxs;

  // 1. Workbench: asymmetric Bento canvas grid with soft duotone hero tile when active.
  function WorkbenchNavIcon({ className = 'h-[18px] w-[18px] shrink-0', active = false, size = 18 }) {
    return jsxs('svg', {
      width: size,
      height: size,
      viewBox: '0 0 20 20',
      fill: 'none',
      xmlns: 'http://www.w3.org/2000/svg',
      className: `shine-brand-icon ${active ? 'is-active' : ''} ${className}`,
      'aria-hidden': true,
      children: [
        jsx('rect', {
          x: 2.75,
          y: 2.75,
          width: 6.5,
          height: 8.5,
          rx: 2,
          fill: active ? 'currentColor' : 'currentColor',
          fillOpacity: active ? 0.18 : 0.06,
          stroke: 'currentColor',
          strokeWidth: 1.55,
        }),
        jsx('rect', {
          x: 11.25,
          y: 2.75,
          width: 6,
          height: 5,
          rx: 1.8,
          fill: active ? 'currentColor' : 'none',
          fillOpacity: active ? 0.92 : 0,
          stroke: 'currentColor',
          strokeWidth: 1.55,
        }),
        jsx('rect', {
          x: 11.25,
          y: 9.75,
          width: 6,
          height: 7.5,
          rx: 1.8,
          fill: active ? 'currentColor' : 'none',
          fillOpacity: active ? 0.12 : 0,
          stroke: 'currentColor',
          strokeWidth: 1.55,
        }),
        jsx('rect', {
          x: 2.75,
          y: 13.25,
          width: 6.5,
          height: 4,
          rx: 1.6,
          stroke: 'currentColor',
          strokeWidth: 1.55,
        }),
      ],
    });
  }

  // 2. Sessions: layered rounded conversation bubbles; active brings crisp duotone depth.
  function SessionsNavIcon({ className = 'h-[18px] w-[18px] shrink-0', active = false, size = 18 }) {
    return jsxs('svg', {
      width: size,
      height: size,
      viewBox: '0 0 20 20',
      fill: 'none',
      xmlns: 'http://www.w3.org/2000/svg',
      className: `shine-brand-icon ${active ? 'is-active' : ''} ${className}`,
      'aria-hidden': true,
      children: [
        jsx('path', {
          d: 'M13.6 7.4h1.65A2.25 2.25 0 0 1 17.5 9.65v3.35a2.25 2.25 0 0 1-2.25 2.25h-.55l.35 2-2.2-1.45H9.6a2.1 2.1 0 0 1-1.92-1.25',
          stroke: 'currentColor',
          strokeWidth: 1.45,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          opacity: active ? 0.65 : 0.72,
        }),
        jsx('path', {
          d: 'M5.25 3.25h6.5A2.75 2.75 0 0 1 14.5 6v3.75a2.75 2.75 0 0 1-2.75 2.75H7.2l-2.65 1.85.42-2.15A2.75 2.75 0 0 1 2.5 9.75V6a2.75 2.75 0 0 1 2.75-2.75Z',
          fill: 'currentColor',
          fillOpacity: active ? 0.16 : 0.05,
          stroke: 'currentColor',
          strokeWidth: 1.55,
          strokeLinejoin: 'round',
        }),
        jsx('path', {
          d: 'M6 7.2h4.9M6 9.6h3.1',
          stroke: 'currentColor',
          strokeWidth: 1.45,
          strokeLinecap: 'round',
        }),
      ],
    });
  }

  // 3. Terminal: rounded command surface with crisp prompt; inverted fill when active.
  function TerminalNavIcon({ className = 'h-[18px] w-[18px] shrink-0', active = false, size = 18 }) {
    return jsxs('svg', {
      width: size,
      height: size,
      viewBox: '0 0 20 20',
      fill: 'none',
      xmlns: 'http://www.w3.org/2000/svg',
      className: `shine-brand-icon ${active ? 'is-active' : ''} ${className}`,
      'aria-hidden': true,
      children: [
        jsx('rect', {
          x: 2.5,
          y: 3.5,
          width: 15,
          height: 13,
          rx: 3.2,
          fill: 'currentColor',
          fillOpacity: active ? 0.16 : 0.05,
          stroke: 'currentColor',
          strokeWidth: 1.55,
        }),
        jsx('path', {
          d: 'M6.25 7.75 8.85 10l-2.6 2.25',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
        jsx('path', {
          d: 'M10.75 12.25h3.1',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
        }),
      ],
    });
  }

  // 4. More: refined 2x2 rounded dot matrix (more distinctive than plain ellipsis).
  function MoreNavIcon({ className = 'h-[18px] w-[18px] shrink-0', active = false, size = 18 }) {
    return jsxs('svg', {
      width: size,
      height: size,
      viewBox: '0 0 20 20',
      fill: 'none',
      xmlns: 'http://www.w3.org/2000/svg',
      className: `shine-brand-icon ${active ? 'is-active' : ''} ${className}`,
      'aria-hidden': true,
      children: [
        jsx('rect', { x: 4, y: 4, width: 4.5, height: 4.5, rx: 1.4, fill: 'currentColor', fillOpacity: active ? 0.92 : 0.18, stroke: 'currentColor', strokeWidth: 1.45 }),
        jsx('rect', { x: 11.5, y: 4, width: 4.5, height: 4.5, rx: 1.4, fill: 'currentColor', fillOpacity: active ? 0.22 : 0.06, stroke: 'currentColor', strokeWidth: 1.45 }),
        jsx('rect', { x: 4, y: 11.5, width: 4.5, height: 4.5, rx: 1.4, fill: 'currentColor', fillOpacity: active ? 0.22 : 0.06, stroke: 'currentColor', strokeWidth: 1.45 }),
        jsx('rect', { x: 11.5, y: 11.5, width: 4.5, height: 4.5, rx: 1.4, fill: 'currentColor', fillOpacity: active ? 0.22 : 0.06, stroke: 'currentColor', strokeWidth: 1.45 }),
      ],
    });
  }

  // 5. Settings: clean dual control sliders instead of a jagged cog.
  function SettingsNavIcon({ className = 'h-[18px] w-[18px] shrink-0', active = false, size = 18 }) {
    return jsxs('svg', {
      width: size,
      height: size,
      viewBox: '0 0 20 20',
      fill: 'none',
      xmlns: 'http://www.w3.org/2000/svg',
      className: `shine-brand-icon ${active ? 'is-active' : ''} ${className}`,
      'aria-hidden': true,
      children: [
        jsx('path', { d: 'M3.5 6.5h4.2M12.3 6.5h4.2M3.5 13.5h6.2M14.3 13.5h2.2', stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round' }),
        jsx('circle', { cx: 10, cy: 6.5, r: 2.25, fill: 'currentColor', fillOpacity: active ? 0.24 : 0.08, stroke: 'currentColor', strokeWidth: 1.55 }),
        jsx('circle', { cx: 12, cy: 13.5, r: 2.25, fill: 'currentColor', fillOpacity: active ? 0.24 : 0.08, stroke: 'currentColor', strokeWidth: 1.55 }),
      ],
    });
  }

  // 6. Xiaoguang global assistant: luminous 4-point star prism aligned with ShineAI's sunrise identity.
  function XiaoguangEntryIcon({ size = 14, active = false, className = '' }) {
    return jsxs('svg', {
      width: size,
      height: size,
      viewBox: '0 0 18 18',
      fill: 'none',
      xmlns: 'http://www.w3.org/2000/svg',
      className: `shine-title-icon shine-title-icon-xiaoguang ${active ? 'is-active' : ''} ${className}`,
      'aria-hidden': true,
      children: [
        jsx('path', {
          d: 'M8.5 2.1c.32 2.9 1.6 4.18 4.5 4.5-2.9.32-4.18 1.6-4.5 4.5-.32-2.9-1.6-4.18-4.5-4.5 2.9-.32 4.18-1.6 4.5-4.5Z',
          fill: 'currentColor',
          fillOpacity: active ? 0.28 : 0.14,
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinejoin: 'round',
        }),
        jsx('path', {
          d: 'M14.1 10.7c.16 1.26.74 1.84 2 2-1.26.16-1.84.74-2 2-.16-1.26-.74-1.84-2-2 1.26-.16 1.84-.74 2-2Z',
          fill: 'currentColor',
          fillOpacity: active ? 0.9 : 0.72,
        }),
      ],
    });
  }

  // 7. Decision Hub ("待你拍板"): crisp approval tray / review check card instead of a rubber stamp.
  function DecisionHubEntryIcon({ size = 14, active = false, className = '' }) {
    return jsxs('svg', {
      width: size,
      height: size,
      viewBox: '0 0 18 18',
      fill: 'none',
      xmlns: 'http://www.w3.org/2000/svg',
      className: `shine-title-icon shine-title-icon-hub ${active ? 'is-active' : ''} ${className}`,
      'aria-hidden': true,
      children: [
        jsx('rect', {
          x: 2.4,
          y: 2.6,
          width: 13.2,
          height: 12.8,
          rx: 3.1,
          fill: 'currentColor',
          fillOpacity: active ? 0.2 : 0.08,
          stroke: 'currentColor',
          strokeWidth: 1.4,
        }),
        jsx('path', {
          d: 'M6.1 9.15 8.15 11.2 12.1 7.1',
          stroke: 'currentColor',
          strokeWidth: 1.55,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      ],
    });
  }

  // 8. Split / Side-Chat toggle icon: dual pane with highlighted right panel.
  function SplitSideChatIcon({ size = 14, active = false, className = '' }) {
    return svgEl(jsx, {
      size,
      viewBox: '0 0 18 18',
      className: `shine-split-icon ${active ? 'is-active' : ''} ${className}`,
      children: [
        jsx('rect', {
          x: 2,
          y: 3,
          width: 14,
          height: 12,
          rx: 2.6,
          stroke: 'currentColor',
          strokeWidth: 1.4,
        }),
        jsx('path', {
          d: 'M10.25 3.4v11.2',
          stroke: 'currentColor',
          strokeWidth: 1.35,
        }),
        jsx('rect', {
          x: 10.9,
          y: 3.7,
          width: 4.4,
          height: 10.6,
          rx: 1.6,
          fill: 'currentColor',
          fillOpacity: active ? 0.32 : 0.14,
        }),
      ],
    });
  }

  return {
    WorkbenchNavIcon,
    SessionsNavIcon,
    TerminalNavIcon,
    MoreNavIcon,
    SettingsNavIcon,
    XiaoguangEntryIcon,
    DecisionHubEntryIcon,
    SplitSideChatIcon,
  };
}
