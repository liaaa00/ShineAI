// Canonical token pattern matching existing backend attachment/inline file tags.
export const INLINE_CHIP_RE = /\[(?:\u6587\u4ef6|file|\u56fe\u7247|image)\s*:\s*([^\]\n]+?)\s*\]/gi;

export function parseInlineTokens(value) {
  const text = String(value || '');
  const tokens = [];
  INLINE_CHIP_RE.lastIndex = 0;
  let last = 0;
  let match;
  while ((match = INLINE_CHIP_RE.exec(text)) !== null) {
    if (match.index > last) {
      tokens.push({ type: 'text', value: text.slice(last, match.index), start: last, end: match.index });
    }
    const raw = match[0];
    const kind = /^\[(?:\u56fe\u7247|image)/i.test(raw) ? 'image' : 'file';
    const path = String(match[1] || '').trim();
    const name = path.replace(/\\/g, '/').split('/').filter(Boolean).pop() || path;
    tokens.push({ type: 'chip', kind, path, name, raw, start: match.index, end: match.index + raw.length });
    last = match.index + raw.length;
  }
  if (last < text.length) {
    tokens.push({ type: 'text', value: text.slice(last), start: last, end: text.length });
  }
  return tokens;
}

export function chipTokenText(kind, filePath) {
  return `${kind === 'image' ? '[\u56fe\u7247' : '[\u6587\u4ef6'}: ${String(filePath || '').trim()}]`;
}

export function formatInlineChipLabel(token, imageIndex = 1, totalImages = 1) {
  if (token?.kind === 'image') {
    return totalImages > 1 ? `\u56fe\u7247 ${imageIndex}` : '\u56fe\u7247';
  }
  return String(token?.name || token?.path || '');
}

function nodeSerializedLength(node) {
  if (!node) return 0;
  if (node.nodeType === 3) return (node.nodeValue || '').replace(/\u200B/g, '').length;
  if (node.nodeType !== 1) return 0;
  if (node.dataset?.chipIgnore === 'true') return 0;
  if (node.dataset?.chipRaw) return node.dataset.chipRaw.length;
  if (node.dataset?.chipPath) return chipTokenText(node.dataset.chipKind, node.dataset.chipPath).length;
  if (node.tagName === 'BR') return node.dataset?.sentinel === 'true' ? 0 : 1;
  let len = 0;
  for (let i = 0; i < node.childNodes.length; i++) {
    const c = node.childNodes[i];
    if (i > 0 && c.nodeType === 1 && (c.tagName === 'DIV' || c.tagName === 'P')) len += 1;
    len += nodeSerializedLength(c);
  }
  return len;
}

export function serializeEditorDom(root) {
  if (!root) return '';
  let out = '';
  const walk = (node, atRootBlock) => {
    if (!node) return;
    if (node.nodeType === 3) {
      out += (node.nodeValue || '').replace(/\u200B/g, '');
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.dataset?.chipIgnore === 'true') return;
    if (node.dataset?.chipRaw) {
      out += node.dataset.chipRaw;
      return;
    }
    if (node.dataset?.chipPath) {
      out += chipTokenText(node.dataset.chipKind, node.dataset.chipPath);
      return;
    }
    const tag = node.tagName;
    if (tag === 'BR') {
      if (node.dataset?.sentinel !== 'true') out += '\n';
      return;
    }
    const isBlock = !atRootBlock && (tag === 'DIV' || tag === 'P');
    if (isBlock && out.length > 0 && !out.endsWith('\n')) out += '\n';
    for (const child of node.childNodes) walk(child, false);
  };
  for (let i = 0; i < root.childNodes.length; i++) {
    const child = root.childNodes[i];
    if (child.nodeType === 1 && (child.tagName === 'DIV' || child.tagName === 'P') && i > 0 && !out.endsWith('\n')) {
      out += '\n';
    }
    walk(child, child.nodeType === 1 && (child.tagName === 'DIV' || child.tagName === 'P'));
  }
  return out;
}

export function domPositionToOffset(root, targetNode, targetOffset) {
  if (!root || !targetNode) return 0;
  let total = 0;
  let found = false;
  const walk = (node) => {
    if (found || !node) return;
    if (node === targetNode) {
      if (node.nodeType === 3) {
        total += Math.min(targetOffset, (node.nodeValue || '').length);
        found = true;
        return;
      }
      const children = node.childNodes;
      const limit = Math.min(targetOffset, children.length);
      for (let i = 0; i < limit; i++) total += nodeSerializedLength(children[i]);
      found = true;
      return;
    }
    if (node.nodeType === 3) {
      total += (node.nodeValue || '').replace(/\u200B/g, '').length;
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.dataset?.chipIgnore === 'true') return;
    if (node.dataset?.chipRaw || node.dataset?.chipPath) {
      if (node.contains(targetNode)) {
        total += targetOffset > 0 ? nodeSerializedLength(node) : 0;
        found = true;
        return;
      }
      total += nodeSerializedLength(node);
      return;
    }
    if (node.tagName === 'BR') {
      if (node.dataset?.sentinel !== 'true') total += 1;
      return;
    }
    for (let i = 0; i < node.childNodes.length; i++) {
      const child = node.childNodes[i];
      if (i > 0 && child.nodeType === 1 && (child.tagName === 'DIV' || child.tagName === 'P')) total += 1;
      walk(child);
      if (found) return;
    }
  };
  walk(root);
  return total;
}

export function offsetToDomPosition(root, targetOffset) {
  if (!root) return null;
  let remaining = Math.max(0, Number(targetOffset) || 0);
  const children = root.childNodes;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.nodeType === 3) {
      const len = (child.nodeValue || '').length;
      if (remaining <= len) return { node: child, offset: remaining };
      remaining -= len;
    } else if (child.nodeType === 1) {
      const len = nodeSerializedLength(child);
      if (child.dataset?.chipPath || child.dataset?.chipRaw) {
        if (remaining === 0) return { node: root, offset: i };
        if (remaining <= len) return { node: root, offset: i + 1 };
        remaining -= len;
      } else if (child.tagName === 'BR') {
        if (remaining === 0) return { node: root, offset: i };
        if (child.dataset?.sentinel !== 'true' && remaining <= 1) return { node: root, offset: i + 1 };
        if (child.dataset?.sentinel !== 'true') remaining -= 1;
      } else {
        const inner = offsetToDomPosition(child, remaining);
        if (inner) return inner;
        remaining = Math.max(0, remaining - len);
      }
    }
  }
  return { node: root, offset: children.length };
}

function createChipSvg(kind) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'shine-inline-pill-icon');
  if (kind === 'image') {
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', '2'); rect.setAttribute('y', '2.5'); rect.setAttribute('width', '12'); rect.setAttribute('height', '11'); rect.setAttribute('rx', '2');
    rect.setAttribute('stroke', 'currentColor'); rect.setAttribute('stroke-width', '1.35');
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '5.75'); circle.setAttribute('cy', '6.25'); circle.setAttribute('r', '1.15');
    circle.setAttribute('fill', 'currentColor');
    const poly = document.createElementNS(ns, 'path');
    poly.setAttribute('d', 'M3.2 11.8l3.1-3.1 2.2 2.1 2-2.2 2.4 3.2');
    poly.setAttribute('stroke', 'currentColor'); poly.setAttribute('stroke-width', '1.3'); poly.setAttribute('stroke-linecap', 'round'); poly.setAttribute('stroke-linejoin', 'round');
    svg.append(rect, circle, poly);
  } else {
    const doc = document.createElementNS(ns, 'path');
    doc.setAttribute('d', 'M4 2h5.2L13 5.8V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z');
    doc.setAttribute('stroke', 'currentColor'); doc.setAttribute('stroke-width', '1.35'); doc.setAttribute('stroke-linejoin', 'round');
    const l1 = document.createElementNS(ns, 'path');
    l1.setAttribute('d', 'M5.5 8h5M5.5 10.6h3.8');
    l1.setAttribute('stroke', 'currentColor'); l1.setAttribute('stroke-width', '1.25'); l1.setAttribute('stroke-linecap', 'round');
    svg.append(doc, l1);
  }
  return svg;
}

function buildChipElement(token, onRemoveChip, displayLabel = formatInlineChipLabel(token)) {
  const chip = document.createElement('span');
  chip.contentEditable = 'false';
  chip.className = `shine-inline-pill shine-inline-pill--${token.kind}`;
  chip.dataset.chipKind = token.kind;
  chip.dataset.chipPath = token.path;
  chip.dataset.chipRaw = token.raw;
  chip.title = token.path;
  chip.appendChild(createChipSvg(token.kind));
  const label = document.createElement('span');
  label.className = 'shine-inline-pill-label';
  label.textContent = displayLabel;
  chip.appendChild(label);
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'shine-inline-pill-remove';
  remove.dataset.chipIgnore = 'true';
  remove.setAttribute('aria-label', `\u79fb\u9664 ${displayLabel}`);
  remove.textContent = '\u00d7';
  remove.addEventListener('mousedown', e => {
    e.preventDefault();
    e.stopPropagation();
  });
  remove.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    onRemoveChip?.(token.start, token.end);
  });
  chip.appendChild(remove);
  return chip;
}

function renderTokensIntoDom(root, value, onRemoveChip) {
  if (!root) return;
  const tokens = parseInlineTokens(value);
  const totalImages = tokens.reduce((count, token) => count + (token.type === 'chip' && token.kind === 'image' ? 1 : 0), 0);
  let imageIndex = 0;
  const frag = document.createDocumentFragment();
  for (const token of tokens) {
    if (token.type === 'text') {
      const lines = token.value.split('\n');
      lines.forEach((line, idx) => {
        if (idx > 0) frag.appendChild(document.createElement('br'));
        if (line) frag.appendChild(document.createTextNode(line));
      });
    } else {
      if (token.kind === 'image') imageIndex += 1;
      const displayLabel = formatInlineChipLabel(token, imageIndex, totalImages);
      frag.appendChild(buildChipElement(token, onRemoveChip, displayLabel));
    }
  }
  if (String(value || '').endsWith('\n')) {
    const sentinel = document.createElement('br');
    sentinel.dataset.sentinel = 'true';
    frag.appendChild(sentinel);
  }
  root.replaceChildren(frag);
}

export function createRichComposerEditor(React) {
  return React.forwardRef(function RichComposerEditor({
    value = '',
    onChange,
    onKeyDown,
    onCompositionStart,
    onCompositionEnd,
    onPaste,
    onContextMenu,
    onFocus,
    placeholder = '',
    disabled = false,
    className = '',
  }, ref) {
    const editorRef = React.useRef(null);
    const composingRef = React.useRef(false);
    const lastValueRef = React.useRef(null);
    const valueRef = React.useRef(String(value || ''));
    valueRef.current = String(value || '');
    const pendingSelectionRef = React.useRef(null);
    const lastSelectionRef = React.useRef(null);
    const callbacksRef = React.useRef({});

    const clampSelection = React.useCallback((start, end) => {
      const len = valueRef.current.length;
      const a = Math.max(0, Math.min(Number(start) || 0, len));
      const b = Math.max(a, Math.min(Number(end ?? a) || 0, len));
      return { start: a, end: b };
    }, []);

    const readSelection = React.useCallback(() => {
      const el = editorRef.current;
      const sel = typeof window !== 'undefined' ? window.getSelection() : null;
      if (!el || !sel || sel.rangeCount === 0) {
        if (lastSelectionRef.current) {
          return clampSelection(lastSelectionRef.current.start, lastSelectionRef.current.end);
        }
        const len = valueRef.current.length;
        return { start: len, end: len };
      }
      const range = sel.getRangeAt(0);
      if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) {
        if (lastSelectionRef.current) {
          return clampSelection(lastSelectionRef.current.start, lastSelectionRef.current.end);
        }
        const len = valueRef.current.length;
        return { start: len, end: len };
      }
      const start = domPositionToOffset(el, range.startContainer, range.startOffset);
      const end = domPositionToOffset(el, range.endContainer, range.endOffset);
      const next = { start: Math.min(start, end), end: Math.max(start, end) };
      lastSelectionRef.current = next;
      return next;
    }, [clampSelection]);

    const rememberSelectionIfInside = React.useCallback(() => {
      const el = editorRef.current;
      const sel = typeof window !== 'undefined' ? window.getSelection() : null;
      if (!el || !sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return;
      const start = domPositionToOffset(el, range.startContainer, range.startOffset);
      const end = domPositionToOffset(el, range.endContainer, range.endOffset);
      lastSelectionRef.current = { start: Math.min(start, end), end: Math.max(start, end) };
    }, []);

    const applySelection = React.useCallback((start, end) => {
      const el = editorRef.current;
      const sel = typeof window !== 'undefined' ? window.getSelection() : null;
      const clamped = clampSelection(start, end);
      lastSelectionRef.current = clamped;
      if (!el || !sel) return;
      const a = offsetToDomPosition(el, clamped.start);
      const b = offsetToDomPosition(el, clamped.end);
      if (!a || !b) return;
      try {
        const range = document.createRange();
        range.setStart(a.node, a.offset);
        range.setEnd(b.node, b.offset);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch {}
    }, [clampSelection]);

    const setCaretFromPoint = React.useCallback((clientX, clientY) => {
      const el = editorRef.current;
      if (!el || typeof document === 'undefined') return false;
      let node = null;
      let offset = 0;
      if (typeof document.caretPositionFromPoint === 'function') {
        const pos = document.caretPositionFromPoint(clientX, clientY);
        if (pos) {
          node = pos.offsetNode;
          offset = pos.offset;
        }
      } else if (typeof document.caretRangeFromPoint === 'function') {
        const range = document.caretRangeFromPoint(clientX, clientY);
        if (range) {
          node = range.startContainer;
          offset = range.startOffset;
        }
      }
      if (!node || !el.contains(node)) return false;
      const off = domPositionToOffset(el, node, offset);
      const clamped = clampSelection(off, off);
      lastSelectionRef.current = clamped;
      pendingSelectionRef.current = clamped;
      if (document.activeElement === el) {
        applySelection(clamped.start, clamped.end);
      }
      return true;
    }, [applySelection, clampSelection]);

    React.useEffect(() => {
      if (typeof document === 'undefined') return;
      const onSelChange = () => {
        if (document.activeElement !== editorRef.current) return;
        rememberSelectionIfInside();
      };
      document.addEventListener('selectionchange', onSelChange);
      return () => document.removeEventListener('selectionchange', onSelChange);
    }, [rememberSelectionIfInside]);

    const undoStackRef = React.useRef([]);
    const redoStackRef = React.useRef([]);
    const MAX_UNDO_ENTRIES = 60;
    const pushUndoSnapshot = React.useCallback((textSnapshot, selStart, selEnd) => {
      const stack = undoStackRef.current;
      const top = stack[stack.length - 1];
      if (top && top.value === textSnapshot) return;
      stack.push({ value: textSnapshot, start: selStart, end: selEnd ?? selStart });
      if (stack.length > MAX_UNDO_ENTRIES) stack.shift();
      redoStackRef.current.length = 0;
    }, []);

    const emitValue = React.useCallback((nextValue, caretStart, caretEnd) => {
      lastValueRef.current = nextValue;
      pendingSelectionRef.current = caretStart !== undefined ? { start: caretStart, end: caretEnd ?? caretStart } : null;
      if (typeof onChange === 'function') {
        const start = caretStart ?? nextValue.length;
        onChange({
          target: { value: nextValue, selectionStart: start, selectionEnd: caretEnd ?? start },
          currentTarget: { value: nextValue, selectionStart: start, selectionEnd: caretEnd ?? start },
          nativeEvent: { isComposing: composingRef.current },
        });
      }
    }, [onChange]);

    const handleRemoveChip = React.useCallback((start, end) => {
      if (disabled) return;
      const cur = String(lastValueRef.current ?? valueRef.current ?? '');
      pushUndoSnapshot(cur, start, end);
      const before = cur.slice(0, start);
      const after = cur.slice(end);
      const trimAfter = before.endsWith(' ') && after.startsWith(' ') ? after.slice(1) : after;
      const next = before + trimAfter;
      const el = editorRef.current;
      if (el) {
        renderTokensIntoDom(el, next, handleRemoveChip);
        el.focus();
        applySelection(before.length, before.length);
      }
      emitValue(next, before.length, before.length);
    }, [disabled, applySelection, emitValue, pushUndoSnapshot]);

    React.useLayoutEffect(() => {
      const el = editorRef.current;
      if (!el || composingRef.current) return;
      const str = String(value || '');
      const mayHaveChip = str.includes('[');
      if (lastValueRef.current === str && !mayHaveChip && !el.querySelector('.shine-inline-pill')) {
        if (pendingSelectionRef.current && document.activeElement === el) {
          const sel = pendingSelectionRef.current;
          pendingSelectionRef.current = null;
          applySelection(Math.min(sel.start, str.length), Math.min(sel.end, str.length));
        }
        return;
      }
      const expectedChipCount = mayHaveChip ? parseInlineTokens(str).filter(t => t.type === 'chip').length : 0;
      const domChipCount = el.querySelectorAll('.shine-inline-pill').length;
      if (lastValueRef.current !== str || expectedChipCount !== domChipCount || serializeEditorDom(el) !== str) {
        const hadFocus = document.activeElement === el;
        const sel = pendingSelectionRef.current || (hadFocus ? readSelection() : null);
        renderTokensIntoDom(el, str, handleRemoveChip);
        lastValueRef.current = str;
        pendingSelectionRef.current = null;
        if (hadFocus && sel) {
          applySelection(Math.min(sel.start, str.length), Math.min(sel.end, str.length));
        }
      } else if (pendingSelectionRef.current && document.activeElement === el) {
        const sel = pendingSelectionRef.current;
        pendingSelectionRef.current = null;
        applySelection(Math.min(sel.start, str.length), Math.min(sel.end, str.length));
      }
    }, [value, readSelection, applySelection, handleRemoveChip]);

    callbacksRef.current = { readSelection, applySelection, handleRemoveChip, setCaretFromPoint };

    React.useImperativeHandle(ref, () => editorRef.current, []);

    const attachEditorRef = React.useCallback((node) => {
      editorRef.current = node;
      if (!node || node.__shineRichPatched) return;
      node.__shineRichPatched = true;
      try {
        Object.defineProperties(node, {
          value: {
            configurable: true,
            get() {
              return composingRef.current
                ? serializeEditorDom(node)
                : String(lastValueRef.current ?? serializeEditorDom(node));
            },
            set(next) {
              const str = String(next ?? '');
              lastValueRef.current = str;
              renderTokensIntoDom(node, str, (...args) => callbacksRef.current.handleRemoveChip?.(...args));
            },
          },
          selectionStart: {
            configurable: true,
            get() { return callbacksRef.current.readSelection?.().start ?? 0; },
          },
          selectionEnd: {
            configurable: true,
            get() { return callbacksRef.current.readSelection?.().end ?? 0; },
          },
          setSelectionRange: {
            configurable: true,
            value(start, end) {
              lastSelectionRef.current = { start, end: end ?? start };
              pendingSelectionRef.current = { start, end };
              callbacksRef.current.applySelection?.(start, end);
            },
          },
          setCaretFromPoint: {
            configurable: true,
            value(clientX, clientY) {
              return callbacksRef.current.setCaretFromPoint?.(clientX, clientY) ?? false;
            },
          },
        });
      } catch {}
    }, []);

    const handleInput = React.useCallback(e => {
      const el = editorRef.current;
      if (!el) return;
      const prevVal = String(lastValueRef.current ?? '');
      const prevSel = lastSelectionRef.current || { start: prevVal.length, end: prevVal.length };
      const serialized = serializeEditorDom(el);
      if (serialized !== prevVal) pushUndoSnapshot(prevVal, prevSel.start, prevSel.end);
      lastValueRef.current = serialized;
      const sel = readSelection();
      if (typeof onChange === 'function') {
        onChange({
          target: { value: serialized, selectionStart: sel.start, selectionEnd: sel.end },
          currentTarget: { value: serialized, selectionStart: sel.start, selectionEnd: sel.end },
          nativeEvent: e?.nativeEvent || { isComposing: composingRef.current },
        });
      }
    }, [onChange, readSelection, pushUndoSnapshot]);

    const handleKeyDownInternal = React.useCallback(e => {
      if (typeof onKeyDown === 'function') onKeyDown(e);
      if (e.defaultPrevented || disabled || composingRef.current || e.nativeEvent?.isComposing) return;
      const el = editorRef.current;
      if (!el) return;
      const mod = e.ctrlKey || e.metaKey;
      const lowerKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';
      if (mod && !e.altKey && (lowerKey === 'z' || (lowerKey === 'y' && !e.shiftKey))) {
        const isRedo = (lowerKey === 'y' && !e.shiftKey) || (lowerKey === 'z' && e.shiftKey);
        const srcStack = isRedo ? redoStackRef.current : undoStackRef.current;
        const dstStack = isRedo ? undoStackRef.current : redoStackRef.current;
        if (srcStack.length > 0) {
          e.preventDefault();
          const cur = serializeEditorDom(el);
          const curSel = readSelection();
          dstStack.push({ value: cur, start: curSel.start, end: curSel.end });
          if (dstStack.length > MAX_UNDO_ENTRIES) dstStack.shift();
          const entry = srcStack.pop();
          renderTokensIntoDom(el, entry.value, handleRemoveChip);
          applySelection(Math.min(entry.start, entry.value.length), Math.min(entry.end, entry.value.length));
          emitValue(entry.value, Math.min(entry.start, entry.value.length), Math.min(entry.end, entry.value.length));
          return;
        }
      }
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Handles both Shift+Enter and bare Enter when parent onKeyDown chose newline
        // (e.g. Ctrl+Enter send mode) instead of preventDefault()-ing to send.
        e.preventDefault();
        const { start, end } = readSelection();
        const cur = serializeEditorDom(el);
        pushUndoSnapshot(cur, start, end);
        const next = cur.slice(0, start) + '\n' + cur.slice(end);
        renderTokensIntoDom(el, next, handleRemoveChip);
        applySelection(start + 1, start + 1);
        emitValue(next, start + 1, start + 1);
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        const { start, end } = readSelection();
        if (start !== end) {
          e.preventDefault();
          const cur = serializeEditorDom(el);
          pushUndoSnapshot(cur, start, end);
          const next = cur.slice(0, start) + cur.slice(end);
          renderTokensIntoDom(el, next, handleRemoveChip);
          applySelection(start, start);
          emitValue(next, start, start);
          return;
        }
        const tokens = parseInlineTokens(serializeEditorDom(el));
        const hit = e.key === 'Backspace'
          ? tokens.find(t => t.type === 'chip' && t.end === start)
          : tokens.find(t => t.type === 'chip' && t.start === start);
        if (hit) {
          e.preventDefault();
          handleRemoveChip(hit.start, hit.end);
        }
      }
    }, [onKeyDown, disabled, readSelection, handleRemoveChip, applySelection, emitValue, pushUndoSnapshot]);

    const handlePasteInternal = React.useCallback(e => {
      if (typeof onPaste === 'function') onPaste(e);
      if (e.defaultPrevented || disabled) return;
      const items = Array.from(e.clipboardData?.items || []);
      if (items.some(i => i.type.startsWith('image/') || i.kind === 'file')) return;
      const rawPlain = e.clipboardData?.getData('text/plain');
      if (typeof rawPlain !== 'string' || !rawPlain) return;
      const plain = rawPlain.replace(/\r\n?/g, '\n');
      e.preventDefault();
      const el = editorRef.current;
      if (!el) return;
      const { start, end } = readSelection();
      const cur = serializeEditorDom(el);
      pushUndoSnapshot(cur, start, end);
      const next = cur.slice(0, start) + plain + cur.slice(end);
      const caret = start + plain.length;
      renderTokensIntoDom(el, next, handleRemoveChip);
      applySelection(caret, caret);
      emitValue(next, caret, caret);
    }, [onPaste, disabled, readSelection, handleRemoveChip, applySelection, emitValue, pushUndoSnapshot]);

    const handleCopyOrCut = React.useCallback(e => {
      const { start, end } = readSelection();
      if (start === end) return;
      const cur = serializeEditorDom(editorRef.current);
      const selected = cur.slice(start, end);
      if (e.clipboardData) {
        e.preventDefault();
        e.clipboardData.setData('text/plain', selected);
        if (e.type === 'cut' && !disabled) {
          pushUndoSnapshot(cur, start, end);
          const next = cur.slice(0, start) + cur.slice(end);
          renderTokensIntoDom(editorRef.current, next, handleRemoveChip);
          applySelection(start, start);
          emitValue(next, start, start);
        }
      }
    }, [readSelection, disabled, handleRemoveChip, applySelection, emitValue, pushUndoSnapshot]);

    const handleCompStart = React.useCallback(e => {
      composingRef.current = true;
      onCompositionStart?.(e);
    }, [onCompositionStart]);

    const handleCompEnd = React.useCallback(e => {
      composingRef.current = false;
      handleInput(e);
      onCompositionEnd?.(e);
    }, [handleInput, onCompositionEnd]);

    const empty = !String(value || '').length;
    return React.createElement('div', {
      ref: attachEditorRef,
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-disabled': disabled ? 'true' : undefined,
      'data-shine-composer-editor': 'true',
      'data-empty': empty ? 'true' : 'false',
      'data-placeholder': placeholder,
      contentEditable: disabled ? 'false' : 'true',
      suppressContentEditableWarning: true,
      spellCheck: false,
      className: `${className} shine-rich-composer-editor`,
      onInput: handleInput,
      onKeyDown: handleKeyDownInternal,
      onKeyUp: rememberSelectionIfInside,
      onMouseUp: rememberSelectionIfInside,
      onBlur: rememberSelectionIfInside,
      onCompositionStart: handleCompStart,
      onCompositionEnd: handleCompEnd,
      onPaste: handlePasteInternal,
      onCopy: handleCopyOrCut,
      onCut: handleCopyOrCut,
      onContextMenu,
      onFocus,
    });
  });
}
