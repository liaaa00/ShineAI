import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const first = source.indexOf(from);
  if (first === -1 || first !== source.lastIndexOf(from)) {
    throw new Error(`Harness v3 anchor changed (${label}): occurrences=${first === -1 ? 0 : 'multiple'}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchHarnessV3Main(source) {
  let next = source;
  let changed = false;

  const patches = [
    // 1. Disk offload + doom-loop steering hint in AgentLoop tool output ingestion
    [
      'const __san=require("./extensions/harness-optimization.cjs").sanitizeToolOutputForContext(a0F["toolName"],this["applyReadLedger"](a0F));',
      '/* shine-harness-v3-offload-doom */const __san=require("./extensions/harness-optimization.cjs").sanitizeToolOutputForContext(a0F["toolName"],this["applyReadLedger"](a0F),{\'sessionId\':this["sessionId"],\'toolCallId\':a0F["toolCall"]?.[\'id\']})+(a0F["_doomHint"]||\'\');',
      '/* shine-harness-v3-offload-doom */',
      'AgentLoop passes sessionId/toolCallId for disk offload and appends doom-loop hints',
    ],
    // 2. Doom-loop pre-execution block returns crisp diagnostic reason
    [
      'if(shineRecovery.blocked(this,a0E,a0F)){this.emit("tool_use_start",{toolName:a0E,toolInput:{},toolUseId:a0C.id});return a0G("本轮已暂停此工具，请改用其他方法或直接文字回复。",true);}',
      '/* shine-harness-v3-doom-preblock */if(shineRecovery.blocked(this,a0E,a0F)){this.emit("tool_use_start",{toolName:a0E,toolInput:{},toolUseId:a0C.id});return a0G(shineRecovery.preBlockReason?.(this,a0E,a0F)||"本轮已暂停此工具，请改用其他方法或直接文字回复。",true);}',
      '/* shine-harness-v3-doom-preblock */',
      'AgentLoop uses doom-loop preBlockReason when short-circuiting repeated calls',
    ],
    // 3. Read-only access to offloaded tool-output temp logs in read_file (`a4e`)
    [
      'class a4e{constructor(a02){this["pathGuard"]=a02;}async["execute"](a02){const gdU=a7z,a03=await this["pathGuard"]["assertPathAllowed"](function(a0j){const gdV=gdU;return a0j["file_path"]??a0j["filePath"]??a0j["path"];}(a02)),',
      'class a4e{constructor(a02){this["pathGuard"]=a02;}async["execute"](a02){const gdU=a7z;/* shine-harness-v3-read-offload */const __rawReadPath=a02["file_path"]??a02["filePath"]??a02["path"],a03=require("./extensions/tool-output-offload.cjs").isInsideOffloadRoot(__rawReadPath)?a["resolve"](__rawReadPath):await this["pathGuard"]["assertPathAllowed"](__rawReadPath),',
      '/* shine-harness-v3-read-offload */',
      'read_file allows read-only inspection of disk-offloaded tool output logs',
    ],
    // 4. Multi-stage tolerant edit_file matcher cascade (`x2e`)
    [
      'if(0x1!==a08["length"])throw new Error(function(a0c,a0d,a0f,a0g){const gd3=gcW;',
      '/* shine-harness-v3-tolerant-edit */if(0x0===a08["length"]){const __tm=require("./extensions/tolerant-edit.cjs").findUniqueReplacementMatch(a07,a04,a05);__tm["ok"]&&a08["push"]({\'index\':__tm["index"],\'length\':__tm["length"],\'replacement\':__tm["replacement"],\'stage\':__tm["stage"]});}if(0x1!==a08["length"])throw new Error(function(a0c,a0d,a0f,a0g){const gd3=gcW;',
      '/* shine-harness-v3-tolerant-edit */',
      'edit_file runs multi-stage tolerant matcher before failing on whitespace/indent mismatch',
    ],
    [
      'const a09=a08[0x0],a0a=\'\'+a07["slice"](0x0,a09[\'index\'])+a05+a07[\'slice\'](a09[\'index\']+a09[\'length\']);',
      '/* shine-harness-v3-tolerant-apply */const a09=a08[0x0],__a05Eff=void 0x0!==a09["replacement"]?a09["replacement"]:a05,a0a=\'\'+a07["slice"](0x0,a09[\'index\'])+__a05Eff+a07[\'slice\'](a09[\'index\']+a09[\'length\']);',
      '/* shine-harness-v3-tolerant-apply */',
      'edit_file writes re-indented tolerant replacement when matched via fuzzy stage',
    ],
    [
      'return function(a0d,a0f,a0g,a0h){const gda=gcW,a0i=P2e(a0f);if(0x0===a0i["length"])return "Edited "+a0d+(" (file is now empty)");',
      'return (a09["stage"]&&"exact"!==a09["stage"]&&"line_ending"!==a09["stage"]?"[matched via "+a09["stage"]+"]\\n":"")+/* shine-harness-v3-tolerant-note */function(a0d,a0f,a0g,a0h){const gda=gcW,a0i=P2e(a0f);if(0x0===a0i["length"])return "Edited "+a0d+(" (file is now empty)");',
      '/* shine-harness-v3-tolerant-note */',
      'edit_file reports fuzzy match stage in confirmation output',
    ],
    // 5. Register multi-file `apply_patch` across builtin tools, permissions, Plan mode, and Butler read-only
    [
      'const I2e=["read_file","write_file","edit_file",\'bash\',"glob","grep","view_image","update_plan","ask_user_question"]/* shine-view-image-list */',
      'const I2e=["read_file","write_file","edit_file","apply_patch",\'bash\',"glob","grep","view_image","update_plan","ask_user_question"]/* shine-view-image-list *//* shine-harness-v3-apply-patch-list */',
      '/* shine-harness-v3-apply-patch-list */',
      'I2e includes apply_patch',
    ],
    [
      '/* shine-view-image-def */a02["push"](require("./extensions/openai-view-image.cjs").VIEW_IMAGE_TOOL_DEF);',
      '/* shine-view-image-def */a02["push"](require("./extensions/openai-view-image.cjs").VIEW_IMAGE_TOOL_DEF);a02["push"](require("./extensions/tolerant-edit.cjs").APPLY_PATCH_TOOL_DEF);/* shine-harness-v3-apply-patch-def */',
      '/* shine-harness-v3-apply-patch-def */',
      'T2e.getToolDefinitions includes apply_patch schema',
    ],
    [
      '/* shine-view-image-exec */this["handlers"]["set"]("view_image",(a0b,a0c)=>require("./extensions/openai-view-image.cjs").executeViewImage(a04,a0b,a0c)),',
      '/* shine-view-image-exec */this["handlers"]["set"]("view_image",(a0b,a0c)=>require("./extensions/openai-view-image.cjs").executeViewImage(a04,a0b,a0c)),this["handlers"]["set"]("apply_patch",a0b=>require("./extensions/tolerant-edit.cjs").executeApplyPatch(a04,a0b)),/* shine-harness-v3-apply-patch-exec */',
      '/* shine-harness-v3-apply-patch-exec */',
      'ToolExecutor.wireBuiltinTools registers apply_patch handler',
    ],
    [
      'const o2e=new Set(["write_file","edit_file","bash"]),c2e=new Set(["read_file","glob","grep","web_search"]);',
      '/* shine-harness-v3-perm-sets */const o2e=new Set(["write_file","edit_file","apply_patch","bash"]),c2e=new Set(["read_file","glob","grep","view_image","web_search"]);',
      '/* shine-harness-v3-perm-sets */',
      'PermissionGuard marks apply_patch as write and view_image as read-only',
    ],
    [
      'const vN=["fileChange","Write","Edit","NotebookEdit","Bash","Task",\'Agent\',"write_file","edit_file","bash",',
      '/* shine-harness-v3-plan-patch */const vN=["fileChange","Write","Edit","NotebookEdit","Bash","Task",\'Agent\',"write_file","edit_file","apply_patch","bash",',
      '/* shine-harness-v3-plan-patch */',
      'Plan mode disallows apply_patch',
    ],
    [
      'Qq=["fileChange","Write","Edit","NotebookEdit",\'Bash\',"write_file","edit_file","bash",',
      '/* shine-harness-v3-butler-patch */Qq=["fileChange","Write","Edit","NotebookEdit",\'Bash\',"write_file","edit_file","apply_patch","bash",',
      '/* shine-harness-v3-butler-patch */',
      'Butler read-only list disallows apply_patch',
    ],
    // 6. Sub-agent role specialization, hard protocol pruning, fast-tier routing & warm reuse in `spawn_agent`
    [
      'a0d=new Set(["name","prompt",\'workDir\',"autoAccept","permissionMode","provider",\'model\',"oneShot","disallowedTools","worktreeEnabled",...a09,...a0a,...a0b,...a0c]);',
      '/* shine-harness-v3-spawn-keys */a0d=new Set(["name","prompt",\'workDir\',"autoAccept","permissionMode","provider",\'model\',"oneShot","disallowedTools","worktreeEnabled","role","allowMcp","allowSkills",...a09,...a0a,...a0b,...a0c]);',
      '/* shine-harness-v3-spawn-keys */',
      'spawn_agent accepts role, allowMcp, and allowSkills parameters',
    ],
    [
      "a0o={'name':a0h||\"Unnamed Agent\",'prompt':a0f,'workDir':a07[\"workDir\"],'autoAccept':a0n[\"autoAccept\"],'permissionMode':a0n[\"permissionMode\"],'providerId':a07['provider'],'model':a07[\"model\"],'oneShot':a07[\"oneShot\"],'worktreeEnabled':a0k,'disallowedTools':Array[\"isArray\"](a07[\"disallowedTools\"])?a07[\"disallowedTools\"]:void 0x0};{const a0F=a0m?.['config'];GU(a0F)&&(a0o['oneShot']=!0x0);}require(\"./extensions/session-collaboration.cjs\").configureDispatch(a0o,collaborationScope);",
      "/* shine-harness-v3-spawn-role */a0o={'name':a0h||\"Unnamed Agent\",'prompt':a0f,'workDir':a07[\"workDir\"],'autoAccept':a0n[\"autoAccept\"],'permissionMode':a0n[\"permissionMode\"],'providerId':a07['provider'],'model':a07[\"model\"],'oneShot':a07[\"oneShot\"],'worktreeEnabled':a0k,'role':a07[\"role\"],'allowMcp':a07[\"allowMcp\"],'allowSkills':a07[\"allowSkills\"],'disallowedTools':Array[\"isArray\"](a07[\"disallowedTools\"])?a07[\"disallowedTools\"]:void 0x0};{const a0F=a0m?.['config'];GU(a0F)&&!0x1!==a0o['oneShot']&&(a0o['oneShot']=!0x0);}require(\"./extensions/session-collaboration.cjs\").configureDispatch(a0o,collaborationScope);{const __sc=require(\"./extensions/session-collaboration.cjs\"),__canRec=Boolean(collaborationScope&&collaborationScope.depth+1<__sc.currentPreferences().maxDepth),__rp=require(\"./extensions/subagent-roles.cjs\").resolveSubagentRoleProfile(a0o,{'canRecurse':__canRec});a0o[\"role\"]=__rp[\"role\"],a0o[\"disallowedTools\"]=__rp[\"disallowedTools\"],a0o[\"worktreeEnabled\"]=__rp[\"worktreeEnabled\"],a0o[\"modelTier\"]=__rp[\"modelTier\"],a0o[\"skipOpenAiMcpBridge\"]=__rp[\"skipOpenAiMcpBridge\"],a0o[\"disableExternalMcps\"]=__rp[\"disableExternalMcps\"];}",
      '/* shine-harness-v3-spawn-role */',
      'spawn_agent applies role profile, hard protocol tool pruning, and honors explicit oneShot:false',
    ],
    [
      "__routeRes=await __dp.resolveSpawnRoute({'requestedProviderId':a0o[\"providerId\"],'requestedModel':a0o[\"model\"],'explicitProvider':a0r,'parentProviderId':__parentPid,'parentModel':__parentModel,'pool':__effPool,",
      "/* shine-harness-v3-route-tier */__routeRes=await __dp.resolveSpawnRoute({'requestedProviderId':a0o[\"providerId\"],'requestedModel':a0o[\"model\"],'explicitProvider':a0r,'parentProviderId':__parentPid,'parentModel':__parentModel,'pool':__effPool,'modelTier':a0o[\"modelTier\"],",
      '/* shine-harness-v3-route-tier */',
      'spawn_agent passes modelTier into resolveSpawnRoute',
    ],
    // 7. `spawnAgent`: pickModelForProvider fast tier, disable external MCPs when unneeded, forward disallowedTools to CLI configs, and pure in-process OpenAI explore
    [
      "__picked=__dp.pickModelForProvider({'requestedModel':'','parentProviderId':a0R,'parentModel':a0S,'providerId':a0g,'providerDefaultModel':a0p?.[\"defaultModel\"],'allowedAgentModels':__allowedModels,'resolveProviderId':id=>this[\"resolveProviderIdByNameOrId\"](id)});",
      "/* shine-harness-v3-pick-tier */__picked=__dp.pickModelForProvider({'requestedModel':'','parentProviderId':a0R,'parentModel':a0S,'providerId':a0g,'providerDefaultModel':a0p?.[\"defaultModel\"],'providerAvailableModels':a0p?.[\"availableModels\"],'allowedAgentModels':__allowedModels,'modelTier':a03[\"modelTier\"],'resolveProviderId':id=>this[\"resolveProviderIdByNameOrId\"](id)});",
      '/* shine-harness-v3-pick-tier */',
      'spawnAgent passes modelTier and availableModels into pickModelForProvider',
    ],
    [
      'a0y=a03["mcpBindings"]&&a03["mcpBindings"][\'length\']>0x0?a03["mcpBindings"]:void 0x0;',
      '/* shine-harness-v3-child-mcp-prune */a0y=a03["mcpBindings"]&&a03["mcpBindings"][\'length\']>0x0?a03["mcpBindings"]:a03["disableExternalMcps"]?["__none__"]:void 0x0;{if(!a03["modelTier"]&&(a03["role"]||!a03["allowMcp"])){const __sc2=require("./extensions/session-collaboration.cjs"),__canRec2=Boolean(collaborationScope&&collaborationScope.depth+1<__sc2.currentPreferences().maxDepth),__rp2=require("./extensions/subagent-roles.cjs").resolveSubagentRoleProfile(a03,{\'canRecurse\':__canRec2});a03["role"]=__rp2["role"],a03["disallowedTools"]=__rp2["disallowedTools"],a03["worktreeEnabled"]=__rp2["worktreeEnabled"],a03["modelTier"]=__rp2["modelTier"],a03["skipOpenAiMcpBridge"]=__rp2["skipOpenAiMcpBridge"],a03["disableExternalMcps"]=__rp2["disableExternalMcps"];a0y=a03["mcpBindings"]&&a03["mcpBindings"][\'length\']>0x0?a03["mcpBindings"]:a03["disableExternalMcps"]?["__none__"]:void 0x0;}}',
      '/* shine-harness-v3-child-mcp-prune */',
      'spawnAgent enforces role profile & external MCP pruning for all callers',
    ],
    [
      "a0A=await cP[\"generateForProvider\"]({'sessionId':a0b,'bridgePort':this[\"bridgePort\"],'workDir':a0h,'providerId':a0g,'adapterType':a0q,'database':this[\"database\"],'sessionMode':a03[\"sessionMode\"]||\"awareness\",'autoWorktree':a0z,'additionalDirectories':a03[\"additionalDirectories\"],'directoryAccessMode':a03[\"directoryAccessMode\"]??a0x?.[\"config\"]?.[\"directoryAccessMode\"],'allowedMcpIds':a0y});",
      "/* shine-harness-v3-cli-disallow */a0A=await cP[\"generateForProvider\"]({'sessionId':a0b,'bridgePort':this[\"bridgePort\"],'workDir':a0h,'providerId':a0g,'adapterType':a0q,'database':this[\"database\"],'sessionMode':a03[\"sessionMode\"]||\"awareness\",'autoWorktree':a0z,'additionalDirectories':a03[\"additionalDirectories\"],'disallowedTools':a03[\"disallowedTools\"],'directoryAccessMode':a03[\"directoryAccessMode\"]??a0x?.[\"config\"]?.[\"directoryAccessMode\"],'allowedMcpIds':a0y});",
      '/* shine-harness-v3-cli-disallow */',
      'spawnAgent forwards disallowedTools to CLI generateForProvider',
    ],
    [
      "'bridgePort':a0w?this[\"bridgePort\"]:void 0x0,'sessionMode':a03[\"sessionMode\"]||\"awareness\",...a03[\"teamId\"]?{'teamId':a03['teamId']}:{},...a03[\"teamInstanceId\"]?{'teamInstanceId':a03[\"teamInstanceId\"]}:{},...a03[\"teamRoleName\"]?{'teamRoleName':a03[\"teamRoleName\"],'roleName':a03[\"teamRoleName\"]}:{},'gatewayEnvVars':a0w?cP[\"buildGatewayEnvVars\"](a0g,this[\"database\"],a03[\"additionalDirectories\"],void 0x0,a0K,a0b,a03[\"directoryAccessMode\"]??a0x?.[\"config\"]?.[\"directoryAccessMode\"],a0y):void 0x0,",
      "/* shine-harness-v3-inproc-explore */'bridgePort':a0w&&!a03[\"skipOpenAiMcpBridge\"]?this[\"bridgePort\"]:void 0x0,'sessionMode':a03[\"sessionMode\"]||\"awareness\",...a03[\"teamId\"]?{'teamId':a03['teamId']}:{},...a03[\"teamInstanceId\"]?{'teamInstanceId':a03[\"teamInstanceId\"]}:{},...a03[\"teamRoleName\"]?{'teamRoleName':a03[\"teamRoleName\"],'roleName':a03[\"teamRoleName\"]}:{},'gatewayEnvVars':a0w&&!a03[\"skipOpenAiMcpBridge\"]?cP[\"buildGatewayEnvVars\"](a0g,this[\"database\"],a03[\"additionalDirectories\"],void 0x0,a0K,a0b,a03[\"directoryAccessMode\"]??a0x?.[\"config\"]?.[\"directoryAccessMode\"],a0y):void 0x0,",
      '/* shine-harness-v3-inproc-explore */',
      'OpenAI explore/verify children skip AgentMCPServer subprocess for pure in-process execution',
    ],
    // 8. Allow `send_to_agent` in Supervisor mode for warm reusable (`oneShot: false`) children
    [
      'if(this["isSupervisorLikeParentSession"](a05)){a03({\'id\':a04,\'result\':this["buildSupervisorFollowUpForbiddenResult"](a19["info"]["agentId"])});break;}',
      '/* shine-harness-v3-warm-reuse */if(this["isSupervisorLikeParentSession"](a05)&&a19["oneShot"]!==!0x1){a03({\'id\':a04,\'result\':this["buildSupervisorFollowUpForbiddenResult"](a19["info"]["agentId"])});break;}',
      '/* shine-harness-v3-warm-reuse */',
      'Supervisor sessions can send follow-ups to warm oneShot:false sub-agents via send_to_agent',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchHarnessV3AgentMcp(source) {
  const marker = '/* shine-harness-v3-mcp-role-schema */';
  const from = "'disallowedTools':{'type':_0x1b438b(0xec3),'items':{'type':'string'},'description':_0x3dc555[_0x1b438b(0x41d)]}}";
  const to =
    `${marker}'role':{'type':'string','enum':['explore','coder','verify'],'description':'子 Agent 角色：explore=只读快模型探索（硬裁写工具/MCP/worktree），coder=编码实现（预期多轮微调可配 oneShot=false），verify=只读+命令验收。'},` +
    `'allowMcp':{'type':'boolean','description':'是否显式允许子 Agent 加载外部 MCP 工具（默认关闭以提速）'},` +
    `'allowSkills':{'type':'boolean','description':'是否显式允许子 Agent 搜索或调用 Skill（默认关闭以提速）'},` +
    from;
  return replaceUnique(source, from, to, marker, 'AgentMCPServer spawn_agent schema exposes role/allowMcp/allowSkills');
}

export function patchHarnessV3Files(baseRoot = root) {
  const mainFile = path.join(baseRoot, 'src/main/index.js');
  const mcpFile = path.join(baseRoot, 'src/main/agent/AgentMCPServer.js');

  const mainRes = patchHarnessV3Main(fs.readFileSync(mainFile, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainFile, mainRes.source, 'utf8');

  const mcpRes = patchHarnessV3AgentMcp(fs.readFileSync(mcpFile, 'utf8'));
  if (mcpRes.changed) fs.writeFileSync(mcpFile, mcpRes.source, 'utf8');

  return { mainChanged: mainRes.changed, mcpChanged: mcpRes.changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(patchHarnessV3Files(), null, 2));
}
