import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Wires `src/main/extensions/system-prompt-hygiene.cjs` into the recovered main
// bundle while keeping all prior patch markers intact and idempotent:
// 1. Compact, conflict-free gP / kP / wP / OP / IP / PP / RP (and disable removed DP).
// 2. Host/adapter-aware prompt selection in rO() (lean child workers, clean web-llm,
//    drop removed mobile_file_delivery_prompt on main).
// 3. Gate agent_dispatch_hint (never in normal/off sessions) & deduplicate
//    non_claude_commentary for openai-api/web-llm in buildSystemPromptPayload().
// 4. Slim OpenAiApiAdapter SystemPromptBuilder (class i2e) + fix stale 120s timeout.

const M_GP = '/* shine-prompt-hygiene-gp */';
const M_KP = '/* shine-prompt-hygiene-kp */';
const M_WP = '/* shine-prompt-hygiene-wp */';
const M_OP = '/* shine-prompt-hygiene-op */';
const M_IP = '/* shine-prompt-hygiene-ip */';
const M_PP = '/* shine-prompt-hygiene-pp */';
const M_RP = '/* shine-prompt-hygiene-rp */';
const M_DP = '/* shine-prompt-hygiene-dp */';
const M_RO = '/* shine-prompt-hygiene-ro */';
const M_RO_ROLE = '/* shine-prompt-hygiene-ro-role */';
const M_PAYLOAD_COMM = '/* shine-prompt-hygiene-comm */';
const M_PAYLOAD_HINT = '/* shine-prompt-hygiene-hint */';
const M_I2E = '/* shine-prompt-hygiene-i2e */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  if (source.indexOf(from) === -1 || source.indexOf(from) !== source.lastIndexOf(from)) {
    throw new Error(`System prompt hygiene anchor changed: ${label}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

export function patchSystemPromptHygieneMain(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      'function gP(a02="mcp__shineai-agent__",a03=!0x0,a04=Vi()){',
      `function gP(a02="mcp__shineai-agent__",a03=!0x0,a04=Vi(),a0c=!0x1){${M_GP}return require("./extensions/system-prompt-hygiene.cjs").buildCompactIdentityPrompt({toolPrefix:a02,allowShortFallback:a03,language:a04,isChild:!!a0c});`,
      M_GP,
      'gP compact identity prompt',
    ],
    [
      'function kP(a02,a03,a04=!0x1,a05="mcp__shineai-agent__",a06=!0x0,a07=!0x1){',
      `function kP(a02,a03,a04=!0x1,a05="mcp__shineai-agent__",a06=!0x0,a07=!0x1){${M_KP}return require("./extensions/system-prompt-hygiene.cjs").buildCompactSupervisorPrompt({toolPrefix:a05,allowShortFallback:a06,autoWorktree:a04,goalAnchor:a03,language:Vi()});`,
      M_KP,
      'kP compact supervisor prompt',
    ],
    [
      'function wP(a02,a03,a04=!0x1,a05=!0x1){',
      `function wP(a02,a03,a04=!0x1,a05=!0x1){${M_WP}return require("./extensions/system-prompt-hygiene.cjs").buildCompactSupervisorPrompt({toolPrefix:'',allowShortFallback:!0x0,autoWorktree:a04,goalAnchor:a03,language:Vi()});`,
      M_WP,
      'wP compact openai supervisor prompt',
    ],
    [
      'function OP(a02=Vi()){',
      `function OP(a02=Vi()){${M_OP}return require("./extensions/system-prompt-hygiene.cjs").buildCompactShellRules(a02);`,
      M_OP,
      'OP compact shell rules',
    ],
    [
      'function IP(a02){',
      `function IP(a02){${M_IP}const __opts=a02||{};return require("./extensions/system-prompt-hygiene.cjs").buildCompactFileOpsRules({toolPrefix:__opts.toolPrefix??"mcp__shineai-agent__",hasNativeFileTools:__opts.hasNativeFileTools??!0x0,language:__opts.language??Vi()});`,
      M_IP,
      'IP compact file ops rules',
    ],
    [
      'function PP(a02="mcp__shineai-agent__",a03=Vi()){',
      `function PP(a02="mcp__shineai-agent__",a03=Vi()){${M_PP}return require("./extensions/system-prompt-hygiene.cjs").buildCompactSkillCatalogPrompt(a02,a03);`,
      M_PP,
      'PP compact skill catalog prompt',
    ],
    [
      'function RP(a02,a03=\'\',a04=Vi()){',
      `function RP(a02,a03='',a04=Vi()){${M_RP}return require("./extensions/system-prompt-hygiene.cjs").buildCompactMcpFirstPrompt(a02,a03,a04,!0x1);`,
      M_RP,
      'RP compact external MCP prompt',
    ],
    [
      'function DP(a02=Vi()){',
      `function DP(a02=Vi()){${M_DP}return '';`,
      M_DP,
      'DP disable removed paired-phone mobile delivery prompt',
    ],
    [
      ':gP(a0c,!a0g);}(a02,a05),',
      `:gP(a0c,!a0g,Vi(),"child"===a03);}${M_RO_ROLE}(a02,a05),`,
      M_RO_ROLE,
      'rO pass isChild flag to gP',
    ],
    [
      'a0a=[];for(const a0b of tO[a03]){let a0c=\'\';try{a0c=a09[a0b]();}',
      `a0a=[];${M_RO}const __shineKeys=require("./extensions/system-prompt-hygiene.cjs").selectPromptKeysForHost(a03,a04,tO[a03]);for(const a0b of __shineKeys){let a0c='';try{a0c=a09[a0b]();}`,
      M_RO,
      'rO host and adapter prompt key filtering',
    ],
    [
      'const a09="claude-sdk"===a03["adapterType"]||"iflow-acp"===a03["adapterType"]||"mimo-acp"===a03["adapterType"]||"grok-acp"===a03["adapterType"]||"kimi-acp"===a03["adapterType"]?\'\':',
      `const a09=${M_PAYLOAD_COMM}!require("./extensions/system-prompt-hygiene.cjs").shouldInjectNonClaudeCommentary(a03["adapterType"])?'':`,
      M_PAYLOAD_COMM,
      'buildSystemPromptPayload deduplicate non_claude_commentary',
    ],
    [
      'const a0a=Boolean(a02["supervisorMode"]||a02["missionMode"]||a02["workflowBuilderMode"]||"prototype"===a02["sessionType"]),a0b=wE(a02)&&!a0a?',
      `const a0a=Boolean(a02["supervisorMode"]||a02["missionMode"]||a02["workflowBuilderMode"]||"prototype"===a02["sessionType"]),a0b=${M_PAYLOAD_HINT}require("./extensions/system-prompt-hygiene.cjs").shouldInjectAgentDispatchHint(a02)&&wE(a02)&&!a0a?`,
      M_PAYLOAD_HINT,
      'buildSystemPromptPayload gate agent_dispatch_hint on live collaborationMode',
    ],
    [
      '["build"](){const gbu=a7z,a02=this["getEnvironmentInfo"](),a03=n2e(this["config"]["workingDirectory"]),a04=this["buildAdditionalRootsSection"](a03);',
      `["build"](){${M_I2E}const gbu=a7z,a02=this["getEnvironmentInfo"](),a03=n2e(this["config"]["workingDirectory"]),a04=this["buildAdditionalRootsSection"](a03);return require("./extensions/system-prompt-hygiene.cjs").buildSlimOpenAiBasePrompt({workingDirectory:a03,additionalRootsSection:a04,envInfo:a02,userSystemPrompt:this["config"]["userSystemPrompt"]});`,
      M_I2E,
      'class i2e slim OpenAI base system prompt',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchSystemPromptHygiene() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mainPath = path.join(root, 'src/main/index.js');
  const res = patchSystemPromptHygieneMain(fs.readFileSync(mainPath, 'utf8'));
  if (res.changed) fs.writeFileSync(mainPath, res.source);
  return res.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchSystemPromptHygiene() ? 'patched system prompt hygiene' : 'already patched');
}
