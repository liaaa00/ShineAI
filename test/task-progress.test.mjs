import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { displayToolName, displayRuntimeActivity, formatTaskElapsed, deriveTaskProgress, formatOperationStepLabel, createTaskProgressUI } from '../src/renderer/assets/dev-task-progress.mjs';
import { deriveLiveSteps } from '../src/renderer/assets/dev-live-status-card.mjs';
import { patchTaskProgressMain, patchTaskProgressRenderer, patchTaskProgressHtml } from '../scripts/patch-task-progress.mjs';
const user = { role: 'user', timestamp: 100000, content: '检查项目' };
const use = (id, toolName = 'Bash') => ({ role: 'tool_use', toolUseId: id, toolName, timestamp: 101000 });
const result = (id, extra = {}) => ({ role: 'tool_result', toolUseId: id, timestamp: 102000, ...extra });
const answer = { role: 'assistant', content: '检查结果如下。', timestamp: 103000 };
const derive = (extra = {}) => deriveTaskProgress({ sessionId: 's', status: 'running', now: 108000, messages: [user], ...extra });
test('tool aliases and elapsed time are readable Chinese', () => {
  assert.equal(displayToolName('mcp__builtin__grep'), '搜索内容');
  assert.equal(displayToolName('Read'), '读取文件');
  assert.equal(displayToolName('unknown'), '调用工具');
  assert.equal(formatTaskElapsed(402), '6 分 42 秒');
  assert.equal(displayRuntimeActivity('Turn completed (waiting for next input, tokens: 314)'), '本轮回复已结束，等待下一条消息');
  assert.equal(displayRuntimeActivity('Turn completed (waiting for next input, tokens: 1,234)'), '本轮回复已结束，等待下一条消息');
  assert.equal(
    displayRuntimeActivity('Turn completed (waiting for next input, tokens: 0)', true, {
      sessionStatus: 'waiting_input',
      messages: [user, { role: 'assistant', content: 'API Error: 400 {"error":{"message":"claude-opus-5-5 requires adaptive thinking"}}', timestamp: 103000 }]
    }),
    '本轮请求失败，请检查模型或配置后重试'
  );
  assert.equal(
    displayRuntimeActivity('Turn completed (waiting for next input, tokens: 0)', true, {
      sessionStatus: 'error',
      messages: [user, answer]
    }),
    '本轮请求失败，请检查模型或配置后重试'
  );
  assert.equal(displayRuntimeActivity('npm run test'), 'npm run test');
  assert.equal(displayRuntimeActivity('Thinking', false), 'Thinking');
});
test('an API error assistant reply surfaces as failed instead of normal completion', () => {
  const apiErr = { role: 'assistant', content: 'API Error: 400 {"error":{"message":"requires adaptive thinking"}}', timestamp: 103000 };
  const p = derive({ status: 'waiting_input', messages: [user, apiErr] });
  assert.equal(p.stage, 'failed');
  assert.equal(p.visible, false);
  assert.match(p.label, /失败/);
});
test('runtime counts come from actual uses and results, not plan or percentages', () => {
  const p = derive({ messages: [user, use('a', 'Read'), result('a'), use('b')] });
  assert.equal(p.stage, 'tool'); assert.equal(p.label, '正在执行命令');
  assert.equal(p.completed, 1); assert.equal(p.pending, 1); assert.equal(p.total, 2);
  // 工具组摘要已经给出操作计数，状态条不再重复同一批数字。
  assert.doesNotMatch(p.summary, /1 个操作成功/);
  assert.doesNotMatch(p.summary, /1 个进行中/);
  assert.equal(p.animate, true); assert.equal('percent' in p, false);
});
test('counts exclude older turns and results must match tool IDs', () => {
  const p = derive({ messages: [use('old'), result('old'), user, use('new'), result('different')] });
  assert.equal(p.total, 1); assert.equal(p.completed, 0); assert.equal(p.pending, 1);
});
test('a settled result beats late running status and old lastActivity', () => {
  const p = derive({ messages: [user, use('a'), result('a')], toolStatus: { status: 'running', toolUseId: 'a', toolName: 'Bash' }, lastActivity: { type: 'tool', toolName: 'Bash' } });
  assert.equal(p.stage, 'thinking'); assert.equal(p.pending, 0);
  const old = derive({ toolStatus: { status: 'running', toolUseId: 'old', toolName: 'Bash', startedAt: 99000 } });
  assert.equal(old.stage, 'thinking');
});
test('gateway names resolve to a Chinese operation while raw params stay in details', () => {
  const p = derive({ messages: [user, { ...use('a', 'call_mcp_tool'), toolInput: JSON.stringify({ tool_name: 'mcp__tools__read_file', file_path: 'D:/example.txt' }) }] });
  assert.equal(p.label, '正在读取文件'); assert.equal(p.rawDetail, 'D:/example.txt');
});
test('permission, question, pause, error and stop never show a running animation', () => {
  for (const [input, stage] of [[{ pendingPermission: true }, 'waiting'], [{ pendingAskQuestion: true }, 'waiting'], [{ pendingPlanApproval: true }, 'waiting'], [{ status: 'paused' }, 'paused'], [{ status: 'error' }, 'failed'], [{ status: 'terminated' }, 'stopped'], [{ status: 'interrupted' }, 'interrupted']]) {
    const p = derive({ streaming: true, ...input }); assert.equal(p.stage, stage); assert.equal(p.animate, false);
  }
});
test('a finished turn no longer keeps a status strip above the composer', () => {
  // 与 WorkBuddy 对齐：过程信息由对话内的折叠头承载，输入框上方不再常驻状态框。
  const p = derive({ status: 'waiting_input', streaming: true, messages: [user, use('a'), result('a'), answer] });
  assert.equal(p.stage, 'complete'); assert.equal(p.animate, false); assert.equal(p.elapsed, 3);
  assert.equal(p.label, '本轮回复已结束');
  assert.equal(p.visible, false, 'a finished turn must not show a strip');
  assert.doesNotMatch(p.label, /全部完成|任务成功/);
});

test('the floating bottom status strip stays hidden because native views carry those states', () => {
  const { TaskProgress } = createTaskProgressUI();
  for (const input of [
    { pendingPermission: true },
    { pendingAskQuestion: true },
    { status: 'error' },
    { status: 'waiting_input', messages: [user, answer], jobs: [{ sessionId: 's', toolUseId: 'a', status: 'running' }] },
    { status: 'waiting_input', messages: [user, answer] },
  ]) {
    assert.equal(derive(input).visible, false);
    assert.equal(TaskProgress(input), null);
  }
});
test('missing tool results and unknown background outcomes do not become success', () => {
  const p = derive({ status: 'waiting_input', messages: [user, use('a'), answer] });
  assert.equal(p.stage, 'unconfirmed'); assert.equal(p.completed, 0); assert.equal(p.animate, false);
  const bg = derive({ status: 'waiting_input', messages: [user, use('a'), result('a'), answer], jobs: [{ sessionId: 's', toolUseId: 'a', status: 'exited' }] });
  assert.equal(bg.stage, 'unconfirmed'); assert.equal(bg.completed, 0);
});
test('background process stays visible as a badge after the model reply ends', () => {
  const p = derive({ status: 'waiting_input', messages: [user, use('a'), result('a'), answer], jobs: [{ sessionId: 's', toolUseId: 'a', status: 'running' }, { sessionId: 'other', status: 'running' }] });
  assert.equal(p.stage, 'background'); assert.equal(p.animate, false); assert.equal(p.background.length, 1);
  assert.equal(p.label, '回复已结束'); assert.equal(p.completed, 0);
});
test('failed results and nonzero exits are counted as failures, not successes', () => {
  for (const input of [{ messages: [user, use('a'), result('a', { isError: true }), answer] }, { messages: [user, use('a'), result('a'), answer], jobs: [{ sessionId: 's', toolUseId: 'a', status: 'exited', exitCode: 1 }] }]) {
    const p = derive({ status: 'waiting_input', ...input }); assert.equal(p.completed, 0); assert.equal(p.failed, 1); assert.equal(p.label, '本轮回复已结束');
  }
});
test('idle empty sessions have no invented task; elapsed accepts ISO times', () => {
  assert.equal(derive({ status: 'idle', messages: [] }).visible, false);
  const p = derive({ messages: [{ ...user, timestamp: new Date(100000).toISOString() }, { ...answer, timestamp: new Date(103000).toISOString() }], status: 'waiting_input' });
  assert.equal(p.elapsed, 3);
  assert.equal(p.visible, false, 'a finished turn shows no strip above the composer');
});
test('a quiet running turn stays a wait instead of being declared unresponsive', () => {
  // A request was just sent: an honest wait, no invented activity claim.
  const fresh = derive({ messages: [user], now: 105000 });
  assert.equal(fresh.stage, 'thinking');
  assert.equal(fresh.animate, true);
  assert.match(fresh.label, /等待模型返回/);
  // Reasoning models can think for minutes before streaming anything. Silence
  // is not failure, so a long quiet wait must stay a wait: no timeout error,
  // no frozen clock, no claim that the session is broken.
  const quiet = derive({ messages: [user], now: 240000 });
  assert.equal(quiet.stage, 'thinking');
  assert.equal(quiet.animate, true);
  assert.doesNotMatch(quiet.label, /长时间无响应|无响应|失败/);
  assert.equal(quiet.elapsed, 140, 'The clock keeps reflecting the real wait');
  const long = derive({ messages: [user], now: 3600000 });
  assert.equal(long.stage, 'thinking');
  assert.doesNotMatch(long.label, /长时间无响应|无响应/);
  // Real evidence still distinguishes the sub-states.
  const streaming = derive({ messages: [user, { role: 'assistant', isDelta: true, content: '部分', timestamp: 100500 }], now: 240000 });
  assert.equal(streaming.animate, true); assert.equal(streaming.stage, 'answer');
  assert.equal(streaming.elapsed, 140);
  const toolRun = derive({ messages: [user, use('live')], now: 240000 });
  assert.equal(toolRun.stage, 'tool'); assert.equal(toolRun.animate, true);
  // Terminal and waiting states still win over the running heuristic.
  assert.equal(derive({ status: 'interrupted', messages: [user], now: 240000 }).stage, 'interrupted');
  assert.equal(derive({ pendingPermission: true, messages: [user], now: 240000 }).stage, 'waiting');
});
test('patches reproduce without duplication and distinguish plan completion', () => {
  for (const [file, patch] of [['src/main/index.js', patchTaskProgressMain], ['src/renderer/assets/index-0LVJEr5c.js', patchTaskProgressRenderer], ['src/renderer/index.html', patchTaskProgressHtml]]) {
    const source = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    const once = patch(source); assert.equal(patch(once), once);
    if (file.endsWith('index-0LVJEr5c.js')) {
      assert.equal(once.split('jsxRuntimeExports.jsx(TaskProgressUI.TaskProgress,').length - 1, 1);
      assert.match(once, /allCompleted: "计划步骤已完成"/);
    }
    if (file === 'src/main/index.js') {
      assert.match(once, /'alwaysReplyInChinese':!0x0,/);
      assert.match(once, /技能中的英文模板不能覆盖这一语言要求/);
    }
  }
});

test('live step card operations get readable Chinese labels and concise summaries', () => {
  const skillUse = { ...use('sk1', 'invoke_skill'), toolInput: JSON.stringify({ name: 'windows-font-check' }) };
  const shell1 = { ...use('sh1', 'shell'), toolInput: JSON.stringify({ command: 'cd "C:\\Windows" && Get-HotFix | Select-Object -First 5' }) };
  const shell2 = { ...use('sh2', 'shell'), toolInput: JSON.stringify({ command: 'reg query "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"' }) };
  const p = derive({ messages: [user, skillUse, result('sk1'), shell1, shell2] });
  assert.equal(p.operations.length, 3);
  assert.equal(p.operations[0].label, '加载技能 · windows-font-check');
  assert.equal(p.operations[1].label, '执行命令 · Get-HotFix | Select-Object -First 5');
  assert.match(p.operations[2].label, /^执行命令 · reg query /);
  assert.notEqual(p.operations[1].label, p.operations[2].label);

  const steps = deriveLiveSteps({ progress: p, liveLabel: '正在运行命令', waitingFirstReply: false, zh: true });
  assert.equal(steps.length, 3);
  assert.equal(steps[0].label, '加载技能 · windows-font-check');
  assert.equal(steps[0].status, 'completed');
  assert.equal(steps[1].status, 'in_progress');
  assert.doesNotMatch(steps.map(s => s.label).join('\n'), /^(?:invoke_skill|shell)$/m);

  // Even direct deriveLiveSteps input without precomputed .label gets formatted
  const direct = deriveLiveSteps({
    progress: { operations: [{ name: 'shell', input: { command: 'whoami' }, state: 'running' }] },
    liveLabel: '正在运行命令',
    waitingFirstReply: false,
    zh: true,
  });
  assert.equal(direct[0].label, '执行命令 · whoami');
  assert.equal(formatOperationStepLabel({ name: 'Read', input: { file_path: 'D:/a/b/font.css' } }, true), '读取文件 · font.css');
});

