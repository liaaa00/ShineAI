import fs from 'node:fs';
function patch(s, a, b) {
  if (s.includes(b)) return s;
  if (s.split(a).length !== 2) throw Error(`Expected one retirement anchor: ${a.slice(0,100)}`);
  return s.replace(a,b);
}
function section(s,a,b,replacement) {
  const i=s.indexOf(a),j=s.indexOf(b,i+a.length);
  if(i<0||j<0||s.indexOf(a,i+1)>=0) throw Error(`Missing retirement boundaries: ${a}`);
  return s.slice(0,i)+replacement+s.slice(j);
}
function finishMain(s) {
  s = patch(s, `this["dueTasksStmt"]["all"](a02)['map'](a03=>this["mapTask"](a03));`, `this["dueTasksStmt"]["all"](a02)['map'](a03=>this["mapTask"](a03)).filter(task=>!task.retired);`);
  const retiredResponse = `return {success:false,error:require("./extensions/retired-features.cjs").message,errorCode:"FEATURE_RETIRED"};`;
  const resumeRecord = `const a0g=a04["getSession"](a0d);if(!a0g)return{'success':!0x1,'error':p['t']("mainIpc2:session.errors.resumeRecordMissing")};`;
  s = patch(s, resumeRecord, resumeRecord + `if(require("./extensions/retired-features.cjs").retiredSession(a0g))${retiredResponse}`);
  const sendHandler = `const bsP=bsj;try{`;
  return patch(s, sendHandler, sendHandler + `if(require("./extensions/retired-features.cjs").retiredSession(a04["getSession"](a0d)))${retiredResponse}`);
}
export function retireMain(s) {
  if(s.includes('/* shine-retired-runtime */')) return finishMain(s);
  const policy='require("./extensions/retired-features.cjs")';
  for (const [anchor, guard] of [
    ['["startWorkflow"](a02,a03,a04){', `throw ${policy}.retiredError();`],
    ['["retryFromStep"](a02,a03){', `throw ${policy}.retiredError();`],
    ['["resumeWorkflow"](a02){', `throw ${policy}.retiredError();`],
    ['["advanceWorkflow"](a02){', 'return;'],
    ['async["createToolManagedSession"](a02){', `if(${policy}.retiredSession(a02))throw ${policy}.retiredError();`],
    ['["executeTask"](a02){const gzV=', `if(${policy}.retiredWorkflow(a02))throw ${policy}.retiredError();`],
    ['const gzL=a7z;if(!this["schedulerRepository"]', `if(a03&&${policy}.retiredWorkflow(this.schedulerRepository.getTask(a02)))throw ${policy}.retiredError();`],
    ['let a04=this["require"](a02);if(this["assertModeAccess"]', `if(${policy}.retiredWorkflow(this.require(a02))||${policy}.retiredWorkflow(a03))throw new EYe("unavailable",${policy}.message);`],
    ['["launch"](a02){const fM3=', `if(${policy}.retiredWorkflow(a02))throw new EYe("unavailable",${policy}.message);`],
    ['const fLi=fLh,a03=this["requireDriven"](a02?.[\'goalId\']),a04=a03["drive"];', `if(${policy}.retiredWorkflow(a03))throw new EYe("unavailable",${policy}.message);`],
  ]) {
    const split = anchor.endsWith('=') ? anchor.indexOf('const ') : anchor.includes(';if(!this') ? 0 : anchor.includes(';if(this') ? 0 : anchor.length;
    s=patch(s,anchor,anchor.slice(0,split)+guard+anchor.slice(split));
  }
  s=patch(s,'const bnw=a7z,a05=this["sessions"]["get"](a02);','const bnw=a7z,a05=this["sessions"]["get"](a02);if(require("./extensions/retired-features.cjs").retiredSession(a05))throw require("./extensions/retired-features.cjs").retiredError();');
  s=patch(s,`'enabled':0x1===a02["enabled"],'schedule':this["parseScheduleConfig"]`,`'enabled':a02.action_type!=="workflow"&&0x1===a02["enabled"],'retired':a02.action_type==="workflow",'schedule':this["parseScheduleConfig"]`);
  s=section(s,'"workflow:generate-from-goal",async(a0h,a0i)=>{','),r["ipcMain"]["handle"]("orchestrator:start-workflow"',`"workflow:generate-from-goal",()=>{throw ${policy}.retiredError();}`);
  return finishMain('/* shine-retired-runtime */\n'+s);
}

function finishRenderer(s) {
  for (const component of ['DesignWorkspace', 'DesignWorkspaceFallback']) {
    const anchor = `case "design":\n      return /* @__PURE__ */ jsxRuntimeExports.jsx(${component}, {});`;
    if (s.includes(anchor)) s = s.replace(anchor, 'case "design":\n      return /* @__PURE__ */ jsxRuntimeExports.jsx(RetiredFeatureNotice, {});');
  }
  const typeCheck = 'return session2?.config?.sessionType === "prototype";';
  s = patch(s, `function isPrototypeSession$1(session2) {\n  ${typeCheck}\n}`, `function isPrototypeSession$1(session2) {\n  ${typeCheck}\n}\nfunction isRetiredSessionHistory(session2) {\n  const config = session2?.config;\n  return !!config?.workflowBuilderMode || [config?.sessionType, config?.sessionMode].some(mode => mode === "prototype" || mode === "workflow_builder");\n}`);
  s = patch(s, '    if (!includePrototypeSessions && isPrototypeSession$1(session2)) return false;\n', '    if (!includePrototypeSessions && isPrototypeSession$1(session2) && !isRetiredSessionHistory(session2)) return false;\n');
  s = patch(s, '|| !includePrototypeSessions && isPrototypeSession$1(temporarySession))', '|| !includePrototypeSessions && isPrototypeSession$1(temporarySession) && !isRetiredSessionHistory(temporarySession))');
  s = patch(s, 'function isTopLevelListSession(session2) {\n', 'function isTopLevelListSession(session2) {\n  if (isRetiredSessionHistory(session2)) return true;\n');
  const historyModes = '[session2?.config?.sessionType, session2?.config?.sessionMode].some(mode => mode === "prototype" || mode === "workflow_builder");';
  if (s.includes(`const retiredHistory = !!session2?.config?.workflowBuilderMode || ${historyModes}`)) {
    s = patch(s, `const retiredHistory = !!session2?.config?.workflowBuilderMode || ${historyModes}`, 'const retiredHistory = isRetiredSessionHistory(session2);');
  } else {
    s = patch(s, `const retiredHistory = ${historyModes}`, 'const retiredHistory = isRetiredSessionHistory(session2);');
  }
  for (const [start, end, substitute] of [
    ['function WorkflowV2() {', 'function RetiredFeatureNotice()', ''],
    ['function DesignWorkspace() {', 'const __vite_glob_0_2$1 =', 'function DesignWorkspace() { return jsxRuntimeExports.jsx(RetiredFeatureNotice, {}); }\n'],
  ]) {
    if (s.includes(start) && (!substitute || !s.includes(substitute))) s = section(s, start, end, substitute);
  }
  s = patch(s, 'const nextRunAt = goalDetailNextRunAt(goal, scheduleTasks);', 'const nextRunAt = goal.executionMode === "workflow" ? null : goalDetailNextRunAt(goal, scheduleTasks);');
  s = patch(s, 'children: t2(`who.${goal.executionMode}`)', 'children: goal.executionMode === "workflow" ? (instance.language.startsWith("zh") ? "已停用（工作流已下线）" : "Disabled (workflow retired)") : t2(`who.${goal.executionMode}`)');
  const start = s.indexOf('function TaskCard$1({');
  const end = s.indexOf('\nfunction ', start + 1);
  if (start < 0 || end < 0) throw Error('Missing scheduled task card');
  let card = s.slice(start, end);
  card = patch(card, '  const canSwitchProvider = supportsProvider(task2);', '  const retired = task2.retired === true;\n  const canSwitchProvider = !retired && supportsProvider(task2);');
  card = patch(card, 'children: t2("panel.filter.disabled")', 'children: retired ? (instance.language.startsWith("zh") ? "已停用：工作流已下线" : "Disabled: workflow retired") : t2("panel.filter.disabled")');
  card = patch(card, 'formatDateTime$8(task2.nextRunAt)', 'formatDateTime$8(retired ? undefined : task2.nextRunAt)');
  card = patch(card, 'formatRelativeTime$3(task2.nextRunAt)', 'formatRelativeTime$3(retired ? undefined : task2.nextRunAt)');
  for (const handler of ['onTriggerNow', 'onToggle', 'onEdit', 'onAiEdit']) {
    const button = `              type: "button",\n              onClick: (e3) => {\n                e3.stopPropagation();\n                ${handler}();`;
    card = patch(card, button, button.replace('type: "button",', 'type: "button",\n              disabled: retired,'));
  }
  return s.slice(0, start) + card + s.slice(end);
}

export function retireRenderer(s) {
  if(s.includes('data-shine-retired-surface')) return finishRenderer(s);
  const jsx='jsxRuntimeExports.jsx';
  const label='instance.language.startsWith("zh") ? "工作流和设计功能已下线，历史记录仍可查看。" : "Workflow and Design have been retired. History remains available."';
  const screen=`function RetiredFeatureNotice() {\n  return ${jsx}("div", { "data-shine-retired-surface": true, role: "status", className: "px-4 py-3 text-center text-sm text-text-secondary", children: ${label} });\n}\n`;
  s=section(s,'function WorkflowSurface() {','const FM_RE =',screen+`function WorkflowSurface() {\n  return ${jsx}(RetiredFeatureNotice, {});\n}\n`);
  s=patch(s,`${jsx}(DesignWorkspace, {});`,`${jsx}(RetiredFeatureNotice, {});`);
  s=patch(s,`${jsx}(DesignWorkspaceFallback, {});`,`${jsx}(RetiredFeatureNotice, {});`);
  s=section(s,'if (hash.startsWith("#/prototype-canvas")) {','} else if (hash.startsWith("#/workspace-window")) {',`if (hash.startsWith("#/prototype-canvas")) {\n  client.createRoot(document.getElementById("root")).render(${jsx}(RetiredFeatureNotice, {}));\n`);
  for(const id of ['workflow','design']) {
    const pattern = new RegExp(`^  \\{ id: "${id}", title: instance\\.t\\("commandPalette:workspace\\.items\\.${id}\\.title"[^\\r\\n]+\\r?\\n`, 'gm');
    if([...s.matchAll(pattern)].length!==1) throw Error(`Missing command palette anchor: ${id}`);
    s=s.replace(pattern,'');
  }
  s=patch(s,'const GOAL_WHO_CHOICES = ["session", "supervisor", "team", "workflow"];','const GOAL_WHO_CHOICES = ["session", "supervisor", "team"];');
  s=patch(s,'who: p2.defaultExecMode === "mission" ? "team" : p2.defaultExecMode ?? "session",','who: p2.defaultExecMode === "mission" ? "team" : p2.defaultExecMode === "workflow" ? "session" : p2.defaultExecMode ?? "session",');
  s=patch(s,'  { value: "workflow", label: "Workflow", desc: instance.t("hooks:action.types.workflow"), icon: Workflow },','  /* Workflow actions remain readable in existing records. */');
  s=patch(s,'onOpenPrototypePicker: () => setPrototypePickerOpen(true),','onOpenPrototypePicker: void 0,');
  s=patch(s,'const isPrototypeSession2 = session2?.config?.sessionType === "prototype";',`const retiredHistory = [session2?.config?.sessionType, session2?.config?.sessionMode].some(mode => mode === "prototype" || mode === "workflow_builder");\n  const isPrototypeSession2 = false;`);
  s=patch(s,'const canSend = !isProviderSwitching && !hasPendingInteraction', 'const canSend = !retiredHistory && !isProviderSwitching && !hasPendingInteraction');
  s=patch(s,'!isSessionEnded && /* @__PURE__ */ jsxRuntimeExports.jsxs(\n            "div",\n            {\n              ref: composerRowRef,',`retiredHistory && ${jsx}(RetiredFeatureNotice, {}),\n          !retiredHistory && !isSessionEnded && /* @__PURE__ */ jsxRuntimeExports.jsxs(\n            "div",\n            {\n              ref: composerRowRef,`);
  s=patch(s,'isSessionEnded && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: `px-4 py-3 bg-bg-secondary/40 flex flex-wrap','!retiredHistory && isSessionEnded && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: `px-4 py-3 bg-bg-secondary/40 flex flex-wrap');
  return finishRenderer(s);
}

export function patchFeatureRetirement() {
  const targets = [
    [new URL('../src/main/index.js', import.meta.url), retireMain],
    [new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), retireRenderer],
  ];
  const changed = targets.map(([file, transform]) => [file, transform(fs.readFileSync(file,'utf8'))]);
  for (const [file, contents] of changed) fs.writeFileSync(file, contents);
}