// The collapsed entry is the user's own pet artwork, shown at its native
// silhouette with no frame or filled background behind it.
export const FLOAT_ENTRY_SIZE = Object.freeze({ width: 80, height: 80, windowHeight: 80 });

export function getFloatEntryLabel(pending = 0, running = 0, language = 'zh') {
  const zh = language.startsWith('zh');
  if (pending > 0) return zh ? `${pending > 99 ? '99+' : pending} 待处理` : `${pending > 99 ? '99+' : pending} pending`;
  if (running > 0) return zh ? `${running} 运行中` : `${running} running`;
  return zh ? '任务' : 'Tasks';
}

const FLOAT_HIT_SELECTOR = '[data-butler-panel], [data-butler-menu], [data-butler-toast], [data-testid="butler-task-entry"]';
const FLOAT_EDITOR_SELECTOR = 'input, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';

// 只认实际 DOM 命中；原生窗口 forward 的 mousemove 可从穿透态重新进入控件。
export function bindFloatHitTest({ window, document, requestIgnoreMouse, isDragging }) {
  let point = null;
  let focused = document.hasFocus();
  let composing = false;
  let disposed = false;
  const pressed = new Set();
  const inSurface = node => Boolean(node?.closest?.(FLOAT_HIT_SELECTOR));
  const isEditor = node => inSurface(node) && Boolean(node?.isContentEditable || node?.matches?.(FLOAT_EDITOR_SELECTOR));
  const refresh = () => {
    if (disposed) return;
    const editing = focused && (composing || isEditor(document.activeElement));
    const hit = point && inSurface(document.elementFromPoint(point.x, point.y));
    requestIgnoreMouse(!(isDragging() || pressed.size > 0 || editing || hit));
  };
  const rememberPoint = event => {
    point = Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      ? { x: event.clientX, y: event.clientY } : null;
  };
  const onMove = event => { rememberPoint(event); refresh(); };
  const onOut = event => {
    if (event.relatedTarget) rememberPoint(event);
    else point = null;
    refresh();
  };
  const onDown = event => {
    rememberPoint(event);
    if (inSurface(event.target)) pressed.add(event.pointerId);
    refresh();
  };
  const onEnd = event => {
    if (!pressed.delete(event.pointerId)) return;
    if (event.type === 'pointercancel') point = null;
    else rememberPoint(event);
    // 等当前按压的 click/拖拽收尾完成，再决定是否释放原生鼠标。
    queueMicrotask(refresh);
  };
  const onFocusIn = () => { focused = true; refresh(); };
  const onFocusOut = () => { queueMicrotask(refresh); };
  const onCompositionStart = event => { composing = isEditor(event.target); refresh(); };
  const onCompositionEnd = () => { composing = false; refresh(); };
  const onBlur = () => { focused = false; composing = false; pressed.clear(); point = null; refresh(); };
  const onFocus = () => { focused = true; refresh(); };
  const dragListener = () => refresh();
  const listeners = [
    [document, 'mousemove', onMove],
    [document, 'pointerover', onMove],
    [document, 'pointerout', onOut],
    [document, 'pointerdown', onDown],
    [window, 'pointerup', onEnd],
    [window, 'pointercancel', onEnd],
    [document, 'focusin', onFocusIn],
    [document, 'focusout', onFocusOut],
    [document, 'compositionstart', onCompositionStart],
    [document, 'compositionend', onCompositionEnd],
    [window, 'blur', onBlur],
    [window, 'focus', onFocus],
    [window, 'resize', refresh],
    [window, 'butler-float-drag-change', dragListener]
  ];
  for (const [target, name, listener] of listeners) target.addEventListener(name, listener, true);
  // 通知退场或切换标签移除控件时，不能等下一次鼠标移动才恢复穿透。
  const observer = new window.MutationObserver(refresh);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  refresh();
  return {
    refresh,
    dispose() {
      disposed = true;
      observer.disconnect();
      for (const [target, name, listener] of listeners) target.removeEventListener(name, listener, true);
    }
  };
}

// 收起视图不调用 resolve/dismiss，未处理事件仍留在通知中心。
export function bindFloatDismiss({ window, document, collapse }) {
  const onKeyDown = event => {
    if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); collapse(); }
  };
  const onBlur = () => {
    const active = document.activeElement;
    if (active?.matches?.('input, textarea, [contenteditable="true"]')) return;
    collapse();
  };
  const onOutside = event => {
    if (!event.target?.closest?.('[data-butler-panel], [data-butler-menu], [data-testid="butler-task-entry"]')) collapse();
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('blur', onBlur);
  document.addEventListener('pointerdown', onOutside);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('pointerdown', onOutside);
  };
}
