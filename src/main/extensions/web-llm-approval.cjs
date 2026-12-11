'use strict';

// Confirmation channel for the Web LLM tool bridge.
//
// The shared approval channel (approval-request.cjs) has no renderer listener
// yet, so an "ask" there is denied on the spot. The Web LLM bridge can hand
// real commands to a remote page, so it asks through a native, modal Electron
// dialog instead. No dialog (no Electron, no window, an error) means deny.
const approvals = require('./approval-request.cjs');

const DETAIL_LIMIT = 800;

function describeInput(toolName, input = {}) {
  const raw = toolName === 'Bash' ? input.command
    : toolName === 'Grep' ? `${input.pattern ?? ''}${input.path ? ' @ ' + input.path : ''}`
      : toolName === 'Write' ? `${input.file_path ?? ''}（${String(input.content ?? '').length} 字符）`
        : toolName === 'Edit' ? `${input.file_path ?? ''}\n- ${String(input.old_string ?? '').slice(0, 200)}\n+ ${String(input.new_string ?? '').slice(0, 200)}`
          : input.file_path ?? input.path ?? '';
  const text = String(raw ?? '');
  return text.length > DETAIL_LIMIT ? text.slice(0, DETAIL_LIMIT) + '…' : text;
}

function loadElectron() {
  try {
    return require('electron');
  } catch {
    return null;
  }
}

/**
 * @param {{ electron?: object, channel?: object }} [options] injectable for tests
 * @returns {{ granted: Function, emit: Function }}
 */
function createDialogApprovals(options = {}) {
  const channel = options.channel || approvals;
  return {
    granted: (sessionKey, toolName) => channel.granted(sessionKey, toolName),
    async emit(_target, request = {}) {
      const electron = options.electron || loadElectron();
      const dialog = electron?.dialog;
      if (!dialog || typeof dialog.showMessageBox !== 'function') {
        return { decision: 'deny', reason: '没有可用的确认窗口' };
      }
      const toolName = String(request.toolName || '');
      // A blanket session grant for a shell is too broad; commands are always asked one by one.
      const offerSession = toolName !== 'Bash';
      const buttons = offerSession ? ['允许一次', '本会话内始终允许此工具', '拒绝'] : ['允许一次', '拒绝'];
      const denyIndex = buttons.length - 1;
      try {
        const windows = electron.BrowserWindow?.getAllWindows?.() || [];
        const parent = electron.BrowserWindow?.getFocusedWindow?.() || windows.find((w) => !w.isDestroyed?.()) || null;
        const box = {
          type: 'warning',
          title: '网页大模型请求本地操作',
          message: `网页大模型想要使用工具 ${toolName}`,
          detail: `${request.reason || '需要你确认'}\n\n${describeInput(toolName, request.toolInput)}\n\n这是网页上的模型发出的请求，不是你输入的内容；不确定就拒绝。`,
          buttons,
          defaultId: denyIndex,
          cancelId: denyIndex,
          noLink: true,
        };
        const answer = await (parent ? dialog.showMessageBox(parent, box) : dialog.showMessageBox(box));
        if (answer.response === 0) return { decision: 'allow-once' };
        if (offerSession && answer.response === 1) {
          channel.grant(request.sessionKey, toolName);
          return { decision: 'allow-session-tool' };
        }
        return { decision: 'deny', reason: '你拒绝了这次操作' };
      } catch (error) {
        return { decision: 'deny', reason: '确认窗口出错：' + (error?.message || error) };
      }
    },
  };
}

module.exports = { createDialogApprovals, describeInput };
