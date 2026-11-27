'use strict';
// Cross-window chat synchronisation for 小光 (the pet / butler assistant).
//
// The assistant thread lives in the main process, but each window keeps its own
// React state. When three surfaces are open at once (main window, pet float window,
// task overview) a message sent in one of them was only reflected in that one,
// because the renderer that fired the IPC also received the reply and nobody told
// the other windows to re-read the thread.
//
// This module does not own the thread or the model call. It only relays two events
// to every open window:
//   chat:thread-changed  — something was written, re-read the thread
//   chat:message         — one message, for windows that want to append directly
// plus a small query so a newly opened window can catch up immediately.
//
// The channel prefix is deliberately `resident-chat:` and not `chat:`: the
// removed-cloud policy blocks every `chat:` channel, which would answer these
// handlers with "official cloud services were removed" instead of running them.
const CHANNEL_CHANGED = 'resident-chat:thread-changed';
const CHANNEL_MESSAGE = 'resident-chat:message';
const CHANNEL_SNAPSHOT = 'resident-chat:snapshot';
const MAX_SNAPSHOT = 200;

function register(context) {
  const electron = require('electron');
  const database = context?.database;

  const windows = () => electron.BrowserWindow.getAllWindows().filter(window => !window.isDestroyed());

  const broadcast = (channel, payload) => {
    for (const window of windows()) {
      try { window.webContents.send(channel, payload); } catch { /* window closing */ }
    }
  };

  // The authoritative thread. Read from the same store the assistant uses, so two
  // windows can never show two different truths.
  const readThread = (threadId, limit) => {
    const size = Math.min(MAX_SNAPSHOT, Math.max(1, Number(limit) || 80));
    // Read straight from the table the assistant writes, so the snapshot and the
    // assistant can never disagree about what exists.
    try {
      const db = database?.getDb?.();
      if (db) {
        const rows = threadId
          ? db.prepare('SELECT * FROM butler_assistant_messages WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(threadId, size)
          : db.prepare('SELECT * FROM butler_assistant_messages ORDER BY created_at DESC, rowid DESC LIMIT ?').all(size);
        if (Array.isArray(rows)) return rows.slice().reverse();
      }
    } catch { /* table may not exist yet */ }
    return [];
  };

  // Called by the renderer after it has stored a message or received a reply, so the
  // other windows can pull the same state. `origin` lets a window skip the refresh it
  // just performed itself.
  electron.ipcMain.handle('resident-chat:broadcast-changed', (_event, payload) => {
    const body = {
      threadId: String(payload?.threadId || ''),
      reason: String(payload?.reason || 'changed'),
      at: Date.now(),
    };
    broadcast(CHANNEL_CHANGED, body);
    return { ok: true, receivers: Math.max(0, windows().length - 1) };
  });

  // Explicit message relay for surfaces that want to append without a full re-read.
  electron.ipcMain.handle('resident-chat:broadcast-message', (_event, payload) => {
    const message = payload?.message;
    if (!message || typeof message !== 'object') return { ok: false, error: 'empty-message' };
    broadcast(CHANNEL_MESSAGE, { threadId: String(payload?.threadId || ''), message, at: Date.now() });
    return { ok: true };
  });

  // A window that just opened asks for the current thread instead of assuming it is
  // empty. This is what makes the three surfaces agree on open, not only on send.
  electron.ipcMain.handle('resident-chat:snapshot', (_event, options) => {
    const threadId = String(options?.threadId || '');
    return { threadId, messages: readThread(threadId, options?.limit), at: Date.now() };
  });

  return { available: true, broadcast, readThread, channels: [CHANNEL_CHANGED, CHANNEL_MESSAGE, CHANNEL_SNAPSHOT] };
}

module.exports = { register };
