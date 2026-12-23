import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const f = from.replaceAll('\n', nl);
  const t = to.replaceAll('\n', nl);
  const first = source.indexOf(f);
  if (first === -1 || first !== source.lastIndexOf(f)) {
    throw new Error(`P0 killers anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(f, () => t), changed: true };
}

export function patchP0KillersMain(source) {
  let next = source;
  let changed = false;

  const patches = [
    // P0-1a: Post-edit instant syntax diagnostics on `edit_file` (`x2e`)
    [
      'return\'\'+a0o+C2e(a0i,a0m,a0n,0x2328-a0o[\'length\']);}(a03,a0a,a09[\'index\'],a05);}}',
      'return\'\'+a0o+C2e(a0i,a0m,a0n,0x2328-a0o[\'length\']);}(a03,a0a,a09[\'index\'],a05)+/* shine-p0-edit-diag */await require("./extensions/post-edit-diagnostics.cjs").runPostEditDiagnostics(a03,{\'workspaceRoot\':this["pathGuard"]?.["getAllowedRoots"]?.()?.[0x0]});}}',
      '/* shine-p0-edit-diag */',
      'edit_file appends post-edit syntax diagnostics',
    ],
    // P0-1b: Post-edit instant syntax diagnostics on `write_file` (`s4e`)
    [
      'const a05=Buffer["byteLength"](a04,\'utf8\');return 0x0===a05?"Wrote empty UTF-8 file to "+a03:"Wrote "+a05+(" bytes to ")+a03;}}',
      'const a05=Buffer["byteLength"](a04,\'utf8\');/* shine-p0-write-diag */const __wDiag=a05>0x0?await require("./extensions/post-edit-diagnostics.cjs").runPostEditDiagnostics(a03,{\'workspaceRoot\':this["pathGuard"]?.["getAllowedRoots"]?.()?.[0x0]}):\'\';return (0x0===a05?"Wrote empty UTF-8 file to "+a03:"Wrote "+a05+(" bytes to ")+a03)+__wDiag;}}',
      '/* shine-p0-write-diag */',
      'write_file appends post-edit syntax diagnostics',
    ],
    // P0-2: Auto Shadow Git Checkpoint before first mutating tool batch of each user turn
    [
      '/* shine-harness-wave-exec-v1 */if(await require("./extensions/harness-optimization.cjs").runToolBatchSmart(a0h,0x14,a0m,()=>this["aborted"],{\'workingDirectory\':this["toolExecutor"]?.["workspacePath"]})/* shine-harness-workdir-wave-v2 */,this["aborted"])return;',
      '/* shine-p0-shadow-cp */try{const __wsRoot=this["toolExecutor"]?.["workspacePath"];if(__wsRoot&&Array.isArray(a0h)&&a0h.length>0){const __turnKey=String(this["contextManager"]?.["getMessages"]?.()?.filter(__m=>"user"===__m?.["role"])?.length||0);await require("./extensions/shadow-checkpoint.cjs").captureBeforeMutation({\'sessionId\':this["sessionId"],\'workspaceRoot\':__wsRoot,\'turnKey\':__turnKey,\'toolNames\':a0h.map(__tc=>__tc?.["function"]?.["name"]||\'\')});}}catch{}/* shine-harness-wave-exec-v1 */if(await require("./extensions/harness-optimization.cjs").runToolBatchSmart(a0h,0x14,a0m,()=>this["aborted"],{\'workingDirectory\':this["toolExecutor"]?.["workspacePath"]})/* shine-harness-workdir-wave-v2 */,this["aborted"])return;',
      '/* shine-p0-shadow-cp */',
      'AgentLoop auto-captures shadow Git checkpoint before mutating tool batches',
    ],
    // P0-2b: Enrich shadow checkpoint hook with genuine user-turn key and toolCalls for file-aware labels
    [
      '/* shine-p0-shadow-cp */try{const __wsRoot=this["toolExecutor"]?.["workspacePath"];if(__wsRoot&&Array.isArray(a0h)&&a0h.length>0){const __turnKey=String(this["contextManager"]?.["getMessages"]?.()?.filter(__m=>"user"===__m?.["role"])?.length||0);await require("./extensions/shadow-checkpoint.cjs").captureBeforeMutation({\'sessionId\':this["sessionId"],\'workspaceRoot\':__wsRoot,\'turnKey\':__turnKey,\'toolNames\':a0h.map(__tc=>__tc?.["function"]?.["name"]||\'\')});}}catch{}',
      '/* shine-p0-shadow-cp *//* shine-cp-v2-context */try{const __wsRoot=this["toolExecutor"]?.["workspacePath"];if(__wsRoot&&Array.isArray(a0h)&&a0h.length>0){const __msgs=this["contextManager"]?.["getMessages"]?.()||[];let __uCnt=0x0,__uSig=\'\';for(const __m of __msgs){if("user"!==__m?.["role"])continue;const __raw=\'string\'===typeof __m?.["content"]?__m["content"]:Array.isArray(__m?.["content"])?__m["content"].map(__p=>\'string\'===typeof __p?__p:(__p?.["text"]||\'\')).join(\' \'):\'\';const __txt=__raw.trim();if(!__txt||/^\\[(SYSTEM|TOOL|AUTO|REMINDER)/i.test(__txt))continue;__uCnt++;__uSig=__txt.slice(0x0,0x30);}const __turnKey=__uCnt+\':\'+__uSig;await require("./extensions/shadow-checkpoint.cjs").captureBeforeMutation({\'sessionId\':this["sessionId"],\'workspaceRoot\':__wsRoot,\'turnKey\':__turnKey,\'toolNames\':a0h.map(__tc=>__tc?.["function"]?.["name"]||\'\'),\'toolCalls\':a0h.map(__tc=>({\'name\':__tc?.["function"]?.["name"]||\'\',\'arguments\':\'string\'===typeof __tc?.["function"]?.["arguments"]?__tc["function"]["arguments"].slice(0x0,0xfa0):\'\'}))});}}catch{}',
      '/* shine-cp-v2-context */',
      'AgentLoop passes genuine user-turn signature and toolCalls to shadow-checkpoint',
    ],
    // P0-3a: Register `repo_map` in builtin tool list `I2e`
    [
      'const I2e=["read_file","write_file","edit_file","apply_patch",\'bash\',"glob","grep","view_image","update_plan","ask_user_question"]/* shine-view-image-list *//* shine-harness-v3-apply-patch-list */',
      'const I2e=["read_file","write_file","edit_file","apply_patch",\'bash\',"glob","grep","repo_map","view_image","update_plan","ask_user_question"]/* shine-view-image-list *//* shine-harness-v3-apply-patch-list *//* shine-p0-repomap-list */',
      '/* shine-p0-repomap-list */',
      'I2e includes repo_map',
    ],
    // P0-3b: Expose `repo_map` tool schema in `T2e.getToolDefinitions`
    [
      'a02["push"](require("./extensions/tolerant-edit.cjs").APPLY_PATCH_TOOL_DEF);/* shine-harness-v3-apply-patch-def */',
      'a02["push"](require("./extensions/tolerant-edit.cjs").APPLY_PATCH_TOOL_DEF);a02["push"](require("./extensions/repo-map.cjs").REPO_MAP_TOOL_DEF);/* shine-harness-v3-apply-patch-def *//* shine-p0-repomap-def */',
      '/* shine-p0-repomap-def */',
      'T2e.getToolDefinitions includes repo_map schema',
    ],
    // P0-3c: Register `repo_map` handler in `ToolExecutor.wireBuiltinTools`
    [
      'this["handlers"]["set"]("apply_patch",a0b=>require("./extensions/tolerant-edit.cjs").executeApplyPatch(a04,a0b)),/* shine-harness-v3-apply-patch-exec */',
      'this["handlers"]["set"]("apply_patch",a0b=>require("./extensions/tolerant-edit.cjs").executeApplyPatch(a04,a0b)),this["handlers"]["set"]("repo_map",a0b=>require("./extensions/repo-map.cjs").executeRepoMap(a04,a0b)),/* shine-harness-v3-apply-patch-exec *//* shine-p0-repomap-exec */',
      '/* shine-p0-repomap-exec */',
      'ToolExecutor.wireBuiltinTools registers repo_map handler',
    ],
    // P0-3d: Include `repo_map` in lock-free parallel set `n4e` and read-only permission set `c2e`
    [
      'n4e=new Set(["read_file","glob",\'grep\',"view_image","web_search","search_mcp_tools","list_mcp_servers","search_skills","list_skills"])/* shine-view-image-lock */',
      'n4e=new Set(["read_file","glob",\'grep\',"repo_map","view_image","web_search","search_mcp_tools","list_mcp_servers","search_skills","list_skills"])/* shine-view-image-lock *//* shine-p0-repomap-lock */',
      '/* shine-p0-repomap-lock */',
      'n4e lock-free parallel tools include repo_map',
    ],
    [
      '/* shine-harness-v3-perm-sets */const o2e=new Set(["write_file","edit_file","apply_patch","bash"]),c2e=new Set(["read_file","glob","grep","view_image","web_search"]);',
      '/* shine-harness-v3-perm-sets *//* shine-p0-repomap-perm */const o2e=new Set(["write_file","edit_file","apply_patch","bash"]),c2e=new Set(["read_file","glob","grep","repo_map","view_image","web_search"]);',
      '/* shine-p0-repomap-perm */',
      'PermissionGuard marks repo_map as read-only',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchP0KillersRenderer(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      'import { createLiveStatusUI } from "./dev-live-status-card.mjs";',
      'import { createLiveStatusUI } from "./dev-live-status-card.mjs";\n/* shine-p0-checkpoints-import */import { createShadowCheckpointsUI } from "./dev-checkpoints.mjs";\nlet __shineCheckpointsComp = null;\nfunction getShineCheckpointsControl() {\n  if (!__shineCheckpointsComp) __shineCheckpointsComp = createShadowCheckpointsUI({ reactExports, jsxRuntimeExports, useSessionStore }).ShadowCheckpointsControl;\n  return __shineCheckpointsComp;\n}',
      '/* shine-p0-checkpoints-import */',
      'Renderer imports createShadowCheckpointsUI',
    ],
    [
      `    /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "shine-ag2-canvas-tabs", role: "tablist", "aria-label": "视图切换", children: [
      { id: "sessions", label: "对话" },
      { id: "timeline", label: "时间线" },
      { id: "explorer", label: "文件" },
      { id: "git", label: "改动" }
    ].map((tab2) => /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
      type: "button",
      role: "tab",
      "aria-selected": activeCanvasTab === tab2.id,
      onClick: () => setCanvasTab(tab2.id),
      className: \`shine-ag2-canvas-tab \${activeCanvasTab === tab2.id ? "is-active" : ""}\`,
      children: tab2.label
    }, tab2.id)) }),`,
      `    /* shine-p0-checkpoints-ui *//* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "shine-ag2-canvas-tabs", role: "tablist", "aria-label": "视图切换", children: [
      [
        { id: "sessions", label: "对话" },
        { id: "timeline", label: "时间线" },
        { id: "explorer", label: "文件" },
        { id: "git", label: "改动" }
      ].map((tab2) => /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
        type: "button",
        role: "tab",
        "aria-selected": activeCanvasTab === tab2.id,
        onClick: () => setCanvasTab(tab2.id),
        className: \`shine-ag2-canvas-tab \${activeCanvasTab === tab2.id ? "is-active" : ""}\`,
        children: tab2.label
      }, tab2.id)),
      /* @__PURE__ */ jsxRuntimeExports.jsx(getShineCheckpointsControl(), {})
    ] }),`,
      '/* shine-p0-checkpoints-ui */',
      'Renderer mounts ShadowCheckpointsControl in session canvas tab bar',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchP0KillersFiles(baseRoot = root) {
  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const rendererFile = path.join(baseRoot, 'src/renderer/assets/index-0LVJEr5c.js');

  const mainRes = patchP0KillersMain(fs.readFileSync(mainFile, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainFile, mainRes.source, 'utf8');

  const renRes = patchP0KillersRenderer(fs.readFileSync(rendererFile, 'utf8'));
  if (renRes.changed) fs.writeFileSync(rendererFile, renRes.source, 'utf8');

  return { mainChanged: mainRes.changed, rendererChanged: renRes.changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchP0KillersFiles(), null, 2));
}
