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
  formatCompactFileChangePath, stepLabel, stepFailureLabel, parseStepInput,
  deriveLiveFooterStatus, formatLiveElapsed, WAITING_HINTS_ZH,
  isBenignSearchMiss, classifyOperationOutcome, groupConsecutiveSearchRuns,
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
  assert.ok(bundle.includes('from "./dev-tool-summary.mjs";') && bundle.includes('const stepTitle = stepLabel('));
  assert.doesNotMatch(bundle,/activityTitle: agentTurn|wb-tool-line|effectiveSummary2|collapsedLiveSummary/);
  assert.ok(!bundle.includes('t2("toolGroup.ranOperations", { count: toolCount })'), 'no operation count');
  assert.ok(bundle.includes('"data-running": stepLive'));
  assert.ok(bundle.includes('"data-failed": failed > 0 ? "true" : "false"'));
  assert.ok(bundle.includes('"data-all-failed": allFailed ? "true" : "false"'));
  assert.ok(bundle.includes('shine-tool-error text-tiny text-accent-red'));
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

test('step labels describe actions without echoing commands, raw arguments or tool ids', () => {
  assert.equal(stepLabel('mcp__shineai-agent__search_mcp_tools',{query:'web search'}),'查找可用工具');
  assert.equal(stepLabel('list_mcp_servers',{}),'获取可用工具列表');
  assert.equal(stepLabel('update_plan',{}),'更新任务计划');
  assert.equal(stepLabel('invoke_skill',JSON.stringify({command:'design'})),'加载设计技能');
  assert.equal(stepLabel('PowerShell',{command:'Get-Date -Format yyyyMMdd'}),'获取当前时间');
  assert.equal(stepLabel('Bash',{command:'date && echo --- && pwd'}),'获取当前时间和工作目录');
  assert.equal(stepLabel('Bash',{command:'tail -c +3000 /x/reference/craft-floor.md | head -c 100'}),'读取 craft-floor.md');
  assert.equal(stepLabel('Bash',{command:'curl -m 10 https://zh.wikipedia.org/api/rest_v1/page/summary/title'}),'查询维基百科摘要');
  assert.equal(stepLabel('Bash',{command:'curl -o NUL -w status https://zh.wikipedia.org/wiki/Page'}),'检查维基百科页面');
  assert.equal(stepLabel('Bash',{command:'custom --value=hidden'}),'执行命令');
  assert.equal(stepLabel('Read',{file_path:'/a/SKILL.md'}),'读取 SKILL.md');
  assert.equal(stepLabel('search_skills',{},false),'Find skills');
  assert.equal(stepFailureLabel('Tool execution error: CallTool timed out after 15s'),'失败 · 超时');
  assert.deepEqual(parseStepInput('{"partial":'),{});
});

test('only unresolved steps drive the live footer, not previously finished calls', () => {
  const messages = [{role:'tool_use',toolUseId:'a',toolName:'Read',toolInput:{path:'a.md'}},
    {role:'tool_result',toolUseId:'a',isError:true}, {role:'tool_use',toolUseId:'b',toolName:'search_mcp_tools'},
    {role:'tool_result',toolUseId:'b',isDelta:true}];
  const groups=[{type:'tool_group',messages}];
  assert.equal(deriveLiveFooterStatus({groups}).label,'正在查找可用工具');
  messages.push({role:'tool_result',toolUseId:'b'});
  assert.equal(deriveLiveFooterStatus({groups,toolStatus:{status:'failed',toolName:'Read'}}).label,'正在推进下一步');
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
  assert.equal(thinking.label, '正在分析任务');
  const analysis = [...userOnly, { type: 'message', message: { role: 'assistant', isThinking: true, content: 'fixture' } }];
  assert.equal(deriveLiveFooterStatus({ groups: analysis }).label, '正在分析任务');
  assert.equal(deriveLiveFooterStatus({ groups: analysis, zh: false }).label, 'Analyzing task');
  assert.equal(deriveLiveFooterStatus({ groups: analysis, toolStatus: { status: 'running', toolName: 'spawn_agent' } }).label, '正在协调智能体');
  assert.equal(deriveLiveFooterStatus({ groups: [...analysis, { type: 'message', message: { role: 'assistant', isDelta: true, content: 'reply' } }], lastActivity: { type: 'thinking' } }).label, '正在生成回复');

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

  const readFail = op('Read', { file_path: 'style.md' }, { isError: true, toolResult: 'temporary read error' });
  const readOk = op('Read', { file_path: 'style.md' }, { isError: false, toolResult: 'ok' });
  const mcpFail = op('call_mcp_tool', { server_id: 'ssh', tool_name: 'ssh_exec' }, { isError: true, toolResult: 'Gateway Error: disconnect' });

  const unrelated = op('Read',{file_path:'other.md'},{isError:false});
  assert.equal(classifyOperationOutcome(readFail,0,[readFail,unrelated]),'failed');
  assert.equal(classifyOperationOutcome(op('Read',{}, {isError:true}),0,[readFail,readOk]),'failed');
  const seg = summarizeToolSegment([rgMiss, readFail, readOk, mcpFail]);
  assert.equal(seg.failed, 1);
  assert.equal(seg.softFailed, 2);
  assert.equal(classifyOperationOutcome(readFail, 1, [rgMiss, readFail, readOk, mcpFail]), 'recovered');
  assert.equal(classifyOperationOutcome(mcpFail, 3, [rgMiss, readFail, readOk, mcpFail]), 'failed');
  assert.match(bundle, /classifyOperationOutcome/);
});

test('repo_map has clear Chinese label, search steps show pattern, and >=4 consecutive completed searches fold cleanly', () => {
  assert.equal(stepLabel('repo_map', {}), '扫描代码结构');
  assert.equal(stepLabel('repo_map', { subdir: 'src/core' }), '扫描代码结构 core');
  assert.equal(stepLabel('repo_map', {}, false), 'Scan code structure');
  assert.equal(stepLabel('glob', { pattern: '**/*.mp4' }), '搜索文件 **/*.mp4');
  assert.equal(stepLabel('glob', {}), '搜索文件');
  assert.equal(stepLabel('grep', { pattern: 'buildSideAskMessage' }), '搜索内容 buildSideAskMessage');
  assert.equal(stepLabel('grep', {}), '搜索文件内容');

  const mkGlob = (id, pat, extra = {}) => ({
    id,
    toolUse: { toolName: 'glob', toolInput: { pattern: pat } },
    result: extra.pending ? undefined : { isError: Boolean(extra.failed) },
    outcomeStatus: extra.failed ? 'failed' : undefined,
  });

  // 5 consecutive completed globs collapse into 1 search_batch with preview patterns; unrelated steps stay single
  const mixed = [
    { id: 'rm-1', toolUse: { toolName: 'repo_map', toolInput: {} }, result: { isError: false } },
    mkGlob('g1', '**/*.mp4'),
    mkGlob('g2', '**/*.mov'),
    mkGlob('g3', '**/*.png'),
    mkGlob('g4', '**/*.jpg'),
    mkGlob('g5', '**/*.glb'),
    { id: 'b1', toolUse: { toolName: 'bash', toolInput: { command: 'node -v' } }, result: { isError: false } },
  ];
  const entries = groupConsecutiveSearchRuns(mixed);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].type, 'single');
  assert.equal(entries[1].type, 'search_batch');
  assert.equal(entries[1].count, 5);
  assert.deepEqual(entries[1].patterns, ['**/*.mp4', '**/*.mov', '**/*.png', '**/*.jpg']);
  assert.equal(entries[2].type, 'single');

  // Runs shorter than 4 or containing pending/failed calls stay individual
  const shortRun = [mkGlob('a1', '*.js'), mkGlob('a2', '*.ts'), mkGlob('a3', '*.css')];
  assert.equal(groupConsecutiveSearchRuns(shortRun).every((e) => e.type === 'single'), true);
  const withPending = [mkGlob('p1', '*.js'), mkGlob('p2', '*.ts'), mkGlob('p3', '*.css'), mkGlob('p4', '*.html', { pending: true })];
  assert.equal(groupConsecutiveSearchRuns(withPending).every((e) => e.type === 'single'), true);
  assert.ok(bundle.includes('wb-search-batch'), 'renderer bundle must include collapsed search batch UI');
});



