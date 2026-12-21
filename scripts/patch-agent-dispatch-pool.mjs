import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Enforce the Sub-agent Dispatch Pool ("子 Agent 调度池") across all sessions:
// 1. Include `normal` sessions in `wE` and materialize global dispatch pool when switching a
//    normal session into `supervisor` (subagent collaboration) mode.
// 2. Read the effective pool (session config OR live global `agent-dispatch-pool`) in
//    `pickDefaultProvider`, `spawn_agent` MCP handler, `spawnAgent`, and `list_providers`.
// 3. Strictly use only checked providers/models; when `model` is omitted (or inherited parent
//    model is outside the provider's checked model list), pick a checked model automatically.
// 4. When checked pool provider(s) are unavailable/blocked, try other checked providers first,
//    and ONLY when all checked providers are unavailable, fall back to the main session's
//    provider and model (`dispatchPoolFallbackToParent: true`).
// 5. Exclude `web-llm` from implicit unconfigured default selection (still usable when checked).

const M_WE = '/* shine-dispatch-pool-we */';
const M_SWITCH = '/* shine-dispatch-pool-switch */';
const M_DEFAULT = '/* shine-dispatch-pool-default */';
const M_PICK = '/* shine-dispatch-pool-pick */';
const M_SPAWN_PROV = '/* shine-dispatch-pool-spawn-prov */';
const M_SPAWN_MODEL = '/* shine-dispatch-pool-spawn-model */';
const M_MCP_ROUTE = '/* shine-dispatch-pool-mcp-route */';
const M_LIST = '/* shine-dispatch-pool-list */';
const M_LIST_MODELS = '/* shine-dispatch-pool-list-models */';
const M_REN_DESC_EN = '/* shine-dispatch-pool-desc-en */';
const M_REN_DESC_ZH = '/* shine-dispatch-pool-desc-zh */';
const M_REN_INIT = '/* shine-dispatch-pool-init */';
const M_REN_PANEL = '/* shine-dispatch-pool-panel */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const f = from.replaceAll('\n', nl);
  const t = to.replaceAll('\n', nl);
  if (source.indexOf(f) === -1 || source.indexOf(f) !== source.lastIndexOf(f)) {
    throw new Error(`Dispatch pool anchor changed: ${label}`);
  }
  return { source: source.replace(f, () => t), changed: true };
}

export function patchAgentDispatchPoolMainSource(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      'function wE(a02){const aBK=a7z;if(!a02)return!0x1;if(kE(a02))return!0x0;if(!0x0===a02["enableAgent"])return!0x0;const a03=(a02["sessionMode"]||a02["mode"]||\'\')["trim"]()["toLowerCase"]();return "awareness"===a03||\'\'===a03;}',
      `function wE(a02){${M_WE}const aBK=a7z;if(!a02)return!0x1;if(kE(a02))return!0x0;if(!0x0===a02["enableAgent"])return!0x0;const a03=(a02["sessionMode"]||a02["mode"]||'')["trim"]()["toLowerCase"]();return "normal"===a03||"awareness"===a03||''===a03;}`,
      M_WE,
      'wE normal session eligibility',
    ],
    [
      'const a0b=require("./extensions/session-collaboration.cjs").updateTurnConfig(a06,{...a06,\'supervisorMode\':"supervisor"===a03,\'enableAgent\':"supervisor"===a03,\'sessionMode\':"supervisor"===a03?"supervisor":"awareness"});return this["stripSessionModePromptBlocks"](a0b,"supervisor"===a03?["awareness_prompt","mission_mode_prompt","supervisor_mode_prompt"]:["supervisor_mode_prompt","mission_mode_prompt"]),this["database"]?.["updateSession"]?.(a02,{\'config\':a0b}),a04&&(require("./extensions/session-collaboration.cjs").saveTurnMode(a04,a06),a04["config"]=a0b),',
      `const a0b=require("./extensions/session-collaboration.cjs").updateTurnConfig(a06,{...a06,'supervisorMode':"supervisor"===a03,'enableAgent':"supervisor"===a03,'sessionMode':"supervisor"===a03?"supervisor":"awareness"});${M_SWITCH}if("supervisor"===a03&&(!Array.isArray(a0b["allowedAgentProviders"])||0x0===a0b["allowedAgentProviders"]["length"])){const __gp=this["readGlobalAgentDispatchPoolPreference"]?.();__gp?.["hasPreference"]&&(a0b["allowedAgentProviders"]=[...__gp["allowedAgentProviders"]],__gp["allowedAgentModels"]&&Object["keys"](__gp["allowedAgentModels"])["length"]>0x0?a0b["allowedAgentModels"]={...__gp["allowedAgentModels"]}:delete a0b["allowedAgentModels"]);}return this["stripSessionModePromptBlocks"](a0b,"supervisor"===a03?["awareness_prompt","mission_mode_prompt","supervisor_mode_prompt"]:["supervisor_mode_prompt","mission_mode_prompt"]),this["database"]?.["updateSession"]?.(a02,{'config':a0b}),a04&&(require("./extensions/session-collaboration.cjs").saveTurnMode(a04,a06),a04["config"]=a0b),`,
      M_SWITCH,
      'switchSessionMode materializes global dispatch pool',
    ],
    [
      '["isSelectableDefaultProvider"](a02){const fQE=a7z;if(!a02?.[\'id\'])return!0x1;if(a02["comingSoon"])return!0x1;',
      `["isSelectableDefaultProvider"](a02){${M_DEFAULT}const fQE=a7z;if(!a02?.['id'])return!0x1;if("web-llm"===a02["adapterType"])return!0x1;if(a02["comingSoon"])return!0x1;`,
      M_DEFAULT,
      'isSelectableDefaultProvider excludes implicit web-llm',
    ],
    [
      '["pickDefaultProvider"](a02){const fQF=a7z,a03=this["sessionManager"]["getSession"](a02),a04=this["getProviderIdLookup"](),a05=cQ(a03?.["config"]?.["allowedAgentProviders"],a04),',
      `["pickDefaultProvider"](a02){${M_PICK}const fQF=a7z,a03=this["sessionManager"]["getSession"](a02),a04=this["getProviderIdLookup"](),__pool=require("./extensions/agent-dispatch-pool.cjs").readEffectivePool(a03?.["config"],this["sessionManager"]?.["readGlobalAgentDispatchPoolPreference"]?.()),a05=cQ(__pool["allowedAgentProviders"],a04),`,
      M_PICK,
      'pickDefaultProvider reads effective pool',
    ],
    [
      'const a0f="string"==typeof a03["providerId"]?a03["providerId"][\'trim\']():\'\',a0g=(a0f?this["resolveProviderIdByNameOrId"](a0f):\'\')||this["pickDefaultProvider"](a02);if(a03["providerId"]=a0g,!a03["skipProviderValidation"]){const a0M=this["isProviderAllowedForSession"](a0g,a0c?.["config"]?.["allowedAgentProviders"]);if(!a0M["unrestricted"]&&!a0M["allowed"]){const a0N=uQ(a0M["rawAllowedIds"],a0M["resolvedAllowedIds"]),a0O=a0f&&a0f!==a0g?a0f+(" (resolved: ")+a0g+\')\':a0g;throw new Error("Provider \\""+a0O+("\\" is not in the allowed list for this session. Allowed providers: ")+a0N);}}',
      `const __dp=require("./extensions/agent-dispatch-pool.cjs"),__effPool=__dp.readEffectivePool(a0c?.["config"],this["sessionManager"]?.["readGlobalAgentDispatchPoolPreference"]?.());${M_SPAWN_PROV}const a0f="string"==typeof a03["providerId"]?a03["providerId"]['trim']():'',a0g=(a0f?this["resolveProviderIdByNameOrId"](a0f):'')||this["pickDefaultProvider"](a02);if(a03["providerId"]=a0g,!a03["skipProviderValidation"]&&!a03["dispatchPoolFallbackToParent"]){const a0M=this["isProviderAllowedForSession"](a0g,__effPool["restricted"]?__effPool["allowedAgentProviders"]:a0c?.["config"]?.["allowedAgentProviders"]);if(!a0M["unrestricted"]&&!a0M["allowed"]){const a0N=uQ(a0M["rawAllowedIds"],a0M["resolvedAllowedIds"]),a0O=a0f&&a0f!==a0g?a0f+(" (resolved: ")+a0g+')':a0g;throw new Error("Provider \\""+a0O+("\\" is not in the allowed list for this session. Allowed providers: ")+a0N);}}`,
      M_SPAWN_PROV,
      'spawnAgent provider whitelist check with fallback flag',
    ],
    [
      'if(!("string"==typeof a03["model"]&&a03[\'model\']["trim"]()||a03["skipProviderValidation"])){const a0Q=a0c?.["config"]?.["providerId"]||a0c?.["provider"]?.[\'id\']||a0c?.["providerId"]||\'\',a0R=a0Q?this["resolveProviderIdByNameOrId"](String(a0Q)["trim"]()):\'\';if(a0R&&a0R===a0g){const a0S=String(a0c?.["config"]?.["builtinModelId"]||a0c?.["config"]?.["model"]||\'\')[\'trim\']();a0S&&(a03["model"]=a0S,a0i["model"]=a0S);}}{let a0T,a0U;try{const a0X=this["database"]?.["getProviderKeyPoolConfig"]?.(a0g);a0X?.["enabled"]&&!0x1!==a0X?.["lockModel"]&&(a0T=!0x0,a0U=String(a0p?.["defaultModel"]||\'\')["trim"]()||void 0x0);}catch{}const a0V=a03["skipProviderValidation"]?"fallback":"strict",a0W=hQ({\'model\':a03["model"],\'provider\':a0p?{\'id\':a0p[\'id\'],\'defaultModel\':a0p["defaultModel"],\'availableModels\':a0p["availableModels"],\'adapterType\':a0p["adapterType"]}:{\'id\':a0g,\'defaultModel\':void 0x0,\'availableModels\':void 0x0,\'adapterType\':void 0x0},\'allowedAgentModels\':a0c?.[\'config\']?.["allowedAgentModels"],\'mode\':a0V,\'lockModel\':a0T,\'lockedDefaultModel\':a0U});a0W!==a03["model"]&&(a03[\'model\']&&console["warn"]("[AgentManagerV2] spawn_agent: model \\""+a03["model"]+"\\" → \\""+(a0W||"(provider default)")+("\\" (provider=")+a0g+", mode="+a0V+\')\'),a03[\'model\']=a0W,a0i[\'model\']=a0W);}require("./extensions/session-collaboration.cjs").assertRoute(this,collaborationScope,a0g,a03["model"]);',
      `${M_SPAWN_MODEL}const __allowedModels=a03["dispatchPoolFallbackToParent"]?void 0x0:(__effPool["allowedAgentModels"]??a0c?.["config"]?.["allowedAgentModels"]);if(!("string"==typeof a03["model"]&&a03['model']["trim"]()||a03["skipProviderValidation"])){const a0Q=a0c?.["config"]?.["providerId"]||a0c?.["provider"]?.['id']||a0c?.["providerId"]||'',a0R=a0Q?this["resolveProviderIdByNameOrId"](String(a0Q)["trim"]()):'',a0S=String(a0c?.["config"]?.["builtinModelId"]||a0c?.["config"]?.["model"]||'')["trim"](),__picked=__dp.pickModelForProvider({'requestedModel':'','parentProviderId':a0R,'parentModel':a0S,'providerId':a0g,'providerDefaultModel':a0p?.["defaultModel"],'allowedAgentModels':__allowedModels,'resolveProviderId':id=>this["resolveProviderIdByNameOrId"](id)});__picked&&(a03["model"]=__picked,a0i["model"]=__picked);}{let a0T,a0U;try{const a0X=this["database"]?.["getProviderKeyPoolConfig"]?.(a0g);a0X?.["enabled"]&&!0x1!==a0X?.["lockModel"]&&(a0T=!0x0,a0U=String(a0p?.["defaultModel"]||'')["trim"]()||void 0x0);}catch{}const a0V=a03["skipProviderValidation"]?"fallback":"strict",a0W=hQ({'model':a03["model"],'provider':a0p?{'id':a0p['id'],'defaultModel':a0p["defaultModel"],'availableModels':a0p["availableModels"],'adapterType':a0p["adapterType"]}:{'id':a0g,'defaultModel':void 0x0,'availableModels':void 0x0,'adapterType':void 0x0},'allowedAgentModels':__allowedModels,'mode':a0V,'lockModel':a0T,'lockedDefaultModel':a0U});a0W!==a03["model"]&&(a03['model']&&console["warn"]("[AgentManagerV2] spawn_agent: model \\""+a03["model"]+"\\" → \\""+(a0W||"(provider default)")+("\\" (provider=")+a0g+", mode="+a0V+')'),a03['model']=a0W,a0i['model']=a0W);}require("./extensions/session-collaboration.cjs").assertRoute(this,collaborationScope,a0g,a03["model"],{'fallbackToParent':Boolean(a03["dispatchPoolFallbackToParent"]),'effectivePool':__effPool});`,
      M_SPAWN_MODEL,
      'spawnAgent model picking and assertRoute',
    ],
    [
      'const a0r=!!a0o["providerId"],a0s=a0G=>aQ(a0G,this["getProviderIdLookup"]());let a0t=a0o["providerId"]||this["pickDefaultProvider"](a05);a0o["providerId"]=a0t;let a0u=a0s(a0t),a0v=!0x1;if(a0u){if(a0r&&uL(a0u)){a03({\'id\':a04,\'error\':"Provider \\""+a0t+("\\" 已禁用，无法 spawn_agent。请先调用 list_providers 查看当前可用 Provider。")});break;}let a0G=await gL(a0u);if(!a0G&&!a0r){const a0H=this[\'database\']["getAllProviders"](),a0I=await mL(a0H),a0J=this["sessionManager"]["getSession"](a05)?.["config"]?.["allowedAgentProviders"],a0K=a0I["find"](a0L=>a0L["available"]&&a0L[\'id\']!==a0t&&(!a0J||0x0===a0J["length"]||a0J["includes"](a0L[\'id\'])));a0K&&(a0t=a0K[\'id\'],a0o["providerId"]=a0K[\'id\'],a0u=a0s(a0t),a0G=!!a0u&&await gL(a0u),a0v=!0x0);}',
      `${M_MCP_ROUTE}const a0r=!!a0o["providerId"],a0s=a0G=>aQ(a0G,this["getProviderIdLookup"]()),__dp=require("./extensions/agent-dispatch-pool.cjs"),__parentSess=this["sessionManager"]["getSession"](a05),__effPool=__dp.readEffectivePool(__parentSess?.["config"],this["sessionManager"]?.["readGlobalAgentDispatchPoolPreference"]?.()),__parentPid=String(__parentSess?.["provider"]?.["id"]||__parentSess?.["providerId"]||__parentSess?.["config"]?.["providerId"]||'').trim(),__parentModel=String(__parentSess?.["config"]?.["builtinModelId"]||__parentSess?.["config"]?.["model"]||'').trim(),__routeRes=await __dp.resolveSpawnRoute({'requestedProviderId':a0o["providerId"],'requestedModel':a0o["model"],'explicitProvider':a0r,'parentProviderId':__parentPid,'parentModel':__parentModel,'pool':__effPool,'resolveProviderId':id=>this["resolveProviderIdByNameOrId"](id),'getProvider':id=>a0s(id),'isDisabled':p=>uL(p),'isBlocked':id=>Boolean(cK()?.["isBlocked"]?.(id)),'isAvailable':p=>gL(p)});if(!__routeRes["ok"]){a03({'id':a04,'error':__routeRes["error"]});break;}let a0t,a0u,a0v=!0x1;if(!__routeRes["unrestricted"]){a0t=__routeRes["providerId"];a0o["providerId"]=a0t;void 0x0!==__routeRes["model"]?a0o["model"]=__routeRes["model"]:delete a0o["model"];__routeRes["fallbackToParent"]&&(a0o["dispatchPoolFallbackToParent"]=!0x0,console["warn"]("[AgentManagerV2] dispatch-pool: checked providers unavailable, falling back to main session ("+a0t+(a0o["model"]?"/"+a0o["model"]:"")+")"));a0u=a0s(a0t);a0v=Boolean(__routeRes["switchedFrom"]);}else{a0t=a0o["providerId"]||this["pickDefaultProvider"](a05);a0o["providerId"]=a0t;a0u=a0s(a0t);}if(a0u&&__routeRes["unrestricted"]){if(a0r&&uL(a0u)){a03({'id':a04,'error':"Provider \\""+a0t+("\\" 已禁用，无法 spawn_agent。请先调用 list_providers 查看当前可用 Provider。")});break;}let a0G=await gL(a0u);if(!a0G&&!a0r){const a0H=this['database']["getAllProviders"](),a0I=await mL(a0H),a0J=__effPool["allowedAgentProviders"],a0K=a0I["find"](a0L=>a0L["available"]&&"web-llm"!==a0L["adapterType"]&&a0L['id']!==a0t&&(!a0J||0x0===a0J["length"]||a0J["includes"](a0L['id'])));a0K&&(a0t=a0K['id'],a0o["providerId"]=a0K['id'],a0u=a0s(a0t),a0G=!!a0u&&await gL(a0u),a0v=!0x0);}`,
      M_MCP_ROUTE,
      'spawn_agent MCP route resolution with pool & parent fallback',
    ],
    [
      'a1P=a1J?.[\'config\']?.["allowedAgentProviders"],a1Q=lQ(a1P)["length"]>0x0,a1R=a1Q?cQ(a1P,a1O):null,a1S=a1R?new Set(a1R):null,a1T=pXe(a1I),a1U=a1E?a1T:a1T["filter"](a24=>!uL(a24)),a1V=require("./extensions/session-collaboration.cjs").collaborationMode(a1J?.["config"])!=="off"&&GU(a1J?.["config"]),a1W=((()=>{const fTU=fTS;if(!a1V)return[];const a24=a1K?a1U["filter"](a25=>a25[\'id\']===a1K):[];return a24["length"]>0x0?a24:a1U;})());',
      `${M_LIST}__lpPool=require("./extensions/agent-dispatch-pool.cjs").readEffectivePool(a1J?.['config'],require("./extensions/agent-dispatch-pool.cjs").readGlobalPoolFromAppSettings(a1I?.["getAppSettings"]?.())),a1P=__lpPool["restricted"]?__lpPool["allowedAgentProviders"]:a1J?.['config']?.["allowedAgentProviders"],a1Q=lQ(a1P)["length"]>0x0,a1R=a1Q?cQ(a1P,a1O):null,a1S=a1R?new Set(a1R):null,a1T=pXe(a1I),a1U=a1E?a1T:a1T["filter"](a24=>!uL(a24)),a1V=require("./extensions/session-collaboration.cjs").collaborationMode(a1J?.["config"])!=="off"&&GU(a1J?.["config"]),a1W=((()=>{const fTU=fTS;if(!a1V)return[];const a24=a1K?a1U["filter"](a25=>a25['id']===a1K):[];if(a24["length"]>0x0)return a24;const __noWeb=a1U["filter"](a25=>"web-llm"!==a25["adapterType"]);return __noWeb["length"]>0x0?__noWeb:a1U;})());`,
      M_LIST,
      'list_providers reads effective pool and avoids implicit web-llm',
    ],
    [
      '\'agentProviders\':a1Y["map"](a29=>mXe(a29,{...a22,\'allowedAgentModels\':a1J?.["config"]?.["allowedAgentModels"]}))',
      `${M_LIST_MODELS}'agentProviders':a1Y["map"](a29=>mXe(a29,{...a22,'allowedAgentModels':__lpPool["allowedAgentModels"]??a1J?.["config"]?.["allowedAgentModels"]}))`,
      M_LIST_MODELS,
      'list_providers forwards effective allowedAgentModels',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchAgentDispatchPoolRendererSource(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      '  description: "Restrict which Model Services and models Xiaoguang with Experts / Team Up can dispatch. Global: applies to all sessions (including existing active ones) and new sessions after saving. Leaving all models unchecked = all models of that Model Service are available.",',
      `  ${M_REN_DESC_EN}description: "Restrict which Model Services and models subagents can dispatch. Global: applies immediately to all sessions (including ordinary sessions that enable subagents). Only checked services/models are used (no specific model checked = all models of that service); if every checked service is unavailable, it automatically falls back to the main session model.",`,
      M_REN_DESC_EN,
      'English dispatchPool.description',
    ],
    [
      '  description: "限定小光带专家团 / 组团队做可派遣的模型服务与模型。全局生效：保存后对所有会话（含已存在的活跃会话）与之后新建的会话统一生效。 不勾选具体模型 = 该模型服务全部模型可用。",',
      `  ${M_REN_DESC_ZH}description: "限定子智能体可派遣的模型服务与模型。全局生效：保存后对所有会话（含普通会话开启子智能体）与新建会话立即生效。只使用勾选的服务商与模型（不勾选具体模型 = 该服务商全部模型可用）；当勾选的均不可用时，自动回退到当前主会话模型。",`,
      M_REN_DESC_ZH,
      'Chinese dispatchPool.description',
    ],
    [
      `      setDraft(toConfigPayload(fromConfig(\n        enabledProviders,\n        saved?.allowedAgentProviders,\n        saved?.allowedAgentModels\n      )));`,
      `      ${M_REN_INIT}const __defaultProviders = saved?.allowedAgentProviders ?? (() => {\n        const nonWeb = enabledProviders.filter((p3) => p3.adapterType !== "web-llm").map((p3) => p3.id);\n        return nonWeb.length > 0 ? nonWeb : enabledProviders.map((p3) => p3.id);\n      })();\n      setDraft(toConfigPayload(fromConfig(\n        enabledProviders,\n        __defaultProviders,\n        saved?.allowedAgentModels\n      )));`,
      M_REN_INIT,
      'DispatchPool initial selection excludes implicit web-llm',
    ],
    [
      '    jsxRuntimeExports.jsx(CollaborationSettingsPanel, { providers: enabledProviders, zh: instance.language.startsWith("zh"), formPage: true }),',
      `    ${M_REN_PANEL}jsxRuntimeExports.jsx(CollaborationSettingsPanel, { providers: enabledProviders, zh: instance.language.startsWith("zh"), dispatchPool: draft, formPage: true }),`,
      M_REN_PANEL,
      'Pass dispatchPool draft to CollaborationSettingsPanel',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchAgentDispatchPool() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainPath = path.join(root, 'src/main/index.js');
  const mainRes = patchAgentDispatchPoolMainSource(fs.readFileSync(mainPath, 'utf8'));
  if (mainRes.changed) fs.writeFileSync(mainPath, mainRes.source);

  const rendererPath = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  const renRes = patchAgentDispatchPoolRendererSource(fs.readFileSync(rendererPath, 'utf8'));
  if (renRes.changed) fs.writeFileSync(rendererPath, renRes.source);

  return mainRes.changed || renRes.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchAgentDispatchPool() ? 'patched agent dispatch pool policy' : 'already patched');
}
