'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDialogApprovals, describeInput } = require('../src/main/extensions/web-llm-approval.cjs');

function fakeChannel() {
  const grants = new Set();
  return {
    grants,
    grant: (session, tool) => grants.add(session + ':' + tool),
    granted: (session, tool) => grants.has(session + ':' + tool),
  };
}

function fakeElectron(response, seen = []) {
  return {
    BrowserWindow: { getFocusedWindow: () => ({ isDestroyed: () => false }), getAllWindows: () => [] },
    dialog: { showMessageBox: async (...args) => { seen.push(args); if (response instanceof Error) throw response; return { response }; } },
  };
}

test('dialog approvals map button choices to decisions and grant session tools', async () => {
  const channel = fakeChannel();
  const seen = [];
  const request = { sessionKey: 's1', toolName: 'Write', toolInput: { file_path: 'C:/x.txt', content: 'abc' }, reason: '需要你确认：写入' };

  const once = await createDialogApprovals({ electron: fakeElectron(0, seen), channel }).emit(null, request);
  assert.deepEqual(once, { decision: 'allow-once' });
  const box = seen[0][1];
  assert.deepEqual(box.buttons, ['允许一次', '本会话内始终允许此工具', '拒绝']);
  assert.equal(box.defaultId, 2, 'the safe button is the default');
  assert.match(box.detail, /C:\/x\.txt/);

  const session = await createDialogApprovals({ electron: fakeElectron(1), channel }).emit(null, request);
  assert.equal(session.decision, 'allow-session-tool');
  assert.equal(channel.granted('s1', 'Write'), true);

  const refused = await createDialogApprovals({ electron: fakeElectron(2), channel }).emit(null, request);
  assert.equal(refused.decision, 'deny');
});

test('shell commands are always asked one by one and failures deny', async () => {
  const channel = fakeChannel();
  const seen = [];
  const bash = { sessionKey: 's1', toolName: 'Bash', toolInput: { command: 'npm install' }, reason: '需要你确认' };
  const answer = await createDialogApprovals({ electron: fakeElectron(1, seen), channel }).emit(null, bash);
  assert.deepEqual(seen[0][1].buttons, ['允许一次', '拒绝']);
  assert.equal(answer.decision, 'deny');
  assert.equal(channel.granted('s1', 'Bash'), false);

  const broken = await createDialogApprovals({ electron: fakeElectron(new Error('boom')), channel }).emit(null, bash);
  assert.equal(broken.decision, 'deny');
  assert.match(broken.reason, /boom/);

  const none = await createDialogApprovals({ electron: {}, channel }).emit(null, bash);
  assert.equal(none.decision, 'deny');
});

test('describeInput bounds what the dialog shows', () => {
  assert.equal(describeInput('Bash', { command: 'x'.repeat(2000) }).length, 801);
  assert.match(describeInput('Edit', { file_path: 'a', old_string: 'o', new_string: 'n' }), /- o\n\+ n/);
});
