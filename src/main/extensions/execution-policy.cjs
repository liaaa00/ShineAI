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
async function confirm(adapter,id,input,reason,workspaceRoot) {
  try {
    const approvals=require('./approval-request.cjs');
    const policy=require('./tool-gate-policy.cjs');
    const toolName=String(input.tool_name||'');
    const toolInput=input.tool_input || {};
    const highRisk=typeof policy.isHighRiskAsk==='function' && policy.isHighRiskAsk(toolName,toolInput,workspaceRoot);
    if (!highRisk && approvals.granted(id,toolName)) return verdict('allow');
    const answer=await approvals.emit(adapter,{sessionKey:id,toolName,toolInput,decision:'ask',reason});
    if (answer.decision==='allow-once'||answer.decision==='allow-session-tool') return verdict('allow');
    return verdict('deny',answer.reason||reason);
  } catch (error) {
    return verdict('deny','approval failed: '+((error&&error.message)||String(error)));
  }
}
// 会话的工作目录：写入判定的边界。拿不到就返回空串（等于"工作区外"，照旧 ask）。
function sessionWorkspace(adapter, id) {
  try {
    const session = adapter.sessionManager?.getSession?.(id) || adapter.sessionConfigs?.get?.(id);
    return session?.workingDirectory || session?.config?.workingDirectory || '';
  } catch {
    return '';
  }
}
function permissionHook(adapter, id, config) {
  const check=adapter.createPermissionHandler(id,config.autoAccept,config.sessionMode,config.permissionMode,config.disallowedTools,config.planModeEnabled);
  return {matcher:'.*',hooks:[async input=>{
    // The snapshot barrier stays outside the gate: a cancelled turn must still
    // fail loudly instead of being reduced to a permission denial.
    await require('./turn-snapshot.cjs').beforeTool(id,input.tool_name);
    // Also capture a shadow checkpoint for Claude SDK mutating tools so the File Backup UI works across adapters.
    try {
      const ws = sessionWorkspace(adapter, id);
      if (ws) {
        const turnCount = adapter.sessionManager?.getSession?.(id)?.messages?.filter?.((m) => m?.role === 'user')?.length || 0;
        await require('./shadow-checkpoint.cjs').captureBeforeMutation({
          sessionId: id,
          workspaceRoot: ws,
          turnKey: `claude:${turnCount}`,
          toolNames: [String(input.tool_name || '')],
        });
      }
    } catch {}
    // Interactive questions and plan approval keep their dedicated SDK callbacks.
    if (['AskUserQuestion','ExitPlanMode'].includes(input.tool_name)) return {continue:true};
    const policy=require('./tool-gate-policy.cjs');
    // 规则表与 SDK 的判定一起聚合（deny > ask > grant）。
    // 全自动模式下不额外弹 ask 确认，但宿主进程保护与系统级不可逆破坏拦截始终生效。
    const toolInputObj = input.tool_input || {};
    if (typeof toolInputObj.command === 'string' && toolInputObj.command.trim()) {
      try {
        require('./bash-command-guard.cjs').assertSafeBashCommand(toolInputObj.command);
      } catch (guardErr) {
        return verdict('deny', guardErr?.message || '命令被安全策略拦截');
      }
    }
    const hardDeny = typeof policy.checkSystemDestructive === 'function'
      ? policy.checkSystemDestructive(input.tool_name, toolInputObj)
      : null;
    if (hardDeny) return verdict('deny', hardDeny.reason);

    const liveMode=runtimePermission(adapter,id,config.autoAccept,config.permissionMode);
    const applyRules=liveMode!=='full_auto';
    const workspaceRoot=sessionWorkspace(adapter,id);
    const decision=await policy.evaluate(async ()=>{
      const sdk=await check(input.tool_name,toolInputObj);
      if(!applyRules) return sdk;
      const rule=policy.evaluateToolRuleWithOrientation({toolName:input.tool_name,toolInput:toolInputObj,workspaceRoot});
      return policy.aggregate([rule,sdk]);
    });
    if (decision.allow) return verdict('allow');
    if (decision.decision==='ask') return confirm(adapter,id,input,decision.reason,workspaceRoot);
    return verdict('deny',decision.reason);
  }]};
}
module.exports = { permission, runtimePermission, skillRecord, skillEnabled, directorySkill, permissionHook };
