'use strict';
const { inspectToolCallGuardrails } = require('./quality-guardrails.cjs');
const approvals = require('./approval-request.cjs');
const policy = require('./tool-gate-policy.cjs');
const turnSnapshot = require('./turn-snapshot.cjs');
const bashCommandGuard = require('./bash-command-guard.cjs');
const shadowCheckpoint = require('./shadow-checkpoint.cjs');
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
async function confirm(adapter,id,input,reason,workspaceRoot,scopeOptions) {
  try {
    const toolName=String(input.tool_name||'');
    const toolInput=input.tool_input || {};
    const highRisk=typeof policy.isHighRiskAsk==='function' && policy.isHighRiskAsk(toolName,toolInput,workspaceRoot,scopeOptions);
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
function sessionDirectoryAccess(adapter, id, fallbackConfig = {}) {
  try {
    const session = adapter.sessionManager?.getSession?.(id);
    const liveCfg = session?.config || adapter.sessionConfigs?.get?.(id) || fallbackConfig || {};
    return {
      directoryAccessMode: liveCfg.directoryAccessMode || fallbackConfig?.directoryAccessMode || 'workspace',
      additionalDirectories: Array.isArray(liveCfg.additionalDirectories)
        ? liveCfg.additionalDirectories
        : (Array.isArray(fallbackConfig?.additionalDirectories) ? fallbackConfig.additionalDirectories : []),
    };
  } catch {
    return {
      directoryAccessMode: fallbackConfig?.directoryAccessMode || 'workspace',
      additionalDirectories: Array.isArray(fallbackConfig?.additionalDirectories) ? fallbackConfig.additionalDirectories : [],
    };
  }
}
function latestSessionUserText(adapter, id) {
  try {
    const msgs = adapter.sessionManager?.getSession?.(id)?.messages;
    if (!Array.isArray(msgs)) return '';
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (!m || m.role !== 'user') continue;
      const txt = typeof m.content === 'string'
        ? m.content.trim()
        : Array.isArray(m.content)
          ? m.content.map((p) => (typeof p === 'string' ? p : (p?.text || ''))).join(' ').trim()
          : '';
      if (txt && !/^\[(SYSTEM|TOOL|AUTO|REMINDER|Persistent Task Plan)/i.test(txt)) return txt;
    }
  } catch {}
  return '';
}
async function maybeCaptureShadowCheckpoint(adapter, id, input) {
  try {
    const toolNameStr = String(input?.tool_name || '');
    if (!shadowCheckpoint.isMutatingToolName(toolNameStr)) return;
    const ws = sessionWorkspace(adapter, id);
    if (!ws) return;
    const msgs = adapter.sessionManager?.getSession?.(id)?.messages || [];
    let genuineUsers = 0;
    for (const m of msgs) {
      if (!m || m.role !== 'user') continue;
      const raw = typeof m.content === 'string'
        ? m.content.trim()
        : Array.isArray(m.content)
          ? m.content.map((p) => (typeof p === 'string' ? p : (p?.text || ''))).join(' ').trim()
          : '';
      if (raw && !/^\[(SYSTEM|TOOL|AUTO|REMINDER|Persistent Task Plan)|^（系统自动恢复）|^你刚才只预告了下一步操作/i.test(raw)) {
        genuineUsers += 1;
      }
    }
    await shadowCheckpoint.captureBeforeMutation({
      sessionId: id,
      workspaceRoot: ws,
      turnKey: `claude:${genuineUsers}`,
      toolNames: [toolNameStr],
      toolCalls: [{ name: toolNameStr, input: input?.tool_input || {} }],
    });
  } catch {}
}
function permissionHook(adapter, id, config) {
  const check=adapter.createPermissionHandler(id,config.autoAccept,config.sessionMode,config.permissionMode,config.disallowedTools,config.planModeEnabled);
  return {matcher:'.*',hooks:[async input=>{
    // The snapshot barrier stays outside the gate: a cancelled turn must still
    // fail loudly instead of being reduced to a permission denial.
    await turnSnapshot.beforeTool(id,input.tool_name);
    // Interactive questions and plan approval keep their dedicated SDK callbacks.
    if (['AskUserQuestion','ExitPlanMode'].includes(input.tool_name)) return {continue:true};
    // 规则表与 SDK 的判定一起聚合（deny > ask > grant）。
    // 全自动模式下不额外弹 ask 确认，但宿主进程保护与系统级不可逆破坏拦截始终生效。
    const toolInputObj = input.tool_input || {};
    if (typeof toolInputObj.command === 'string' && toolInputObj.command.trim()) {
      try {
        bashCommandGuard.assertSafeBashCommand(toolInputObj.command);
      } catch (guardErr) {
        return verdict('deny', guardErr?.message || '命令被安全策略拦截');
      }
    }
    const hardDeny = typeof policy.checkSystemDestructive === 'function'
      ? policy.checkSystemDestructive(input.tool_name, toolInputObj)
      : null;
    if (hardDeny) return verdict('deny', hardDeny.reason);

    // Unified anti-cheat & plan-mode quality guardrails (parity with OpenAI-API AgentLoop:
    // blocks silent linter/tsconfig weakening, --no-verify bypass, unrequested git reset --hard,
    // and mutating writes/commands while native Plan mode is enabled).
    try {
      const liveSess = adapter.sessionManager?.getSession?.(id);
      const effPlanMode = Boolean(liveSess?.config?.planModeEnabled ?? config.planModeEnabled);
      const guardrail = inspectToolCallGuardrails({
        toolName: input.tool_name,
        rawArgs: toolInputObj,
        latestUserText: latestSessionUserText(adapter, id),
        agentMode: effPlanMode ? 'plan' : 'code',
      });
      if (guardrail && guardrail.blocked) return verdict('deny', guardrail.message);
    } catch {}

    const liveMode=runtimePermission(adapter,id,config.autoAccept,config.permissionMode);
    const applyRules=liveMode!=='full_auto';
    const workspaceRoot=sessionWorkspace(adapter,id);
    const dirAccess=sessionDirectoryAccess(adapter,id,config);
    const decision=await require('./tool-gate-policy.cjs').evaluate(async ()=>{
      const sdk=await check(input.tool_name,toolInputObj);
      if(!applyRules) return sdk;
      const rule=policy.evaluateToolRuleWithOrientation({
        toolName:input.tool_name,
        toolInput:toolInputObj,
        workspaceRoot,
        directoryAccessMode:dirAccess.directoryAccessMode,
        additionalDirectories:dirAccess.additionalDirectories,
      });
      return policy.aggregate([rule,sdk]);
    });
    if (decision.allow) {
      await maybeCaptureShadowCheckpoint(adapter, id, input);
      return verdict('allow');
    }
    if (decision.decision==='ask') {
      const out = await confirm(adapter,id,input,decision.reason,workspaceRoot,dirAccess);
      if (out?.hookSpecificOutput?.permissionDecision === 'allow') {
        await maybeCaptureShadowCheckpoint(adapter, id, input);
      }
      return out;
    }
    return verdict('deny',decision.reason);
  }]};
}
module.exports = { permission, runtimePermission, skillRecord, skillEnabled, directorySkill, permissionHook };
