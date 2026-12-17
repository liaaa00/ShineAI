import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function once(source, before, after) {
  if (source.indexOf(before) === -1 || source.indexOf(before) !== source.lastIndexOf(before)) {
    throw new Error(`Session collaboration anchor changed: ${before.slice(0, 110)}`);
  }
  return source.replace(before, () => after);
}

function patchCollaborationTurns(source) {
  const policy = 'require("./extensions/session-collaboration.cjs")';
  const modeGuard = `if(("normal"!==a0a&&"awareness"!==a0a&&"supervisor"!==a0a)||${policy}.collaborationMode(a06)==="other"||a06.parentSessionId)return`;
  if (!source.includes(modeGuard)) source = once(source, `if("awareness"!==a0a&&"supervisor"!==a0a)return`, modeGuard);
  if (source.includes('/* shine-collaboration-turn */')) return source;
  source = once(source, `const a0b={...a06,'supervisorMode':"supervisor"===a03,'enableAgent':"supervisor"===a03,'sessionMode':"supervisor"===a03?"supervisor":"awareness"};`, `const a0b={...a06,'collaborationChanged':true,'supervisorMode':"supervisor"===a03,'enableAgent':"supervisor"===a03,'sessionMode':"supervisor"===a03?"supervisor":"awareness"};`);
  const oldResult = `a04&&(a04["config"]=a0b),this["database"]?.["updateSession"]?.(a02,{'config':a0b}),this["invalidateSessionsCache"](),{'success':!0x0,'mode':a03,'effectiveImmediately':!0x1,'requiresRestart':!0x0,'providerId':a09,'adapterType':a08,'message':"已切换为「"+("supervisor"===a03?"Supervisor":'自动')+("」模式；重启会话后完全生效")}`;
  source = once(source, oldResult, `this["database"]?.["updateSession"]?.(a02,{'config':a0b}),a04&&(${policy}.saveTurnMode(a04,a06),a04["config"]=a0b),this["invalidateSessionsCache"](),{'success':true,'mode':a03,'effectiveImmediately':false,'requiresRestart':false,'providerId':a09,'adapterType':a08,'message':"已保存，下一轮生效"}`);
  source = once(source, `if(this["wantsLiveRunningInput"](a05,a07,a06))`, `if(!${policy}.hasPendingMode(a05)&&this["wantsLiveRunningInput"](a05,a07,a06))`);
  const outbound = `a0f=this["prependExecutePlanContextForSend"](a05,a0f,a06),`;
  return once(source, outbound, `${outbound}/* shine-collaboration-turn */a0f=${policy}.prepareTurn(a05,a0f),`);
}

function patchTurnDelivery(source, policy) {
  const options = (session, existing, sourceExpr) => `${policy}.prepareTurn(${session},${existing},config=>{if(this["sessions"]["get"](a02)!==${session})throw new Error("Collaboration session changed");this["database"]?.["updateSession"]?.(a02,{config});this["invalidateSessionsCache"]();}${sourceExpr ? `,${sourceExpr}` : ''})`;
  if (!source.includes('/* shine-collaboration-delivery */')) {
    const config = `const a0b={...a06,'collaborationChanged':true,'supervisorMode':"supervisor"===a03,'enableAgent':"supervisor"===a03,'sessionMode':"supervisor"===a03?"supervisor":"awareness"};`;
    source = once(source, config, `const a0b=${policy}.updateTurnConfig(a06,{...a06,'supervisorMode':"supervisor"===a03,'enableAgent':"supervisor"===a03,'sessionMode':"supervisor"===a03?"supervisor":"awareness"});`);
    source = once(source, `/* shine-collaboration-turn */a0f=${policy}.prepareTurn(a05,a0f),`, '/* shine-collaboration-turn *//* shine-collaboration-delivery */');
    source = once(source, `()=>a09["sendMessage"](a02,a0f,this["buildAdapterSendMessageOptions"](a05,a06))`, `()=>a09["sendMessage"](a02,a0f,${options('a05', 'this["buildAdapterSendMessageOptions"](a05,a06)', 'a06?.source')})`);
    source = once(source, `return await a0a["sendMessage"](a02,a0c,a0b),{'success':!0x0,'dispatch'`, `return await a0a["sendMessage"](a02,a0c,${options('a09', 'a0b', 'a04?.source')}),{'success':!0x0,'dispatch'`);

    // OpenAI API already supports a turn-scoped system instruction.
    source = once(source, `a05["agentLoop"]["sendMessage"](a0f,{'systemInstruction':a04?.["planModeEnabled"]?qr:void 0x0,'compactPolicy':a0b,'onAccepted':()=>{const gfo=gfn;`, `a05["agentLoop"]["sendMessage"](a0f,{'systemInstruction':${policy}.modelInstruction(a04?.["planModeEnabled"]?qr:void 0x0,a04),'compactPolicy':a0b,'onAccepted':()=>{const gfo=gfn;a04?.onCollaborationAccepted?.();`);

    // Claude sends the separate instruction only through the SDK input, including fresh pipeline recovery.
    source = once(source, `!a0a&&a09&&(a0a=!0x0,pO(a06,a09),this["emit"]("conversation-message",a02,a09));`, `!a0a&&a09&&(a0a=!0x0,a04?.onCollaborationAccepted?.(),pO(a06,a09),this["emit"]("conversation-message",a02,a09));`);
    source = once(source, `const a0f=()=>{const fWT=fWR;`, `a0c=${policy}.modelInput(a0c,a04);const a0f=()=>{const fWT=fWR;`);
    for (const reason of ['"post-tool-wait-user-unstick"', 'a0y']) {
      const anchor = `'reason':${reason},'appendPrompt':a03,'pendingUserMessages':[a03]`;
      source = once(source, anchor, `'reason':${reason},'appendPrompt':${policy}.modelInput(a03,a04),'pendingUserMessages':[a03]`);
    }

    // Codex persists its canonical application message after turn/start accepts the request.
    source = once(source, `'input':[{'type':'text','text':a09}],...a05["reasoningEffort"]`, `'input':[{'type':'text','text':${policy}.modelInput(a09,a04)}],...a05["reasoningEffort"]`);
    source = once(source, `if(a08&&a07){const a0q=a07["interruptInjectionsRemaining"];`, `a04?.onCollaborationAccepted?.();if(a08&&a07){const a0q=a07["interruptInjectionsRemaining"];`);
  }
  if (!source.includes('/* shine-collaboration-turn-source */')) {
    const oldDirect = options('a05', 'this["buildAdapterSendMessageOptions"](a05,a06)');
    const newDirect = `/* shine-collaboration-turn-source */${options('a05', 'this["buildAdapterSendMessageOptions"](a05,a06)', 'a06?.source')}`;
    if (source.includes(oldDirect)) source = once(source, oldDirect, newDirect);
    else source = once(source, options('a05', 'this["buildAdapterSendMessageOptions"](a05,a06)', 'a06?.source'), newDirect);
    const oldQueued = options('a09', 'a0b');
    const newQueued = options('a09', 'a0b', 'a04?.source');
    if (source.includes(oldQueued)) source = once(source, oldQueued, newQueued);
  }
  return source;
}

function patchCollaborationHistory(source, policy) {
  if (source.includes('/* shine-collaboration-history */')) return source;
  const normalizeList = `return Array["isArray"](a02)&&a02["some"](a03=>a03&&hE(a03["content"]))?a02['map'](a03=>mE(a03)):a02;`;
  source = once(source, normalizeList, `/* shine-collaboration-history */return Array.isArray(a02)?a02.map(a03=>${policy}.cleanUserMessage(a03&&hE(a03.content)?mE(a03):a03)):a02;`);
  const eventNormalization = `a0E=this["withAssistantPlanModeMetadata"](a0d,a0E),`;
  source = once(source, eventNormalization, `${eventNormalization}a0E=${policy}.cleanUserMessage(a0E),`);
  const resumedNormalization = `a0j=this["withAssistantPlanModeMetadata"](a03,a0j),`;
  return once(source, resumedNormalization, `${resumedNormalization}a0j=${policy}.cleanUserMessage(a0j),`);
}

function patchManualCollaborationAndSingleTrack(source, policy) {
  if (!source.includes('/* shine-codex-single-track */')) {
    const inheritSet = 'a0r=new Set(["model","model_provider","model_reasoning_effort","service_tier","disable_response_storage","sandbox_mode","approval_policy","openai_base_url"])';
    source = once(source, inheritSet, 'a0r=new Set(["model","model_provider","model_reasoning_effort","service_tier","sandbox_mode","approval_policy","openai_base_url"])');
    const codexWrite = 'const a0o=a0k["join"](\'\\x0a\');return ve["writeFileSync"](fe["join"](a0f,"config.toml"),a0o,"utf-8")';
    source = once(source, codexWrite, `/* shine-codex-single-track */${policy}.appendCodexSingleTrackFeatures(a0k);${codexWrite}`);
  }
  if (!source.includes('/* shine-live-list-providers */')) {
    const modeRead = `a1M=String(a1J?.["config"]?.["sessionMode"]||a1J?.['config']?.["mode"]||'')['trim']()`;
    source = once(source, modeRead, `a1M=${policy}.liveSessionMode(a1J?.["config"])`);
    const agentPoolGate = `a1V=GU(a1J?.['config'])`;
    source = once(source, agentPoolGate, `a1V=${policy}.collaborationMode(a1J?.["config"])!=="off"&&GU(a1J?.["config"])`);
    const currentSessionBlock = `'currentSession':{'providerId':a1K,...a1L?{'sessionId':a1L}:{},...a1M?{'mode':a1M}:{},...a1N?{'modelId':a1N}:{}}`;
    source = once(source, currentSessionBlock, `/* shine-live-list-providers */'currentSession':{'providerId':a1K,...a1L?{'sessionId':a1L}:{},...a1M?{'mode':a1M}:{},...a1N?{'modelId':a1N}:{},'collaborationEnabled':${policy}.collaborationMode(a1J?.["config"])==="on",...(${policy}.currentPreferences()?.route?{'defaultAgentRoute':${policy}.currentPreferences().route}:{})}`);
  }
  if (!source.includes('/* shine-direct-spawn-prompts */')) {
    source = once(source,
      '- ✅ 内置 Agent 工具**仅允许**用于 `subagent_type=Explore` 的只读代码搜索',
      '- ✅ 只读代码搜索请直接使用 Read / Grep / Glob 等内置读取工具（内置 Agent / Task 工具已禁用）');
    source = once(source,
      'The built-in Agent tool is ONLY for quick local code searches (subagent_type=Explore).',
      'The built-in Claude Code Agent / Task tools are disabled; use Read / Grep / Glob for local code searches.');
    source = once(source,
      '内置 Agent 工具仅允许用于 `subagent_type=Explore` 的只读代码搜索',
      '内置 Agent / Task 工具已禁用，只读代码搜索请直接使用 Read / Grep / Glob 等读取工具');
    source = once(source,
      'IMPORTANT: The shineai-agent MCP tools may be deferred (lazy-loaded). You MUST load them before use by following these steps:\\n1. Call ToolSearch(query: \\"shineai\\") to load all shineai-agent tool schemas.\\n2. After ToolSearch returns, you will have access to tools like: search_mcp_tools, call_mcp_tool, list_mcp_servers, shineai_edit_file, enter_worktree, etc.\\n3. Use search_mcp_tools(\\"spawn\\") to discover agent scheduling tools (spawn_agent, wait_agent, etc.).\\n4. Use call_mcp_tool(\\"__builtin__\\", \\"spawn_agent\\", {name, prompt, provider, ...}) to create sub-agents.',
      'IMPORTANT: When ShineAI collaboration is enabled, spawn_agent / list_agents / get_agent_status / get_agent_output / cancel_agent are directly exposed on shineai-agent MCP. Call spawn_agent directly without running list_mcp_servers, search_mcp_tools, or list_providers first; omit provider/model to inherit the active or configured default route. If tools are deferred in your client, load them once with ToolSearch(query: \\"spawn_agent\\") and then invoke spawn_agent directly.');
    source = once(source,
      '通过 MCP 网关调用：先 "+a08[\'search\']+("(`{\\"query\\":\\"spawn\\"}`) 再 ")+a08["call"]+("(`{\\"server_id\\":\\"__builtin__\\",\\"tool_name\\":\\"spawn_agent\\",\\"arguments\\":{...}}`)；禁止用内置 Agent 工具替代 spawn_agent。',
      '"+/* shine-direct-spawn-prompts */("直接调用 `spawn_agent`（已直接暴露在 shineai-agent MCP 中，无需先执行 list_mcp_servers / search_mcp_tools / list_providers；省略 provider 与 model 自动沿用当前或全局配置）；禁止用内置 Agent 工具替代 spawn_agent。');
    source = once(source,
      '- **可用 Providers / Models**：派 spawn_agent 先 `list_providers({ purpose: \\"spawn_agent\\" })`，只用 `agentProviders`；建会话用 `purpose: \\"session\\"` 的 `sessionProviders`。两套禁止混用。禁止静态目录/历史硬编码。',
      '- **可用 Providers / Models**：派 spawn_agent 时若使用默认模型，**直接省略 `provider` 和 `model` 即可，无需先调 `list_providers`**；仅当需要切换到其他指定 provider/model 时，再调 `list_providers({ purpose: \\"spawn_agent\\" })` 并只用 `agentProviders`（建会话用 `purpose: \\"session\\"` 的 `sessionProviders`，禁止混用或臆造）。');
  }
  if (!source.includes('/* shine-direct-spawn-prompts-v2 */')) {
    source = once(source,
      'CRITICAL: When you need to spawn sub-agents or delegate tasks, you MUST use ShineAI\'s spawn_agent (via MCP Gateway), NOT any built-in Agent tool. The built-in Agent tool is ONLY for quick local code searches.',
      'CRITICAL: When ShineAI collaboration is manually enabled, call ShineAI\'s directly exposed spawn_agent (omit provider/model to inherit the active or configured default route), NOT any built-in Agent/Task tool. Use Read / Grep / Glob for local code searches.');
    source = once(source,
      'CRITICAL: When you need to spawn sub-agents or delegate tasks, you MUST use ShineAI\'s spawn_agent (via MCP Gateway: call_mcp_tool(\\"__builtin__\\", \\"spawn_agent\\", ...)), NOT the built-in Claude Code Agent tool. The built-in Claude Code Agent / Task tools are disabled; use Read / Grep / Glob for local code searches. All task delegation, parallel analysis, and code modification tasks MUST use spawn_agent.\\n\\nIMPORTANT: The shineai-agent MCP tools (spawn_agent, wait_agent_idle, etc.) may be deferred. Before using them, you MUST first call ToolSearch(query: \\"shineai\\") to load them.',
      'CRITICAL: When ShineAI collaboration is manually enabled, call ShineAI\'s directly exposed spawn_agent on shineai-agent MCP (omit provider/model to inherit the active or configured default route; no need to call list_mcp_servers / search_mcp_tools / list_providers first), NOT the built-in Claude Code Agent / Task tools (which are disabled; use Read / Grep / Glob for local code searches).\\n\\nIMPORTANT: spawn_agent / list_agents / get_agent_status / get_agent_output / cancel_agent are directly exposed. If deferred in your client, load once with ToolSearch(query: \\"spawn_agent\\") and call spawn_agent directly.');
    source = once(source,
      'return a02&&(a05+="\\n#### Agent 调度\\n\\n| tool_name | 参数 | 用途 |\\n|---|---|---|\\n| `spawn_agent` | `{name,prompt,provider?,model?}` | 派发 |',
      '/* shine-direct-spawn-prompts-v2 */if(!a02)a05+="\\n> 当前会话未手动开启子智能体协作，请直接完成任务，不要调用 `spawn_agent` 或引擎内置子代理。\\n";return a02&&(a05+="\\n#### Agent 调度（已直接暴露，无需先 search_mcp_tools / list_providers）\\n\\n| tool_name | 参数 | 用途 |\\n|---|---|---|\\n| `spawn_agent` | `{name,prompt,provider?,model?}` | 直接派发（省略 provider/model 自动沿用当前或全局配置） |');
  }
  return source;
}

// The API loop checks permission and computes its own timeout before the MCP server sees a call.
// Resolve retry identities from the same route without rewriting the original model transcript.
export function patchGatewayLoop(source) {
  const marker = '/* shine-mcp-loop-envelope */';
  if (source.includes(marker)) return source;
  const routes = 'const f2e=new Set(["call_mcp_tool"]);';
  source = once(source, routes, `${routes}${marker}const shineNormalizeGatewayInput=(${normalizeGatewayInput.toString()});`);
  source = once(source, `a0H=JSON["parse"](a0F||'{}');`,
    `a0H=shineNormalizeGatewayInput(a0E,JSON["parse"](a0F||'{}'));`);
  return once(source, `const a04=JSON['parse'](a03||'{}'),a05="string"==typeof a04["server_id"]`,
    `const a04=shineNormalizeGatewayInput(a02,JSON['parse'](a03||'{}')),a05="string"==typeof a04["server_id"]`);
}

export function patchCollaborationMain(source) {
  source = patchGatewayLoop(source);
  const policy = 'require("./extensions/session-collaboration.cjs")';
  source = patchManualCollaborationAndSingleTrack(patchCollaborationHistory(patchTurnDelivery(patchCollaborationTurns(source), policy), policy), policy);
  if (!source.includes('/* shine-session-collaboration-legacy-tool */')) {
    const legacy = 'case "spawn_subagent":try{const a6U=this["sessionManager"];';
    source = once(source, legacy, `${legacy}/* shine-session-collaboration-legacy-tool */${policy}.assertLegacyDelegation(a6U["getSession"](a05)?.config);`);
  }
  if (source.includes('/* shine-collaboration-tree */')) return source;
  const parent = 'const a0m=this["sessionManager"]["getSession"](a05);';
  const oldCheck = `${parent}/* shine-session-collaboration */try{${policy}.assertModelDelegation(a0m?.["config"]);}catch(error){a03({'id':a04,'error':error.message});break;}`;
  const next = 'const a0n=require("./extensions/execution-policy.cjs").permission(a07),a0o=';
  const start = source.indexOf(source.includes(oldCheck) ? oldCheck : parent + 'if(a0m?.["config"]?.["parentSessionId"])');
  const end = source.indexOf(next, start);
  if (start < 0 || end < start || end - start > 1200) throw new Error('Collaboration model dispatch boundary changed');
  source = source.slice(0, start) + `${parent}/* shine-collaboration-tree */let collaborationScope;try{collaborationScope=${policy}.checkDispatch(this,a05);}catch(error){a03({'id':a04,'error':error.message});break;}` + source.slice(end);
  const preflight = `};{const a0F=a0m?.['config'];GU(a0F)&&(a0o['oneShot']=!0x0);}`;
  source = once(source, preflight, `${preflight}${policy}.configureDispatch(a0o,collaborationScope);`);
  const reserve = 'this["inflightSpawns"]["add"](a06);try{const a0a=Ur(),a0b="agent-"';
  const oldCapacity = `${policy}.assertCapacity(a02,this["sessionManager"]["getSession"](a02)?.config,this["listAgents"](a02),this["inflightSpawns"]);`;
  const gate = `const collaborationScope=${policy}.checkDispatch(this,a02,false);${policy}.assertTreeCapacity(this,collaborationScope);${policy}.configureDispatch(a03,collaborationScope);`;
  source = source.includes(oldCapacity) ? once(source, oldCapacity + reserve, gate + reserve) : once(source, reserve, gate + reserve);
  const materialize = 'this["agents"]["set"](a0a,a0k),this["childToAgent"]["set"](a0b,a0a);';
  source = once(source, materialize, `${materialize}${policy}.recordTree(a0i,collaborationScope);`);
  const route = `a03['model']=a0W,a0i['model']=a0W);}`;
  source = once(source, route, `${route}${policy}.assertRoute(this,collaborationScope,a0g,a03["model"]);`);
  return source;
}

const row = `function CollaborationSwitch({ checked, disabled, onChange, title }) {
  const zh = instance.language.startsWith("zh");
  const label = zh ? "启用智能体团队协作" : "Enable agent collaboration";
  return jsxRuntimeExports.jsxs("button", {
    type: "button", role: "switch", "aria-checked": checked,
    "data-shine-collaboration": true, disabled, onClick: onChange, title,
    className: "w-full min-h-9 flex items-center justify-between gap-2 px-3 py-2 text-left text-sm text-text-primary hover:bg-bg-hover disabled:opacity-50 rounded-md",
    children: [
      jsxRuntimeExports.jsx("span", { children: label }),
      jsxRuntimeExports.jsx("span", { "aria-hidden": true,
        className: "w-9 h-5 shrink-0 rounded-full border border-border inline-flex items-center px-0.5 " + (checked ? "bg-accent-blue justify-end" : "bg-bg-tertiary justify-start"),
        children: jsxRuntimeExports.jsx("span", { className: "w-4 h-4 rounded-full bg-white shadow-sm" }) })
    ]
  });
}
`;

function compactModelMenu(source) {
  if (source.includes('data-shine-model-option-section')) return source;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = text => text.replaceAll('\n', eol);
  const start = source.indexOf('"aria-label": instance.language.startsWith("zh") ? "模型设置" : "Model settings",');
  const end = source.indexOf('draft?.toolbarAddonTrailing', start);
  if (start < 0 || end <= start) throw new Error('Model menu boundary changed');
  let menu = source.slice(start, end);
  const header = '/* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "px-3 py-1.5 border-b border-border", children: /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-tiny text-text-muted font-medium uppercase tracking-wide", children: instance.t("conversationSessionToolbar:model.switchTitle") }) }),';
  menu = once(menu, header, lines(`jsxRuntimeExports.jsxs("details", { "data-shine-model-option-section": "model", children: [
                jsxRuntimeExports.jsx(ModelMenuSummary, { label: instance.language.startsWith("zh") ? "模型" : "Model", value: modelButtonLabel }),`));
  const reasoning = 'showReasoningControl && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "px-2 py-1.5 border-t border-border/60", children: [';
  menu = once(menu, reasoning, lines(`] }),
              showReasoningControl && jsxRuntimeExports.jsxs("details", { "data-shine-model-option-section": "reasoning", children: [
                jsxRuntimeExports.jsx(ModelMenuSummary, { label: instance.t("conversationSessionToolbar:more.reasoningEffort"), value: reasoningEffortOptions.find(opt => opt.value === reasoningEffort)?.label ?? "—" }),
                jsxRuntimeExports.jsxs("div", { className: "px-2 pb-2", children: [`));
  const oldReasoningHeader = '/* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "px-1 pb-1 text-tiny font-medium text-text-muted uppercase tracking-wide", children: instance.t("conversationSessionToolbar:more.reasoningEffort") }),';
  menu = once(menu, '                ' + oldReasoningHeader + eol, '');
  menu = once(menu, lines(`              ] }),
              showCollaborationSwitch`), lines(`                ] })
              ] }),
              showCollaborationSwitch`));
  source = source.slice(0, start) + menu + source.slice(end);
  return once(source, 'function CollaborationSwitch(', lines(`function ModelMenuSummary({ label, value }) {
  return jsxRuntimeExports.jsxs("summary", {
    className: "list-none cursor-pointer flex min-h-9 items-center justify-between gap-3 mx-1 px-3 rounded-md text-sm text-text-primary hover:bg-bg-hover [&::-webkit-details-marker]:hidden",
    children: [
      jsxRuntimeExports.jsx("span", { children: label }),
      jsxRuntimeExports.jsxs("span", { className: "flex min-w-0 items-center gap-1.5 text-text-muted", children: [
        jsxRuntimeExports.jsx("span", { className: "truncate", children: value }),
        jsxRuntimeExports.jsx(ChevronRight, { size: 13, className: "shrink-0", "aria-hidden": true })
      ] })
    ]
  });
}
function CollaborationSwitch(`));
}

function patchSettingsMenu(source) {
  if (source.includes('createCollaborationSettings(')) return source;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  source = 'import { createCollaborationSettings } from "./dev-collaboration-settings.mjs";' + eol + source;
  source = once(source, 'function ModelMenuSummary(', 'const CollaborationSettingsPanel = createCollaborationSettings({ React: reactExports, jsx: jsxRuntimeExports });' + eol + 'function ModelMenuSummary(');
  const marker = 'sessionModeHint && jsxRuntimeExports.jsx("p", { role: "status", className: "px-3 pb-1 text-xs text-text-secondary", children: sessionModeHint })';
  return once(source, marker, marker + ',' + eol + '                 jsxRuntimeExports.jsx(CollaborationSettingsPanel, { providers: enabledProviders, zh: instance.language.startsWith("zh") })');
}

function patchTurnHint(source) {
  const before = 'sessionModeHint && /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "flex-shrink-0 ml-1 whitespace-nowrap text-tiny text-accent-blue", children: sessionModeHint })';
  const after = '!modelPopoverOpen && ' + before;
  return source.includes(after) ? source : once(source, before, after);
}

function patchCollaborationChip(source) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  if (source.includes('data-shine-collaboration-chip')) {
    const misplacedDraft = '    draft && renderSessionModeChip(),' + eol + '    draft && renderCollaborationChip(),';
    const misplacedLive = '    !draft && renderSessionModeChip(),' + eol + '    !draft && renderCollaborationChip(),';
    if (source.includes(misplacedDraft)) {
      source = once(source, misplacedDraft, '    draft && renderCollaborationChip(),' + eol + '    draft && renderSessionModeChip(),');
    }
    if (source.includes(misplacedLive)) {
      source = once(source, misplacedLive, '    !draft && renderCollaborationChip(),' + eol + '    !draft && renderSessionModeChip(),');
    }
    return source;
  }
  const lines = text => text.replaceAll('\n', eol);
  const helper = lines(`const handleToggleCollaboration = reactExports.useCallback(async () => {
    const nextMode = collaborationEnabled ? "normal" : "supervisor";
    if (draft) return draft.onSessionModeChange?.(nextMode);
    if (collaborationSaving) return;
    setCollaborationSaving(true);
    try { await handleSessionModeChange(nextMode); } finally { setCollaborationSaving(false); }
  }, [collaborationEnabled, collaborationSaving, draft, handleSessionModeChange]);
  const renderCollaborationChip = () => {
    if (!showCollaborationSwitch) return null;
    const zh = instance.language.startsWith("zh");
    const disabled = collaborationSaving || (!collaborationEnabled && (draft ? !draftCanUseSessionMode("supervisor") : !canSupervisorMode));
    const label = zh ? "子智能体" : "Subagents";
    const title = !collaborationEnabled && !(draft ? draftCanUseSessionMode("supervisor") : canSupervisorMode)
      ? getSessionModeDeniedMessage("supervisor")
      : collaborationEnabled
        ? (zh ? "已手动开启子智能体协作（点击关闭，下一轮生效）" : "Subagent collaboration enabled (click to turn off for next turn)")
        : (zh ? "手动开启子智能体协作（关闭时由当前会话直接执行）" : "Enable subagent collaboration manually (current session handles tasks directly when off)");
    return jsxRuntimeExports.jsxs("button", {
      type: "button",
      "data-shine-collaboration-chip": collaborationEnabled ? "on" : "off",
      "aria-pressed": collaborationEnabled,
      disabled,
      title,
      onClick: handleToggleCollaboration,
      children: [
        collaborationEnabled
          ? jsxRuntimeExports.jsx("span", { className: "shine-collab-chip-dot", "aria-hidden": true })
          : jsxRuntimeExports.jsx(Users, { size: 12, className: "flex-shrink-0", "aria-hidden": true }),
        jsxRuntimeExports.jsx("span", { children: label })
      ]
    });
  };
`);
  const anchor = 'const renderSessionModeChip = () => {';
  source = once(source, anchor, helper + '  ' + anchor);
  source = once(source, '    draft && renderSessionModeChip(),', '    draft && renderCollaborationChip(),' + eol + '    draft && renderSessionModeChip(),');
  source = once(source, '    !draft && renderSessionModeChip(),', '    !draft && renderCollaborationChip(),' + eol + '    !draft && renderSessionModeChip(),');
  return source;
}

export function patchCollaborationRenderer(source) {
  source = patchTurnHint(source);
  if (source.includes('function CollaborationSwitch(')) return patchCollaborationChip(patchSettingsMenu(compactModelMenu(source)));
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = text => text.replaceAll('\n', eol);
  source = once(source, 'const SessionToolbar = ({', lines(row) + 'const SessionToolbar = ({');
  source = once(source,
    'const showSessionModeChip = draft ? (draft.sessionMode ?? "normal") !== "normal" : !!currentSession;',
    lines(`const showCollaborationSwitch = (draft ? Boolean(draft.onSessionModeChange) : Boolean(currentSession)) && (chipSessionMode === "normal" || chipSessionMode === "supervisor");
  const collaborationEnabled = chipSessionMode === "supervisor";
  const [collaborationSaving, setCollaborationSaving] = reactExports.useState(false);
  const showSessionModeChip = !showCollaborationSwitch && (draft ? chipSessionMode !== "normal" : !!currentSession);`));
  source = once(source, 'SESSION_MODE_CHIP_OPTIONS.map((opt) => {', 'SESSION_MODE_CHIP_OPTIONS.filter(opt => opt.value !== "supervisor").map((opt) => {');
  source = once(source, 'const showModelSwitchControl = showModelSwitch;', 'const showModelSwitchControl = showModelSwitch || showCollaborationSwitch;');
  const model = lines(`ref: modelBtnRef,
          onClick: () => {
            if (!isProviderSwitching) setModelPopoverOpen((o2) => !o2);`);
  source = once(source, model, lines(`ref: modelBtnRef,
          type: "button",
          "aria-haspopup": "dialog",
          "aria-expanded": modelPopoverOpen,
          "data-shine-model-menu": true,
          onClick: () => {
            if (!isProviderSwitching) setModelPopoverOpen((o2) => !o2);`));
  const menu = lines(`ref: modelPopoverRef,
            className: "bg-bg-secondary border border-border rounded-lg shadow-lg py-1",`);
  const toolbarStart = source.indexOf('const SessionToolbar = ({');
  const toolbarEnd = source.indexOf('function goalStatusLabelKey(', toolbarStart);
  if (toolbarEnd <= toolbarStart) throw new Error('SessionToolbar boundary changed');
  const toolbar = once(source.slice(toolbarStart, toolbarEnd), menu, lines(`ref: modelPopoverRef,
            role: "dialog",
            "aria-label": instance.language.startsWith("zh") ? "模型设置" : "Model settings",
            className: "bg-bg-secondary border border-border rounded-lg shadow-lg py-1",`));
  source = source.slice(0, toolbarStart) + toolbar + source.slice(toolbarEnd);
  const hint = '                effortHint && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "px-1 pt-1 text-tiny text-accent-blue", children: effortHint })';
  const insertAfter = hint + eol + '              ] })';
  source = once(source, insertAfter, insertAfter + lines(`,
              showCollaborationSwitch && jsxRuntimeExports.jsxs("div", { className: "border-t border-border/60 p-1", children: [
                jsxRuntimeExports.jsx(CollaborationSwitch, {
                  checked: collaborationEnabled,
                  disabled: collaborationSaving || (!collaborationEnabled && (draft ? !draftCanUseSessionMode("supervisor") : !canSupervisorMode)),
                  title: !collaborationEnabled && !canSupervisorMode ? getSessionModeDeniedMessage("supervisor") : instance.language.startsWith("zh") ? "可并行委派独立任务；现有权限与模型限制不变。" : "Delegate independent tasks in parallel without changing permissions or model limits.",
                  onChange: async () => {
                    const nextMode = collaborationEnabled ? "normal" : "supervisor";
                    if (draft) return draft.onSessionModeChange(nextMode);
                    if (collaborationSaving) return;
                    setCollaborationSaving(true);
                    try { await handleSessionModeChange(nextMode); } finally { setCollaborationSaving(false); }
                  }
                }),
                sessionModeHint && jsxRuntimeExports.jsx("p", { role: "status", className: "px-3 pb-1 text-xs text-text-secondary", children: sessionModeHint })
              ] })`));
  // The dedicated Mission entry remains; the old modal exposes collaboration as a switch, not a separate session type.
  const start = source.indexOf('            disabled: !canSupervisorMode,' + eol + '            title: canSupervisorMode');
  const first = source.lastIndexOf('        /* @__PURE__ */ jsxRuntimeExports.jsxs(' + eol, start);
  const end = source.indexOf('        /* @__PURE__ */ jsxRuntimeExports.jsxs(' + eol, start);
  if (start === -1 || first === -1 || end === -1 || !source.slice(first, end).includes('t2("cards.supervisor")')) throw new Error('Legacy Supervisor selector changed');
  source = source.slice(0, first) + lines(`        !missionMode && jsxRuntimeExports.jsx(CollaborationSwitch, { checked: supervisorMode, disabled: !supervisorMode && !canSupervisorMode, onChange: () => setSupervisorMode(!supervisorMode) }),
`) + source.slice(end);
  return patchCollaborationChip(patchSettingsMenu(compactModelMenu(source)));
}

export function patchCollaborationPreload(source) {
  if (source.includes('"dev:collaboration:get"')) return source;
  const marker = 'electron.contextBridge.exposeInMainWorld("development", {';
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  return once(source, marker, marker + eol + ['  collaboration: {',
    '    get: () => electron.ipcRenderer.invoke("dev:collaboration:get"),',
    '    save: value => electron.ipcRenderer.invoke("dev:collaboration:save", value)', '  },'].join(eol));
}

// Only unwrap a redundant gateway envelope. Never reinterpret the target tool's own arguments.
export function normalizeGatewayInput(name, input) {
  if (name !== 'call_mcp_tool' || !input || typeof input !== 'object' || Array.isArray(input) ||
      !Object.hasOwn(input, 'arguments') || Object.keys(input).length !== 1) return input;
  const call = input.arguments;
  if (!call || typeof call !== 'object' || Array.isArray(call) ||
      !['server_id', 'tool_name'].every(key => Object.hasOwn(call, key) && typeof call[key] === 'string' && call[key].trim()) ||
      !Object.hasOwn(call, 'arguments') || !call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments) ||
      Object.keys(call).some(key => !['server_id', 'tool_name', 'arguments', 'timeout'].includes(key))) return input;
  return call;
}

export function patchCollaborationAgent(source) {
  const marker = '/* shine-mcp-envelope */';
  const entry = '{name:_0x56dd89,arguments:_0x4e6d49}=_0x17db0e[_0x1d3231(0xb15)];';
  if (!source.includes(marker)) {
    source = once(source, entry, entry.replace('_0x4e6d49}', 'shineRawArgs}').slice(0, -1) +
      `,${marker}_0x4e6d49=(${normalizeGatewayInput.toString()})(_0x56dd89,shineRawArgs);`);
  }
  const directMarker = '/* shine-direct-agent-tools */';
  const legacyMarker = '/* shine-live-spawn-gate */';
  if (!source.includes(legacyMarker)) {
    const allowed = 'function Q(_0x1552a1){';
    const visibility = 'function X(_0x310550){';
    source = once(source, allowed, `${allowed}${legacyMarker}if(h==='normal'&&_0x1552a1==='spawn_agent')return true;`);
    source = once(source, visibility, `${visibility}if(_0x310550==='spawn_agent')return {visibleModes:['normal','awareness','supervisor','mission']};`);
  }
  if (!source.includes(directMarker)) {
    source = once(source,
      `${legacyMarker}if(h==='normal'&&_0x1552a1==='spawn_agent')return true;`,
      `${legacyMarker}${directMarker}if(h==='normal'&&O['has'](_0x1552a1))return true;`);
    source = once(source,
      `if(_0x310550==='spawn_agent')return {visibleModes:['normal','awareness','supervisor','mission']};`,
      `if(O['has'](_0x310550))return {visibleModes:['normal','awareness','supervisor','mission']};`);
    const directExpr = "'directlyExposed':J['has'](_0x5550d2['name'])";
    source = once(source, directExpr, `'directlyExposed':J['has'](_0x5550d2['name'])||O['has'](_0x5550d2['name'])`);
  }
  return source;
}

export function patchCollaborationFiles() {
  const main = new URL('../src/main/index.js', import.meta.url);
  const renderer = new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url);
  const m = patchCollaborationMain(fs.readFileSync(main, 'utf8'));
  const r = patchCollaborationRenderer(fs.readFileSync(renderer, 'utf8'));
  const preload = new URL('../src/preload/index.js', import.meta.url);
  const p = patchCollaborationPreload(fs.readFileSync(preload, 'utf8'));
  const agent = new URL('../src/main/agent/AgentMCPServer.js', import.meta.url);
  const a = patchCollaborationAgent(fs.readFileSync(agent, 'utf8'));
  fs.writeFileSync(agent, a);
  fs.writeFileSync(main, m);
  fs.writeFileSync(renderer, r);
  fs.writeFileSync(preload, p);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) patchCollaborationFiles();
