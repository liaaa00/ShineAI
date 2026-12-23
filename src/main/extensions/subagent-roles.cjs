'use strict';

// Sub-agent role specialization, hard protocol tool pruning, lightweight in-process
// execution detection, and fast-tier model scoring (Claude Code / OpenCode / Cline pattern).
//
// Roles:
// - `explore`: Read-only codebase/log/doc scout. Hard-prunes all write/shell/delegation/
//   discovery tools at the protocol schema level, disables git worktree creation, skips
//   spawning an AgentMCPServer subprocess for OpenAI-API children (pure in-process), and
//   routes to a fast/cheap model tier within the user's checked dispatch pool.
// - `verify`: Read + shell verification / QA / audit worker. Hard-prunes file write tools
//   and cold-start discovery tools; disables worktree unless explicitly requested.
// - `coder` (default): Full coding/execution worker. Hard-prunes cold-start discovery
//   clutter (`search_skills`, `list_mcp_servers`, `search_mcp_tools`, `install_*`, etc.)
//   unless explicitly requested via `allowMcp` / `allowSkills` / prompt cues / bindings.

const MCP_PREFIXES = ['mcp__shineai-agent__', 'mcp_shineai-agent_'];

function withMcpPrefixes(names) {
  const out = [];
  for (const name of names) {
    out.push(name);
    for (const prefix of MCP_PREFIXES) {
      out.push(`${prefix}${name}`);
    }
  }
  return out;
}

const WRITE_TOOLS = [
  'write_file',
  'edit_file',
  'apply_patch',
  'Write',
  'Edit',
  'NotebookEdit',
  'fileChange',
  ...withMcpPrefixes([
    'shineai_write_file',
    'shineai_edit_file',
    'shineai_create_file',
    'shineai_delete_file',
    'office_generate',
  ]),
];

const SHELL_TOOLS = ['bash', 'Bash', 'shell', 'localShellCall', 'run_command'];

const DELEGATION_TOOLS = [
  'Task',
  'Agent',
  ...withMcpPrefixes([
    'enter_worktree',
    'spawn_subagent',
    'spawn_agent',
    'create_standalone_session',
    'create_team_definition',
    'start_team',
  ]),
];

const SKILL_DISCOVERY_TOOLS = withMcpPrefixes([
  'search_skills',
  'invoke_skill',
  'install_skill',
  'install_plugin',
  'analyze_skill_repo',
  'create_learned_skill',
]);

const MCP_DISCOVERY_TOOLS = withMcpPrefixes([
  'list_mcp_servers',
  'search_mcp_tools',
  'list_providers',
]);

const MCP_EXEC_TOOLS = withMcpPrefixes([
  'call_mcp_tool',
]);

const ROLE_ALIASES = new Map([
  ['explore', 'explore'],
  ['explorer', 'explore'],
  ['research', 'explore'],
  ['researcher', 'explore'],
  ['scout', 'explore'],
  ['readonly', 'explore'],
  ['read-only', 'explore'],
  ['read_only', 'explore'],
  ['inspect', 'explore'],
  ['plan', 'explore'],
  ['verify', 'verify'],
  ['verifier', 'verify'],
  ['test', 'verify'],
  ['tester', 'verify'],
  ['qa', 'verify'],
  ['review', 'verify'],
  ['reviewer', 'verify'],
  ['audit', 'verify'],
  ['coder', 'coder'],
  ['code', 'coder'],
  ['act', 'coder'],
  ['worker', 'coder'],
  ['implement', 'coder'],
  ['build', 'coder'],
  ['general', 'coder'],
]);

const MCP_PROMPT_CUE_RE = /\b(mcp|browser_[a-z0-9_]+|shineai-claw|playwright|puppeteer|chrome|cdp|sql|postgres|mysql|sqlite|ssh|dingtalk|feishu|lark)\b|浏览器|网页截图|飞书|钉钉|数据库/i;
const SKILL_PROMPT_CUE_RE = /\b(invoke_skill|search_skills|skill\.md)\b|调用.*技能|使用.*skill/i;

function normalizeSubagentRole(rawRole) {
  if (typeof rawRole !== 'string') return 'coder';
  const key = rawRole.trim().toLowerCase();
  return ROLE_ALIASES.get(key) || 'coder';
}

function shouldKeepMcpForChild(options = {}) {
  if (options.allowMcp === true) return true;
  if (Array.isArray(options.mcpBindings) && options.mcpBindings.length > 0) return true;
  if (typeof options.prompt === 'string' && MCP_PROMPT_CUE_RE.test(options.prompt)) return true;
  return false;
}

function shouldKeepSkillsForChild(options = {}) {
  if (options.allowSkills === true) return true;
  if (Array.isArray(options.skillBindings) && options.skillBindings.length > 0) return true;
  if (typeof options.prompt === 'string' && SKILL_PROMPT_CUE_RE.test(options.prompt)) return true;
  return false;
}

function uniqueMerge(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        out.push(trimmed);
      }
    }
  }
  return out;
}

/**
 * Resolves hard protocol pruning, worktree, in-process bridge skip, and model tier
 * for a spawned child agent.
 *
 * @param {object} options - spawn_agent options (mutated safely via returned profile)
 * @param {object} [context] - { canRecurse?: boolean }
 */
function resolveSubagentRoleProfile(options = {}, context = {}) {
  const role = normalizeSubagentRole(options.role);
  const keepMcp = shouldKeepMcpForChild(options);
  const keepSkills = shouldKeepSkillsForChild(options);
  const canRecurse = Boolean(context.canRecurse);
  const existingDisallowed = Array.isArray(options.disallowedTools) ? options.disallowedTools : [];

  const extraDisallowed = [];
  if (!keepSkills) {
    extraDisallowed.push(...SKILL_DISCOVERY_TOOLS);
  }
  if (!keepMcp) {
    extraDisallowed.push(...MCP_DISCOVERY_TOOLS);
  }

  let worktreeEnabled = options.worktreeEnabled;
  let modelTier = 'default';
  let skipOpenAiMcpBridge = false;

  if (role === 'explore') {
    extraDisallowed.push(...WRITE_TOOLS, ...SHELL_TOOLS, ...DELEGATION_TOOLS);
    if (!keepMcp) extraDisallowed.push(...MCP_EXEC_TOOLS);
    worktreeEnabled = false;
    modelTier = 'fast';
    // Pure in-process OpenAI execution when no external MCP / skills / recursion are needed!
    skipOpenAiMcpBridge = !keepMcp && !keepSkills;
  } else if (role === 'verify') {
    extraDisallowed.push(...WRITE_TOOLS);
    if (!canRecurse) extraDisallowed.push(...DELEGATION_TOOLS);
    if (!keepMcp && !canRecurse) extraDisallowed.push(...MCP_EXEC_TOOLS);
    if (worktreeEnabled === undefined) worktreeEnabled = false;
    modelTier = 'fast';
    skipOpenAiMcpBridge = !keepMcp && !keepSkills && !canRecurse;
  } else {
    // coder: keep full coding tools; only block cold-start discovery clutter unless requested.
    // Never prune spawn_agent or call_mcp_tool when recursive delegation is allowed.
    if (!keepMcp && !canRecurse) {
      extraDisallowed.push(...MCP_EXEC_TOOLS);
    }
    // Skip heavy in-process AgentMCPServer sidecar for OpenAI coders when no MCP/skills/recursion are needed.
    skipOpenAiMcpBridge = !keepMcp && !keepSkills && !canRecurse;
  }

  const disallowedTools = uniqueMerge(existingDisallowed, extraDisallowed);
  // Sentinel `['__none__']` tells `mT()` in MCPConfig to mount zero external MCP servers
  // when the child does not need external MCPs and has no explicit mcpBindings.
  const disableExternalMcps = !keepMcp && !(Array.isArray(options.mcpBindings) && options.mcpBindings.length > 0);

  return {
    role,
    disallowedTools,
    worktreeEnabled,
    modelTier,
    skipOpenAiMcpBridge,
    disableExternalMcps,
    keepMcp,
    keepSkills,
  };
}

/**
 * Scores how suitable a model ID is for the `'fast'` sub-agent tier (explore/verify).
 * Higher positive score = better fast/cheap match; 0 = not a fast-tier model.
 */
function scoreFastModel(modelId) {
  const id = String(modelId || '').trim().toLowerCase();
  if (!id) return 0;
  // Never classify heavy flagship/reasoning models as fast-tier.
  if (/(?:^|[-_/.:])(opus|o1|o3|reasoner|r1|max|ultra|pro-max|thinking)(?:$|[-_/.:])/.test(id)) {
    return 0;
  }
  if (/(?:^|[-_/.:])(flash-lite|nano|haiku|mini-fast)(?:$|[-_/.:])/.test(id)) return 100;
  if (/(?:^|[-_/.:])(flash|mini|fast|lite|air|turbo|small|spark)(?:$|[-_/.:])/.test(id)) return 85;
  if (/deepseek[-_.]?chat|deepseek[-_.]?v3(?!.*reasoner)/.test(id)) return 70;
  if (/qwen[\w.-]*(?:turbo|flash|7b|14b|32b)/.test(id)) return 75;
  if (/glm[\w.-]*(?:flash|air)/.test(id)) return 80;
  if (/minimax[\w.-]*(?:fast|lightning|flash|air)/.test(id)) return 80;
  return 0;
}

function pickFastModelFromList(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  let best = null;
  let bestScore = 0;
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const model = raw.trim();
    if (!model) continue;
    const score = scoreFastModel(model);
    if (score > bestScore) {
      bestScore = score;
      best = model;
    }
  }
  return best;
}

module.exports = {
  WRITE_TOOLS,
  SHELL_TOOLS,
  DELEGATION_TOOLS,
  SKILL_DISCOVERY_TOOLS,
  MCP_DISCOVERY_TOOLS,
  MCP_EXEC_TOOLS,
  normalizeSubagentRole,
  shouldKeepMcpForChild,
  shouldKeepSkillsForChild,
  resolveSubagentRoleProfile,
  scoreFastModel,
  pickFastModelFromList,
};
