import assert from 'node:assert/strict';
import test from 'node:test';
import { createBrandIcons } from '../src/renderer/assets/dev-brand-icons.mjs';
import {
  detectSideChatSourceInfo,
  extractLatestAssistantSummary,
  formatSideChatHandoffText,
  pickSecondaryCandidates,
  toggleSplitPaneState,
} from '../src/renderer/assets/dev-split-pane.mjs';

const fakeJsxRuntime = {
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
};

test('brand icons render distinct custom SVG primitives with active duotone styling', () => {
  const icons = createBrandIcons(fakeJsxRuntime);
  const names = [
    'WorkbenchNavIcon',
    'SessionsNavIcon',
    'TerminalNavIcon',
    'MoreNavIcon',
    'SettingsNavIcon',
    'XiaoguangEntryIcon',
    'DecisionHubEntryIcon',
    'SplitSideChatIcon',
  ];
  for (const name of names) {
    assert.equal(typeof icons[name], 'function', `${name} should be a component function`);
    const inactive = icons[name]({ active: false });
    const active = icons[name]({ active: true });
    assert.equal(inactive.type, 'svg');
    assert.equal(active.type, 'svg');
    assert.ok(String(active.props.className).includes('is-active'));
    assert.ok(!String(inactive.props.className).includes('is-active'));
  }
});

test('pickSecondaryCandidates excludes primary, secondary, terminated, prototype, and side-ask sessions while prioritizing active ones', () => {
  const sessions = [
    { id: 'primary', status: 'running', lastActiveAt: '2026-11-27T10:00:00Z' },
    { id: 'sec', status: 'idle', lastActiveAt: '2026-11-27T10:05:00Z' },
    { id: 'dead', status: 'terminated', lastActiveAt: '2026-11-27T10:10:00Z' },
    { id: 'proto', status: 'idle', proto: true, lastActiveAt: '2026-11-27T10:11:00Z' },
    { id: 'side-a', status: 'idle', config: { metadata: { sideAsk: true, sideAskParentSessionId: 'primary' } }, lastActiveAt: '2026-11-27T10:15:00Z' },
    { id: 'done', status: 'completed', lastActiveAt: '2026-11-27T10:12:00Z' },
    { id: 'run', status: 'running', lastActiveAt: '2026-11-27T09:00:00Z' },
    { id: 'wait', status: 'waiting_input', lastActiveAt: '2026-11-27T09:30:00Z' },
  ];
  const result = pickSecondaryCandidates(sessions, 'primary', {
    secondarySessionId: 'sec',
    isPrototype: (s) => Boolean(s.proto),
  });
  assert.deepEqual(result.map((s) => s.id), ['run', 'wait', 'done']);
});

test('extractLatestAssistantSummary skips thinking/tool blocks and strips goal_progress markers', () => {
  const messages = [
    { role: 'user', content: '查一下这个问题' },
    { role: 'assistant', content: '真实结论 A\n<!-- goal_progress {"step":1} -->' },
    { role: 'assistant', isThinking: true, content: '内部思考' },
    { role: 'assistant', fileChange: true, content: 'diff' },
  ];
  assert.equal(extractLatestAssistantSummary(messages), '真实结论 A');
  const formatted = formatSideChatHandoffText({ sourceName: '方案讨论', summary: '真实结论 A', zh: true });
  assert.ok(formatted.includes('【来自副栏「方案讨论」的结论】'));
  assert.ok(formatted.includes('真实结论 A'));
});

test('detectSideChatSourceInfo identifies synced side-chat sessions accurately', () => {
  assert.equal(detectSideChatSourceInfo({ config: {} }), null);
  const info = detectSideChatSourceInfo({
    config: {
      systemPromptAppend: '---\n这是从主会话 「架构审查」（ID: s-123）打开的侧边聊天，继承到最新一条消息为止的对话摘要。',
    },
  });
  assert.deepEqual(info, { hasContext: true, sourceName: '架构审查', sourceId: 's-123' });
});

test('toggleSplitPaneState opens split pane without creating junk sessions and closes cleanly on second click', () => {
  const uiState = {
    sessionDisplayMode: 'single',
    secondarySessionId: null,
    focusedSplitPane: 'primary',
    newSessionEntryActive: true,
    closedEntry: false,
    setSessionDisplayMode(m) { this.sessionDisplayMode = m; },
    setSecondarySessionId(id) { this.secondarySessionId = id; },
    setFocusedSplitPane(p) { this.focusedSplitPane = p; },
    closeNewSessionEntryView() { this.closedEntry = true; this.newSessionEntryActive = false; },
  };
  const opened = toggleSplitPaneState({ uiState, sessionState: { selectedSessionId: 's-1' } });
  assert.equal(opened, 'opened-empty');
  assert.equal(uiState.sessionDisplayMode, 'split-2');
  assert.equal(uiState.focusedSplitPane, 'secondary');
  assert.equal(uiState.closedEntry, true);

  const closed = toggleSplitPaneState({ uiState, sessionState: { selectedSessionId: 's-1' } });
  assert.equal(closed, 'closed');
  assert.equal(uiState.sessionDisplayMode, 'single');
  assert.equal(uiState.secondarySessionId, null);
});
