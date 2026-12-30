// P0-2: Shadow Git Checkpoints & 1-Click Workspace Rollback UI popover.
// Mounts cleanly on the right edge of the session canvas tab bar (`shine-ag2-canvas-tabs`),
// matching ShineAI's monochrome studio design system in Light, Dark, and wallpaper glass modes.

const LEGACY_AUTO_RE = /^自动(?:备份|快照)\s*\(([^)]+?)\s*修改前\)\s*$/;
const LEGACY_TOOL_LABELS = {
  apply_patch: '批量改代码',
  edit_file: '编辑文件',
  Edit: '编辑文件',
  shineai_edit_file: '编辑文件',
  write_file: '写入文件',
  Write: '写入文件',
  shineai_write_file: '写入文件',
  shineai_create_file: '新建文件',
  shineai_delete_file: '删除文件',
  bash: '执行命令',
  Bash: '执行命令',
  fileChange: '修改文件',
};

export function workspaceDisplayName(workspaceRoot) {
  const raw = String(workspaceRoot || '').trim().replace(/[\\/]+$/, '');
  if (!raw) return '';
  const parts = raw.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || raw;
}

function basenameOf(filePath) {
  const norm = String(filePath || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!norm) return '';
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatCheckpointTime(iso, nowMs = Date.now()) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const diffMs = nowMs - d.getTime();
    if (diffMs >= 0 && diffMs < 45 * 1000) return '刚刚';
    if (diffMs >= 0 && diffMs < 60 * 60 * 1000) {
      return `${Math.max(1, Math.floor(diffMs / 60000))} 分钟前`;
    }
    const now = new Date(nowMs);
    const sameYear = d.getFullYear() === now.getFullYear();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const dayDelta = Math.round((todayStart - dayStart) / 86400000);
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    if (dayDelta === 0) return `今天 ${hm}`;
    if (dayDelta === 1) return `昨天 ${hm}`;
    if (sameYear) return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
  } catch {
    return '';
  }
}

function formatFullDateTime(iso) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  } catch {
    return '';
  }
}

export function resolveCheckpointKind(cp) {
  if (!cp) return 'auto';
  if (cp.kind === 'manual' || cp.kind === 'auto' || cp.kind === 'safety') return cp.kind;
  if (cp.isSafetyBackup) return 'safety';
  if (cp.toolName) return 'auto';
  if (LEGACY_AUTO_RE.test(String(cp.label || ''))) return 'auto';
  return 'manual';
}

function uniqueBasenames(list) {
  const seen = new Set();
  const out = [];
  for (const p of Array.isArray(list) ? list : []) {
    const b = basenameOf(p);
    if (b && !seen.has(b)) {
      seen.add(b);
      out.push(b);
    }
  }
  return out;
}

export function formatCheckpointTitle(cp) {
  if (!cp) return '自动备份';
  const kind = resolveCheckpointKind(cp);
  if (kind === 'safety') return '还原前自动留档';

  const rawLabel = String(cp.label || '').trim();
  const legacyMatch = rawLabel.match(LEGACY_AUTO_RE);

  // Preserve custom manual notes and already-humanized v2 labels.
  if (rawLabel && !legacyMatch) {
    return rawLabel;
  }

  const toolKey = legacyMatch ? legacyMatch[1].trim() : String(cp.toolName || '').trim();
  const targetNames = uniqueBasenames(cp.targetFiles);
  if (targetNames.length === 1) return `修改 ${targetNames[0]} 前`;
  if (targetNames.length === 2) return `修改 ${targetNames[0]}、${targetNames[1]} 前`;
  if (targetNames.length > 2) return `修改 ${targetNames[0]}、${targetNames[1]} 等 ${cp.targetFiles.length} 个文件前`;

  const snapshotNames = uniqueBasenames(cp.files);
  const action = LEGACY_TOOL_LABELS[toolKey] || '自动留档';
  if (snapshotNames.length === 1) return `${action} · ${snapshotNames[0]}`;
  if (snapshotNames.length >= 2) {
    const total = Math.max(snapshotNames.length, Number(cp.changedCount) || 0);
    return total > 2
      ? `${action} · ${snapshotNames[0]} 等 ${total} 个文件`
      : `${action} · ${snapshotNames[0]}、${snapshotNames[1]}`;
  }
  return `${action}前`;
}

export function formatCheckpointMetaFiles(cp, title = '') {
  if (!cp) return '';
  const files = Array.isArray(cp.files) && cp.files.length > 0
    ? cp.files
    : (Array.isArray(cp.targetFiles) ? cp.targetFiles : []);
  const total = Math.max(files.length, Number(cp.changedCount) || 0);
  if (total === 0) return '';
  const names = uniqueBasenames(files);
  if (names.length > 0 && !title.includes(names[0])) {
    if (total === 1) return names[0];
    if (names.length >= 2 && total === 2) return `${names[0]}、${names[1]}`;
    return `${names[0]} 等 ${total} 个文件`;
  }
  return total > 0 && !title.includes(`${total} 个文件`) ? `${total} 个文件变动` : '';
}

export function groupConsecutiveDuplicateCheckpoints(checkpoints = []) {
  const out = [];
  for (const cp of Array.isArray(checkpoints) ? checkpoints : []) {
    if (!cp || !cp.id) continue;
    const kind = resolveCheckpointKind(cp);
    const prev = out[out.length - 1];
    if (
      prev
      && kind === 'auto'
      && prev.kind === 'auto'
      && cp.commitHash
      && prev.commitHash === cp.commitHash
    ) {
      prev.duplicateCount = (prev.duplicateCount || 1) + 1;
      continue;
    }
    out.push({ ...cp, kind, duplicateCount: 1 });
  }
  return out;
}

function renderHistoryIcon(jsx, jsxs) {
  return jsxs('svg', {
    width: 13,
    height: 13,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.85,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    children: [
      jsx('path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }),
      jsx('path', { d: 'M3 3v5h5' }),
      jsx('path', { d: 'M12 7v5l3 2' }),
    ],
  });
}

function renderCloseIcon(jsx, jsxs, size = 12) {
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
      jsx('path', { d: 'M18 6 6 18' }),
      jsx('path', { d: 'm6 6 12 12' }),
    ],
  });
}

export function createShadowCheckpointsUI({ reactExports, jsxRuntimeExports, useSessionStore, useUIStore, createPortal }) {
  const { useState, useEffect, useRef, useCallback, useMemo } = reactExports;
  const { jsx, jsxs } = jsxRuntimeExports;

  function ShadowCheckpointsControl() {
    const api = typeof window !== 'undefined' ? window.development?.checkpoints : null;
    const selectedSessionId = useSessionStore((s) => s.selectedSessionId);
    const newSessionEntryActive = typeof useUIStore === 'function'
      ? useUIStore((s) => Boolean(s.newSessionEntryActive))
      : false;
    const workingDirectory = useSessionStore((s) => {
      const id = s.selectedSessionId;
      if (!id || !Array.isArray(s.sessions)) return '';
      const found = s.sessions.find((x) => x && x.id === id);
      return found?.workingDirectory || found?.config?.workingDirectory || '';
    });

    const [open, setOpen] = useState(false);
    const [popoverPos, setPopoverPos] = useState(null);
    const [checkpoints, setCheckpoints] = useState([]);
    const [loading, setLoading] = useState(false);
    const [busyId, setBusyId] = useState('');
    const [confirmId, setConfirmId] = useState('');
    const [confirmClear, setConfirmClear] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [diffById, setDiffById] = useState({});
    const [filterKind, setFilterKind] = useState('all'); // 'all' | 'manual' | 'auto'
    const [noteInput, setNoteInput] = useState('');
    const [displayLimit, setDisplayLimit] = useState(30);
    const [feedback, setFeedback] = useState(null); // { text, tone?, undoCheckpointId? }
    const containerRef = useRef(null);
    const triggerRef = useRef(null);
    const popoverRef = useRef(null);

    const updatePopoverPos = useCallback(() => {
      const btn = triggerRef.current;
      if (!btn || typeof window === 'undefined') return;
      const rect = btn.getBoundingClientRect();
      const width = Math.min(416, Math.max(280, window.innerWidth - 24));
      const margin = 12;
      const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin));
      const top = Math.min(rect.bottom + 6, Math.max(margin, window.innerHeight - 240));
      setPopoverPos({ left, top, width });
    }, []);

    const refresh = useCallback(async (detailed = false) => {
      if (!api || !workingDirectory) {
        setCheckpoints([]);
        return;
      }
      try {
        const res = await api.list({
          sessionId: selectedSessionId || '',
          workspaceRoot: workingDirectory,
          includeFileDetails: Boolean(detailed),
        });
        if (res?.ok && Array.isArray(res.checkpoints)) {
          setCheckpoints(res.checkpoints);
        }
      } catch {}
    }, [api, selectedSessionId, workingDirectory]);

    useEffect(() => {
      setConfirmId('');
      setConfirmClear(false);
      setDiffById({});
      setFeedback(null);
      setFilterKind('all');
      setDisplayLimit(30);
      void refresh(false);
    }, [refresh]);

    useEffect(() => {
      if (!api || typeof api.onUpdated !== 'function') return undefined;
      return api.onUpdated((payload) => {
        if (!workingDirectory) return;
        if (payload?.sessionId && selectedSessionId && payload.sessionId !== selectedSessionId) return;
        void refresh(open);
      });
    }, [api, selectedSessionId, workingDirectory, refresh, open]);

    useEffect(() => {
      if (!open) return undefined;
      updatePopoverPos();
      const onDocMouseDown = (ev) => {
        const target = ev.target;
        if (containerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
        setOpen(false);
        setConfirmId('');
        setConfirmClear(false);
      };
      const onKeyDown = (ev) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation();
          if (confirmId) {
            setConfirmId('');
            return;
          }
          if (confirmClear) {
            setConfirmClear(false);
            return;
          }
          setOpen(false);
          triggerRef.current?.focus();
        }
      };
      window.addEventListener('resize', updatePopoverPos);
      window.addEventListener('scroll', updatePopoverPos, true);
      document.addEventListener('mousedown', onDocMouseDown);
      document.addEventListener('keydown', onKeyDown);
      return () => {
        window.removeEventListener('resize', updatePopoverPos);
        window.removeEventListener('scroll', updatePopoverPos, true);
        document.removeEventListener('mousedown', onDocMouseDown);
        document.removeEventListener('keydown', onKeyDown);
      };
    }, [open, confirmId, confirmClear, updatePopoverPos]);

    const grouped = useMemo(() => groupConsecutiveDuplicateCheckpoints(checkpoints), [checkpoints]);
    const manualCount = useMemo(() => grouped.filter((cp) => cp.kind === 'manual').length, [grouped]);
    const autoCount = useMemo(() => grouped.filter((cp) => cp.kind !== 'manual').length, [grouped]);
    const filteredList = useMemo(() => {
      if (filterKind === 'manual') return grouped.filter((cp) => cp.kind === 'manual');
      if (filterKind === 'auto') return grouped.filter((cp) => cp.kind !== 'manual');
      return grouped;
    }, [grouped, filterKind]);

    if (!api || !workingDirectory || newSessionEntryActive) return null;

    const folderName = workspaceDisplayName(workingDirectory);
    const totalVisible = grouped.length;
    const canDelete = typeof api.delete === 'function';
    const canClear = typeof api.clear === 'function';
    const showFilters = totalVisible > 3 && (manualCount > 0 || totalVisible > 5);

    const handleCreateManual = async () => {
      if (loading) return;
      setLoading(true);
      setFeedback(null);
      const customNote = noteInput.trim();
      try {
        const res = await api.create({
          sessionId: selectedSessionId || '',
          workspaceRoot: workingDirectory,
          label: customNote || '手动备份',
        });
        if (res?.ok) {
          setNoteInput('');
          await refresh();
          setFeedback({
            text: customNote ? `已保存手动备份「${customNote}」` : '已保存当前工作区备份',
            tone: 'ok',
          });
        } else {
          setFeedback({ text: res?.error || '创建备份失败', tone: 'error' });
        }
      } catch (err) {
        setFeedback({ text: err?.message || '创建备份失败', tone: 'error' });
      } finally {
        setLoading(false);
      }
    };

    const handleToggleDiff = async (cpId) => {
      if (diffById[cpId]) {
        setDiffById((prev) => {
          const next = { ...prev };
          delete next[cpId];
          return next;
        });
        return;
      }
      setBusyId(cpId);
      try {
        const res = await api.diff({ workspaceRoot: workingDirectory, checkpointId: cpId });
        setDiffById((prev) => ({ ...prev, [cpId]: res }));
      } catch (err) {
        setDiffById((prev) => ({ ...prev, [cpId]: { ok: false, error: err?.message || '读取差异失败' } }));
      } finally {
        setBusyId('');
      }
    };

    const handleRestore = async (cpId, { createSafetyBackup = true, isUndo = false } = {}) => {
      setBusyId(cpId);
      setFeedback(null);
      try {
        const res = await api.restore({
          sessionId: selectedSessionId || '',
          workspaceRoot: workingDirectory,
          checkpointId: cpId,
          createSafetyBackup,
        });
        if (res?.ok) {
          const removed = Array.isArray(res.removedFiles) ? res.removedFiles.length : 0;
          setConfirmId('');
          setDiffById({});
          await refresh();
          setFeedback({
            text: isUndo
              ? `已撤销还原：恢复 ${res.restoredCount ?? 0} 个文件`
              : `已还原：恢复 ${res.restoredCount ?? 0} 个文件${removed > 0 ? `，清理 ${removed} 个新增文件` : ''}`,
            tone: 'ok',
            undoCheckpointId: !isUndo && res.safetyCheckpointId ? res.safetyCheckpointId : '',
          });
        } else {
          setFeedback({ text: res?.error || '还原失败', tone: 'error' });
        }
      } catch (err) {
        setFeedback({ text: err?.message || '还原失败', tone: 'error' });
      } finally {
        setBusyId('');
      }
    };

    const handleDeleteOne = async (cpId) => {
      if (!canDelete || busyId) return;
      setBusyId(cpId);
      try {
        const res = await api.delete({ workspaceRoot: workingDirectory, checkpointId: cpId });
        if (res?.ok) {
          if (confirmId === cpId) setConfirmId('');
          setDiffById((prev) => {
            if (!prev[cpId]) return prev;
            const next = { ...prev };
            delete next[cpId];
            return next;
          });
          await refresh();
        } else {
          setFeedback({ text: res?.error || '删除备份失败', tone: 'error' });
        }
      } catch (err) {
        setFeedback({ text: err?.message || '删除备份失败', tone: 'error' });
      } finally {
        setBusyId('');
      }
    };

    const handleClearAuto = async () => {
      if (!canClear || clearing) return;
      setClearing(true);
      setFeedback(null);
      try {
        const res = await api.clear({
          sessionId: selectedSessionId || '',
          workspaceRoot: workingDirectory,
          keepManual: true,
          keepLatest: 0,
        });
        if (res?.ok) {
          setConfirmClear(false);
          setDiffById({});
          setFilterKind('all');
          await refresh();
          setFeedback({
            text: res.removedCount > 0
              ? `已清理 ${res.removedCount} 条自动备份${manualCount > 0 ? '（保留手动备份）' : ''}`
              : '没有可清理的自动备份',
            tone: 'ok',
          });
        } else {
          setFeedback({ text: res?.error || '清理失败', tone: 'error' });
        }
      } catch (err) {
        setFeedback({ text: err?.message || '清理失败', tone: 'error' });
      } finally {
        setClearing(false);
      }
    };

    const visibleItems = filteredList.slice(0, displayLimit);
    const remainingCount = Math.max(0, filteredList.length - visibleItems.length);

    const renderDiffContent = (diff) => {
      if (!diff.ok) {
        return jsx('div', { className: 'shine-cp-diff-empty is-error', children: diff.error || '无法读取差异' });
      }
      if (diff.totalChanged === 0) {
        return jsx('div', { className: 'shine-cp-diff-empty', children: '当前文件夹与该备份完全一致，无需还原。' });
      }
      const details = Array.isArray(diff.fileDetails) && diff.fileDetails.length > 0
        ? diff.fileDetails
        : [
          ...(diff.modified || []).map((p) => ({ path: p, status: 'M', additions: null, deletions: null })),
          ...(diff.added || []).map((p) => ({ path: p, status: 'A', additions: null, deletions: null })),
          ...(diff.deleted || []).map((p) => ({ path: p, status: 'D', additions: null, deletions: null })),
        ];
      const hasLineTotals = (typeof diff.totalAdditions === 'number' && diff.totalAdditions > 0)
        || (typeof diff.totalDeletions === 'number' && diff.totalDeletions > 0);
      return jsxs('div', {
        className: 'shine-cp-diff-body',
        children: [
          jsxs('div', {
            className: 'shine-cp-diff-summary',
            children: [
              jsx('span', { children: `与当前文件对比 · ${diff.totalChanged} 个文件` }),
              hasLineTotals && jsxs('span', {
                className: 'shine-cp-diff-totals',
                children: [
                  diff.totalAdditions > 0 && jsx('span', { className: 'is-add', children: `+${diff.totalAdditions}` }),
                  diff.totalDeletions > 0 && jsx('span', { className: 'is-del', children: `-${diff.totalDeletions}` }),
                ],
              }),
            ],
          }),
          jsx('div', {
            className: 'shine-cp-diff-files',
            children: details.slice(0, 40).map((f) => {
              const statusLabel = f.status === 'A' ? '增' : f.status === 'D' ? '删' : '改';
              const statusCls = f.status === 'A' ? 'is-add' : f.status === 'D' ? 'is-del' : 'is-mod';
              return jsxs('div', {
                className: 'shine-cp-diff-row',
                title: f.path,
                children: [
                  jsx('span', { className: `shine-cp-diff-tag ${statusCls}`, children: statusLabel }),
                  jsx('span', { className: 'shine-cp-diff-path', children: f.path }),
                  f.binary
                    ? jsx('span', { className: 'shine-cp-diff-stat is-bin', children: '二进制' })
                    : (typeof f.additions === 'number' || typeof f.deletions === 'number') && jsxs('span', {
                      className: 'shine-cp-diff-stat',
                      children: [
                        typeof f.additions === 'number' && f.additions > 0 && jsx('span', { className: 'is-add', children: `+${f.additions}` }),
                        typeof f.deletions === 'number' && f.deletions > 0 && jsx('span', { className: 'is-del', children: `-${f.deletions}` }),
                      ],
                    }),
                ],
              }, `${f.status}:${f.path}`);
            }),
          }),
          details.length > 40 && jsx('div', {
            className: 'shine-cp-diff-more',
            children: `其余 ${details.length - 40} 个文件已省略`,
          }),
        ],
      });
    };

    const popoverStyle = popoverPos && typeof createPortal === 'function'
      ? { position: 'fixed', top: `${popoverPos.top}px`, left: `${popoverPos.left}px`, width: `${popoverPos.width}px` }
      : { position: 'absolute', top: 'calc(100% + 6px)', right: 0, width: 'min(416px, calc(100vw - 24px))' };

    const popoverNode = open && jsxs('div', {
      ref: popoverRef,
      role: 'dialog',
      'aria-label': '工作区文件备份',
      'data-shine-checkpoints-popover': 'true',
      className: 'shine-cp-popover',
      style: popoverStyle,
      children: [
        jsxs('div', {
          className: 'shine-cp-header',
          children: [
            jsxs('div', {
              className: 'shine-cp-header-title-wrap',
              children: [
                jsx('span', { className: 'shine-cp-title', children: '文件备份' }),
                folderName && jsx('span', {
                  className: 'shine-cp-folder-chip',
                  title: workingDirectory,
                  children: folderName,
                }),
              ],
            }),
            canClear && autoCount > 0 && (confirmClear
              ? jsxs('div', {
                className: 'shine-cp-header-confirm',
                children: [
                  jsx('button', {
                    type: 'button',
                    'data-shine-cp-clear-confirm': 'true',
                    disabled: clearing,
                    onClick: () => void handleClearAuto(),
                    className: 'shine-cp-btn is-danger',
                    children: clearing ? '清理中…' : `确认清理 (${autoCount})`,
                  }),
                  jsx('button', {
                    type: 'button',
                    onClick: () => setConfirmClear(false),
                    className: 'shine-cp-btn',
                    children: '取消',
                  }),
                ],
              })
              : jsx('button', {
                type: 'button',
                'data-shine-cp-clear': 'true',
                onClick: () => setConfirmClear(true),
                className: 'shine-cp-btn is-ghost',
                title: '清理自动备份（保留所有手动备份）',
                children: '清理自动',
              })),
          ],
        }),
        jsxs('form', {
          className: 'shine-cp-create-bar',
          onSubmit: (ev) => {
            ev.preventDefault();
            void handleCreateManual();
          },
          children: [
            jsx('input', {
              type: 'text',
              value: noteInput,
              maxLength: 60,
              disabled: loading,
              'data-shine-cp-note-input': 'true',
              placeholder: '输入备份备注（可选，如：改布局前）',
              onChange: (ev) => setNoteInput(ev.target.value),
              className: 'shine-cp-input',
            }),
            jsx('button', {
              type: 'submit',
              'data-shine-cp-create': 'true',
              disabled: loading,
              className: 'shine-cp-btn is-primary',
              children: loading ? '保存中…' : '+ 保存备份',
            }),
          ],
        }),
        showFilters && jsxs('div', {
          className: 'shine-cp-filters',
          role: 'tablist',
          'aria-label': '备份筛选',
          children: [
            [
              { id: 'all', label: `全部 (${totalVisible})` },
              { id: 'manual', label: `手动 (${manualCount})` },
              { id: 'auto', label: `自动 (${autoCount})` },
            ].map((tab) => jsx('button', {
              type: 'button',
              role: 'tab',
              'aria-selected': filterKind === tab.id,
              onClick: () => setFilterKind(tab.id),
              className: `shine-cp-filter-tab ${filterKind === tab.id ? 'is-active' : ''}`,
              children: tab.label,
            }, tab.id)),
          ],
        }),
        feedback && jsxs('div', {
          className: `shine-cp-feedback ${feedback.tone === 'error' ? 'is-error' : ''}`,
          'data-shine-cp-feedback': 'true',
          children: [
            jsx('span', { className: 'shine-cp-feedback-text', children: feedback.text }),
            jsxs('div', {
              className: 'shine-cp-feedback-actions',
              children: [
                feedback.undoCheckpointId && jsx('button', {
                  type: 'button',
                  'data-shine-cp-undo-restore': 'true',
                  disabled: Boolean(busyId),
                  onClick: () => void handleRestore(feedback.undoCheckpointId, { createSafetyBackup: false, isUndo: true }),
                  className: 'shine-cp-btn is-primary',
                  children: '撤销还原',
                }),
                jsx('button', {
                  type: 'button',
                  onClick: () => setFeedback(null),
                  className: 'shine-cp-icon-btn',
                  'aria-label': '关闭提示',
                  children: renderCloseIcon(jsx, jsxs, 11),
                }),
              ],
            }),
          ],
        }),
        jsx('div', {
          className: 'shine-cp-list',
          children: visibleItems.length === 0
            ? jsx('div', {
              className: 'shine-cp-empty',
              children: totalVisible === 0
                ? '当前会话还没有文件备份。AI 修改文件前会自动留档（每轮最多 1 条），你也可以随时在上方输入备注保存手动备份。'
                : '当前筛选分类下暂无备份记录。',
            })
            : [
              ...visibleItems.map((cp) => {
                const diff = diffById[cp.id];
                const isBusy = busyId === cp.id;
                const isConfirming = confirmId === cp.id;
                const title = formatCheckpointTitle(cp);
                const metaFiles = formatCheckpointMetaFiles(cp, title);
                const badge = cp.kind === 'manual'
                  ? { label: '手动', cls: 'is-manual' }
                  : cp.kind === 'safety'
                    ? { label: '还原前', cls: 'is-safety' }
                    : null;
                return jsxs('div', {
                  className: `shine-cp-item ${isConfirming ? 'is-confirming' : ''}`,
                  'data-shine-cp-item': cp.id,
                  children: [
                    jsxs('div', {
                      className: 'shine-cp-item-main',
                      children: [
                        jsxs('div', {
                          className: 'shine-cp-item-info',
                          children: [
                            jsxs('div', {
                              className: 'shine-cp-item-head',
                              children: [
                                jsx('span', {
                                  className: 'shine-cp-item-title',
                                  title: cp.label || title,
                                  children: title,
                                }),
                                badge && jsx('span', {
                                  className: `shine-cp-badge ${badge.cls}`,
                                  children: badge.label,
                                }),
                                cp.duplicateCount > 1 && jsx('span', {
                                  className: 'shine-cp-badge is-fold',
                                  title: `已自动折叠 ${cp.duplicateCount} 条文件内容完全相同的连续备份`,
                                  children: `×${cp.duplicateCount}`,
                                }),
                              ],
                            }),
                            jsxs('div', {
                              className: 'shine-cp-item-meta',
                              children: [
                                jsx('span', {
                                  title: formatFullDateTime(cp.createdAt),
                                  children: formatCheckpointTime(cp.createdAt),
                                }),
                                metaFiles && jsx('span', { className: 'shine-cp-meta-sep', 'aria-hidden': true, children: '·' }),
                                metaFiles && jsx('span', { className: 'shine-cp-meta-files', title: metaFiles, children: metaFiles }),
                              ],
                            }),
                          ],
                        }),
                        jsxs('div', {
                          className: 'shine-cp-item-actions',
                          children: [
                            jsx('button', {
                              type: 'button',
                              'data-shine-cp-diff': cp.id,
                              disabled: isBusy,
                              onClick: () => void handleToggleDiff(cp.id),
                              className: `shine-cp-btn ${diff ? 'is-active' : ''}`,
                              children: diff ? '收起' : '差异',
                            }),
                            jsx('button', {
                              type: 'button',
                              'data-shine-cp-restore': cp.id,
                              disabled: isBusy,
                              onClick: () => setConfirmId(isConfirming ? '' : cp.id),
                              className: `shine-cp-btn ${isConfirming ? 'is-active' : ''}`,
                              children: '还原',
                            }),
                            canDelete && jsx('button', {
                              type: 'button',
                              'data-shine-cp-delete': cp.id,
                              disabled: isBusy,
                              onClick: () => void handleDeleteOne(cp.id),
                              className: 'shine-cp-icon-btn is-delete',
                              title: '删除此备份记录',
                              'aria-label': '删除此备份记录',
                              children: renderCloseIcon(jsx, jsxs, 11),
                            }),
                          ],
                        }),
                      ],
                    }),
                    isConfirming && jsxs('div', {
                      className: 'shine-cp-confirm',
                      children: [
                        jsx('span', {
                          className: 'shine-cp-confirm-hint',
                          children: '将恢复至此版本（还原前会自动留档，可一键撤销）',
                        }),
                        jsxs('div', {
                          className: 'shine-cp-confirm-actions',
                          children: [
                            jsx('button', {
                              type: 'button',
                              'data-shine-cp-restore-confirm': cp.id,
                              disabled: isBusy,
                              onClick: () => void handleRestore(cp.id),
                              className: 'shine-cp-btn is-danger',
                              children: isBusy ? '还原中…' : '确认还原',
                            }),
                            jsx('button', {
                              type: 'button',
                              onClick: () => setConfirmId(''),
                              className: 'shine-cp-btn',
                              children: '取消',
                            }),
                          ],
                        }),
                      ],
                    }),
                    diff && jsx('div', {
                      className: 'shine-cp-diff',
                      children: renderDiffContent(diff),
                    }),
                  ],
                }, cp.id);
              }),
              remainingCount > 0 && jsx('button', {
                type: 'button',
                className: 'shine-cp-more-btn',
                onClick: () => setDisplayLimit((n) => n + 30),
                children: `展开其余 ${remainingCount} 条备份`,
              }),
            ],
        }),
      ],
    });

    return jsxs('div', {
      ref: containerRef,
      'data-shine-checkpoints': 'true',
      style: {
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
      },
      children: [
        jsxs('button', {
          ref: triggerRef,
          type: 'button',
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          'data-shine-checkpoints-trigger': 'true',
          onClick: () => {
            const nextOpen = !open;
            setOpen(nextOpen);
            if (nextOpen) void refresh(true);
          },
          title: '文件备份：AI 改文件前自动留档，可查看差异、手动命名备份或一键还原（不影响项目原有 Git）',
          className: `shine-ag2-canvas-action ${open ? 'is-active' : ''}`,
          children: [
            renderHistoryIcon(jsx, jsxs),
            jsx('span', { children: '文件备份' }),
            totalVisible > 0 && jsx('span', {
              className: 'shine-cp-trigger-count',
              children: String(totalVisible),
            }),
          ],
        }),
        popoverNode && (typeof createPortal === 'function' && typeof document !== 'undefined' && document.body
          ? createPortal(popoverNode, document.body)
          : popoverNode),
      ],
    });
  }

  return { ShadowCheckpointsControl };
}
