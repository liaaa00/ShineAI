// Regression tests for the briefing and task-overview defects.
//
// Both had the same root cause family: a value that meant "nothing yet" was shown
// to the user as if it were content. Specifically:
//   * "新会话 13:48:10" is an auto-generated placeholder, but the briefing printed
//     it as the task name.
//   * `waiting_input` means "the turn ended", but both the briefing and the overview
//     reported it as work blocked on the user.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const overviewSource = fs.readFileSync(
  path.join(root, 'src/renderer/assets/dev-butler-overview.mjs'),
  'utf8',
);
const mainSource = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');

// The overview module imports translations at load time, so the classifier is
// exercised by evaluating the file with a minimal `instance` global.
const classify = (() => {
  const code = overviewSource
    .replace(/^import[\s\S]*?;$/gm, '')
    .replace(/export\s+/g, '');
  const factory = new Function(
    'instance',
    `${code}\nreturn { describeButlerSession, describeButlerTeam, isPlaceholderSessionName };`,
  );
  return factory({
    language: 'zh-CN',
    t: key => key,
  });
})();

test('placeholder session names are detected, real titles are not', () => {
  assert.equal(classify.isPlaceholderSessionName('新会话'), true);
  assert.equal(classify.isPlaceholderSessionName('新会话 13:48:10'), true);
  assert.equal(classify.isPlaceholderSessionName('新会话 08:29:02'), true);
  assert.equal(classify.isPlaceholderSessionName('Untitled session'), true);
  assert.equal(classify.isPlaceholderSessionName(''), true);
  assert.equal(classify.isPlaceholderSessionName('模型切换'), false);
  assert.equal(classify.isPlaceholderSessionName('修一下 lite-hr 的构建'), false);
  assert.equal(classify.isPlaceholderSessionName('分析 desktop-agent-ui 项目'), false);
});

test('an idle session is not reported as needing attention', () => {
  const idle = classify.describeButlerSession({ status: 'waiting_input' });
  assert.notEqual(idle.statusKind, 'waiting', 'waiting_input is "turn over", not "blocked"');

  const idleTwo = classify.describeButlerSession({ status: 'idle' });
  assert.notEqual(idleTwo.statusKind, 'waiting');
});

test('a session actually blocked on the user is reported as waiting', () => {
  for (const status of ['waiting_confirmation', 'waiting_ask_question', 'waiting_plan_approval', 'waiting_user']) {
    const described = classify.describeButlerSession({ status });
    assert.equal(described.statusKind, 'waiting', `${status} blocks the run`);
  }
});

test('a live detection still marks a session as needing attention', () => {
  const described = classify.describeButlerSession({
    status: 'waiting_input',
    needsAttention: true,
  });
  assert.equal(described.statusKind, 'waiting');
});

test('a running session is never demoted to waiting by a stale flag', () => {
  const described = classify.describeButlerSession({ status: 'running', needsAttention: true });
  assert.equal(described.statusKind, 'running');
});

test('terminal outcomes outrank stale attention flags', () => {
  assert.equal(classify.describeButlerSession({ status: 'completed', needsAttention: true }).statusKind, 'completed');
  assert.equal(classify.describeButlerSession({ status: 'error', needsAttention: true }).statusKind, 'error');
});

test('the briefing excludes idle sessions and existing sessions with no title', () => {
  // The selection rule in the main process must reference the blocking set rather
  // than treating every unfinished session as pending.
  const builder = mainSource.slice(
    mainSource.indexOf('a0i=function(a0j,a0k,a0l'),
    mainSource.indexOf('}(a0g,a0h,a0f,a06)'),
  );
  assert.ok(builder.length > 0, 'briefing builder present');
  assert.ok(builder.includes('Rq["has"]'), 'uses the blocking-status set');
  assert.ok(!builder.includes('"waiting_input"===a0s["status"]'), 'no longer lists idle sessions');
});

test('the briefing drops entries it cannot name', () => {
  const builder = mainSource.slice(
    mainSource.indexOf('a0i=function(a0j,a0k,a0l'),
    mainSource.indexOf('}(a0g,a0h,a0f,a06)'),
  );
  assert.ok(builder.includes('"filter"](Boolean)'), 'unnamed entries are filtered out');
  assert.ok(builder.includes('Qbr(a0s,'), 'titles are resolved, not copied from the row');
});

test('the placeholder pattern tolerates the timestamp the auto-namer appends', () => {
  const match = /tme=\/\^(.*?)\$\/i/.exec(mainSource);
  assert.ok(match, 'placeholder regex present');
  const regex = new RegExp(`^${match[1].replace(/\\\\s/g, '\\s').replace(/\\\\d/g, '\\d')}$`, 'i');
  assert.equal(regex.test('新会话 13:48:10'), true);
  assert.equal(regex.test('新会话'), true);
  assert.equal(regex.test('模型切换'), false);
});

// ---- chat rendering ------------------------------------------------------
// The chat bubble used to render message text as one pre-wrap string, so a
// generated briefing displayed its own markup ("**需要你处理（5）**").

test('the chat renderer emits text without markup markers', async () => {
  const bundle = fs.readFileSync(
    path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'),
    'utf8',
  );
  const start = bundle.indexOf('function assistantInlineNodes(');
  const end = bundle.indexOf('function MessageBubble({ message: message2 })');
  assert.ok(start > 0 && end > start, 'renderer is present in the bundle');
  const renderer = bundle.slice(start, end);

  // Minimal JSX runtime: produce a plain object tree, then flatten it the same way
  // React would, so the assertion is about what the user actually reads.
  const jsx = (type, props) => ({ type, props: props || {} });
  const jsxRuntimeExports = { jsx, jsxs: jsx };
  const h = new Function(
    'jsxRuntimeExports',
    `${renderer}\nreturn AssistantMessageText;`,
  )(jsxRuntimeExports);

  const flatten = node => {
    if (node === null || node === undefined || node === false) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(flatten).join('');
    const children = node.props?.children;
    return Array.isArray(children) ? children.map(flatten).join('') : flatten(children);
  };

  const text = flatten(h({ text: '**需要你处理（2）**\n- 修一下构建\n- 对齐接口' }));
  assert.ok(!text.includes('**'), `markup leaked into the UI: ${text}`);
  assert.ok(text.includes('需要你处理'));
  assert.ok(text.includes('修一下构建'));
  assert.ok(text.includes('对齐接口'));
});

test('the chat renderer leaves ordinary prose untouched', () => {
  const bundle = fs.readFileSync(
    path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'),
    'utf8',
  );
  const start = bundle.indexOf('function assistantInlineNodes(');
  const end = bundle.indexOf('function MessageBubble({ message: message2 })');
  const jsx = (type, props) => ({ type, props: props || {} });
  const jsxRuntimeExports = { jsx, jsxs: jsx };
  const h = new Function('jsxRuntimeExports', `${bundle.slice(start, end)}\nreturn AssistantMessageText;`)(jsxRuntimeExports);
  const flatten = node => {
    if (node === null || node === undefined || node === false) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(flatten).join('');
    const children = node.props?.children;
    return Array.isArray(children) ? children.map(flatten).join('') : flatten(children);
  };
  // A line that merely starts with an asterisk must not lose its text, and a
  // literal `a * b` must survive as written.
  const text = flatten(h({ text: '计算 a * b 的结果：\n已按你的要求修好了。' }));
  assert.ok(text.includes('a * b'), 'literal asterisk preserved');
  assert.ok(text.includes('已按你的要求修好了'));
});

// ---- overview title ------------------------------------------------------
test('the overview hides placeholder session names instead of showing timestamps', () => {
  const bundle = fs.readFileSync(
    path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'),
    'utf8',
  );
  const start = bundle.indexOf('function normalizeSessionItem(');
  const end = bundle.indexOf('function normalizeTeamItem(', start);
  assert.ok(start > 0 && end > start);
  const block = bundle.slice(start, end);

  // The stored name must be filtered, not used directly.
  assert.ok(block.includes('isPlaceholderSessionName(storedTitle)'), 'placeholder names are filtered');
  // The fallback chain must be parenthesised: without it the conditional swallows
  // the whole `a || b || c` chain and every row renders the fallback.
  assert.ok(
    /title: title2 \|\| detail2 \|\| \(instance\.language/.test(block),
    'fallback conditional is parenthesised so real titles survive',
  );
});
