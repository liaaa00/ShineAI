// File reads stay on the existing validated file-tab store. Never launch a
// document or executable through the operating system when a chat file is clicked.
export async function openChatFile({
  path,
  line,
  col,
  resolve,
  prepare,
  pickCandidate,
  files,
  revealDirectory,
  notify,
  reveal = false,
}) {
  try {
    let target = await resolve(path);
    if (!target?.path) throw new Error('无法确定文件路径，请检查会话工作目录。');
    if (prepare) {
      let permission = await prepare(target.path);
      if (permission?.canceled) return { success: false, canceled: true };
      if (!permission?.success) throw new Error(permission?.error || '无法打开文件。');
      if (permission?.ambiguous && Array.isArray(permission.candidates) && permission.candidates.length > 1) {
        const chosen = pickCandidate
          ? await pickCandidate(permission.candidates, path)
          : permission.candidates[0];
        if (!chosen?.path) return { success: false, canceled: true };
        permission = await prepare(chosen.path, { pickedCandidate: true });
        if (permission?.canceled) return { success: false, canceled: true };
        if (!permission?.success) throw new Error(permission?.error || '无法打开文件。');
      }
      if (permission.handled) return permission;
      target = { ...target, ...permission, ambiguous: false };
    }
    // file URLs use forward slashes; project indexes on Windows use backslashes.
    // Give both entry points the same tab identity so edits survive another click.
    const filePath = /^(?:[A-Za-z]:[/\\]|\\\\)/.test(target.path)
      ? target.path.replaceAll('/', '\\') : target.path;
    // Ctrl/Cmd+click only locates the item in the system file manager:
    // it never opens, previews or executes the referenced file.
    if (reveal || target.kind === 'directory' || /[/\\]$/.test(path)) {
      const result = await revealDirectory(filePath);
      if (!result?.success) throw new Error(reveal ? result?.error || '无法在文件管理器中定位该文件。' : result?.error || '无法打开文件夹。');
    } else if (Number.isInteger(line) && line > 0) {
      await files.openFileAtLine(filePath, line, Number.isInteger(col) && col > 0 ? col : 1);
    } else {
      await files.openFileInTab(filePath);
    }
    return { success: true, path: filePath };
  } catch (error) {
    const message = error?.message || '无法在侧边栏打开文件。';
    notify(message, 'error');
    return { success: false, error: message };
  }
}

// Lightweight candidate picker when a bare filename matches multiple files in the workspace
// without session history disambiguation.
export function showChatFileCandidatePicker(candidates, { rawLabel = '', anchorRect = null } = {}) {
  if (typeof document === 'undefined' || !Array.isArray(candidates) || candidates.length === 0) {
    return Promise.resolve(candidates?.[0] || null);
  }
  const existing = document.getElementById('shine-chat-file-picker-backdrop');
  if (existing) existing.remove();

  return new Promise((resolve) => {
    let activeIdx = 0;
    let settled = false;

    const backdrop = document.createElement('div');
    backdrop.id = 'shine-chat-file-picker-backdrop';
    backdrop.style.cssText = 'position:fixed;inset:0;z-index:10050;background:transparent;';

    const panel = document.createElement('div');
    panel.setAttribute('role', 'listbox');
    panel.setAttribute('data-testid', 'chat-file-candidate-picker');
    panel.tabIndex = -1;

    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const panelWidth = Math.min(420, vw - 24);
    const estHeight = Math.min(320, 44 + candidates.length * 36);
    let left = anchorRect ? Math.round(anchorRect.left) : Math.round((vw - panelWidth) / 2);
    let top = anchorRect ? Math.round(anchorRect.bottom + 6) : Math.round((vh - estHeight) / 2);
    if (left + panelWidth > vw - 12) left = Math.max(12, vw - panelWidth - 12);
    if (left < 12) left = 12;
    if (top + estHeight > vh - 12) {
      top = anchorRect ? Math.max(12, Math.round(anchorRect.top - estHeight - 6)) : Math.max(12, vh - estHeight - 12);
    }

    panel.style.cssText = [
      `position:fixed;left:${left}px;top:${top}px;width:${panelWidth}px;max-height:320px`,
      'display:flex;flex-direction:column;overflow:hidden',
      'border-radius:12px;padding:6px',
      'background:var(--shine-bg-elevated,var(--color-bg-primary,#ffffff))',
      'border:1px solid var(--wbc-border,var(--color-border,#e5e7eb))',
      'box-shadow:0 12px 32px rgba(0,0,0,0.14),0 2px 6px rgba(0,0,0,0.06)',
      'color:var(--wbc-text,var(--color-text-primary,#111111));outline:none',
      'font-size:13px;line-height:1.45',
    ].join(';');

    const header = document.createElement('div');
    header.style.cssText = 'padding:4px 8px 6px;font-size:11.5px;color:var(--wbc-text-3,var(--color-text-muted,#6b7280));display:flex;align-items:center;justify-content:space-between;gap:8px;';
    const cleanName = String(rawLabel || '').split(/[\\/]/).pop() || rawLabel;
    const titleSpan = document.createElement('span');
    titleSpan.textContent = `找到 ${candidates.length} 个「${cleanName}」，选择要打开的位置`;
    titleSpan.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    const escHint = document.createElement('span');
    escHint.textContent = 'Esc';
    escHint.style.cssText = 'font-size:10.5px;opacity:0.75;flex-shrink:0;';
    header.append(titleSpan, escHint);

    const list = document.createElement('div');
    list.style.cssText = 'overflow-y:auto;display:flex;flex-direction:column;gap:2px;max-height:268px;';

    const buttons = candidates.map((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('data-candidate-path', item.path);
      btn.title = item.path;
      btn.style.cssText = 'width:100%;text-align:left;padding:6px 8px;border:0;border-radius:8px;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;background:transparent;color:inherit;font:inherit;';

      const relText = String(item.rel || item.path || '').replace(/\\/g, '/');
      const slash = relText.lastIndexOf('/');
      const dirPart = slash >= 0 ? relText.slice(0, slash + 1) : '';
      const basePart = slash >= 0 ? relText.slice(slash + 1) : relText;

      const labelWrap = document.createElement('span');
      labelWrap.style.cssText = 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      if (dirPart) {
        const dirSpan = document.createElement('span');
        dirSpan.textContent = dirPart;
        dirSpan.style.cssText = 'color:var(--wbc-text-3,var(--color-text-muted,#6b7280));';
        labelWrap.appendChild(dirSpan);
      }
      const baseSpan = document.createElement('span');
      baseSpan.textContent = basePart;
      baseSpan.style.cssText = 'font-weight:500;';
      labelWrap.appendChild(baseSpan);

      btn.appendChild(labelWrap);
      btn.addEventListener('mouseenter', () => syncActive(idx));
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        finish(item);
      });
      list.appendChild(btn);
      return btn;
    });

    function syncActive(nextIdx) {
      activeIdx = (nextIdx + buttons.length) % buttons.length;
      buttons.forEach((b, i) => {
        const active = i === activeIdx;
        b.setAttribute('aria-selected', active ? 'true' : 'false');
        b.style.background = active ? 'var(--wbc-hover,var(--color-bg-hover,#ebebeb))' : 'transparent';
      });
      buttons[activeIdx]?.scrollIntoView?.({ block: 'nearest' });
    }

    function finish(choice) {
      if (settled) return;
      settled = true;
      window.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      resolve(choice || null);
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        syncActive(activeIdx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        syncActive(activeIdx - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        finish(candidates[activeIdx]);
      }
    }

    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) {
        e.preventDefault();
        finish(null);
      }
    });

    panel.append(header, list);
    backdrop.appendChild(panel);
    document.body.appendChild(backdrop);
    syncActive(0);
    window.addEventListener('keydown', onKeyDown, true);
    queueMicrotask(() => panel.focus());
  });
}
