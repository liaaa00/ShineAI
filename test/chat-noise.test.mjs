// 对话区 WorkBuddy 形态的回归测试：
//   1. 工具行不跨正文合并，进行中一轮完整显示「说一句、做一步」；
//   2. 工具行是一行「图标 + 动作」，失败行带红色标记；
//   3. 轮次头：处理中「已处理」、结束「已完成」；
//   4. 补丁可重复应用，且不改既有隐藏判断与轮次总结识别。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { patchChatNoiseRenderer } from '../scripts/patch-chat-noise.mjs';
import { patchComposerPopovers } from '../scripts/patch-composer-popovers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-chat-workbuddy.css'), 'utf8');

test('model popover preserves the full selected name and is repeatable',()=>{
  assert.ok(bundle.includes('className: "shine-model-value", title: value, children: value'));
  assert.ok(patchComposerPopovers(bundle) === bundle);
});

test('tool groups separated by assistant text are no longer merged', () => {
  assert.ok(bundle.includes('break; /* wb-no-bridge-merge:'));
});

test('the in-progress turn shows every step instead of a light collapse', () => {
  assert.ok(bundle.includes('if (lightCollapseLastTurn) continue; /* wb-show-live-turn */'));
  assert.ok(
    !bundle.includes('collapseHeaders.get(gKey).turnId) && group2.type === "message"'),
    'the old guard that hid short process narration must be gone',
  );
});

test('each action renders directly without a duplicate summary or a whole-group toggle, while collapsing large search batches', () => {
  const group = bundle.slice(bundle.indexOf('const ToolOperationGroup ='),bundle.indexOf('ToolOperationGroup.displayName'));
  assert.match(group, /"data-shine-tool-flow": true/);
  assert.match(group, /"data-shine-tool-steps": true/);
  assert.match(group, /groupConsecutiveSearchRuns\(annotatedOperations\)/);
  assert.match(group, /ToolUseCard\$1/);
  assert.doesNotMatch(group, /\bsetExpanded\b|wb-tool-line|summaryLabel2|activeDurationSecs/);
  assert.match(css, /\.wb-tool-row \.shine-tool-error\s*\{[^}]*accent-red/);
});

test('turn headers read 已处理 while running and 已完成 when finished', () => {
  assert.ok(bundle.includes('processed: "已完成",\n  processing: "已处理"'));
});

test('a waiting placeholder and live tip follow WorkBuddy style without conversation logo clutter', () => {
  // 对话流末尾的占位：无 ShineAI 标志，首包前显示「等待模型响应」，运行中显示左竖线贴士。
  const liveStatusCard = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-live-status-card.mjs'), 'utf8');
  const liveSurface = bundle + '\n' + liveStatusCard;
  assert.ok(liveSurface.includes('wb-waiting-placeholder'), 'placeholder class in bundle');
  assert.ok(liveSurface.includes('等待模型响应'), 'zh waiting subline');
  assert.ok(liveSurface.includes('live-process-tip'), 'live tip testid in bundle');
  assert.ok(!bundle.includes('wb-waiting-avatar'), 'no waiting avatar/logo inside conversation pane');
  assert.ok(!bundle.includes('shine-hero-emblem'), 'no hero emblem inside conversation welcome pane');
  assert.ok(bundle.includes('wb-thinking-block'), 'WorkBuddy thinking toggle class');
  assert.ok(bundle.includes('wb-thinking-live'), 'live thinking without purple dot');
  assert.ok(bundle.includes('wb-file-stats'), 'WorkBuddy file +N -M stats');
  assert.ok(bundle.includes('thinkingProcess: "分析详情"'), 'collapsed detail label');
  assert.ok(bundle.includes('systemNote: "系统说明",\n  thinking: "分析详情"'), 'live detail label');
  assert.ok(bundle.includes('deepThinking: "深度思考"'), 'model setting stays available');
  assert.match(css, /\.wb-thinking-body\s*\{[^}]*max-height:\s*min\(12rem, 28vh\);[^}]*overflow-y:\s*auto/);
  assert.ok(bundle.includes('waitingPlaceholder,\n                  /* @__PURE__ */ jsxRuntimeExports.jsx(\n                    SubAgentRoster,'), 'rendered after the message list');
  assert.match(css, /\.wb-waiting-placeholder\s*\{[^}]*flex-direction:\s*column/);
  assert.match(css, /\.wb-live-tip-bar\s*\{[^}]*width:\s*2px/);
  assert.match(css, /\.wb-live-spinner\s*\{[^}]*wb-live-spin/, 'live spinner animation defined');
  assert.match(css, /\.wb-shimmer-text\s*\{[\s\S]*?wb-text-shimmer/, 'shimmer text animation defined');
  assert.match(css, /html:not\(\.theme-light\)[^\{]*\{[\s\S]*?--wbc-bubble:/, 'dark theme defines WorkBuddy tokens');
  assert.ok(bundle.includes('wbRenderLiveSpinner'), 'live spinner SVG helper in bundle');
  assert.ok(bundle.includes('deriveLiveFooterStatus('), 'phase-aware live footer status in bundle');
  assert.doesNotMatch(bundle, /wb-live-window-fold|liveProcessWindow|computeLiveProcessWindow/);
  assert.ok(bundle.includes('formatCompactFileChangePath(filePath, workingDirectory)'), 'file card uses compact relative path');
});

test('the patch is idempotent and keeps existing render decisions', () => {
  const once = patchChatNoiseRenderer(bundle);
  assert.equal(once, bundle, 'the committed bundle must already contain the patch');
  assert.equal(patchChatNoiseRenderer(once), once);
  assert.ok(bundle.includes('if (!agentTurn && turnCollapseData?.hiddenGroupKeys.has(gKey) && !backgroundResults.preservedAnswers.has(group2.message?.id)) return elements;'));
  assert.ok(bundle.includes('turnOpenOverrides.get(agentTurn.id) ?? agentTurn.defaultOpen'));
  assert.ok(bundle.includes('group2 !== agentTurn.answer && !backgroundResults.preservedAnswers.has'));
  assert.ok(bundle.includes('isLastAssistantTextInTurn'));
});

test('the action list is flat, with one linear icon and disclosure per action', () => {
  assert.match(css, /\[data-shine-tool-flow\]\s*\{[^}]*border:\s*0\s*;/);
  assert.match(css, /\[data-shine-tool-flow\]\s*\{[^}]*background:\s*transparent/);
  assert.doesNotMatch(css, /wb-tool-group\[data-expanded/);
  assert.ok(bundle.includes('expanded ? ChevronDown : ChevronRight, { size: 13, className: "shine-tool-step-caret"'));
  // emoji 图标换成了线性图标组件，避免一列灰字里夹杂彩色表情。
  assert.ok(bundle.includes('function wbToolIconOf('), 'linear icon resolver');
  assert.ok(bundle.includes('jsxRuntimeExports.jsx(wbToolIcon, { size: 13'), 'row uses the resolver');
});

test('a loaded turn stays open after completion, interruption or failure; stubs load on request', () => {
  const user = row('user','question');
  const answer = row('assistant','final');
  const history = { summaries:{question:{totalToolRows:300}} };
  assert.equal(agentTurns([user,answer],history).last.defaultOpen,false);
  for (const status of ['completed','failed','interrupted']) {
    const turn=agentTurns([user,tools(Array(19).fill('Read')),answer],{...history,status}).last;
    assert.equal(turn.defaultOpen,true);
    assert.equal(turn.answer,answer);
    assert.equal(turn.steps.length,0);
  }
  assert.ok(bundle.includes('new Map(previous).set(turnId, !wasOpen)'));
  assert.ok(bundle.includes('if (!wasOpen) void conversationPaging.loadTurn'));
});

test('images inside tool results render inline without an extra group toggle', () => {
  // 读图/截图类工具的结果本身就是图片，展开后直接铺成图片；
  // 必须挂在「组」这一层，挂到单个工具卡片里等于藏了两层。
  assert.ok(bundle.includes('const groupImages = reactExports.useMemo('), 'group image memo');
  assert.ok(bundle.includes('wb-tool-group-images'), 'group image slot');
  // 自动运行时 jsx(type, props, key) 的第三参是 key，写成 jsx("div", {...}, child) 会丢子节点。
  assert.ok(bundle.includes('className: "wb-tool-group-images", children:'), 'children passed through props');
  assert.ok(bundle.includes('jsxRuntimeExports.jsx(ChatToolResultImages, { paths: groupImages })'), 'images rendered from group paths');
  // 结果文本有两个来源：消息的 content 与规范化后的 toolResult，只读其一都会漏。
  assert.ok(bundle.includes('op2.result?.toolResult, op2.result?.content'), 'reads both result channels');
});

test('image extraction from plain tool output keeps paths and drops prose', async () => {
  const { extractImagePathsFromText } = await import('../src/renderer/assets/dev-chat-images.mjs');
  assert.deepEqual(
    extractImagePathsFromText('已读取截图：D:/work/shots/a.png').map((i) => i.path),
    ['D:/work/shots/a.png'],
  );
  assert.deepEqual(extractImagePathsFromText('no pictures here').map((i) => i.path), []);
  assert.deepEqual(extractImagePathsFromText('see D:/a.png and D:/a.png again').map((i) => i.path), ['D:/a.png']);
});



import { agentTurns } from '../src/renderer/assets/dev-agent-presentation.mjs';
const row = (role,id,extra={}) => ({ type:'message', message:{id,role,content:id,...extra} });
const plan = (id,status) => ({type:'tool_group', messages:[
  {role:'tool_use',toolName:'update_plan',toolUseId:id,toolInput:JSON.stringify({steps:[{step:'布局',status:'completed'},{step:'检查',status}]})},
  {role:'tool_result',toolUseId:id,isError:false}
]});

test('agent plan uses last snapshot once; no plan from other turns or plain chat',()=>{
  const a=plan('a','in_progress'), b=plan('b','completed');
  const groups=[row('user','first'),a];
  const live=agentTurns(groups,{live:true}).last;
  assert.equal(live.done,1); assert.equal(live.steps[1].state,'active');
  groups.push(b,row('assistant','delivered'));
  const final=agentTurns(groups).last;
  assert.equal(final.count,2); assert.equal(final.done,2); assert.equal(final.state,'done'); assert.equal(final.anchor,a);
  assert.equal(agentTurns([...groups,row('user','second'),row('assistant','hello')]).last,undefined);
});

function tools(names) {
  return {type:'tool_group',messages:names.flatMap((toolName,i)=>[
    {role:'tool_use',toolName,toolUseId:`t${i}`}, {role:'tool_result',toolUseId:`t${i}`}
  ])};
}

test('skill search and command receipts never become task progress',()=>{
  const detail=tools(['mcp__shineai-agent__search_skills','PowerShell']);
  const groups=[row('user','q'),detail];
  const {last,byGroup}=agentTurns(groups,{live:true});
  assert.equal(byGroup.get(detail),last);
  assert.equal(last.count,2);
  assert.equal(last.steps.length,0);
  assert.equal(last.done,0);
  assert.equal(last.anchor,undefined,'no plan card without an explicit plan');
  assert.equal(last.planOnly.has(detail),false);
  assert.doesNotMatch(bundle,/agentTurn\?\.progress\.length/);
});

test('tool activity and paged tool counts cannot move overall progress',()=>{
  const a=plan('p','in_progress'), b=plan('p2','completed');
  const groups=[row('user','q'),a,tools(Array(15).fill('Read'))];
  const first=agentTurns(groups,{live:true,summaries:{q:{totalToolRows:32}}}).last;
  assert.equal(first.count,32);
  assert.equal(first.anchor,a);
  assert.deepEqual([first.done,first.steps.length],[1,2]);
  const second=agentTurns([...groups,b],{live:true}).last;
  assert.equal(second.anchor,a);
  assert.deepEqual([second.done,second.steps.length],[2,2]);
  assert.equal(second.state,'live');
});

test('Codex session plan uses epoch milliseconds and stays with its own task',()=>{
  const time=Date.parse('2026-01-10T10:00:00.000Z');
  const user=row('user','q',{timestamp:new Date(time).toISOString(),sessionId:'s'});
  const groups=[user,tools(['Read','PowerShell'])];
  const items=[{content:'检查',status:'completed'},{content:'交付',status:'in_progress'}];
  const snapshot={sessionId:'s',source:'codex-plan',items,updatedAt:time+20};
  const view=todo=>agentTurns(groups,{live:true,todos:{...snapshot,...todo}}).last;
  assert.deepEqual(view({}).steps.map(s=>s.state),['done','active']);
  assert.equal(view({updatedAt:String(time+20)}).done,1);
  assert.equal(view({updatedAt:time-1}).steps.length,0);
  assert.equal(view({sessionId:'other'}).steps.length,0);
  assert.equal(view({updatedAt:null}).steps.length,0);
  assert.equal(agentTurns([...groups,row('assistant','done')],{todos:snapshot}).last.done,1);
  const next=row('user','next',{timestamp:time+30,sessionId:'s'});
  const turns=agentTurns([...groups,next,tools(['Bash'])],{live:true,todos:snapshot});
  assert.equal(turns.last.steps.length,0);
});

test('newest full plan snapshot wins, including structured TodoWrite and Codex updates',()=>{
  const user=row('user','q',{timestamp:1000});
  const p=plan('p','in_progress');
  Object.assign(p.messages[0],{toolName:'mcp__host__TodoWrite',timestamp:1020,
    toolInput:{todos:[{content:'准备',status:'completed'},{content:'核验',status:'in_progress'}]}});
  const groups=[user,p,tools(['Read'])];
  const todos={updatedAt:1010,items:[{content:'旧计划',status:'pending'}]};
  assert.equal(agentTurns(groups,{live:true,todos}).last.steps[1].label,'核验');
  const newer={updatedAt:1030,items:[{content:'准备',status:'completed'},{content:'核验',status:'completed'}]};
  assert.equal(agentTurns(groups,{live:true,todos:newer}).last.done,2);
  const update=plan('p2','in_progress');
  Object.assign(update.messages[0],{timestamp:1040,toolInput:{plan:[{description:'准备',status:'finished'},{step:'核验',status:'inProgress'},{title:'交付',status:'pending'}]}});
  const latest=agentTurns([...groups,update],{live:true,todos:newer}).last;
  assert.deepEqual(latest.steps.map(s=>s.state),['done','active','pending']);
  assert.equal(latest.anchor,p);
});

test('a checked plan is not proof of success or a delivered file',()=>{
  const groups=[row('user','first'),plan('a','completed'),row('assistant','final')];
  assert.equal(agentTurns(groups,{status:'stopped'}).last.state,'stopped');
  assert.equal(agentTurns(groups,{waiting:true}).last.state,'live');
  assert.equal(agentTurns([...groups,row('error','failure')]).last.state,'failed');
  assert.equal(agentTurns(groups.slice(0,-1)).last.state,'ended');
  assert.equal(agentTurns(groups).last.product,undefined);
});

test('only file changes or successful writes can show a local deliverable',()=>{
  const groups=[row('user','first'),plan('a','completed')];
  const file=(filePath,changeType)=>({type:'file_change',message:{fileChange:{filePath,changeType}}});
  groups.push(file('https://example.invalid/x.html','create'),file('../x.html','create'),file('demo.html','create'));
  assert.equal(agentTurns(groups).last.product,'demo.html');
  groups.push(file('demo.html','delete'),row('assistant','index.html'));
  assert.equal(agentTurns(groups).last.product,undefined);
});

test('an earlier html artifact is not shown when the final reply delivers something else',()=>{
  const artifact={type:'file_change',message:{fileChange:{filePath:'whale-breach/index.html',changeType:'create'}}};
  const reply=(id,content)=>({type:'message',message:{id,role:'assistant',content}});
  const silent=agentTurns([row('user','first'),artifact,reply('a1','成片已完成，见 whale_breach_1080p.mp4')]).last;
  assert.equal(silent.product,undefined);
  const named=agentTurns([row('user','first'),artifact,reply('a2','已生成 whale-breach/index.html')]).last;
  assert.equal(named.product,'whale-breach/index.html');
});

test('image deliverable cards preserve natural aspect ratio without aggressive cropping', () => {
  assert.match(css, /\.sa-product:not\(\.sa-web-file\)\s*\{[^}]*max-width:\s*520px/);
  assert.match(css, /\.sa-cover img\s*\{[^}]*object-fit:\s*contain/);
  assert.doesNotMatch(css, /\.sa-cover\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*1/);
});
