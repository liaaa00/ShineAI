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
  if (source.includes('/* shine-collaboration-delivery */')) return source;
  const config = `const a0b={...a06,'collaborationChanged':true,'supervisorMode':"supervisor"===a03,'enableAgent':"supervisor"===a03,'sessionMode':"supervisor"===a03?"supervisor":"awareness"};`;
  source = once(source, config, `const a0b=${policy}.updateTurnConfig(a06,{...a06,'supervisorMode':"supervisor"===a03,'enableAgent':"supervisor"===a03,'sessionMode':"supervisor"===a03?"supervisor":"awareness"});`);
  source = once(source, `/* shine-collaboration-turn */a0f=${policy}.prepareTurn(a05,a0f),`, '/* shine-collaboration-turn *//* shine-collaboration-delivery */');
  const options = (session, existing) => `${policy}.prepareTurn(${session},${existing},config=>{if(this["sessions"]["get"](a02)!==${session})throw new Error("Collaboration session changed");this["database"]?.["updateSession"]?.(a02,{config});this["invalidateSessionsCache"]();})`;
  source = once(source, `()=>a09["sendMessage"](a02,a0f,this["buildAdapterSendMessageOptions"](a05,a06))`, `()=>a09["sendMessage"](a02,a0f,${options('a05', 'this["buildAdapterSendMessageOptions"](a05,a06)')})`);
  source = once(source, `return await a0a["sendMessage"](a02,a0c,a0b),{'success':!0x0,'dispatch'`, `return await a0a["sendMessage"](a02,a0c,${options('a09', 'a0b')}),{'success':!0x0,'dispatch'`);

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

export function patchCollaborationMain(source) {
  const policy = 'require("./extensions/session-collaboration.cjs")';
  source = patchCollaborationHistory(patchTurnDelivery(patchCollaborationTurns(source), policy), policy);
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

export function patchCollaborationRenderer(source) {
  source = patchTurnHint(source);
  if (source.includes('function CollaborationSwitch(')) return patchSettingsMenu(compactModelMenu(source));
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
  return patchSettingsMenu(compactModelMenu(source));
}

export function patchCollaborationPreload(source) {
  if (source.includes('"dev:collaboration:get"')) return source;
  const marker = 'electron.contextBridge.exposeInMainWorld("development", {';
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  return once(source, marker, marker + eol + ['  collaboration: {',
    '    get: () => electron.ipcRenderer.invoke("dev:collaboration:get"),',
    '    save: value => electron.ipcRenderer.invoke("dev:collaboration:save", value)', '  },'].join(eol));
}

export function patchCollaborationAgent(source) {
  const marker = '/* shine-live-spawn-gate */';
  if (source.includes(marker)) return source;
  const allowed = 'function Q(_0x1552a1){';
  const visibility = 'function X(_0x310550){';
  source = once(source, allowed, `${allowed}${marker}if(h==='normal'&&_0x1552a1==='spawn_agent')return true;`);
  return once(source, visibility, `${visibility}if(_0x310550==='spawn_agent')return {visibleModes:['normal','awareness','supervisor','mission']};`);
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
