import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Unifies 3-tier directoryAccessMode ('workspace' | 'extended' | 'full') across
// RZe (path guard), L2e (glob), V2e (grep), GZe (Kimi/ACP), OpenAiApiAdapter
// (system prompt + hot update + tool schemas), ClaudeSdkAdapter (additionalDirectories
// + system prompt), CLI adapters (Codex/Gemini/OpenCode system prompt), and honest
// SessionManagerV2.updateSessionDirectoryAccessMode hot-update reporting.

function replaceOnce(source, from, to, marker, label) {
  if (source.includes(marker)) return source;
  if (source.split(from).length !== 2) {
    throw new Error(`Directory access anchor changed: ${label}`);
  }
  return source.replace(from, () => to);
}

export function patchDirectoryAccessMain(source) {
  let next = source;

  // 1. RZe.assertPathAllowed: support workspace / extended (workspace + homedir) / full (non-system)
  next = replaceOnce(
    next,
    `if('full'===this["directoryAccessMode"])return OZe(a04),OZe(await FZe(a04)),a04;const a05=await this["resolvedRootsPromise"];if(!BZe(a04,a05))throw $Ze(a04,this["configuredRoots"]);if(!BZe(await FZe(a04),a05))throw $Ze(a04,this["configuredRoots"]);return a04;`,
    `/* shine-dir-access-rze */const __da=require("./extensions/directory-access.cjs"),__daRes=__da.checkPathAccess(a04,{workspaceRoot:this["configuredRoots"][0x0],additionalDirectories:this["configuredRoots"].slice(0x1),directoryAccessMode:this["directoryAccessMode"]});if(__daRes.allowed)return a04;if(__daRes.blacklisted)throw new Error(__daRes.reason);throw $Ze(a04,__da.resolveAccessRoots({workspaceRoot:this["configuredRoots"][0x0],additionalDirectories:this["configuredRoots"].slice(0x1),directoryAccessMode:this["directoryAccessMode"]}));`,
    '/* shine-dir-access-rze */',
    'RZe 3-tier directory access check'
  );

  // 2. d4e.wireBuiltinTools: pass directoryAccessMode string (not boolean) to L2e (glob) and V2e (grep)
  next = replaceOnce(
    next,
    `["wireBuiltinTools"](a02){const ge7=a7z,a03='full'===this["directoryAccessMode"],`,
    `["wireBuiltinTools"](a02){const ge7=a7z,a03=/* shine-dir-access-d4e */this["directoryAccessMode"]||'workspace',`,
    '/* shine-dir-access-d4e */',
    'd4e pass full 3-tier mode to glob/grep'
  );

  // 3. L2e.checkPlanAllowed (glob): enforce workspace / extended (homedir) / full (blacklist only)
  next = replaceOnce(
    next,
    `["checkPlanAllowed"](a02,a03){const gdp=a7z;return this["fullAccess"]?h["checkSystemPathBlacklist"](a02["absolutePattern"])??h["checkSystemPathBlacklist"](a02['walkRoot']):$2e(a02["absolutePattern"],a03)&&$2e(a02["walkRoot"],a03)?null:"Path escapes accessible roots: "+a02["displayPath"];}`,
    `["checkPlanAllowed"](a02,a03){/* shine-dir-access-glob */const gdp=a7z,__da=require("./extensions/directory-access.cjs"),__opts={workspaceRoot:a03[0x0],additionalDirectories:a03.slice(0x1),directoryAccessMode:this["fullAccess"]},__r1=__da.checkPathAccess(a02["walkRoot"],__opts);if(!__r1.allowed)return __r1.blacklisted?__r1.reason:"Path escapes accessible roots: "+a02["displayPath"];const __r2=__da.checkPathAccess(a02["absolutePattern"],{...__opts,skipRealpath:!0x0});return __r2.allowed?null:__r2.blacklisted?__r2.reason:"Path escapes accessible roots: "+a02["displayPath"];}`,
    '/* shine-dir-access-glob */',
    'L2e glob 3-tier checkPlanAllowed'
  );

  // 4. V2e.checkTargetAllowed (grep): enforce workspace / extended (homedir) / full (blacklist only)
  next = replaceOnce(
    next,
    `["checkTargetAllowed"](a02,a03){const gdG=a7z;return this["fullAccess"]?h["checkSystemPathBlacklist"](a02):(a04=a02,a03["some"](a05=>{const gdH=gdG,a06=a["relative"](a05,a04);return''===a06||!a06["startsWith"]('..')&&!a["isAbsolute"](a06);})?null:"Path escapes accessible roots: "+a02);var a04;}`,
    `["checkTargetAllowed"](a02,a03){/* shine-dir-access-grep */const gdG=a7z,__da=require("./extensions/directory-access.cjs"),__r=__da.checkPathAccess(a02,{workspaceRoot:a03[0x0],additionalDirectories:a03.slice(0x1),directoryAccessMode:this["fullAccess"]});return __r.allowed?null:__r.blacklisted?__r.reason:"Path escapes accessible roots: "+a02;}`,
    '/* shine-dir-access-grep */',
    'V2e grep 3-tier checkTargetAllowed'
  );

  // 5. GZe (Kimi / ACP path guard): forward directoryAccessMode to RZe
  next = replaceOnce(
    next,
    `return new RZe({'workspaceRoot':a03["workingDirectory"],'allowedRoots':a03["additionalDirectories"]??[]})["assertPathAllowed"](a04,'path');`,
    `/* shine-dir-access-gze */return new RZe({'workspaceRoot':a03["workingDirectory"],'allowedRoots':a03["additionalDirectories"]??[],'directoryAccessMode':a03["directoryAccessMode"]})["assertPathAllowed"](a04,'path');`,
    '/* shine-dir-access-gze */',
    'GZe Kimi/ACP forward directoryAccessMode'
  );

  // 6. OpenAiApiAdapter.createSystemPromptBuilder: pass directoryAccessMode to i2e
  next = replaceOnce(
    next,
    `["createSystemPromptBuilder"](a02,a03){const ggc=a7z,a04={'workingDirectory':a02["workingDirectory"],'additionalDirectories':a02["additionalDirectories"],'shellInfo':a03};`,
    `["createSystemPromptBuilder"](a02,a03){/* shine-dir-access-oai-sp */const ggc=a7z,a04={'workingDirectory':a02["workingDirectory"],'additionalDirectories':a02["additionalDirectories"],'directoryAccessMode':a02["directoryAccessMode"],'shellInfo':a03};`,
    '/* shine-dir-access-oai-sp */',
    'OpenAiApiAdapter pass directoryAccessMode to systemPromptBuilder'
  );

  // 7. i2e.build(): pass directoryAccessMode & additionalDirectories to buildSlimOpenAiBasePrompt
  next = replaceOnce(
    next,
    `return require("./extensions/system-prompt-hygiene.cjs").buildSlimOpenAiBasePrompt({workingDirectory:a03,additionalRootsSection:a04,envInfo:a02,userSystemPrompt:this["config"]["userSystemPrompt"]});`,
    `/* shine-dir-access-i2e */return require("./extensions/system-prompt-hygiene.cjs").buildSlimOpenAiBasePrompt({workingDirectory:a03,additionalRootsSection:a04,additionalDirectories:this["config"]["additionalDirectories"],directoryAccessMode:this["config"]["directoryAccessMode"],envInfo:a02,userSystemPrompt:this["config"]["userSystemPrompt"]});`,
    '/* shine-dir-access-i2e */',
    'i2e.build pass directoryAccessMode to slim prompt'
  );

  // 8. OpenAiApiAdapter.updateDirectoryAccessMode: sync systemPromptBuilder & return true
  next = replaceOnce(
    next,
    `a05&&"function"==typeof a05["updateDirectoryAccessMode"]&&a05["updateDirectoryAccessMode"](a03),hr['info']("[OpenAiApiAdapter] updateDirectoryAccessMode "+a02+':\\x20'+a03);}`,
    `/* shine-dir-access-oai-hot */a05&&"function"==typeof a05["updateDirectoryAccessMode"]&&a05["updateDirectoryAccessMode"](a03),a04["systemPromptBuilder"]?.["updateConfig"]?.({'directoryAccessMode':a03}),hr['info']("[OpenAiApiAdapter] updateDirectoryAccessMode "+a02+':\\x20'+a03);return !0x0;}`,
    '/* shine-dir-access-oai-hot */',
    'OpenAiApiAdapter.updateDirectoryAccessMode sync systemPromptBuilder'
  );

  // 9. T2e glob/grep descriptions: align with 3-tier access scope
  next = replaceOnce(
    next,
    `When path is omitted, the search spans all accessible roots. When path is provided, it must stay inside an accessible root.`,
    `When path is omitted, the search spans the primary workspace and configured roots. When path is provided, it must stay within the session's active directory access scope (workspace, user home in extended mode, or any non-system directory in full access mode).`,
    `stay within the session's active directory access scope (workspace, user home in extended mode, or any non-system directory in full access mode)`,
    'T2e glob description aligned with 3-tier access'
  );
  next = replaceOnce(
    next,
    `Optional absolute directory to search inside when pattern is relative. Defaults to searching all accessible roots, and must stay inside an accessible root when provided.`,
    `Optional absolute directory to search inside when pattern is relative. Defaults to searching the primary workspace and configured roots; when provided, must stay within the active directory access scope (including Desktop/user home in extended mode, or any non-system path in full access mode).`,
    `Optional absolute directory to search inside when pattern is relative. Defaults to searching the primary workspace`,
    'T2e glob path parameter aligned with 3-tier access'
  );
  next = replaceOnce(
    next,
    `path scopes the search and defaults to all accessible roots. When path is provided, it must stay inside an accessible root.`,
    `path scopes the search and defaults to the primary workspace and configured roots. When path is provided, it must stay within the session's active directory access scope (workspace, user home in extended mode, or any non-system directory in full access mode).`,
    `path scopes the search and defaults to the primary workspace and configured roots.`,
    'T2e grep description aligned with 3-tier access'
  );
  next = replaceOnce(
    next,
    `Optional absolute file or directory path to search. Defaults to searching all accessible roots, and must stay inside an accessible root when provided.`,
    `Optional absolute file or directory path to search. Defaults to searching the primary workspace and configured roots; when provided, must stay within the active directory access scope (including Desktop/user home in extended mode, or any non-system path in full access mode).`,
    `Optional absolute file or directory path to search. Defaults to searching the primary workspace`,
    'T2e grep path parameter aligned with 3-tier access'
  );

  // 10. ClaudeSdkAdapter.startSession: inject user home/Desktop into additionalDirectories & append access hint
  next = replaceOnce(
    next,
    `const a0h=a03["additionalDirectories"]?.['map'](a0s=>this["normalizeWorkingDir"](a0s))["filter"](Boolean),`,
    `/* shine-dir-access-claude-dirs */const a0h=require("./extensions/directory-access.cjs").resolveClaudeAdditionalDirectories({workingDirectory:a06,additionalDirectories:a03["additionalDirectories"],directoryAccessMode:a03["directoryAccessMode"],normalizeDir:a0s=>this["normalizeWorkingDir"](a0s)}),`,
    '/* shine-dir-access-claude-dirs */',
    'ClaudeSdkAdapter resolve additionalDirectories for extended/full'
  );
  next = replaceOnce(
    next,
    `this["applySystemPromptToOptions"](a0j,a03["systemPrompt"]),`,
    `/* shine-dir-access-claude-sp */this["applySystemPromptToOptions"](a0j,require("./extensions/directory-access.cjs").appendDirectoryAccessToSystemPrompt(a03["systemPrompt"],{directoryAccessMode:a03["directoryAccessMode"]})),`,
    '/* shine-dir-access-claude-sp */',
    'ClaudeSdkAdapter append directoryAccessMode hint to systemPrompt'
  );

  next = replaceOnce(
    next,
    `/* shine-dir-access-claude-sp */this["applySystemPromptToOptions"](a0j,require("./extensions/directory-access.cjs").appendDirectoryAccessToSystemPrompt(a03["systemPrompt"],{directoryAccessMode:a03["directoryAccessMode"]})),`,
    `/* shine-dir-access-claude-sp *//* shine-dir-access-claude-sp-preset */this["applySystemPromptToOptions"](a0j,require("./extensions/directory-access.cjs").appendDirectoryAccessToSystemPrompt(a03["systemPrompt"],{directoryAccessMode:a03["directoryAccessMode"],adapterType:"claude-sdk"})),`,
    '/* shine-dir-access-claude-sp-preset */',
    'ClaudeSdkAdapter preserve claude_code preset when appending directoryAccessMode'
  );

  // 11. SessionManagerV2._createSession: append directoryAccessMode hint for CLI adapters (Codex/Gemini/OpenCode/Kimi)
  next = replaceOnce(
    next,
    `'systemPrompt':a0r["systemPrompt"],'mcpConfigPath':a03["mcpConfigPath"],`,
    `/* shine-dir-access-cli-sp */'systemPrompt':("openai-api"===a09["adapterType"]||"web-llm"===a09["adapterType"])?a0r["systemPrompt"]:require("./extensions/directory-access.cjs").appendDirectoryAccessToSystemPrompt(a0r["systemPrompt"],{directoryAccessMode:a03["directoryAccessMode"]}),'mcpConfigPath':a03["mcpConfigPath"],`,
    '/* shine-dir-access-cli-sp */',
    'SessionManagerV2 append directoryAccessMode note for CLI adapters'
  );
  next = replaceOnce(
    next,
    `/* shine-dir-access-cli-sp */'systemPrompt':("openai-api"===a09["adapterType"]||"web-llm"===a09["adapterType"])?a0r["systemPrompt"]:require("./extensions/directory-access.cjs").appendDirectoryAccessToSystemPrompt(a0r["systemPrompt"],{directoryAccessMode:a03["directoryAccessMode"]}),'mcpConfigPath':a03["mcpConfigPath"],`,
    `/* shine-dir-access-cli-sp *//* shine-dir-access-cli-sp-preset */'systemPrompt':("openai-api"===a09["adapterType"]||"web-llm"===a09["adapterType"])?a0r["systemPrompt"]:require("./extensions/directory-access.cjs").appendDirectoryAccessToSystemPrompt(a0r["systemPrompt"],{directoryAccessMode:a03["directoryAccessMode"],adapterType:a09["adapterType"]}),'mcpConfigPath':a03["mcpConfigPath"],`,
    '/* shine-dir-access-cli-sp-preset */',
    'SessionManagerV2 forward adapterType when appending directoryAccessMode'
  );
  next = replaceOnce(
    next,
    `/* shine-dir-access-cli-sp *//* shine-dir-access-cli-sp-preset */'systemPrompt':("openai-api"===a09["adapterType"]||"web-llm"===a09["adapterType"])?a0r["systemPrompt"]:require("./extensions/directory-access.cjs").appendDirectoryAccessToSystemPrompt(a0r["systemPrompt"],{directoryAccessMode:a03["directoryAccessMode"],adapterType:a09["adapterType"]}),'mcpConfigPath':a03["mcpConfigPath"],`,
    `/* shine-dir-access-cli-sp *//* shine-dir-access-cli-sp-preset *//* shine-dir-access-cli-sp-provider */'systemPrompt':("openai-api"===a09["adapterType"]||"web-llm"===a09["adapterType"])?a0r["systemPrompt"]:require("./extensions/directory-access.cjs").appendDirectoryAccessToSystemPrompt(a0r["systemPrompt"],{directoryAccessMode:a03["directoryAccessMode"],adapterType:a09["adapterType"],providerId:a09["id"]}),'mcpConfigPath':a03["mcpConfigPath"],`,
    '/* shine-dir-access-cli-sp-provider */',
    'SessionManagerV2 forward providerId so built-in claude-code preserves claude_code preset'
  );

  // 12. SessionManagerV2.updateSessionDirectoryAccessMode: honest effectiveImmediately / requiresRestart reporting
  next = replaceOnce(
    next,
    `let a0b=!0x0;if(a05&&a09){const a0c=this["resolveAdapter"](a09);if("updateDirectoryAccessMode"in a0c&&"function"==typeof a0c["updateDirectoryAccessMode"])try{a0c["updateDirectoryAccessMode"](a02,a03);}catch(a0d){console["warn"]("[SessionManagerV2] adapter.updateDirectoryAccessMode failed:",a0d),a0b=!0x1;}}return{'success':!0x0,'directoryAccessMode':a03,'effectiveImmediately':a0b,'requiresRestart':!a0b,'providerId':a09?.['id']||a08["providerId"]||a06?.["providerId"],'adapterType':a0a,'message':a0b?"目录权限已热更新：文件面板与工具路径校验立即按新范围生效；已派发的子 Agent 沿用原权限":"目录权限已保存；当前适配器需重启会话后完全生效"};`,
    `/* shine-dir-access-hot-status */let a0b=!a05;if(a05&&a09){const a0c=this["resolveAdapter"](a09);if("updateDirectoryAccessMode"in a0c&&"function"==typeof a0c["updateDirectoryAccessMode"])try{a0b=!0x1!==a0c["updateDirectoryAccessMode"](a02,a03);}catch(a0d){console["warn"]("[SessionManagerV2] adapter.updateDirectoryAccessMode failed:",a0d),a0b=!0x1;}else a0b=!0x1;}return{'success':!0x0,'directoryAccessMode':a03,'effectiveImmediately':a0b,'requiresRestart':!a0b,'providerId':a09?.['id']||a08["providerId"]||a06?.["providerId"],'adapterType':a0a,'message':a0b?"目录权限已热更新：文件面板、系统提示词与工具路径校验立即按新范围生效；已派发的子 Agent 沿用原权限":"目录权限已保存（文件面板与权限门禁已按新范围生效；当前 CLI/SDK 适配器需重启或新建会话后完全同步系统提示词与进程范围）"};`,
    '/* shine-dir-access-hot-status */',
    'SessionManagerV2 honest hot-update status reporting'
  );

  // 13. Read-only ShineAI installed skills directory allowlist across RZe / read_file / glob / grep / Kimi-ACP:
  //     allows read-only tools to read invoked skill references/*.md even in `workspace` mode while keeping
  //     write/edit/delete strictly confined to workspace roots.
  next = replaceOnce(
    next,
    `async["assertPathAllowed"](a02,a03="file_path"){const g3H=a7z,`,
    `/* shine-dir-access-skill-ro-sig */async["assertPathAllowed"](a02,a03="file_path",__accessOpts){const g3H=a7z,`,
    '/* shine-dir-access-skill-ro-sig */',
    'RZe.assertPathAllowed accept optional accessOpts'
  );
  next = replaceOnce(
    next,
    `/* shine-dir-access-rze */const __da=require("./extensions/directory-access.cjs"),__daRes=__da.checkPathAccess(a04,{workspaceRoot:this["configuredRoots"][0x0],additionalDirectories:this["configuredRoots"].slice(0x1),directoryAccessMode:this["directoryAccessMode"]});`,
    `/* shine-dir-access-rze *//* shine-dir-access-skill-ro-rze */const __da=require("./extensions/directory-access.cjs"),__daRes=__da.checkPathAccess(a04,{workspaceRoot:this["configuredRoots"][0x0],additionalDirectories:this["configuredRoots"].slice(0x1),directoryAccessMode:this["directoryAccessMode"],access:__accessOpts?.access});`,
    '/* shine-dir-access-skill-ro-rze */',
    'RZe.assertPathAllowed forward read-only access mode for ShineAI skills allowlist'
  );
  next = replaceOnce(
    next,
    `/* shine-harness-v3-read-offload */const __rawReadPath=a02["file_path"]??a02["filePath"]??a02["path"],a03=require("./extensions/tool-output-offload.cjs").isInsideOffloadRoot(__rawReadPath)?a["resolve"](__rawReadPath):await this["pathGuard"]["assertPathAllowed"](__rawReadPath),`,
    `/* shine-harness-v3-read-offload *//* shine-dir-access-skill-ro-read */const __rawReadPath=a02["file_path"]??a02["filePath"]??a02["path"],a03=require("./extensions/tool-output-offload.cjs").isInsideOffloadRoot(__rawReadPath)?a["resolve"](__rawReadPath):await this["pathGuard"]["assertPathAllowed"](__rawReadPath,"file_path",{access:"read"}),`,
    '/* shine-dir-access-skill-ro-read */',
    'a4e read_file pass read-only access flag to PathGuard'
  );
  next = replaceOnce(
    next,
    `/* shine-dir-access-glob */const gdp=a7z,__da=require("./extensions/directory-access.cjs"),__opts={workspaceRoot:a03[0x0],additionalDirectories:a03.slice(0x1),directoryAccessMode:this["fullAccess"]},`,
    `/* shine-dir-access-glob *//* shine-dir-access-skill-ro-glob */const gdp=a7z,__da=require("./extensions/directory-access.cjs"),__opts={workspaceRoot:a03[0x0],additionalDirectories:a03.slice(0x1),directoryAccessMode:this["fullAccess"],access:"read"},`,
    '/* shine-dir-access-skill-ro-glob */',
    'L2e glob pass read-only access flag for ShineAI skills allowlist'
  );
  next = replaceOnce(
    next,
    `/* shine-dir-access-grep */const gdG=a7z,__da=require("./extensions/directory-access.cjs"),__r=__da.checkPathAccess(a02,{workspaceRoot:a03[0x0],additionalDirectories:a03.slice(0x1),directoryAccessMode:this["fullAccess"]});`,
    `/* shine-dir-access-grep *//* shine-dir-access-skill-ro-grep */const gdG=a7z,__da=require("./extensions/directory-access.cjs"),__r=__da.checkPathAccess(a02,{workspaceRoot:a03[0x0],additionalDirectories:a03.slice(0x1),directoryAccessMode:this["fullAccess"],access:"read"});`,
    '/* shine-dir-access-skill-ro-grep */',
    'V2e grep pass read-only access flag for ShineAI skills allowlist'
  );
  next = replaceOnce(
    next,
    `async function GZe(a02,a03){const g3X=a7z,`,
    `/* shine-dir-access-skill-ro-gze-sig */async function GZe(a02,a03,__accessOpts){const g3X=a7z,`,
    '/* shine-dir-access-skill-ro-gze-sig */',
    'GZe accept optional accessOpts'
  );
  next = replaceOnce(
    next,
    `/* shine-dir-access-gze */return new RZe({'workspaceRoot':a03["workingDirectory"],'allowedRoots':a03["additionalDirectories"]??[],'directoryAccessMode':a03["directoryAccessMode"]})["assertPathAllowed"](a04,'path');`,
    `/* shine-dir-access-gze *//* shine-dir-access-skill-ro-gze */return new RZe({'workspaceRoot':a03["workingDirectory"],'allowedRoots':a03["additionalDirectories"]??[],'directoryAccessMode':a03["directoryAccessMode"]})["assertPathAllowed"](a04,'path',__accessOpts);`,
    '/* shine-dir-access-skill-ro-gze */',
    'GZe forward accessOpts to RZe'
  );
  next = replaceOnce(
    next,
    `async["handleFsReadTextFile"](a02,a03,a04){const g4p=a7z,a05=this["sessions"]["get"](a02);if(a05)try{const a06=await GZe(a04,a05["config"]),`,
    `/* shine-dir-access-skill-ro-acp-read */async["handleFsReadTextFile"](a02,a03,a04){const g4p=a7z,a05=this["sessions"]["get"](a02);if(a05)try{const a06=await GZe(a04,a05["config"],{access:"read"}),`,
    '/* shine-dir-access-skill-ro-acp-read */',
    'Kimi/ACP handleFsReadTextFile pass read-only access flag to GZe'
  );

  return { source: next, changed: next !== source };
}

export function patchDirectoryAccessFiles() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainPath = path.join(root, 'src/main/index.js');
  const res = patchDirectoryAccessMain(fs.readFileSync(mainPath, 'utf8'));
  if (res.changed) fs.writeFileSync(mainPath, res.source, 'utf8');
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchDirectoryAccessFiles() ? 'Patched directory access across adapters' : 'Directory access patch already applied');
}
