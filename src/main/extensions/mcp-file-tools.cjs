'use strict';

// Canonical built-in tools exposed by ShineAI's AgentMCPServer.
// Upstream 1.0.6 left legacy `spectrai_*` names in PROTOTYPE_MCP_FILE_WRITE_TOOLS,
// direct-exposure allowlists, create/delete/butler tool definitions, and delete
// dispatch, causing `shineai_*` calls to miss local handlers or fall through with
// `Error: Unknown method`. Keep both canonical and legacy names recognized and
// normalize legacy calls onto the canonical `shineai_*` names.

const CANONICAL_FILE_WRITE_TOOLS = Object.freeze([
  'shineai_edit_file',
  'shineai_write_file',
  'shineai_create_file',
  'shineai_delete_file',
  'office_generate',
]);

const CANONICAL_BUTLER_TOOLS = Object.freeze([
  'shineai_capabilities',
  'shineai_invoke',
]);

const CANONICAL_DIRECT_BUILTIN_TOOLS = Object.freeze([
  'shineai_edit_file',
  'shineai_write_file',
  'shineai_create_file',
  'shineai_delete_file',
  'shineai_capabilities',
  'shineai_invoke',
]);

const LEGACY_FILE_TOOL_ALIASES = Object.freeze({
  spectrai_edit_file: 'shineai_edit_file',
  spectrai_write_file: 'shineai_write_file',
  spectrai_create_file: 'shineai_create_file',
  spectrai_delete_file: 'shineai_delete_file',
});

const LEGACY_BUTLER_TOOL_ALIASES = Object.freeze({
  spectrai_capabilities: 'shineai_capabilities',
  spectrai_invoke: 'shineai_invoke',
});

const LEGACY_BUILTIN_TOOL_ALIASES = Object.freeze({
  ...LEGACY_FILE_TOOL_ALIASES,
  ...LEGACY_BUTLER_TOOL_ALIASES,
});

function normalizeBuiltinFileToolName(toolName) {
  if (typeof toolName !== 'string') return toolName;
  return Object.prototype.hasOwnProperty.call(LEGACY_FILE_TOOL_ALIASES, toolName)
    ? LEGACY_FILE_TOOL_ALIASES[toolName]
    : toolName;
}

function normalizeBuiltinToolName(toolName) {
  if (typeof toolName !== 'string') return toolName;
  return Object.prototype.hasOwnProperty.call(LEGACY_BUILTIN_TOOL_ALIASES, toolName)
    ? LEGACY_BUILTIN_TOOL_ALIASES[toolName]
    : toolName;
}

function mergeFileWriteTools(existing = []) {
  const merged = new Set(Array.isArray(existing) ? existing : []);
  for (const name of CANONICAL_FILE_WRITE_TOOLS) merged.add(name);
  for (const legacy of Object.keys(LEGACY_FILE_TOOL_ALIASES)) merged.add(legacy);
  return Array.from(merged);
}

function mergeDirectBuiltinTools(existing = []) {
  const merged = new Set(Array.isArray(existing) ? existing : []);
  for (const name of CANONICAL_DIRECT_BUILTIN_TOOLS) merged.add(name);
  for (const legacy of Object.keys(LEGACY_BUILTIN_TOOL_ALIASES)) merged.add(legacy);
  return Array.from(merged);
}

module.exports = {
  CANONICAL_FILE_WRITE_TOOLS,
  CANONICAL_BUTLER_TOOLS,
  CANONICAL_DIRECT_BUILTIN_TOOLS,
  LEGACY_FILE_TOOL_ALIASES,
  LEGACY_BUTLER_TOOL_ALIASES,
  LEGACY_BUILTIN_TOOL_ALIASES,
  normalizeBuiltinFileToolName,
  normalizeBuiltinToolName,
  mergeFileWriteTools,
  mergeDirectBuiltinTools,
};
