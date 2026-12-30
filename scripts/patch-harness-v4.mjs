import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Harness v4 — Capability-first upgrades inspired by 10 open-source GitHub harnesses
// (Pi, oh-my-openagent, ECC, Crush, Hermes, OpenCode, Aider, OpenClaw, learn-claude-code, OpenHarness):
// 1. Hashline (LINE#HASH) line-anchored editing + truncated-file omitted outline on `read_file`/`edit_file`.
// 2. Unified Continuation Engine (semantic repair -> text-tool-call nudge -> intent-only -> Boulder unfinished plan)
//    + disk-persisted session task DAG surviving compaction & resume + compaction overflow breaker.
// 3. Incremental project semantic diagnostics (tsc/ruff/go vet strictly scoped to edited files) +
//    ECC anti-cheat guardrails (linter/tsconfig weakening protection, --no-verify block, destructive op block).
// 4. Adaptive XML prompt architecture (<model>, model-family tuning, engineering judgment, tool-scoped guidelines,
//    safe workspace context files, and trajectory-learned instincts).
// 5. Explicit `code` / `plan` (read-only Architect) / `debug` operating modes with protocol-level tool pruning & UI.
// 6. Zero-LLM-cost Error->Fix->Success trajectory instinct learner + transparent Markdown viewer UI.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const f = from.replaceAll('\n', nl);
  const t = to.replaceAll('\n', nl);
  const first = source.indexOf(f);
  if (first === -1 || first !== source.lastIndexOf(f)) {
    throw new Error(`Harness v4 anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(f, () => t), changed: true };
}

export function patchHarnessV4Main(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1a. `read_file`: tag every returned line with compact Hashline anchor `N#xx | text`
    [
      'const a0k=a09[a0g],a0l=a0g+0x1+\'\\x20|\\x20\'+(a0k["length"]>r4e?a0k[\'slice\'](0x0,r4e)+(" … [line truncated, ")+(a0k["length"]-r4e)+(" more chars]"):a0k);',
      'const a0k=a09[a0g],a0l=/* shine-v4-hashline-read */require("./extensions/hashline-edit.cjs").formatNumberedLine(a0g+0x1,a0k,r4e);',
      '/* shine-v4-hashline-read */',
      'read_file formats lines with Hashline anchors',
    ],
    // 1b. `read_file`: append omitted headings/symbols outline when truncated (Hermes pattern)
    [
      'a0i["push"]("Truncated"+a0m+\':\\x20\'+(a09["length"]-a0g)+(" more lines available. Use offset ")+a0g+(" to continue."));}return a0i["join"](\'\\x0a\')+\'\\x0a\\x0a\'+a0h;}}',
      'a0i["push"]("Truncated"+a0m+\':\\x20\'+(a09["length"]-a0g)+(" more lines available. Use offset ")+a0g+(" to continue."));}/* shine-v4-read-outline */const __hlOutline=a0g<a09["length"]?require("./extensions/hashline-edit.cjs").extractOmittedOutline(a09,a0g,a03):\'\';return a0i["join"](\'\\x0a\')+\'\\x0a\\x0a\'+a0h+__hlOutline;}}',
      '/* shine-v4-read-outline */',
      'read_file appends omitted outline when truncated',
    ],
    // 1c. `edit_file` (`class x2e`): support Hashline `start_anchor`/`end_anchor` edits alongside `old_string`
    [
      'async["execute"](a02){const gcW=a7z,a03=await this["pathGuard"]["assertPathAllowed"](function(a0b){const gcX=gcW;return a0b["file_path"]??a0b["filePath"]??a0b["path"];}(a02)),a04=M2e(a02["old_string"]??a02["oldString"],"old_string"),a05=M2e(a02["new_string"]??a02["newString"],"new_string");',
      'async["execute"](a02){const gcW=a7z,a03=await this["pathGuard"]["assertPathAllowed"](function(a0b){const gcX=gcW;return a0b["file_path"]??a0b["filePath"]??a0b["path"];}(a02));/* shine-v4-hashline-edit */const __hlMod=require("./extensions/hashline-edit.cjs");if(__hlMod.hasAnchorParams(a02)){let __hlBuf;try{__hlBuf=await n["promises"]["readFile"](a03);}catch(__hlErr){throw new Error(__hlErr?.code==="ENOENT"?"File not found: "+a03:"Failed to read "+a03+": "+(__hlErr?.message||String(__hlErr)));}for(let __bi=0,__bl=Math.min(__hlBuf.length,1024);__bi<__bl;__bi+=1)if(0===__hlBuf[__bi])throw new Error("Cannot edit binary file as text: "+a03);const __hlRes=__hlMod.applyHashlineEdit(__hlBuf.toString("utf8"),a02);await n["promises"]["writeFile"](a03,__hlRes.nextContent,"utf8");const __hlDiag=await require("./extensions/post-edit-diagnostics.cjs").runPostEditDiagnostics(a03,{\'workspaceRoot\':this["pathGuard"]?.["getAllowedRoots"]?.()?.[0x0]});return "Edited "+a03+"\\nChanged lines "+__hlRes.changedStart+"-"+__hlRes.changedEnd+" (Hashline verified; current anchors "+__hlRes.winStart+"-"+__hlRes.winEnd+"):\\n\\n"+__hlRes.snippet+__hlDiag;}const a04=M2e(a02["old_string"]??a02["oldString"],"old_string"),a05=M2e(a02["new_string"]??a02["newString"],"new_string");',
      '/* shine-v4-hashline-edit */',
      'edit_file supports Hashline anchor edits with post-edit diagnostics',
    ],
    // 1d. `C2e` edit context helper: format returned context lines with fresh Hashline anchors too
    [
      'const a09=a02[a08-0x1],a0a=a08+" | "+(a09["length"]>0x3e8?a09["slice"](0x0,0x3e8)+(" … [line truncated, ")+(a09["length"]-0x3e8)+(" more chars]"):a09);',
      'const a09=a02[a08-0x1],a0a=/* shine-v4-hashline-c2e */require("./extensions/hashline-edit.cjs").formatNumberedLine(a08,a09,0x3e8);',
      '/* shine-v4-hashline-c2e */',
      'C2e snippet helper returns refreshed Hashline anchors',
    ],
    // 1e. `T2e.getToolDefinitions`: advertise Hashline anchor parameters on `read_file` and `edit_file`
    [
      'a02["push"](require("./extensions/repo-map.cjs").REPO_MAP_TOOL_DEF);/* shine-harness-v3-apply-patch-def *//* shine-p0-repomap-def */',
      'a02["push"](require("./extensions/repo-map.cjs").REPO_MAP_TOOL_DEF);/* shine-harness-v3-apply-patch-def *//* shine-p0-repomap-def *//* shine-v4-hashline-defs */{const __hlMod=require("./extensions/hashline-edit.cjs");for(let __ti=0;__ti<a02.length;__ti+=1){if(a02[__ti]?.name==="read_file")a02[__ti]=__hlMod.enhanceReadFileToolDef(a02[__ti]);else if(a02[__ti]?.name==="edit_file")a02[__ti]=__hlMod.enhanceEditFileToolDef(a02[__ti]);}}',
      '/* shine-v4-hashline-defs */',
      'T2e.getToolDefinitions enhances read_file and edit_file with Hashline schema',
    ],
    // 2a. `AgentLoop.runLoop` init: persistent plan hydration, ContinuationEngine, TurnEditAccumulator, TrajectoryObserver
    [
      '/* shine-resilience-v6-plan-tracker */const shinePlanTracker=new (require("./extensions/plan-progress-tracker.cjs").PlanProgressTracker)();/* shine-resilience-v7-openai-premature-guard */const shinePrematureStop=require("./extensions/premature-stop-recovery.cjs").createPrematureStopGuard(2);',
      '/* shine-resilience-v6-plan-tracker */const shinePlanTracker=new (require("./extensions/plan-progress-tracker.cjs").PlanProgressTracker)({sessionId:this["sessionId"],workspaceRoot:this["toolExecutor"]?.["workspacePath"]||\'\'});/* shine-resilience-v7-openai-premature-guard */const shinePrematureStop=require("./extensions/premature-stop-recovery.cjs").createPrematureStopGuard(2);/* shine-v4-loop-init */const shineContEngine=new (require("./extensions/continuation-engine.cjs").ContinuationEngine)({language:Vi()}),shineEditAcc=new (require("./extensions/semantic-diagnostics.cjs").TurnEditAccumulator)(this["toolExecutor"]?.["workspacePath"]||\'\'),shineTrajObs=new (require("./extensions/trajectory-instincts.cjs").TrajectoryObserver)({workspaceRoot:this["toolExecutor"]?.["workspacePath"]||\'\'}),__shineGetLatestUserText=()=>{try{const __ms=this["contextManager"]?.["getMessages"]?.()||[];for(let __i=__ms.length-1;__i>=0;__i-=1){const __m=__ms[__i];if("user"!==__m?.["role"])continue;const __raw="string"===typeof __m["content"]?__m["content"]:Array.isArray(__m["content"])?__m["content"].map(__p=>"string"===typeof __p?__p:(__p?.["text"]||\'\')).join(" "):\'\';const __t=__raw.trim();if(__t&&!/^\\[(SYSTEM|TOOL|AUTO|REMINDER|Persistent Task Plan)/i.test(__t))return __t;}}catch{}return \'\';};let __shineLastAgentMode=null;',
      '/* shine-v4-loop-init */',
      'AgentLoop initializes persistent plan tracker, ContinuationEngine, TurnEditAccumulator, and TrajectoryObserver',
    ],
    // 2b. `AgentLoop.runLoop`: compaction overflow tracking + persistent plan resume hint
    [
      'this["emit"]("context_compacted",a0q),this["apiClient"]["resetResponsesContinuationForCompact"]("auto_compact: "+a0q["messagesBefore"]+\'→\'+a0q["messagesAfter"]+" msgs");}',
      'this["emit"]("context_compacted",a0q),this["apiClient"]["resetResponsesContinuationForCompact"]("auto_compact: "+a0q["messagesBefore"]+\'→\'+a0q["messagesAfter"]+" msgs");/* shine-v4-loop-compact */try{const __cb=shineContEngine.noteCompaction({isFirstStep:a02<=0x1});if(__cb.overflowBreakerTripped)hr["warn"]("[AgentLoop] Consecutive first-step compaction limit reached ("+__cb.firstStepCompactions+")");const __pResume=shinePlanTracker.getCompactionResumeHint();if(__pResume&&!this._shineTransientUserPrompt)this._shineTransientUserPrompt=__pResume;}catch{}}',
      '/* shine-v4-loop-compact */',
      'AgentLoop notes compaction overflow and restores persistent task plan across compaction',
    ],
    // 2c. `AgentLoop.runLoop`: live mode-aware tool pruning + adaptive XML prompt augmentation
    [
      '/* shine-be-v2-kv-no-sys-mutate */const a0r=this["frozenTurnTools"]??this["toolRegistry"]["getToolDefinitions"]();this["frozenTurnTools"]=a0r,',
      '/* shine-be-v2-kv-no-sys-mutate *//* shine-v4-loop-prompt-tools */const __shineModeNow=require("./extensions/agent-modes.cjs").getSessionAgentMode(this["sessionId"]);if(__shineLastAgentMode!==__shineModeNow){this["frozenTurnTools"]=null;__shineLastAgentMode=__shineModeNow;}const a0r=this["frozenTurnTools"]??require("./extensions/agent-modes.cjs").filterToolDefinitionsForMode(this["toolRegistry"]["getToolDefinitions"](),__shineModeNow);this["frozenTurnTools"]=a0r;try{if(a0o&&"string"===typeof a0o["content"]&&!a0o["content"]["includes"]("<engineering_judgment>")){const __aug=require("./extensions/prompt-architecture.cjs").buildAdaptiveHarnessAugmentation({modelId:this["modelName"]||\'\',providerId:this["apiClient"]?.["config"]?.["providerId"]||\'\',language:Vi(),agentMode:__shineModeNow,sessionId:this["sessionId"],workspaceRoot:this["toolExecutor"]?.["workspacePath"]||\'\',declaredTools:a0r,queryText:__shineGetLatestUserText()});if(__aug.text)a0o["content"]=a0o["content"]+"\\n\\n"+__aug.text;}}catch{}',
      '/* shine-v4-loop-prompt-tools */',
      'AgentLoop applies mode tool filtering and adaptive XML prompt augmentation',
    ],
    // 2d. `AgentLoop.runLoop`: pre-tool anti-cheat & plan-mode guardrails
    [
      '/* shine-harness-v3-doom-preblock *//* shine-resilience-v4-preblock-input */if(shineRecovery.blocked(this,a0E,a0F)){',
      '/* shine-v4-guardrails */{const __gr=require("./extensions/quality-guardrails.cjs").inspectToolCallGuardrails({toolName:a0E,rawArgs:a0F,latestUserText:__shineGetLatestUserText(),agentMode:require("./extensions/agent-modes.cjs").getSessionAgentMode(this["sessionId"])});if(__gr.blocked){let __grIn={};try{__grIn=shineNormalizeGatewayInput(a0E,require("./extensions/tool-json-repair.cjs").parseToolArgumentsJson(a0F||\'{}\'))||{};}catch{__grIn={};}this.emit("tool_use_start",{toolName:a0E,toolInput:__grIn,toolUseId:a0C.id});return a0G(__gr.message,true);}}/* shine-harness-v3-doom-preblock *//* shine-resilience-v4-preblock-input */if(shineRecovery.blocked(this,a0E,a0F)){',
      '/* shine-v4-guardrails */',
      'AgentLoop enforces Plan-mode and anti-cheat quality guardrails before tool execution',
    ],
    // 2e. `AgentLoop.runLoop`: post-batch observers (edit accumulator + trajectory instinct learner + continuation round note)
    [
      'const a0n=shineRecovery.observe(this,a0i);/* shine-resilience-v6-plan-nudge */',
      'const a0n=shineRecovery.observe(this,a0i);/* shine-v4-post-batch */try{shineContEngine.noteToolRound();shineEditAcc.observeBatch(a0i);shineTrajObs.observeBatch(a0i);}catch{}/* shine-resilience-v6-plan-nudge */',
      '/* shine-v4-post-batch */',
      'AgentLoop feeds edit accumulator and trajectory instinct observer after each tool batch',
    ],
    // 2f. `AgentLoop.runLoop`: unified continuation gate + incremental semantic verification before `turn_complete`
    [
      '/* shine-resilience-v7-openai-premature-stop */if(0x0===a0c["toolCalls"]["length"]&&!this[\'aborted\']&&!this["userInitiatedAbort"]&&shinePrematureStop.shouldContinue(a0c["content"]||a09,{hadToolCalls:a02>0x1})){hr["warn"]("[AgentLoop] Premature intent-only stop detected ("+JSON.stringify(String(a0c["content"]||a09).slice(0,60))+"), auto-continuing ("+shinePrematureStop.count+"/"+shinePrematureStop.maxContinues+")");a08=shinePrematureStop.prompt,a09=\'\',a02--;continue;}',
      '/* shine-resilience-v7-openai-premature-stop *//* shine-v4-turn-gate */if(0x0===a0c["toolCalls"]["length"]&&!this[\'aborted\']&&!this["userInitiatedAbort"]){const __uTxt=__shineGetLatestUserText(),__forbidsTest=/(?:禁止测试|不要测试|别测试|skip\\s+tests?|no\\s+tests?|do\\s+not\\s+test)/i.test(__uTxt),__curMode=require("./extensions/agent-modes.cjs").getSessionAgentMode(this["sessionId"]);let __semSummary=\'\';if(!__forbidsTest&&__curMode!=="plan"&&shineEditAcc.getDirtyFiles().length>0){try{const __semRes=await require("./extensions/semantic-diagnostics.cjs").runIncrementalSemanticCheck({editedFiles:shineEditAcc.getDirtyFiles(),workspaceRoot:this["toolExecutor"]?.["workspacePath"]||\'\'});if(__semRes.ok)shineEditAcc.markCheckedClean();else __semSummary=__semRes.summary;}catch{}}const __contDec=shineContEngine.decideBeforeTurnComplete({text:a0c["content"]||a09,hadToolCalls:a02>0x1,planState:shinePlanTracker.getState(),semanticDiagnostics:__semSummary,agentMode:__curMode,userForbidsTesting:__forbidsTest,latestUserText:__uTxt});if(__contDec.shouldContinue){hr["warn"]("[AgentLoop][continuation:"+__contDec.kind+"] auto-continuing ("+__contDec.attempt+"/"+__contDec.maxAttempts+")");a08=__contDec.prompt,a09=\'\',a02--;continue;}}',
      '/* shine-v4-turn-gate */',
      'AgentLoop runs incremental semantic diagnostics and unified continuation gate before turn_complete',
    ],
    // 3. Non-OpenAI-API sessions (Claude SDK & Codex): inject adaptive XML prompt augmentation at session start
    [
      '}catch(a0H){console[\'error\']("[SessionManagerV2] Memory injection failed:",a0H);}return a0z&&',
      '}catch(a0H){console[\'error\']("[SessionManagerV2] Memory injection failed:",a0H);}/* shine-v4-session-prompt */try{if("web-llm"!==a09?.["adapterType"]&&"web-llm"!==a09?.[\'id\']&&"openai-api"!==a09?.["adapterType"]&&!a03?.["internal"]){const __augS=require("./extensions/prompt-architecture.cjs").buildAdaptiveHarnessAugmentation({modelId:a03["model"]||a09?.["defaultModel"]||\'\',providerId:a09?.["id"]||\'\',language:Vi(),agentMode:require("./extensions/agent-modes.cjs").getSessionAgentMode(a0d["id"]),sessionId:a0d["id"],workspaceRoot:a03["workingDirectory"]||\'\',queryText:a03["initialPrompt"]||\'\',isChild:!!a0d["config"]?.["parentSessionId"]});if(__augS.text){if(void 0x0===a0y["systemPrompt"])a0y["systemPrompt"]=__augS.text;else if("string"===typeof a0y["systemPrompt"])a0y["systemPrompt"]["includes"]("<engineering_judgment>")||(a0y["systemPrompt"]=a0y["systemPrompt"]+"\\n\\n"+__augS.text);else{const __curApp=a0y["systemPrompt"]["append"]||\'\';if(!__curApp["includes"]("<engineering_judgment>"))a0y["systemPrompt"]={...a0y["systemPrompt"],append:(__curApp?__curApp+"\\n\\n":\'\')+__augS.text};}}}}catch{}return a0z&&',
      '/* shine-v4-session-prompt */',
      'startSession injects adaptive XML augmentation for Claude SDK and Codex sessions',
    ],
    // 3b. Adopt pending Draft composer agent mode onto newly created sessions (all adapters)
    [
      '/* shine-v4-session-prompt */try{',
      '/* shine-v4-session-prompt *//* shine-v4-adopt-draft-mode */try{if(!a03?.["internal"]&&!a0d["config"]?.["parentSessionId"])require("./extensions/agent-modes.cjs").adoptDraftModeForSession(a0d["id"]);}catch{}try{',
      '/* shine-v4-adopt-draft-mode */',
      'startSession adopts pending Draft composer mode for new sessions',
    ],
    // 3c. Pass adapterType to buildAdaptiveHarnessAugmentation so claude-sdk stays lean & cache-warm
    //     (never injecting OpenAI Hashline read_file rules or duplicated CLAUDE.md, and preserving preset)
    [
      'const __augS=require("./extensions/prompt-architecture.cjs").buildAdaptiveHarnessAugmentation({modelId:a03["model"]||a09?.["defaultModel"]||\'\',providerId:a09?.["id"]||\'\',language:Vi(),agentMode:require("./extensions/agent-modes.cjs").getSessionAgentMode(a0d["id"]),sessionId:a0d["id"],workspaceRoot:a03["workingDirectory"]||\'\',queryText:a03["initialPrompt"]||\'\',isChild:!!a0d["config"]?.["parentSessionId"]});if(__augS.text){if(void 0x0===a0y["systemPrompt"])a0y["systemPrompt"]=__augS.text;else if("string"===typeof a0y["systemPrompt"])a0y["systemPrompt"]["includes"]("<engineering_judgment>")||(a0y["systemPrompt"]=a0y["systemPrompt"]+"\\n\\n"+__augS.text);else{const __curApp=a0y["systemPrompt"]["append"]||\'\';if(!__curApp["includes"]("<engineering_judgment>"))a0y["systemPrompt"]={...a0y["systemPrompt"],append:(__curApp?__curApp+"\\n\\n":\'\')+__augS.text};}}',
      '/* shine-v4-session-prompt-adapter */const __augS=require("./extensions/prompt-architecture.cjs").buildAdaptiveHarnessAugmentation({modelId:a03["model"]||a09?.["defaultModel"]||\'\',providerId:a09?.["id"]||\'\',adapterType:a09?.["adapterType"]||\'\',language:Vi(),agentMode:require("./extensions/agent-modes.cjs").getSessionAgentMode(a0d["id"]),sessionId:a0d["id"],workspaceRoot:a03["workingDirectory"]||\'\',queryText:a03["initialPrompt"]||\'\',isChild:!!a0d["config"]?.["parentSessionId"]});if(__augS.text){if(void 0x0===a0y["systemPrompt"])a0y["systemPrompt"]="claude-sdk"===a09?.["adapterType"]?{type:"preset",preset:"claude_code",append:__augS.text}:__augS.text;else if("string"===typeof a0y["systemPrompt"])a0y["systemPrompt"]["includes"]("<engineering_judgment>")||(a0y["systemPrompt"]=a0y["systemPrompt"]+"\\n\\n"+__augS.text);else{const __curApp=a0y["systemPrompt"]["append"]||\'\';if(!__curApp["includes"](__augS.text))a0y["systemPrompt"]={...a0y["systemPrompt"],append:(__curApp?__curApp+"\\n\\n":\'\')+__augS.text};}}',
      '/* shine-v4-session-prompt-adapter */',
      'startSession forwards adapterType and preserves claude_code preset in adaptive augmentation',
    ],
    // 3d. Built-in `claude-code` provider has DB `adapter_type = NULL` (`a09.adapterType === undefined`);
    //     recognize `a09.id === "claude-code"` alongside `a09.adapterType === "claude-sdk"` so preset is never wiped.
    [
      'if(void 0x0===a0y["systemPrompt"])a0y["systemPrompt"]="claude-sdk"===a09?.["adapterType"]?{type:"preset",preset:"claude_code",append:__augS.text}:__augS.text;',
      '/* shine-v4-session-prompt-claude-id */if(void 0x0===a0y["systemPrompt"])a0y["systemPrompt"]=("claude-sdk"===a09?.["adapterType"]||"claude-code"===a09?.["id"])?{type:"preset",preset:"claude_code",append:__augS.text}:__augS.text;',
      '/* shine-v4-session-prompt-claude-id */',
      'startSession preserves claude_code preset for built-in claude-code provider when adapterType is undefined',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }
  return { source: next, changed };
}

export function patchHarnessV4Renderer(source) {
  let next = source;
  let changed = false;

  // Keep renderer chrome completely minimal: remove any previously mounted
  // AgentModeControl / InstinctsControl chrome (both capabilities run silently
  // in the backend, reusing native Plan mode & transparent Markdown instincts).
  const removals = [
    '\n/* shine-v4-ui-import */import { createHarnessControlsUI } from "./dev-harness-controls.mjs";\nlet __shineHarnessUI = null;\nfunction getShineHarnessControls() {\n  if (!__shineHarnessUI) __shineHarnessUI = createHarnessControlsUI({ reactExports, jsxRuntimeExports, useSessionStore, createPortal: reactDomExports.createPortal });\n  return __shineHarnessUI;\n}',
    '\n                /* shine-v4-mode-mount *//* shine-v4-mode-draft-mount *//* @__PURE__ */ jsxRuntimeExports.jsx(getShineHarnessControls().AgentModeControl, { sessionId, language: instance.language }),',
    '\n                /* shine-v4-mode-mount */sessionId && /* @__PURE__ */ jsxRuntimeExports.jsx(getShineHarnessControls().AgentModeControl, { sessionId, language: instance.language }),',
    '\n        /* shine-v4-instincts-topbar *//* @__PURE__ */ jsxRuntimeExports.jsx(getShineHarnessControls().InstinctsControl, { language: instance.language }),',
  ];

  const nl = next.includes('\r\n') ? '\r\n' : '\n';
  for (const snippet of removals) {
    const target = snippet.replaceAll('\n', nl);
    if (next.includes(target)) {
      next = next.replaceAll(target, '');
      changed = true;
    }
  }
  return { source: next, changed };
}

export function patchHarnessV4Files(baseRoot = root) {
  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const renFile = path.join(baseRoot, 'src/renderer/assets/index-0LVJEr5c.js');
  const mainRes = patchHarnessV4Main(fs.readFileSync(mainFile, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainFile, mainRes.source, 'utf8');
  const renRes = patchHarnessV4Renderer(fs.readFileSync(renFile, 'utf8'));
  if (renRes.changed) fs.writeFileSync(renFile, renRes.source, 'utf8');
  return { main: mainRes.changed, renderer: renRes.changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchHarnessV4Files(), null, 2));
}
