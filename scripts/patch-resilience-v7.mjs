import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Resilience v7 anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchResilienceV7Main(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. ClaudeSdkAdapter: auto-continue when model emits a short intent-only end_turn right after tools (e.g. "编辑未生效，重新应用")
    [
      `hr['warn']("[diag-turn-silent][silent-turn-continue] session="+a0W+(" 续推消息被丢弃（inputStream closed），fall through 正常收尾 (reason=")+a1x+')');}}}`,
      `hr['warn']("[diag-turn-silent][silent-turn-continue] session="+a0W+(" 续推消息被丢弃（inputStream closed），fall through 正常收尾 (reason=")+a1x+')');}}/* shine-resilience-v7-claude-premature-stop */else if(a1t&&a1u&&a1v<0x2){const __psr=require("./extensions/premature-stop-recovery.cjs"),__lastTxt=__psr.extractLatestAssistantText(a0Y?.["result"],a0X?.["messages"]);if(__psr.isPrematureIntentOnlyStop(__lastTxt,{hadToolCalls:a1u})){const __inS=a02["inputStreams"]["get"](a0W);if(__inS){a0x["set"](a0W,a1v+0x1);hr["warn"]("[ClaudeSdkAdapter][premature-stop-continue] session="+a0W+" intent-only end_turn ("+JSON.stringify(__lastTxt.slice(0,60))+"), auto-continuing ("+(a1v+0x1)+"/2)");if(__inS["enqueue"]({'type':"user",'message':{'role':"user",'content':[{'type':"text",'text':__psr.PREMATURE_STOP_CONTINUE_PROMPT}]}}))return a0y["add"](a0W),a0s["delete"](a0W),a0v["delete"](a0W),a0w['delete'](a0W),a0c(a0W),a03["delete"](a0W),!0x1;}}}}`,
      '/* shine-resilience-v7-claude-premature-stop */',
      'ClaudeSdkAdapter auto-continues premature intent-only end_turn right after tool execution',
    ],
    // 2. OpenAiApiAdapter AgentLoop: auto-continue premature intent-only end_turn
    [
      `/* shine-resilience-v6-plan-tracker */const shinePlanTracker=new (require("./extensions/plan-progress-tracker.cjs").PlanProgressTracker)();`,
      `/* shine-resilience-v6-plan-tracker */const shinePlanTracker=new (require("./extensions/plan-progress-tracker.cjs").PlanProgressTracker)();/* shine-resilience-v7-openai-premature-guard */const shinePrematureStop=require("./extensions/premature-stop-recovery.cjs").createPrematureStopGuard(2);`,
      '/* shine-resilience-v7-openai-premature-guard */',
      'OpenAiApiAdapter AgentLoop initializes premature-stop guard',
    ],
    [
      `if(0x0===a0c["toolCalls"]["length"])return this["setState"]("turn_complete"),void this["emit"]("turn_complete",this["buildTurnCompletePayload"]({'content':a09||a0c["content"]||void 0x0,'reasoning':a0c["reasoning"]}));`,
      `/* shine-resilience-v7-openai-premature-stop */if(0x0===a0c["toolCalls"]["length"]&&!this['aborted']&&!this["userInitiatedAbort"]&&shinePrematureStop.shouldContinue(a0c["content"]||a09,{hadToolCalls:a02>0x1})){hr["warn"]("[AgentLoop] Premature intent-only stop detected ("+JSON.stringify(String(a0c["content"]||a09).slice(0,60))+"), auto-continuing ("+shinePrematureStop.count+"/"+shinePrematureStop.maxContinues+")");a08=shinePrematureStop.prompt,a09='',a02--;continue;}if(0x0===a0c["toolCalls"]["length"])return this["setState"]("turn_complete"),void this["emit"]("turn_complete",this["buildTurnCompletePayload"]({'content':a09||a0c["content"]||void 0x0,'reasoning':a0c["reasoning"]}));`,
      '/* shine-resilience-v7-openai-premature-stop */',
      'OpenAiApiAdapter AgentLoop auto-continues premature intent-only stops before turn_complete',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }
  return { source: next, changed };
}

export function patchResilienceV7Renderer(source) {
  let next = source;
  let changed = false;

  const patches = [
    // Only show "无匹配" badge for benign_miss when no real probe output lines exist; probes that printed paths/tools look cleanly completed
    [
      `          isResult && isError && effectiveOutcome === "benign_miss" && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-tool-miss text-tiny text-text-muted", children: instance.language.startsWith("zh") ? "无匹配" : "No matches" }),`,
      `          /* shine-resilience-v7-benign-badge */ isResult && isError && effectiveOutcome === "benign_miss" && !String(resultText || "").split(/\\r?\\n/).some((l2) => l2.trim() && !/^(?:(?:Command\\s+)?exited with code [12]|Exit code [12])(?:\\s*\\(no output\\))?\\.?$/i.test(l2.trim())) && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shine-tool-miss text-tiny text-text-muted", children: instance.language.startsWith("zh") ? "无匹配" : "No matches" }),`,
      '/* shine-resilience-v7-benign-badge */',
      'Suppress misleading "无匹配" badge when benign probe produced actual stdout',
    ],
    // Render expanded output in neutral text color for benign_miss / recovered steps instead of alarming red
    [
      `        /* @__PURE__ */ jsxRuntimeExports.jsx("pre", { className: \`whitespace-pre-wrap break-all \${isError ? "text-accent-red" : "text-text-secondary"}\`, children: displayResult })`,
      `        /* shine-resilience-v7-benign-output-tone */ jsxRuntimeExports.jsx("pre", { className: \`whitespace-pre-wrap break-all \${isHardError ? "text-accent-red" : "text-text-secondary"}\`, children: displayResult })`,
      '/* shine-resilience-v7-benign-output-tone */',
      'Use isHardError instead of isError for expanded tool result text color',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }
  return { source: next, changed };
}

export function patchResilienceV7Files(baseRoot = root) {
  const report = {};
  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const mainRes = patchResilienceV7Main(fs.readFileSync(mainFile, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainFile, mainRes.source, 'utf8');
  report.main = mainRes.changed;
  const rendererFile = path.join(baseRoot, 'src/renderer/assets/index-0LVJEr5c.js');
  const rendererRes = patchResilienceV7Renderer(fs.readFileSync(rendererFile, 'utf8'));
  if (rendererRes.changed) fs.writeFileSync(rendererFile, rendererRes.source, 'utf8');
  report.renderer = rendererRes.changed;
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchResilienceV7Files(), null, 2));
}
