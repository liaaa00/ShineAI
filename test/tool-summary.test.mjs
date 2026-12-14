// 工具行文案：断言与 WorkBuddy metaFold 中文文案逐字一致。
// 依据：WorkBuddy 本地资源 im-cloud-assistant-host-Cnzf0x_7.js 的 fpe/Epe/Lpe 与 zh 文案表。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  toolGroup, toolVerb, toolObject, describeTool, describeToolGroup,
  summarizeToolSegment, runningToolSummary, FALLBACK_SUMMARY,
  formatCompactFileChangePath, computeLiveProcessWindow,
  deriveLiveFooterStatus, formatLiveElapsed, WAITING_HINTS_ZH,
  isBenignSearchMiss, classifyOperationOutcome,
} from '../src/renderer/assets/dev-tool-summary.mjs';
import { patchChatNoiseRenderer } from '../scripts/patch-chat-noise.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
const op = (toolName, toolInput = {}, result) => ({ toolUse: { toolName, toolInput }, result });

test('tools fall into WorkBuddy groups', () => {
  assert.equal(toolGroup('Read'), 'read');
  assert.equal(toolGroup('Edit'), 'modify');
  assert.equal(toolGroup('Write'), 'modify');
  assert.equal(toolGroup('Grep'), 'search');
  assert.equal(toolGroup('Bash'), 'command');
  assert.equal(toolGroup('PowerShell'), 'command');
  assert.equal(toolGroup('WebFetch'), 'research');
  assert.equal(toolGroup('TaskUpdate'), 'plan');
  assert.equal(toolGroup('Agent'), 'collab');
  assert.equal(toolGroup('skill'), 'external');
  assert.equal(toolGroup('mcp__github__search'), 'external');
  assert.equal(toolGroup('SomethingNew'), 'other');
});

test('single tool actions use WorkBuddy wording', () => {
  assert.equal(toolVerb('Read'), '读取');
  assert.equal(toolVerb('Edit'), '修改');
  assert.equal(toolVerb('use_skill'), '加载技能');
  assert.equal(describeToolGroup([op('list_skills')]), '查找可用技能');
  assert.equal(runningToolSummary(describeToolGroup([op('list_skills')])), '正在查找可用技能');
  assert.equal(toolVerb('Bash'), '运行命令');
  assert.equal(toolVerb('Grep'), '搜索代码');
});

test('a command never shows its text, exactly like WorkBuddy', () => {
  assert.equal(toolObject({ command: 'npm run build' }, 'Bash'), '');
  assert.equal(describeTool('Bash', { command: 'rm -rf dist && npm run build' }), '运行命令');
  assert.equal(describeToolGroup([op('PowerShell', { command: 'Get-Process' })]), '运行命令');
});

test('a single tool with a target reads「动作 目标」', () => {
  assert.equal(describeTool('Read', { file_path: 'D:/a/01-collapsed.png' }), '读取 01-collapsed.png');
  assert.equal(describeTool('Edit', { file_path: 'D:/projects/lite-hr/docs/prd/PRD-V0.2.md' }), '修改 PRD-V0.2.md');
  assert.equal(describeTool('Edit', {}), '修改文件');
  assert.equal(describeTool('Read', {}), '查看相关文件');
});

test('targets follow WorkBuddy path, url and text shortening', () => {
  assert.equal(toolObject({ file_path: 'file:///D:/a/b/c.md?x=1' }, 'Read'), 'c.md');
  assert.equal(toolObject({ url: 'https://docs.example.com/a/b?c' }, 'WebFetch'), 'docs.example.com');
  assert.equal(toolObject({ pattern: 'isWeakProcessNarration' }, 'Grep'), 'isWeakProcessNarration');
  assert.equal(toolObject({ pattern: '版本说明与接口文档需要同步更新到最新的版本' }, 'Grep'), '版本说明与接口文档需要同步更新到…');
});

test('same-group runs use the group template', () => {
  assert.equal(describeToolGroup([op('Edit', { file_path: 'D:/a/x.md' }), op('Write', { file_path: 'D:/a/PRD.md' })]), '修改PRD.md');
  assert.equal(describeToolGroup([op('Read', { file_path: 'D:/a/x.md' }), op('Read', { file_path: 'D:/a/y.md' })]), '查看 y.md');
  assert.equal(describeToolGroup([op('Bash', { command: 'a' }), op('Bash', { command: 'b' })]), '运行命令');
});

test('mixed runs use two group verbs and the last target', () => {
  assert.equal(
    describeToolGroup([op('Edit', { file_path: 'D:/a/chat-noise-preview.mjs' }), op('Bash', { command: 'node x' })]),
    '修改、运行校验：chat-noise-preview.mjs',
  );
  // 数量多的组在前；数量相同保持首次出现顺序。
  assert.equal(
    describeToolGroup([op('Bash'), op('Read', { file_path: 'D:/a/a.md' }), op('Read', { file_path: 'D:/a/b.md' })]),
    '查看文件、运行校验：b.md',
  );
});

test('mixed runs without any target fall back to the largest group or a category count', () => {
  assert.equal(describeToolGroup([op('Bash'), op('Bash'), op('TaskUpdate')]), '运行命令');
  assert.equal(describeToolGroup([op('Bash'), op('TaskUpdate'), op('Agent'), op('ImageGen')]), '4 类操作');
});

test('unclassifiable runs show a clean fallback summary', () => {
  assert.equal(FALLBACK_SUMMARY, '处理相关步骤');
  assert.equal(describeToolGroup([op('SomethingNew')]), '处理相关步骤');
  assert.equal(describeToolGroup([]), '处理相关步骤');
});

test('running lines read「正在…」including the fallback summary', () => {
  assert.equal(runningToolSummary('运行命令'), '正在运行命令');
  assert.equal(runningToolSummary(FALLBACK_SUMMARY), '正在处理相关步骤');
  assert.equal(runningToolSummary('正在处理相关步骤'), '正在处理相关步骤');
});

test('a segment reports its icon group and failures for the red mark', () => {
  const failed = summarizeToolSegment([op('Bash', {}, { isError: true }), op('Read', { file_path: 'D:/a/b.md' }, { isError: false })]);
  assert.equal(failed.failed, 1);
  assert.equal(summarizeToolSegment([op('Bash'), op('Bash'), op('Read')]).group, 'command');
  assert.equal(summarizeToolSegment([op('Read', {}, {})]).failed, 0);
});

test('the bundle renders one grey line per tool run with a red failure mark', () => {
  assert.ok(bundle.includes('from "./dev-tool-summary.mjs";') && bundle.includes('summarizeToolSegment'));
  assert.ok(bundle.includes('    return toolSegment.text;'), 'settled lines show only the summary text');
  assert.ok(!bundle.includes('t2("toolGroup.ranOperations", { count: toolCount })'), 'no operation count');
  assert.ok(bundle.includes('if (effectiveActive) return runningToolSummary(toolSegment.text);'));
  assert.ok(bundle.includes('"data-failed": toolSegment.failed > 0 ? "true" : "false"'));
  assert.ok(bundle.includes('"data-all-failed": allFailed ? "true" : "false"'));
  assert.ok(bundle.includes('wb-tool-failed text-tiny ${allFailed ? "text-accent-red" : "text-text-muted"}'));
  assert.ok(!bundle.includes('children: "MIXED" })'), 'the MIXED badge is replaced');
});

test('tool runs separated by any message are no longer merged', () => {
  assert.ok(bundle.includes('break; /* wb-no-bridge-merge'));
});

test('the live turn shows the whole process and the turn header says 已处理 / 已完成', () => {
  assert.ok(bundle.includes('if (lightCollapseLastTurn) continue; /* wb-show-live-turn */'));
  assert.ok(bundle.includes('processed: "已完成",\n  processing: "已处理"'));
});

test('the noise patch stays idempotent', () => {
  assert.equal(patchChatNoiseRenderer(bundle), bundle);
});

test('file change display path prefers workspace-relative or compact tail while keeping full path for tooltip', () => {
  assert.equal(
    formatCompactFileChangePath('D:\\AI\\ShineAI\\src\\renderer\\assets\\dev-chat-workbuddy.css', 'd:/ai/shineai'),
    'src/renderer/assets/dev-chat-workbuddy.css',
  );
  assert.equal(
    formatCompactFileChangePath('C:\\Users\\Asus\\Downloads\\Sub2API_支付宝收款码接入包_脱敏复核修正版_20261016\\out\\初音未来_20261128.html', 'D:\\AI\\ShineAI'),
    '…/out/初音未来_20261128.html',
  );
  assert.ok(!WAITING_HINTS_ZH.some(text => text.includes('下一秒就是你的')), 'waiting hints stay calm and professional');
});

test('live process sliding window keeps short turns open and folds earlier completed steps past threshold', () => {
  const shortGroups = [
    { type: 'message', message: { id: 'u1', role: 'user', content: 'hi' } },
    ...Array.from({ length: 8 }, (_, i) => ({
      type: 'tool_group',
      messages: [
        { id: `tu-${i}`, toolUseId: `t-${i}`, role: 'tool_use' },
        { id: `tr-${i}`, toolUseId: `t-${i}`, role: 'tool_result' },
      ],
    })),
  ];
  assert.equal(computeLiveProcessWindow(shortGroups, { isLive: true }), null);

  const longGroups = [
    { type: 'message', message: { id: 'u2', role: 'user', content: 'big refactor' } },
    ...Array.from({ length: 18 }, (_, i) => ({
      type: 'tool_group',
      messages: [
        { id: `tu-${i}`, toolUseId: `t-${i}`, role: 'tool_use' },
        { id: `tr-${i}`, toolUseId: `t-${i}`, role: 'tool_result' },
      ],
    })),
  ];
  const folded = computeLiveProcessWindow(longGroups, { isLive: true, expandedTurns: new Set() });
  assert.ok(folded);
  assert.equal(folded.turnId, 'u2');
  assert.equal(folded.expanded, false);
  assert.equal(folded.foldedCount, 10);
  assert.equal(folded.hiddenKeys.size, 10);
  assert.equal(folded.anchorKey, 'tg-tu-10');

  const reopened = computeLiveProcessWindow(longGroups, { isLive: true, expandedTurns: new Set(['u2']) });
  assert.ok(reopened);
  assert.equal(reopened.expanded, true);
  assert.equal(reopened.hiddenKeys.size, 0);
  assert.equal(reopened.anchorKey, 'tg-tu-0');
});

test('live footer status derives phase-aware action labels and formats elapsed time cleanly', () => {
  assert.equal(formatLiveElapsed(0), '0s');
  assert.equal(formatLiveElapsed(59), '59s');
  assert.equal(formatLiveElapsed(84), '1m 24s');

  const userOnly = [{ type: 'message', message: { id: 'u1', role: 'user', content: 'draw miku' } }];
  const waiting = deriveLiveFooterStatus({ groups: userOnly, zh: true });
  assert.equal(waiting.phase, 'waiting');
  assert.equal(waiting.waitingFirstReply, true);
  assert.equal(waiting.label, '等待模型响应');

  const streamingTool = deriveLiveFooterStatus({
    groups: userOnly,
    toolStatus: { status: 'running', toolName: 'Write', detail: '{"file_path":"D:/AI/ShineAI/out/初音未来_20261129.html"}' },
    workingDirectory: 'D:/AI/ShineAI',
    zh: true,
  });
  assert.equal(streamingTool.phase, 'tool');
  assert.equal(streamingTool.waitingFirstReply, false);
  assert.equal(streamingTool.label, '正在写入 初音未来_20261129.html');

  const unresolvedGroup = deriveLiveFooterStatus({
    groups: [
      ...userOnly,
      {
        type: 'tool_group',
        messages: [{ id: 'tu-1', toolUseId: 'call-1', role: 'tool_use', toolName: 'Read', toolInput: { file_path: 'craft-floor.md' } }],
      },
    ],
    zh: true,
  });
  assert.equal(unresolvedGroup.phase, 'tool');
  assert.equal(unresolvedGroup.label, '正在读取 craft-floor.md');

  const thinking = deriveLiveFooterStatus({
    groups: [
      ...userOnly,
      { type: 'message', message: { id: 'th-1', role: 'assistant', isThinking: true, content: '' } },
    ],
    zh: true,
  });
  assert.equal(thinking.phase, 'thinking');
  assert.equal(thinking.label, '正在深度思考');

  const generating = deriveLiveFooterStatus({
    groups: [
      ...userOnly,
      { type: 'message', message: { id: 'a-1', role: 'assistant', content: 'Targeting the dynamic filename convention...' } },
    ],
    zh: true,
  });
  assert.equal(generating.phase, 'generating');
  assert.equal(generating.label, '正在生成回复');
});

test('non-fatal search misses and recovered retries are separated from hard failures', () => {
  const rgMiss = op('Bash', { command: 'cd "/d/AI/SpeceAppDate/工单系统" && rg -n -A3 "PAYROLL" backend' }, { isError: true, toolResult: 'Exit code 1' });
  const rgRealErr = op('Bash', { command: 'cd "/d/AI/missing" && rg -n "PAYROLL"' }, { isError: true, toolResult: 'bash: cd: /d/AI/missing: No such file or directory\nExit code 1' });
  const rgSyntaxErr = op('Bash', { command: 'rg --bad-flag foo' }, { isError: true, toolResult: 'rg: unrecognized flag --bad-flag\nExit code 2' });
  const nonSearchErr = op('Bash', { command: 'npm test' }, { isError: true, toolResult: 'Exit code 1' });

  assert.equal(isBenignSearchMiss(rgMiss), true);
  assert.equal(classifyOperationOutcome(rgMiss), 'benign_miss');
  assert.equal(isBenignSearchMiss(rgRealErr), false);
  assert.equal(classifyOperationOutcome(rgRealErr), 'failed');
  assert.equal(isBenignSearchMiss(rgSyntaxErr), false);
  assert.equal(isBenignSearchMiss(nonSearchErr), false);

  const readFail = op('Read', { file_path: '' }, { isError: true, toolResult: '<tool_use_error>InputValidationError: Missing required arguments: file_path</tool_use_error>' });
  const readOk = op('Read', { file_path: 'style.md' }, { isError: false, toolResult: 'ok' });
  const mcpFail = op('call_mcp_tool', { server_id: 'ssh', tool_name: 'ssh_exec' }, { isError: true, toolResult: 'Gateway Error: disconnect' });

  const seg = summarizeToolSegment([rgMiss, readFail, readOk, mcpFail]);
  assert.equal(seg.failed, 1);
  assert.equal(seg.softFailed, 2);
  assert.equal(classifyOperationOutcome(readFail, 1, [rgMiss, readFail, readOk, mcpFail]), 'recovered');
  assert.equal(classifyOperationOutcome(mcpFail, 3, [rgMiss, readFail, readOk, mcpFail]), 'failed');
  assert.match(bundle, /classifyOperationOutcome/);
});



