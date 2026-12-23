// Transparent floating UI must reveal the wallpaper, not another UI's text.
// Clip only lower sibling branches: the floating panel and its children keep
// their original layout, focus, and stacking order. No second media decoder.
const candidates = '[data-shine-floating],[data-workbench-goals],[data-canvas-drawer],[data-drawer-more-menu],[data-shine-composer-popover],.shine-agent-list,.shine-split-switcher-menu,.cn-peek,[role="dialog"],[role="menu"],[role="listbox"],[role="tooltip"],.fixed[class*="z-"],.absolute[class*="z-"],body > :not(#root):not(#dev-background):not(#dev-edition-banner):not(#shine-startup)';
const semantic = '[data-shine-floating],[data-workbench-goals],[data-canvas-drawer],[data-drawer-more-menu],[data-shine-composer-popover],.shine-agent-list,.shine-split-switcher-menu,.cn-peek,[role="dialog"],[role="menu"],[role="listbox"],[role="tooltip"]';
let registered = false, pending = false;
let bodyObserver = null, htmlObserver = null;
let onResize = null, onTransition = null, onScroll = null, onPointerMove = null;
const clipped = new Set();
const raised = new Set();
const intersects = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

function hasOpaqueColor(value) {
  const v = (value || '').trim().toLowerCase();
  if (!v || v === 'transparent' || v === 'none') return false;
  const rgba = v.match(/^rgba?\([^)]+[,/]\s*([\d.]+)\s*\)$/);
  return rgba ? Number.parseFloat(rgba[1]) > 0 : true;
}
function visibleWithLayout(element) {
  const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
  const ok = rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
    rect.left < innerWidth && rect.top < innerHeight && style.display !== 'none' &&
    style.visibility === 'visible' && Number(style.opacity) > 0 && element.checkVisibility();
  return ok ? { rect, style } : null;
}
function visible(element) {
  return visibleWithLayout(element) !== null;
}
function isPanel(element) {
  const layout = visibleWithLayout(element);
  if (!layout) return false;
  const { style, rect } = layout;
  if (element.parentElement === document.body && !['fixed', 'absolute'].includes(style.position)) return false;
  // Ignore full-screen dimming backdrops when an inner dialog or empty dismissal layer exists.
  if (rect.width >= innerWidth - 4 && rect.height >= innerHeight - 4 &&
      !element.matches('[data-workbench-goals],[data-canvas-drawer],[data-shine-floating]')) return false;
  if (element.matches(semantic)) return true;
  if (element.classList.contains('absolute') && !element.matches('[class*="z-40"],[class*="z-50"]') &&
      !(Number.parseInt(style.zIndex) >= 20)) return false;
  return /\bbg-(?:bg-|v2-|white\b)|bg-\[/.test(String(element.className)) ||
    /var\(--(?:color-bg|v2-bg|shine-bg)/.test(element.style.background + element.style.backgroundColor) ||
    hasOpaqueColor(style.backgroundColor);
}
function isBelow(sibling, branch, level) {
  const a = getComputedStyle(sibling), b = getComputedStyle(branch);
  const az = Number.parseInt(a.zIndex) || 0, bz = level;
  if (az !== bz) return az < bz;
  if (a.position === 'static' && b.position !== 'static') return true;
  return Boolean(sibling.compareDocumentPosition(branch) & Node.DOCUMENT_POSITION_FOLLOWING);
}
function subtract(rect, hole) {
  if (!intersects(rect, hole)) return [rect];
  const left = Math.max(rect.left, hole.left), right = Math.min(rect.right, hole.right);
  const top = Math.max(rect.top, hole.top), bottom = Math.min(rect.bottom, hole.bottom);
  return [
    {left: rect.left, top: rect.top, right: rect.right, bottom: top},
    {left: rect.left, top: bottom, right: rect.right, bottom: rect.bottom},
    {left: rect.left, top, right: left, bottom},
    {left: right, top, right: rect.right, bottom}
  ].filter(r => r.right > r.left && r.bottom > r.top);
}
function cornerRadii(element) {
  const style = getComputedStyle(element), rect = element.getBoundingClientRect();
  const minSide = Math.min(rect.width, rect.height);
  return ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map(corner => {
    const value = style['border' + corner + 'Radius'];
    if (value.endsWith('px')) return Number.parseFloat(value) || 0;
    if (value.endsWith('%')) return ((Number.parseFloat(value) || 0) / 100) * minSide;
    return 0;
  });
}
function cutoutRadii(panel) {
  // A portal wrapper often has no radius of its own; the visible surface is its single child.
  let radii = cornerRadii(panel);
  if (!radii.some(r => r > 0) && panel.children.length === 1) radii = cornerRadii(panel.firstElementChild);
  return radii;
}
function radiiOf(cutout) {
  if (Array.isArray(cutout.radii) && cutout.radii.length === 4) return cutout.radii;
  const r = cutout.radius || 0;
  return [r, r, r, r];
}
// A rectangular cutout under a rounded panel leaves four empty notches: the
// panel does not paint its corners and the lower UI there is already clipped
// away, so the wallpaper shows through. Follow each panel corner's radius.
export function occlusionClipPath(width, height, cutouts) {
  const n = value => Math.round(value * 1000) / 1000;
  const rectangular = () => {
    let remaining = [{left: 0, top: 0, right: width, bottom: height}];
    for (const cutout of cutouts) remaining = remaining.flatMap(rect => subtract(rect, cutout));
    const path = remaining.map(r => `M${n(r.left)} ${n(r.top)}H${n(r.right)}V${n(r.bottom)}H${n(r.left)}Z`).join('');
    return `path("${path || 'M0 0Z'}")`;
  };
  if (!cutouts.length || !cutouts.some(cutout => radiiOf(cutout).some(r => r > 0)) ||
      cutouts.some((a, i) => cutouts.slice(i + 1).some(b => intersects(a, b)))) return rectangular();
  const rounded = cutouts.map(cutout => {
    const maxR = Math.min((cutout.right - cutout.left) / 2, (cutout.bottom - cutout.top) / 2);
    const [tl, tr, br, bl] = radiiOf(cutout).map(r => Math.max(0, Math.min(r || 0, maxR)));
    let seg = `M${n(cutout.left + tl)} ${n(cutout.top)}H${n(cutout.right - tr)}`;
    if (tr > 0) seg += `A${n(tr)} ${n(tr)} 0 0 1 ${n(cutout.right)} ${n(cutout.top + tr)}`;
    seg += `V${n(cutout.bottom - br)}`;
    if (br > 0) seg += `A${n(br)} ${n(br)} 0 0 1 ${n(cutout.right - br)} ${n(cutout.bottom)}`;
    seg += `H${n(cutout.left + bl)}`;
    if (bl > 0) seg += `A${n(bl)} ${n(bl)} 0 0 1 ${n(cutout.left)} ${n(cutout.bottom - bl)}`;
    seg += `V${n(cutout.top + tl)}`;
    if (tl > 0) seg += `A${n(tl)} ${n(tl)} 0 0 1 ${n(cutout.left + tl)} ${n(cutout.top)}`;
    return seg + 'Z';
  }).join('');
  return `path(evenodd, "M0 0H${n(width)}V${n(height)}H0Z${rounded}")`;
}
function refresh() {
  pending = false;
  const holes = new Map();
  const fronts = new Map();
  if (document.documentElement.dataset.devMaterial === 'on') {
    const rawPanels = [];
    for (const candidate of document.querySelectorAll(candidates)) {
      if (!(candidate instanceof HTMLElement) || candidate.closest('#dev-background,.dev-preview')) continue;
      let panel = candidate;
      const rect = panel.getBoundingClientRect();
      // Full-screen modal backdrop (e.g. .fixed.inset-0.bg-black/60) holding a single centered card:
      // occlude behind that inner card rather than skipping the dialog or clipping the whole viewport.
      if (rect.width >= innerWidth - 4 && rect.height >= innerHeight - 4 &&
          !panel.matches('[data-workbench-goals],[data-canvas-drawer],[data-shine-floating]') &&
          panel.children.length === 1 && panel.firstElementChild instanceof HTMLElement) {
        const inner = panel.firstElementChild;
        const innerRect = inner.getBoundingClientRect();
        if (innerRect.width < innerWidth - 4 || innerRect.height < innerHeight - 4) panel = inner;
      }
      if (!isPanel(panel) || rawPanels.includes(panel)) continue;
      rawPanels.push(panel);
    }
    const radiiCache = new WeakMap();
    const getRadii = panel => {
      if (!radiiCache.has(panel)) radiiCache.set(panel, cutoutRadii(panel));
      return radiiCache.get(panel);
    };
    const activePanels = rawPanels.filter((panel, index) => {
      // Skip wrapper elements whose single surface child is also matched (prevents false overlap).
      if (panel.children.length === 1 && rawPanels.includes(panel.firstElementChild)) return false;
      return !rawPanels.some((other, otherIndex) => otherIndex !== index && panel.contains(other) &&
        !getRadii(panel).some(r => r > 0) && getRadii(other).some(r => r > 0));
    });
    for (const panel of activePanels) {
      const radii = getRadii(panel);
      const hole = panel.getBoundingClientRect();
      let level = 0;
      for (let branch = panel; branch.parentElement && branch !== document.body; branch = branch.parentElement) {
        const style = getComputedStyle(branch);
        // A z-50 dropdown can escape its static/relative-auto toolbar. Carry
        // that level up to the next real stacking context, rather than treating
        // the toolbar as z-0 and missing all the content following it.
        const z = raised.has(branch) ? 'auto' : style.zIndex;
        if (branch === panel || z !== 'auto' || style.transform !== 'none' ||
            style.filter !== 'none' || style.isolation === 'isolate' || Number(style.opacity) < 1)
          level = Number.parseInt(z) || 0;
        for (const sibling of branch.parentElement.children) {
          if (!(sibling instanceof HTMLElement) || sibling === branch || sibling.matches('#dev-background,#dev-edition-banner') || !isBelow(sibling, branch, level) || !visible(sibling)) continue;
          if (!intersects(sibling.getBoundingClientRect(), hole)) continue;
          if (!holes.has(sibling)) holes.set(sibling, []);
          holes.get(sibling).push({left: hole.left, top: hole.top, right: hole.right, bottom: hole.bottom, radii});
          // clip-path creates a stacking context on the lower sibling. Keep
          // positioned overlay hosts above it (including their close buttons).
          if (style.position !== 'static') fronts.set(branch, Math.max(fronts.get(branch) || 1, level));
        }
      }
    }
  }
  // Calculate all geometry before writing styles to avoid layout thrashing.
  const paths = new Map();
  for (const [element, cutouts] of holes) {
    const box = element.getBoundingClientRect();
    const width = element.offsetWidth, height = element.offsetHeight;
    if (!width || !height) continue;
    const scale = Math.min(width / box.width, height / box.height);
    const local = cutouts.map(cutout => ({left: (cutout.left - box.left) * width / box.width,
      right: (cutout.right - box.left) * width / box.width,
      top: (cutout.top - box.top) * height / box.height,
      bottom: (cutout.bottom - box.top) * height / box.height,
      radii: cutout.radii.map(r => r * scale)}));
    paths.set(element, occlusionClipPath(width, height, local));
  }
  // Pre-read zIndex before any DOM writes to avoid forced synchronous reflow.
  const autoZFronts = new Set();
  for (const [element] of fronts) {
    if (!element.hasAttribute('data-dev-occlusion-front') && getComputedStyle(element).zIndex === 'auto') {
      autoZFronts.add(element);
    }
  }
  for (const element of clipped) {
    if (!paths.has(element)) {
      element.removeAttribute('data-dev-occluded');
      element.style.removeProperty('--dev-occlusion-clip');
      clipped.delete(element);
    }
  }
  for (const [element, path] of paths) {
    if (element.style.getPropertyValue('--dev-occlusion-clip') !== path) element.style.setProperty('--dev-occlusion-clip', path);
    if (!element.hasAttribute('data-dev-occluded')) element.setAttribute('data-dev-occluded', '');
    clipped.add(element);
  }
  for (const element of raised) if (!fronts.has(element)) {
    element.removeAttribute('data-dev-occlusion-front'); element.style.removeProperty('--dev-occlusion-z'); raised.delete(element);
  }
  for (const [element, level] of fronts) {
    if (raised.has(element) && element.style.getPropertyValue('--dev-occlusion-z') !== String(level)) element.style.setProperty('--dev-occlusion-z', level);
    if (autoZFronts.has(element)) {
      element.style.setProperty('--dev-occlusion-z', level);
      element.setAttribute('data-dev-occlusion-front', ''); raised.add(element);
    }
  }
}
let scrollThrottleTimer = null;
let lastPointerCheckAt = 0;
const streamingBodySelector = '.wb-stream-body,.markdown-renderer__body,[data-shine-transcript],[data-shine-message-list],.monaco-editor';
const hoverCandidateSelector = '[data-workbench-goals],.cn-peek,[role="tooltip"],[data-shine-floating]';
const ignoredRootSelector = '#dev-background,#dev-edition-banner,#shine-startup';
const withoutDevVars = value => (value || '').replace(/--dev-(?:occlusion-(?:clip|z)|inline-(?:background|gradient))\s*:[^;]*;?/g, '').trim();
const isElement = node => Boolean(node && node.nodeType === 1 && typeof node.matches === 'function');
function nodeTouchesCandidate(node, selector = candidates) {
  if (!isElement(node)) return false;
  if (typeof node.closest === 'function' && node.closest(ignoredRootSelector)) return false;
  if (node.matches(selector)) return true;
  return Boolean(node.childElementCount > 0 && typeof node.querySelector === 'function' && node.querySelector(selector));
}
export function shouldScheduleOcclusion(records, { materialOn = true, hasActive = false, selector = candidates } = {}) {
  if (!materialOn && !hasActive) return false;
  for (const record of records) {
    if (record.type === 'attributes') {
      if (record.attributeName === 'style' && withoutDevVars(record.oldValue) === withoutDevVars(record.target?.getAttribute?.('style'))) continue;
      if (nodeTouchesCandidate(record.target, selector)) return true;
      if (hasActive && !(isElement(record.target) && record.target.closest?.(streamingBodySelector))) return true;
      continue;
    }
    if (record.type === 'childList') {
      for (const node of record.addedNodes || []) {
        if (nodeTouchesCandidate(node, selector)) return true;
      }
      if (hasActive) {
        for (const node of record.removedNodes || []) {
          if (nodeTouchesCandidate(node, selector)) return true;
        }
        if (!(isElement(record.target) && record.target.closest?.(streamingBodySelector))) return true;
      }
    }
  }
  return false;
}
function schedule() { if (!pending) { pending = true; requestAnimationFrame(refresh); } }
function scheduleThrottled(delayMs = 80) {
  if (pending || scrollThrottleTimer !== null) return;
  scrollThrottleTimer = setTimeout(() => {
    scrollThrottleTimer = null;
    schedule();
  }, delayMs);
}
export function registerOcclusion() {
  if (registered) return;
  registered = true;
  bodyObserver = new MutationObserver(records => {
    const materialOn = document.documentElement.dataset.devMaterial === 'on';
    const hasActive = clipped.size > 0 || raised.size > 0;
    if (shouldScheduleOcclusion(records, { materialOn, hasActive })) schedule();
  });
  bodyObserver.observe(document.body, {childList: true, subtree: true, attributes: true, attributeOldValue: true,
    attributeFilter: ['class', 'style', 'hidden', 'open', 'role']});
  htmlObserver = new MutationObserver(schedule);
  htmlObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-dev-material']});
  onResize = () => {
    if (document.documentElement.dataset.devMaterial === 'on' || clipped.size > 0 || raised.size > 0) schedule();
  };
  window.addEventListener('resize', onResize, {passive: true, capture: true});
  onTransition = ev => {
    const materialOn = document.documentElement.dataset.devMaterial === 'on';
    const hasActive = clipped.size > 0 || raised.size > 0;
    if (!materialOn && !hasActive) return;
    if (hasActive || nodeTouchesCandidate(ev.target)) schedule();
  };
  for (const event of ['transitionend', 'animationend']) {
    window.addEventListener(event, onTransition, {passive: true, capture: true});
  }
  onScroll = ev => {
    if (clipped.size === 0 && raised.size === 0) return;
    if (document.documentElement.dataset.devMaterial !== 'on') return;
    if (isElement(ev.target) && ev.target.closest?.(streamingBodySelector)) return;
    scheduleThrottled(64);
  };
  window.addEventListener('scroll', onScroll, {passive: true, capture: true});
  onPointerMove = () => {
    if (document.documentElement.dataset.devMaterial !== 'on') return;
    const now = performance.now();
    if (now - lastPointerCheckAt < 220) return;
    lastPointerCheckAt = now;
    if (clipped.size > 0 || raised.size > 0 || document.querySelector(hoverCandidateSelector)) schedule();
  };
  window.addEventListener('pointermove', onPointerMove, {passive: true, capture: true});
  schedule();
}
export function unregisterOcclusion() {
  if (!registered) return;
  registered = false;
  pending = false;
  if (scrollThrottleTimer !== null) {
    clearTimeout(scrollThrottleTimer);
    scrollThrottleTimer = null;
  }
  bodyObserver?.disconnect(); bodyObserver = null;
  htmlObserver?.disconnect(); htmlObserver = null;
  if (onResize) { window.removeEventListener('resize', onResize, {capture: true}); onResize = null; }
  if (onTransition) {
    for (const event of ['transitionend', 'animationend']) window.removeEventListener(event, onTransition, {capture: true});
    onTransition = null;
  }
  if (onScroll) { window.removeEventListener('scroll', onScroll, {capture: true}); onScroll = null; }
  if (onPointerMove) { window.removeEventListener('pointermove', onPointerMove, {capture: true}); onPointerMove = null; }
  for (const element of clipped) {
    element.removeAttribute('data-dev-occluded');
    element.style.removeProperty('--dev-occlusion-clip');
  }
  clipped.clear();
  for (const element of raised) {
    element.removeAttribute('data-dev-occlusion-front');
    element.style.removeProperty('--dev-occlusion-z');
  }
  raised.clear();
}
