'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const longSession = require('../src/main/extensions/web-llm-long-session.cjs');
const { protocolReminder } = require('../src/main/extensions/web-llm-tools.cjs');

test('getSiteThresholds maps each known site family and custom fallback accurately', () => {
  assert.equal(longSession.getSiteThresholds('claude').maxTurns, 24);
  assert.equal(longSession.getSiteThresholds('claude').maxChars, 120_000);
  assert.equal(longSession.getSiteThresholds('gemini').maxTurns, 48);
  assert.equal(longSession.getSiteThresholds('gemini').maxChars, 320_000);
  assert.equal(longSession.getSiteThresholds('deepseek').maxTurns, 32);
  assert.equal(longSession.getSiteThresholds('chatgpt').maxTurns, 32);
  assert.equal(longSession.getSiteThresholds('my-selfhosted-site').maxTurns, 30);
});

test('conversation_too_long classification takes strict precedence over quota_exceeded', () => {
  const tooLongSamples = [
    'Your message was too long for this conversation. Please start a new chat.',
    'You have reached the maximum length for this conversation.',
    'This conversation is too long, please start a new conversation.',
    '当前对话已达长度上限，请开启新对话继续。',
    '对话过长，请新建对话继续。',
    '上下文长度已达上限',
    { code: 'conversation_too_long', message: 'limit reached' },
  ];
  for (const sample of tooLongSamples) {
    assert.equal(longSession.isConversationTooLongError(sample), true, `should match too-long: ${JSON.stringify(sample)}`);
    assert.equal(longSession.isQuotaExceededError(sample), false, `too-long must NOT be misclassified as quota: ${JSON.stringify(sample)}`);
  }

  const quotaSamples = [
    'You have hit your usage limit. Try again later.',
    'Rate limit exceeded / too many requests',
    'Claude 提示额度用完或被限流，请稍后再试。',
    { code: 'quota_exceeded', message: 'rate limited' },
  ];
  for (const sample of quotaSamples) {
    assert.equal(longSession.isConversationTooLongError(sample), false, `quota must NOT match too-long: ${JSON.stringify(sample)}`);
    assert.equal(longSession.isQuotaExceededError(sample), true, `should match quota: ${JSON.stringify(sample)}`);
  }

  // Long assistant prose merely discussing context limits must NOT trigger page notice
  const longProse = '关于上下文长度上限的说明：'.repeat(100);
  assert.equal(longSession.isConversationTooLongPageNotice(longProse), false);
  assert.equal(longSession.isConversationTooLongPageNotice('当前对话已达长度上限，请开启新对话。'), true);
});

test('shouldReinforceProtocol and detectProtocolDrift trigger only when needed', () => {
  assert.equal(longSession.shouldReinforceProtocol({ toolsEnabled: false, webTurnCount: 20, lastProtocolReinforcedTurn: 0 }), false);
  assert.equal(longSession.shouldReinforceProtocol({ toolsEnabled: true, webTurnCount: 11, lastProtocolReinforcedTurn: 0, charsSinceLastReinforce: 1000 }), false);
  assert.equal(longSession.shouldReinforceProtocol({ toolsEnabled: true, webTurnCount: 12, lastProtocolReinforcedTurn: 0, charsSinceLastReinforce: 1000 }), true);
  assert.equal(longSession.shouldReinforceProtocol({ toolsEnabled: true, webTurnCount: 5, lastProtocolReinforcedTurn: 0, charsSinceLastReinforce: 35_000, siteMaxChars: 120_000 }), true);
  assert.equal(longSession.shouldReinforceProtocol({ toolsEnabled: true, webTurnCount: 2, lastProtocolReinforcedTurn: 2, needsProtocolReminder: true }), true);

  assert.equal(
    longSession.detectProtocolDrift({ toolsEnabled: true, webTurnCount: 7, replyText: '我已修改 src/app.js', parsedCallCount: 0 }),
    false,
    'must not trigger before turn 8',
  );
  assert.equal(
    longSession.detectProtocolDrift({ toolsEnabled: true, webTurnCount: 10, replyText: '我已修改 src/app.js', parsedCallCount: 1 }),
    false,
    'must not trigger when a real tool call was emitted',
  );
  assert.equal(
    longSession.detectProtocolDrift({ toolsEnabled: true, webTurnCount: 10, replyText: '我已经修改了 src/app.js 并保存了最新逻辑。', parsedCallCount: 0 }),
    true,
  );
  assert.equal(
    longSession.detectProtocolDrift({
      toolsEnabled: true,
      webTurnCount: 10,
      replyText: '请更新如下完整代码：\n```js\n' + 'const x = 1;\n'.repeat(50) + '```',
      parsedCallCount: 0,
    }),
    true,
  );
  assert.match(protocolReminder(), /\[工具格式提醒\]/);
  assert.match(protocolReminder(), /shineai-tool/);
});

test('validateSelfSummary enforces quality gates and redacts secrets', () => {
  assert.equal(longSession.validateSelfSummary('太短了'), null);
  assert.equal(longSession.validateSelfSummary('当前对话已达长度上限，请开启新对话。' + ' '.repeat(30)), null);
  assert.equal(
    longSession.validateSelfSummary('好的先读文件：\n```shineai-tool\n{"name":"Read","input":{"file_path":"a.js"}}\n```\n后续再总结。'),
    null,
    'self-summary containing tool blocks must be rejected',
  );
  const valid = longSession.validateSelfSummary(
    '1. 核心目标：重构登录模块并修复缓存命中率。\n2. 已改文件：src/auth.js，注意切勿泄露 sk-proj-abc1234567890123456789012。\n3. 下一步：补齐回归测试。',
  );
  assert.ok(valid);
  assert.doesNotMatch(valid, /sk-proj-abc123/);
  assert.match(valid, /\[REDACTED/);
});

test('buildLocalDeterministicSummary extracts files, errors, recent dialogue, and redacts credentials', () => {
  const history = [
    { role: 'user', content: '帮我修复 auth.js 的 token 刷新，测试密钥是 sk-ant-SECRET98765432109876543210' },
    { role: 'tool_use', toolName: 'Read', toolInput: { file_path: 'src/config.js' }, content: 'src/config.js' },
    { role: 'tool_use', toolName: 'Edit', toolInput: { file_path: 'src/auth.js' }, content: 'src/auth.js' },
    { role: 'tool_result', toolName: 'Bash', isError: true, toolResult: 'FAIL: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig rejected' },
    { role: 'assistant', content: '已修改 src/auth.js，下一步运行全量测试并检查 ghp_123456789012345678901234567890123456。' },
    { role: 'user', content: '继续跑测试' },
  ];
  const summary = longSession.buildLocalDeterministicSummary(history, {
    workingDirectory: 'd:\\work\\demo',
    excludeLatestUserText: '继续跑测试',
  });
  assert.match(summary, /工作目录：d:\\work\\demo/);
  assert.match(summary, /已修改\/新建文件（1）：src\/auth\.js/);
  assert.match(summary, /已查看文件：src\/config\.js/);
  assert.match(summary, /近期工具报错/);
  assert.doesNotMatch(summary, /sk-ant-SECRET/);
  assert.doesNotMatch(summary, /ghp_1234567890/);
  assert.doesNotMatch(summary, /eyJhbGciOi/);
  assert.doesNotMatch(summary, /\[用户\] 继续跑测试/, 'current in-flight user message should not duplicate inside history summary');

  const midPrompt = longSession.buildMidLoopRecoveryPrompt({
    sysPrompt: '你是工程师',
    protocolPromptText: '[ShineAI 本地工具协议]',
    handoffSummary: summary,
    pendingToolResultsPrompt: '[ShineAI 工具结果]\n[工具结果 1] Read src/auth.js\n1\tcode',
  });
  assert.match(midPrompt, /\[系统指令\]/);
  assert.match(midPrompt, /\[对话接力摘要\]/);
  assert.match(midPrompt, /\[ShineAI 工具结果\]/);
});

test('estimateSessionUsageFromHistory respects latest handoff timestamp and trimMessageWindow maintains bounded metrics', () => {
  const est = longSession.estimateSessionUsageFromHistory([
    { role: 'user', content: 'hello world', timestamp: '2026-12-29T01:00:00Z' },
    { role: 'assistant', content: 'ok', timestamp: '2026-12-29T01:01:00Z' },
    { role: 'tool_result', toolResult: 'output text', timestamp: '2026-12-29T01:02:00Z' },
  ]);
  assert.equal(est.webTurnCount, 2);
  assert.equal(est.webCharsSent, 'hello world'.length + 'output text'.length);

  // When a prior handoff activity occurred at 01:05, only messages AFTER 01:05 count toward the current webpage!
  const handoffTs = longSession.findLatestHandoffTimestamp([
    { detail: '普通活动', timestamp: '2026-12-29T01:00:30Z' },
    { detail: '已自动开启干净新网页并继承前序进度', timestamp: '2026-12-29T01:05:00Z' },
  ]);
  assert.equal(handoffTs, Date.parse('2026-12-29T01:05:00Z'));
  const postHandoffEst = longSession.estimateSessionUsageFromHistory([
    { role: 'user', content: 'old page msg 1', timestamp: '2026-12-29T01:00:00Z' },
    { role: 'user', content: 'old page msg 2', timestamp: '2026-12-29T01:04:00Z' },
    { role: 'user', content: 'new page msg 1', timestamp: '2026-12-29T01:06:00Z' },
  ], { sinceTimestamp: handoffTs });
  assert.equal(postHandoffEst.webTurnCount, 1);
  assert.equal(postHandoffEst.webCharsSent, 'new page msg 1'.length);

  const list = Array.from({ length: 260 }, (_, i) => ({ id: String(i) }));
  longSession.trimMessageWindow(list, 200);
  assert.equal(list.length, 200);
  assert.equal(list[0].id, '60');
  assert.equal(list[199].id, '259');
});
