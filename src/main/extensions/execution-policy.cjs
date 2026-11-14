'use strict';
const modes = new Set(['manual', 'balanced', 'full_auto']);
function permission(config = {}) {
  const mode = modes.has(config.permissionMode) ? config.permissionMode : config.autoAccept === false ? 'manual' : 'full_auto';
  return { permissionMode: mode, autoAccept: mode === 'full_auto' };
}
function runtimePermission(adapter, id, autoAccept, fallback) {
  const config = adapter.sessionManager?.getSession(id)?.config || adapter.sessionConfigs?.get(id);
  return permission(config || { permissionMode: fallback, autoAccept }).permissionMode;
}
function skillRecord(database, command) {
  return database.getSkill?.('dir:' + command) || database.getAllSkills?.().find(skill=>String(skill.slashCommand||'').replace(/^\//,'')===command) || database.getSkillByCommand(command);
}
function skillEnabled(database, command) {
  const stored = skillRecord(database, command);
  return !stored || (stored.isEnabled !== false && stored.isEnabled !== 0);
}
function directorySkill(gateway, command) {
  return skillEnabled(gateway.database, command) ? gateway.dirSkillCache.get(command) : undefined;
}
function verdict(decision,reason) {
  return {hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:decision,...(reason?{permissionDecisionReason:reason}:{})}};
}
// "ask" gets exactly one user-confirmation round through the approval channel.
// A missing consumer, a timeout, a cancellation or a throw all come back as
// deny: there is no path from ask to allow without an explicit reply.
async function confirm(adapter,id,input,reason) {
  try {
    const approvals=require('./approval-request.cjs');
    const toolName=String(input.tool_name||'');
    if (approvals.granted(id,toolName)) return verdict('allow');
    const answer=await approvals.emit(adapter,{sessionKey:id,toolName,toolInput:input.tool_input || {},decision:'ask',reason});
    if (answer.decision==='allow-once'||answer.decision==='allow-session-tool') return verdict('allow');
    return verdict('deny',answer.reason||reason);
  } catch (error) {
    return verdict('deny','approval failed: '+((error&&error.message)||String(error)));
  }
}
function permissionHook(adapter, id, config) {
  const check=adapter.createPermissionHandler(id,config.autoAccept,config.sessionMode,config.permissionMode,config.disallowedTools,config.planModeEnabled);
  return {matcher:'.*',hooks:[async input=>{
    // The snapshot barrier stays outside the gate: a cancelled turn must still
    // fail loudly instead of being reduced to a permission denial.
    await require('./turn-snapshot.cjs').beforeTool(id,input.tool_name);
    // Interactive questions and plan approval keep their dedicated SDK callbacks.
    if (['AskUserQuestion','ExitPlanMode'].includes(input.tool_name)) return {continue:true};
    const decision=await require('./tool-gate-policy.cjs').evaluate(()=>check(input.tool_name,input.tool_input || {}));
    if (decision.allow) return verdict('allow');
    if (decision.decision==='ask') return confirm(adapter,id,input,decision.reason);
    return verdict('deny',decision.reason);
  }]};
}
module.exports = { permission, runtimePermission, skillRecord, skillEnabled, directorySkill, permissionHook };
