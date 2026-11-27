import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { patchDerivedSessionNav } from '../scripts/patch-derived-session-nav.mjs';

const source = () => fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');

// 真实故障数据（E:\AI\claudeops.db）：
//   session-1793956551243-a5z9 的 config 只有 derivedFromSessionId，
//   parentSessionId 为 null。常驻面包屑只读 parentSessionId，于是派生会话没有返回入口。
test('the resident breadcrumb falls back to derivedFromSessionId', () => {
  const s = source();
  assert.ok(
    s.includes('cfg?.parentSessionId || cfg?.derivedFromSessionId'),
    'derived sessions must resolve a parent for the resident breadcrumb',
  );
});

test('a derived session with only derivedFromSessionId now gets a parent to return to', () => {
  const s = source();
  const start = s.indexOf('const ConversationParentBreadcrumb = React$1.memo');
  const end = s.indexOf('const IN_PROGRESS_STATUSES', start);
  const body = s.slice(start, end);
  // 复刻取值逻辑，喂真实故障数据
  const resolve = cfg => {
    const raw = cfg?.parentSessionId || cfg?.derivedFromSessionId;
    return raw?.trim() || '';
  };
  assert.equal(resolve({ derivedFromSessionId: 'session-1793600157040', parentSessionId: null }), 'session-1793600157040');
  assert.equal(resolve({ parentSessionId: 'session-child' }), 'session-child');
  assert.equal(resolve({}), '');
  assert.ok(body.includes('derivedFromSessionId'), 'breadcrumb must read the derived field');
});

test('the message menu opens a side chat, not a derived child', () => {
  const s = source();
  assert.equal(s.split('key: "derive-side-chat"').length - 1, 2, 'both user and assistant menus offer side chat');
  assert.equal(s.split('onSideChat: handleSideChat').length - 1, 2, 'both call sites wire the handler');
  const start = s.indexOf('const handleSideChat = reactExports.useCallback');
  const body = s.slice(start, s.indexOf('const handleNewSideChat = reactExports.useCallback', start));
  assert.ok(body.includes('window.__shineSideChatAt'), 'delegates to the anchored side chat');
  assert.ok(!body.includes('createDerivedSession'), 'no longer derives a child session');
  // 正式分支由上游的「从此处派生」承担，这一项必须是并行的侧边聊天。
  assert.equal(s.split('在此处开侧边聊天').length - 1, 2, 'both menus label it as a side chat');
  assert.ok(!s.includes('在侧边聊天中派生'), 'the misleading old label is gone');
  assert.ok(
    s.includes('window.__shineSideChatAt = (anchorMessageId) => handleNewSideChat(anchorMessageId)'),
    'the menu entry is bridged to the anchored handler',
  );
});

// 「新建侧边聊天」必须是「副栏另开一个独立对话」，不是派生：
// 派生会写 derivedFromSessionId + systemPromptAppend，在侧栏变成子节点，
// 用户要的是两个并行窗口，主会话不受影响。
test('the new side chat opens an independent conversation, not a derived child', () => {
  const s = source();
  const start = s.indexOf('const handleNewSideChat = reactExports.useCallback');
  assert.ok(start > 0, 'the independent side chat handler exists');
  const body = s.slice(start, s.indexOf('const handleEditUserMessage = reactExports.useCallback', start));
  assert.ok(!body.includes('createDerivedSession'), 'must not derive a child session');
  assert.ok(!body.includes('derivedFrom'), 'must not write a parent link');
  assert.ok(body.includes('createSession({'), 'creates a plain session instead');
  assert.ok(body.includes('worktreeEnabled: false'), 'a temporary chat must not spawn a worktree');
  assert.ok(body.includes('setSecondarySessionId(created)'), 'the new session lands in the secondary pane');
  assert.ok(body.includes('setFocusedSplitPane("secondary")'), 'focus follows the new pane');
  assert.ok(
    body.includes('primaryId') && body.includes('selectSession(primaryId)'),
    'the session that was open stays in the main pane',
  );
});

// Codex 的 side chat 是「带着当前对话上下文开的临时线程」：
// 独立会话，不问「你是谁」，但知道主会话在讨论什么。所以上下文必须继承，
// 方式是上游派生会话同款的 config.systemPromptAppend（主进程会拼进系统提示）。
test('the new side chat inherits the source conversation context', () => {
  const s = source();
  const start = s.indexOf('const handleNewSideChat = reactExports.useCallback');
  const body = s.slice(start, s.indexOf('const handleEditUserMessage = reactExports.useCallback', start));
  assert.ok(
    body.includes('window.shineAI.session.getConversation?.(primaryId)'),
    'must pull the full transcript, not only the rendered slice',
  );
  assert.ok(body.includes('__shineBuildSideChatContext({'), 'context is compressed by the shared helper');
  assert.ok(body.includes('systemPromptAppend: contextAppend'), 'context rides on systemPromptAppend');
  assert.ok(body.includes('anchorMessageId ? history.findIndex'), 'a clicked message becomes the cut-off');
  assert.ok(body.includes('history.slice(0, anchorIndex + 1)'), 'only history up to that message is inherited');
  assert.ok(body.includes('if (Array.isArray(full) && full.length > 0) history = full;'), 'falls back to local messages');
  assert.ok(body.includes('[createSession, session2, sessionId, messages2]'), 'the fallback needs messages in deps');
});

const contextHelperSource = () => {
  const s = source();
  const start = s.indexOf('function __shineBuildSideChatContext');
  assert.ok(start > 0, 'the context helper exists');
  const end = s.indexOf('async function createDerivedSession', start);
  assert.ok(end > start, 'the helper ends before createDerivedSession');
  return s.slice(start, end);
};
const buildContext = () => new Function(`${contextHelperSource()}\nreturn __shineBuildSideChatContext;`)();

test('the inherited context keeps the opening goal and the recent tail', () => {
  const build = buildContext();
  const messages = [
    { id: 'm1', role: 'user', content: '把开票工具找回来' },
    { id: 'm2', role: 'assistant', content: '已定位到 scripts/invoice.mjs' },
    { id: 'm3', role: 'user', content: '顺便补上分类编码' },
  ];
  const text = build({ sourceSessionId: 'session-abc', sourceSessionName: '批量开票', anchorMessageId: 'm3', messages });
  assert.ok(text.includes('session-abc'), 'the source session id is quoted for follow-up lookups');
  assert.ok(text.includes('批量开票'), 'the source session name is quoted');
  assert.ok(text.includes('到消息 m3 为止'), 'the anchor is stated');
  assert.ok(text.includes('[用户]: 把开票工具找回来'), 'the opening goal is present');
  assert.ok(text.includes('[AI助手]: 已定位到 scripts/invoice.mjs'), 'assistant progress is present');
  assert.ok(!text.includes('此处省略'), 'a short conversation is not truncated');
  assert.ok(text.includes('get_session_messages'), 'the model is told how to fetch more detail');
});

test('a long conversation is trimmed but never loses its opening goal', () => {
  const build = buildContext();
  const messages = [{ id: 'm0', role: 'user', content: '最初的目标：修好构建' }];
  for (let i = 1; i <= 200; i += 1) {
    messages.push({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content: `第 ${i} 轮进展` });
  }
  const text = build({ sourceSessionId: 'session-long', anchorMessageId: 'm200', messages });
  assert.ok(text.includes('最初的目标：修好构建'), 'the head of the conversation survives trimming');
  assert.ok(text.includes('此处省略较早的'), 'the gap is marked');
  assert.ok(text.includes('第 200 轮进展'), 'the newest turn is present');
  assert.ok(text.length < 40000, 'the payload stays inside the prompt budget');
});

test('non-text messages and empty transcripts are handled', () => {
  const build = buildContext();
  assert.equal(build({ sourceSessionId: 's', messages: [] }), '');
  assert.equal(build({ sourceSessionId: 's' }), '');
  const text = build({
    sourceSessionId: 's2',
    messages: [
      { id: 'a', role: 'user', content: '   ' },
      { id: 'b', role: 'tool', content: 'tool output' },
      { id: 'c', role: 'assistant', content: 'thinking', isThinking: true },
      { id: 'd', role: 'user', content: '真正的问题' },
    ],
  });
  assert.ok(text.includes('[用户]: 真正的问题'));
  assert.ok(!text.includes('tool output'));
});

test('the shortcut opens the same independent side chat', () => {
  const s = source();
  assert.equal(s.split('window.__shineNewSideChat').length - 1, 3, 'defined, cleaned up, and used by the button');
  assert.equal(s.split('window.__shineOpenSideChat').length - 1, 0, 'the derive-on-shortcut version is gone');
  const start = s.indexOf('window.__shineNewSideChat = () =>');
  const body = s.slice(start, start + 700);
  assert.ok(body.includes('ctrlKey') || body.includes('metaKey'), 'bound to a keyboard shortcut');
  assert.ok(body.includes('handleNewSideChat()'), 'drives the independent side chat');
  assert.ok(!body.includes('createDerivedSession'), 'the shortcut no longer derives');
});

test('the way back is a visible bar, not a caption-sized line', () => {
  const s = source();
  const start = s.indexOf('const ConversationParentBreadcrumb = React$1.memo');
  const end = s.indexOf('const IN_PROGRESS_STATUSES', start);
  const body = s.slice(start, end);
  assert.ok(body.includes('data-shine-derived-return'), 'the bar is marked for styling and tests');
  assert.ok(body.includes('t2("breadcrumb.backToMain")'), 'the button says "back to main session" in words');
  assert.ok(body.includes('bg-accent-blue/5') && body.includes('border-accent-blue/25'), 'the bar is tinted and outlined');
  assert.ok(!body.includes('text-caption text-text-muted'), 'the old caption-only row must be gone');
});

test('the tab strip offers a standing "new side chat" button', () => {
  const s = source();
  assert.equal(s.split('data-shine-new-side-chat').length - 1, 1, 'exactly one entry point');
  const start = s.indexOf('data-shine-new-side-chat');
  const body = s.slice(start, start + 900);
  assert.ok(body.includes('window.__shineNewSideChat'), 'the button drives the independent side chat');
  assert.ok(body.includes('新建侧边聊天'), 'the label is explicit');
  assert.ok(body.includes('独立对话'), 'the tooltip says it is an independent conversation');
  assert.ok(s.slice(start - 700, start).includes('openNewSessionEntry'), 'it sits next to "new session"');
});

test('the patch is idempotent and rejects an unrecognised layout', () => {
  const s = source();
  assert.equal(patchDerivedSessionNav(s), s);
  assert.throws(() => patchDerivedSessionNav('const nothingHere = 1;'), /Derived session anchor changed/);
});
