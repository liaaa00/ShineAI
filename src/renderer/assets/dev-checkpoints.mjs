// P0-2: Shadow Git Checkpoints & 1-Click Workspace Rollback UI popover.
// Mounts cleanly on the right edge of the session canvas tab bar (`shine-ag2-canvas-tabs`),
// staying subtle and matching ShineAI's light/dark design tokens.

function formatShortTime(iso) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

export function createShadowCheckpointsUI({ reactExports, jsxRuntimeExports, useSessionStore }) {
  const { useState, useEffect, useRef, useCallback } = reactExports;
  const { jsx, jsxs } = jsxRuntimeExports;

  function ShadowCheckpointsControl() {
    const api = typeof window !== 'undefined' ? window.development?.checkpoints : null;
    const selectedSessionId = useSessionStore((s) => s.selectedSessionId);
    const workingDirectory = useSessionStore((s) => {
      const id = s.selectedSessionId;
      if (!id || !Array.isArray(s.sessions)) return '';
      const found = s.sessions.find((x) => x && x.id === id);
      return found?.workingDirectory || found?.config?.workingDirectory || '';
    });

    const [open, setOpen] = useState(false);
    const [checkpoints, setCheckpoints] = useState([]);
    const [loading, setLoading] = useState(false);
    const [busyId, setBusyId] = useState('');
    const [confirmId, setConfirmId] = useState('');
    const [diffById, setDiffById] = useState({});
    const [feedback, setFeedback] = useState('');
    const containerRef = useRef(null);

    const refresh = useCallback(async () => {
      if (!api || !workingDirectory) {
        setCheckpoints([]);
        return;
      }
      try {
        const res = await api.list({ sessionId: selectedSessionId || '', workspaceRoot: workingDirectory });
        if (res?.ok && Array.isArray(res.checkpoints)) {
          setCheckpoints(res.checkpoints);
        }
      } catch {}
    }, [api, selectedSessionId, workingDirectory]);

    useEffect(() => {
      setConfirmId('');
      setDiffById({});
      setFeedback('');
      void refresh();
    }, [refresh]);

    useEffect(() => {
      if (!api || typeof api.onUpdated !== 'function') return undefined;
      return api.onUpdated((payload) => {
        if (!workingDirectory) return;
        if (payload?.sessionId && selectedSessionId && payload.sessionId !== selectedSessionId) return;
        void refresh();
      });
    }, [api, selectedSessionId, workingDirectory, refresh]);

    useEffect(() => {
      if (!open) return undefined;
      const onDocMouseDown = (ev) => {
        if (containerRef.current && !containerRef.current.contains(ev.target)) {
          setOpen(false);
          setConfirmId('');
        }
      };
      const onKeyDown = (ev) => {
        if (ev.key === 'Escape') {
          setOpen(false);
          setConfirmId('');
        }
      };
      document.addEventListener('mousedown', onDocMouseDown);
      document.addEventListener('keydown', onKeyDown);
      return () => {
        document.removeEventListener('mousedown', onDocMouseDown);
        document.removeEventListener('keydown', onKeyDown);
      };
    }, [open]);

    if (!api || !workingDirectory) return null;

    const handleCreateManual = async () => {
      if (loading) return;
      setLoading(true);
      setFeedback('');
      try {
        const res = await api.create({
          sessionId: selectedSessionId || '',
          workspaceRoot: workingDirectory,
          label: '手动检查点',
        });
        if (res?.ok) {
          setFeedback('已创建工作区快照');
          await refresh();
        } else {
          setFeedback(res?.error || '创建快照失败');
        }
      } catch (err) {
        setFeedback(err?.message || '创建快照失败');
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

    const handleRestore = async (cpId) => {
      setBusyId(cpId);
      setFeedback('');
      try {
        const res = await api.restore({
          sessionId: selectedSessionId || '',
          workspaceRoot: workingDirectory,
          checkpointId: cpId,
          createSafetyBackup: true,
        });
        if (res?.ok) {
          const removed = Array.isArray(res.removedFiles) ? res.removedFiles.length : 0;
          setFeedback(`已回滚：恢复 ${res.restoredCount ?? 0} 个文件${removed > 0 ? `，清理 ${removed} 个新增文件` : ''}（已先自动安全备份）`);
          setConfirmId('');
          setDiffById({});
          await refresh();
        } else {
          setFeedback(res?.error || '回滚失败');
        }
      } catch (err) {
        setFeedback(err?.message || '回滚失败');
      } finally {
        setBusyId('');
      }
    };

    const count = checkpoints.length;

    return jsxs('div', {
      ref: containerRef,
      'data-shine-checkpoints': 'true',
      style: {
        marginLeft: 'auto',
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
      },
      children: [
        jsxs('button', {
          type: 'button',
          'data-shine-checkpoints-trigger': 'true',
          onClick: () => {
            const nextOpen = !open;
            setOpen(nextOpen);
            if (nextOpen) void refresh();
          },
          title: '影子 Git 检查点：自动在修改文件前留档，不污染项目 .git，支持一键回滚',
          className: `shine-ag2-canvas-tab ${open ? 'is-active' : ''}`,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            fontSize: '12px',
            padding: '3px 9px',
            borderRadius: '6px',
            opacity: count > 0 || open ? 1 : 0.72,
          },
          children: [
            jsx('span', { children: '检查点' }),
            count > 0 && jsx('span', {
              style: {
                fontSize: '11px',
                padding: '0 5px',
                borderRadius: '999px',
                background: 'var(--v2-bg-hover, rgba(128,128,128,0.16))',
                lineHeight: '16px',
              },
              children: String(count),
            }),
          ],
        }),
        open && jsxs('div', {
          'data-shine-checkpoints-popover': 'true',
          style: {
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            width: '360px',
            maxHeight: '420px',
            display: 'flex',
            flexDirection: 'column',
            borderRadius: '10px',
            border: '1px solid var(--v2-border-default, rgba(128,128,128,0.22))',
            background: 'var(--v2-bg-elevated, var(--bg-secondary, #ffffff))',
            color: 'var(--v2-text-primary, inherit)',
            boxShadow: '0 10px 30px rgba(0,0,0,0.16)',
            zIndex: 60,
            overflow: 'hidden',
          },
          children: [
            jsxs('div', {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 12px',
                borderBottom: '1px solid var(--v2-border-default, rgba(128,128,128,0.16))',
              },
              children: [
                jsxs('div', {
                  children: [
                    jsx('div', { style: { fontSize: '13px', fontWeight: 600 }, children: '工作区影子检查点' }),
                    jsx('div', {
                      style: { fontSize: '11px', opacity: 0.65, marginTop: '2px' },
                      children: '修改文件前自动快照 · 独立于项目 .git',
                    }),
                  ],
                }),
                jsx('button', {
                  type: 'button',
                  disabled: loading,
                  onClick: handleCreateManual,
                  style: {
                    fontSize: '11px',
                    padding: '4px 9px',
                    borderRadius: '6px',
                    border: '1px solid var(--v2-border-default, rgba(128,128,128,0.25))',
                    background: 'transparent',
                    cursor: loading ? 'wait' : 'pointer',
                  },
                  children: loading ? '保存中…' : '+ 立即快照',
                }),
              ],
            }),
            feedback && jsx('div', {
              style: {
                fontSize: '11px',
                padding: '7px 12px',
                borderBottom: '1px solid var(--v2-border-default, rgba(128,128,128,0.14))',
                background: 'var(--v2-bg-hover, rgba(128,128,128,0.08))',
                lineHeight: 1.4,
              },
              children: feedback,
            }),
            jsx('div', {
              style: {
                overflowY: 'auto',
                padding: '8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              },
              children: count === 0
                ? jsx('div', {
                  style: { fontSize: '12px', opacity: 0.65, padding: '18px 10px', textAlign: 'center', lineHeight: 1.5 },
                  children: '当前会话还没有自动检查点。AI 首次编辑文件或执行命令前会自动创建，你也可以点击右上角「立即快照」。',
                })
                : checkpoints.slice(0, 20).map((cp) => {
                  const diff = diffById[cp.id];
                  const isBusy = busyId === cp.id;
                  const isConfirming = confirmId === cp.id;
                  return jsxs('div', {
                    style: {
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: '1px solid var(--v2-border-default, rgba(128,128,128,0.16))',
                      background: 'var(--v2-bg-subtle, rgba(128,128,128,0.04))',
                    },
                    children: [
                      jsxs('div', {
                        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
                        children: [
                          jsxs('div', {
                            style: { minWidth: 0, flex: 1 },
                            children: [
                              jsx('div', {
                                style: { fontSize: '12px', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                                title: cp.label,
                                children: cp.label || '工作区快照',
                              }),
                              jsxs('div', {
                                style: { fontSize: '11px', opacity: 0.6, marginTop: '2px', display: 'flex', gap: '6px' },
                                children: [
                                  jsx('span', { children: formatShortTime(cp.createdAt) }),
                                  cp.isSafetyBackup && jsx('span', { children: '· 安全备份' }),
                                ],
                              }),
                            ],
                          }),
                          jsxs('div', {
                            style: { display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 },
                            children: [
                              jsx('button', {
                                type: 'button',
                                disabled: isBusy,
                                onClick: () => void handleToggleDiff(cp.id),
                                style: {
                                  fontSize: '11px',
                                  padding: '3px 7px',
                                  borderRadius: '5px',
                                  border: '1px solid var(--v2-border-default, rgba(128,128,128,0.22))',
                                  background: 'transparent',
                                  cursor: 'pointer',
                                },
                                children: diff ? '收起' : '差异',
                              }),
                              isConfirming
                                ? jsxs('span', {
                                  style: { display: 'inline-flex', gap: '4px' },
                                  children: [
                                    jsx('button', {
                                      type: 'button',
                                      disabled: isBusy,
                                      onClick: () => void handleRestore(cp.id),
                                      style: {
                                        fontSize: '11px',
                                        padding: '3px 7px',
                                        borderRadius: '5px',
                                        border: '1px solid rgba(220,38,38,0.45)',
                                        background: 'rgba(220,38,38,0.12)',
                                        color: 'rgb(220,38,38)',
                                        cursor: 'pointer',
                                      },
                                      children: isBusy ? '恢复中…' : '确认回滚',
                                    }),
                                    jsx('button', {
                                      type: 'button',
                                      onClick: () => setConfirmId(''),
                                      style: {
                                        fontSize: '11px',
                                        padding: '3px 6px',
                                        borderRadius: '5px',
                                        border: '1px solid var(--v2-border-default, rgba(128,128,128,0.22))',
                                        background: 'transparent',
                                        cursor: 'pointer',
                                      },
                                      children: '取消',
                                    }),
                                  ],
                                })
                                : jsx('button', {
                                  type: 'button',
                                  disabled: isBusy,
                                  onClick: () => setConfirmId(cp.id),
                                  style: {
                                    fontSize: '11px',
                                    padding: '3px 7px',
                                    borderRadius: '5px',
                                    border: '1px solid var(--v2-border-default, rgba(128,128,128,0.22))',
                                    background: 'transparent',
                                    cursor: 'pointer',
                                  },
                                  children: '回滚',
                                }),
                            ],
                          }),
                        ],
                      }),
                      diff && jsx('div', {
                        style: {
                          marginTop: '7px',
                          paddingTop: '6px',
                          borderTop: '1px dashed var(--v2-border-default, rgba(128,128,128,0.2))',
                          fontSize: '11px',
                          lineHeight: 1.5,
                          opacity: 0.85,
                        },
                        children: !diff.ok
                          ? jsx('div', { children: diff.error || '无法读取差异' })
                          : diff.totalChanged === 0
                            ? jsx('div', { style: { opacity: 0.7 }, children: '当前工作区与该检查点完全一致。' })
                            : jsxs('div', {
                              children: [
                                diff.modified?.length > 0 && jsx('div', { children: `修改 (${diff.modified.length}): ${diff.modified.slice(0, 5).join(', ')}${diff.modified.length > 5 ? '…' : ''}` }),
                                diff.added?.length > 0 && jsx('div', { children: `新增 (${diff.added.length}): ${diff.added.slice(0, 5).join(', ')}${diff.added.length > 5 ? '…' : ''}` }),
                                diff.deleted?.length > 0 && jsx('div', { children: `删除 (${diff.deleted.length}): ${diff.deleted.slice(0, 5).join(', ')}${diff.deleted.length > 5 ? '…' : ''}` }),
                              ],
                            }),
                      }),
                    ],
                  }, cp.id);
                }),
            }),
          ],
        }),
      ],
    });
  }

  return { ShadowCheckpointsControl };
}
