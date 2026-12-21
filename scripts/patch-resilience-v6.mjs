import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Resilience v6 anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchResilienceV6RelayImageSettings(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Do not silently borrow the chat/coding provider's apiBaseUrl for relay-image when imageGeneration is unconfigured
    [
      `function h(a2,a3){const aA=au,a4=c(a2),a5=a4[aA(0x1f9)]||o;if(a4[aA(0x1ee)+'rl']&&u(a4[aA(0x25e)]))return{'apiBaseUrl':a4['apiBaseU'+'rl'],'apiKey':a4[aA(0x25e)],'model':a5,'source':aA(0x231)};const a6=(a3?.[aA(0x1ee)+'rl']||'')[aA(0x2db)](),a7=(a3?.[aA(0x25e)]||'')[aA(0x2db)]();return a6&&u(a7)?{'apiBaseUrl':a6,'apiKey':a7,'model':a5,'source':'session'}:null;}`,
      `/* shine-resilience-v6-img-explicit-only */function h(a2,a3){const aA=au,a4=c(a2),a5=a4[aA(0x1f9)]||o;if(a4[aA(0x1ee)+'rl']&&u(a4[aA(0x25e)]))return{'apiBaseUrl':a4['apiBaseU'+'rl'],'apiKey':a4[aA(0x25e)],'model':a5,'source':aA(0x231)};return null;}`,
      '/* shine-resilience-v6-img-explicit-only */',
      'resolveRelayImageConfig only enables relay-image when imageGeneration is explicitly configured in settings',
    ],
    // 2. Clarify image_generation_setup reminder so unconfigured sessions never call relay-image MCP and still code SVG/Canvas/HTML visuals
    [
      `exports[au(0x2b3)+au(0x2b1)+au(0x1e5)+au(0x29c)+'r']=function(a2,a3){const cz=au;return function(a4,a5){return!function(a6){const cx=a1,a7=c(a6);return Boolean(a7[cx(0x1ee)+'rl']&&u(a7[cx(0x25e)]));}(a4)&&!function(a6){const cy=a1;return'codex-ap'+'pserver'===(a6?.[cy(0x322)+cy(0x2d7)]||'')[cy(0x2db)]()&&!(a6?.['apiBaseU'+'rl']||'')[cy(0x2db)]();}(a5);}(a2,a3)?cz(0x290)+cz(0x1c4)+cz(0x291)+cz(0x2aa)+'\\x20生图时：先提醒'+cz(0x2c9)+'\\x20AI\\x20模型\\x20→'+cz(0x330)+cz(0x324)+cz(0x1ed)+cz(0x1cc)+'生图\\x20MCP\\x20顶'+'替。':'';}`,
      `/* shine-resilience-v6-img-setup-prompt */exports[au(0x2b3)+au(0x2b1)+au(0x1e5)+au(0x29c)+'r']=function(a2,a3){return function(a4,a5){return!function(a6){const cx=a1,a7=c(a6);return Boolean(a7[cx(0x1ee)+'rl']&&u(a7[cx(0x25e)]));}(a4)&&!function(a6){const cy=a1;return'codex-ap'+'pserver'===(a6?.[cy(0x322)+cy(0x2d7)]||'')[cy(0x2db)]()&&!(a6?.['apiBaseU'+'rl']||'')[cy(0x2db)]();}(a5);}(a2,a3)?'# 对话生图未配置\\n\\n设置里还没填外部 AI 生图 API 的地址和密钥，本会话未启用 relay-image MCP，请勿搜索或调用 generate_image / relay-image。仅当用户明确要求调用外部 AI 生图模型出图时，才提醒前往 **设置 → AI 模型 → 生图** 配置；如果是图表、SVG、Canvas、HTML/WebGL/Three.js 等可通过代码绘制的视觉需求，直接用代码实现并交付。':'';}`,
      '/* shine-resilience-v6-img-setup-prompt */',
      'buildImageGenerationSetupReminder prevents probing relay-image when unconfigured',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }
  return { source: next, changed };
}

export function patchResilienceV6RelayVideoSettings(source) {
  const marker = '/* shine-resilience-v6-vid-no-search */';
  const from = `/* shine-resilience-v5-vid-setup-prompt */exports[u(0x21d)+u(0x204)+u(0x1f8)+u(0x1ff)+'r']=function(f){return function(g){return!function(h){const D=d,j=s(h);return Boolean(j[D(0x21b)+'rl']&&l(j['apiKey']));}(g);}(f)?'# 对话生视频未配置\\n\\n设置里还没填外部 AI 文生视频 API（Sora / Seedance / Veo / Kling）的地址和密钥。仅当用户明确要求调用外部 AI 视频生成模型出片时，才提醒前往 **设置 → AI 模型 → 生视频** 配置；如果用户的任务是制作动画、3D/WebGL/Three.js/Canvas/HTML 视觉演示或可通过代码渲染完成，请直接编写并渲染代码动画交付，不要因为未配置生视频 API 就停下，也不要只写 prompt 文件就结束。':'';}`;
  const to = `${marker}/* shine-resilience-v5-vid-setup-prompt */exports[u(0x21d)+u(0x204)+u(0x1f8)+u(0x1ff)+'r']=function(f){return function(g){return!function(h){const D=d,j=s(h);return Boolean(j[D(0x21b)+'rl']&&l(j['apiKey']));}(g);}(f)?'# 对话生视频未配置\\n\\n设置里还没填外部 AI 文生视频 API（Sora / Seedance / Veo / Kling）的地址和密钥，本会话未启用 relay-video MCP，请勿搜索或调用 generate_video / get_last_video / relay-video。仅当用户明确要求调用外部 AI 视频生成模型出片时，才提醒前往 **设置 → AI 模型 → 生视频** 配置；如果用户的任务是制作动画、3D/WebGL/Three.js/Canvas/HTML 视觉演示或可通过代码渲染完成，请直接编写并渲染代码动画交付，不要因为未配置生视频 API 就停下，也不要只写 prompt 文件就结束。':'';}`;
  return replaceUnique(source, from, to, marker, 'buildVideoGenerationSetupReminder explicitly forbids searching/calling unconfigured relay-video MCP');
}

export function patchResilienceV6Main(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Hide unconfigured relay-image / relay-video from MCP Gateway and direct stdio configs across all adapters
    [
      `static["buildSingleServerConfig"](a02,a03={}){const aJA=a7z,`,
      `static["buildSingleServerConfig"](a02,a03={}){/* shine-resilience-v6-relay-mcp-gate */if(require("./extensions/plan-progress-tracker.cjs").isUnconfiguredRelayMcp(a02?.['id'],a03?.["appSettings"]??tP,F,$))return null;const aJA=a7z,`,
      '/* shine-resilience-v6-relay-mcp-gate */',
      'buildSingleServerConfig omits unconfigured relay-image and relay-video MCPs',
    ],
    // 2. Omit unconfigured relay-image / relay-video from the system prompt MCP server list (RW)
    [
      `try{a09=mT(a04["getEnabledMcpsForProvider"](a05),hT(a02));}catch(a0f)`,
      `try{a09=mT(a04["getEnabledMcpsForProvider"](a05),hT(a02))/* shine-resilience-v6-rw-mcp-gate */["filter"](__s=>!require("./extensions/plan-progress-tracker.cjs").isUnconfiguredRelayMcp(__s?.['id'],a07,F,$));}catch(a0f)`,
      '/* shine-resilience-v6-rw-mcp-gate */',
      'RW omits unconfigured relay-image and relay-video from system prompt MCP list',
    ],
    // 3. Keep cached tP settings snapshot in sync immediately when user edits imageGeneration/videoGeneration in Settings
    [
      `function TE(a02,a03,a04){const aBP=a7z;if(a02["updateAppSetting"](a03,a04),"imageGeneration"===a03)`,
      `function TE(a02,a03,a04){const aBP=a7z;if(a02["updateAppSetting"](a03,a04),/* shine-resilience-v6-refresh-tp */(("imageGeneration"===a03||"videoGeneration"===a03)&&"function"==typeof a02["getAppSettings"]&&(tP=a02["getAppSettings"]())),"imageGeneration"===a03)`,
      '/* shine-resilience-v6-refresh-tp */',
      'TE refreshes cached tP settings snapshot when imageGeneration or videoGeneration changes',
    ],
    // 4. OpenAiApiAdapter AgentLoop: track live update_plan freshness per turn
    [
      `const shineRecovery=new (require("./extensions/tool-round-recovery.cjs").ToolRoundRecovery)();`,
      `const shineRecovery=new (require("./extensions/tool-round-recovery.cjs").ToolRoundRecovery)();/* shine-resilience-v6-plan-tracker */const shinePlanTracker=new (require("./extensions/plan-progress-tracker.cjs").PlanProgressTracker)();`,
      '/* shine-resilience-v6-plan-tracker */',
      'AgentLoop instantiates PlanProgressTracker alongside ToolRoundRecovery',
    ],
    [
      `const a0n=shineRecovery.observe(this,a0i);/* shine-harness-sanitize-out-v1 */`,
      `const a0n=shineRecovery.observe(this,a0i);/* shine-resilience-v6-plan-nudge */{const __pNudge=!a0n?shinePlanTracker.observeBatch(a0i):'';if(__pNudge){for(let __pi=a0i.length-1;__pi>=0;__pi--){if(a0i[__pi]){a0i[__pi]._doomHint=(a0i[__pi]._doomHint||'')+'\\n\\n'+__pNudge;break;}}}}/* shine-harness-sanitize-out-v1 */`,
      '/* shine-resilience-v6-plan-nudge */',
      'AgentLoop attaches lightweight context-only plan progress nudge when checklist goes stale',
    ],
    // 5. Claude Code SDK: bridge TaskCreate / TaskUpdate into session-todos-update alongside TodoWrite
    [
      `if("ScheduleWakeup"===a19['name']&&a0w["set"](a0W,!0x0),"TodoWrite"===a19["name"]){const a1d=rJe(a0W,a19["input"]);a1d&&a02["emit"]("session-todos-update",a0W,a1d);}`,
      `if("ScheduleWakeup"===a19['name']&&a0w["set"](a0W,!0x0),"TodoWrite"===a19["name"]){require("./extensions/plan-progress-tracker.cjs").sharedClaudeTaskTracker.handleToolUse(a0W,"TodoWrite",a19["input"]);const a1d=rJe(a0W,a19["input"]);a1d&&a02["emit"]("session-todos-update",a0W,a1d);}/* shine-resilience-v6-claude-tasks */else if("TaskCreate"===a19["name"]||"TaskUpdate"===a19["name"]){const __ct=require("./extensions/plan-progress-tracker.cjs").sharedClaudeTaskTracker.handleToolUse(a0W,a19["name"],a19["input"]);__ct&&a02["emit"]("session-todos-update",a0W,__ct);}`,
      '/* shine-resilience-v6-claude-tasks */',
      'Claude SDK adapter bridges TaskCreate and TaskUpdate into session-todos-update',
    ],
    // 6. Preserve cancelled status inside Claude TodoWrite parser rJe
    [
      `return'pending'===a0a||"in_progress"===a0a||"completed"===a0a?a0a:null;`,
      `/* shine-resilience-v6-todowrite-cancel */return'pending'===a0a||"in_progress"===a0a||"completed"===a0a||"cancelled"===a0a?a0a:null;`,
      '/* shine-resilience-v6-todowrite-cancel */',
      'Claude TodoWrite parser preserves cancelled items',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }
  return { source: next, changed };
}

export function patchResilienceV6Renderer(source) {
  const marker = '/* shine-resilience-v6-strip-tool-err-tag */';
  const from = `function truncateToolOutput(result2, maxLength) {\n  if (!result2) return "";`;
  const to = `function truncateToolOutput(result2, maxLength) {\n  if (!result2) return "";\n  ${marker}\n  result2 = String(result2).replace(/^\\s*<tool_use_error>\\s*/i, "").replace(/\\s*<\\/tool_use_error>\\s*$/i, "");`;
  return replaceUnique(source, from, to, marker, 'truncateToolOutput strips raw <tool_use_error> wrapper tags from Claude SDK errors');
}

export function patchResilienceV6Files(baseRoot = root) {
  const report = {};

  const relayImgSettingsFile = path.join(baseRoot, 'src/main/chunks/ImagePromptLibrary-Cos1P5sz.js');
  if (fs.existsSync(relayImgSettingsFile)) {
    const risRes = patchResilienceV6RelayImageSettings(fs.readFileSync(relayImgSettingsFile, 'utf8'));
    if (risRes.changed) fs.writeFileSync(relayImgSettingsFile, risRes.source, 'utf8');
    report.relayImageSettings = risRes.changed;
  }

  const relayVidSettingsFile = path.join(baseRoot, 'src/main/chunks/relayVideoSettings-DKFXhQI8.js');
  if (fs.existsSync(relayVidSettingsFile)) {
    const rvsRes = patchResilienceV6RelayVideoSettings(fs.readFileSync(relayVidSettingsFile, 'utf8'));
    if (rvsRes.changed) fs.writeFileSync(relayVidSettingsFile, rvsRes.source, 'utf8');
    report.relayVideoSettings = rvsRes.changed;
  }

  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const mainRes = patchResilienceV6Main(fs.readFileSync(mainFile, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainFile, mainRes.source, 'utf8');
  report.main = mainRes.changed;

  const rendererFile = path.join(baseRoot, 'src/renderer/assets/index-0LVJEr5c.js');
  const rendRes = patchResilienceV6Renderer(fs.readFileSync(rendererFile, 'utf8'));
  if (rendRes.changed) fs.writeFileSync(rendererFile, rendRes.source, 'utf8');
  report.renderer = rendRes.changed;

  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchResilienceV6Files(), null, 2));
}
