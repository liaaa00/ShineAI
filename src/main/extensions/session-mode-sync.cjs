'use strict';

// Live synchronization when toggling a session between Supervisor (sub-agent
// collaboration) and Normal (direct execution) modes. Prevents sessions that
// previously used Supervisor mode from staying stuck with "you are the
// orchestrator, do not edit files yourself" system instructions.

const SUPERVISOR_BLOCK_SOURCES = new Set([
  'supervisor_mode_prompt',
  'session_manager_supervisor_base',
  'mission_mode_prompt',
]);

const MUTABLE_PROMPT_ADAPTERS = new Set([
  'openai-api',
  'cursor-acp',
]);

const SUPERVISOR_HEADINGS = [
  '## Supervisor 模式（最高优先级）',
  '## Supervisor Mode (Highest Priority)',
];

// Matches the complete built-in kP() / wP() supervisor blocks as a fallback
// when systemPromptBlocks metadata is absent or incomplete.
const SUPERVISOR_ZH_RE = /\n*## Supervisor 模式（最高优先级）[\s\S]*?(?:### 工具网关[\s\S]*?\| 会话\/团队 \|[^\n]*\n*|\n(?=## (?:Search Tools|外部工具|文件操作|Worktree|Skill|可用 Skill|用户自定义|已邀请专家|图表|工作区|Workflow|Prototype|小白模式|Progress narration))|$)/g;
const SUPERVISOR_EN_RE = /\n*## Supervisor Mode \(Highest Priority\)[\s\S]*?(?:Before acting, search_mcp_tools first for matching external tools\.\n*|### Tool Gateway[\s\S]*?\| Session\/Team \|[^\n]*\n*|\n(?=## (?:Search Tools|External Tools|File Operations|Worktree|Skill|Custom System|Progress narration|外部工具|文件操作|工作区|小白模式))|$)/g;
const CURSOR_SUPERVISOR_LINE_RE = /你是调度者；源码\/配置改动必须 spawn_agent；不要自己 Edit\/Write 源码。\n?/g;

function hasSupervisorPromptText(text) {
  if (typeof text !== 'string' || !text) return false;
  return SUPERVISOR_HEADINGS.some(h => text.includes(h))
    || text.includes('你是调度者，不是执行者')
    || text.includes('You are the orchestrator, not the executor')
    || text.includes('你是调度者；源码/配置改动必须 spawn_agent');
}

function stripExactSnippets(text, snippets) {
  if (typeof text !== 'string' || !text) return '';
  let next = text;
  if (Array.isArray(snippets)) {
    for (const raw of snippets) {
      if (typeof raw === 'string' && raw.length > 0 && next.includes(raw)) {
        next = next.split(raw).join('');
      }
    }
  }
  next = next.replace(SUPERVISOR_ZH_RE, '\n\n');
  next = next.replace(SUPERVISOR_EN_RE, '\n\n');
  next = next.replace(CURSOR_SUPERVISOR_LINE_RE, '');
  next = next.replace(/\n{3,}/g, '\n\n').trim();
  return next;
}

function collectSupervisorSnippets(config, session) {
  const snippets = [];
  const seen = new Set();
  const add = content => {
    if (typeof content !== 'string' || !content.trim() || seen.has(content)) return;
    seen.add(content);
    snippets.push(content);
  };
  for (const blocks of [config?.systemPromptBlocks, session?.systemPromptBlocks]) {
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      const src = String(block.source || '');
      if (SUPERVISOR_BLOCK_SOURCES.has(src) || hasSupervisorPromptText(block.content)) {
        add(block.content);
      }
    }
  }
  return snippets;
}

function stripSupervisorFromBlocks(blocks, targetSources = SUPERVISOR_BLOCK_SOURCES) {
  if (!Array.isArray(blocks)) return blocks;
  return blocks.filter(block => {
    if (!block || typeof block !== 'object') return false;
    const src = String(block.source || '');
    if (targetSources.has(src)) return false;
    if (hasSupervisorPromptText(block.content)) return false;
    return true;
  });
}

function hasMutableSystemPromptAdapter(adapterType) {
  return MUTABLE_PROMPT_ADAPTERS.has(String(adapterType || '').trim().toLowerCase());
}

/**
 * Cleans supervisor-only prompt blocks from `nextConfig`, updates sticky
 * override tracking for adapters with immutable initial system prompts, and
 * propagates the new mode to the live adapter instance (if any).
 */
function syncSessionModeChange({ sessionManager, sessionId, session, prevConfig, nextConfig, mode, adapterType }) {
  if (!nextConfig || typeof nextConfig !== 'object') return { cleanedPrompt: false, stickyOverride: false };

  const targetMode = mode === 'supervisor' ? 'supervisor' : 'normal';
  const removedSnippets = collectSupervisorSnippets(prevConfig, session);
  const prevHadSupervisorPrompt = Boolean(
    prevConfig?.stickySupervisorPromptActive
    || removedSnippets.length > 0
    || hasSupervisorPromptText(prevConfig?.systemPromptAppend)
    || hasSupervisorPromptText(session?.assembledSystemPrompt)
  );

  let cleanedPrompt = false;

  if (targetMode === 'normal') {
    if (Array.isArray(nextConfig.systemPromptBlocks)) {
      const kept = stripSupervisorFromBlocks(nextConfig.systemPromptBlocks);
      if (kept.length !== nextConfig.systemPromptBlocks.length) cleanedPrompt = true;
      if (kept.length > 0) nextConfig.systemPromptBlocks = kept;
      else delete nextConfig.systemPromptBlocks;
    }
    if (typeof nextConfig.systemPromptAppend === 'string' && nextConfig.systemPromptAppend) {
      const cleaned = stripExactSnippets(nextConfig.systemPromptAppend, removedSnippets);
      if (cleaned !== nextConfig.systemPromptAppend) cleanedPrompt = true;
      if (cleaned) nextConfig.systemPromptAppend = cleaned;
      else delete nextConfig.systemPromptAppend;
    }
    if (session && Array.isArray(session.systemPromptBlocks)) {
      const kept = stripSupervisorFromBlocks(session.systemPromptBlocks);
      if (kept.length !== session.systemPromptBlocks.length) cleanedPrompt = true;
      session.systemPromptBlocks = kept;
    }
    if (session && typeof session.assembledSystemPrompt === 'string' && session.assembledSystemPrompt) {
      const cleaned = stripExactSnippets(session.assembledSystemPrompt, removedSnippets);
      if (cleaned !== session.assembledSystemPrompt) cleanedPrompt = true;
      session.assembledSystemPrompt = cleaned;
    }

    // For adapters whose live CLI process or thread cannot mutate its initial
    // system prompt (e.g. claude-sdk, codex-appserver), mark sticky override
    // when the session originally had a supervisor system prompt baked in.
    if (prevHadSupervisorPrompt && !hasMutableSystemPromptAdapter(adapterType)) {
      nextConfig.stickySupervisorPromptActive = true;
    } else {
      delete nextConfig.stickySupervisorPromptActive;
    }
  } else {
    delete nextConfig.stickySupervisorPromptActive;
  }

  // Propagate live state to the active adapter instance.
  try {
    const adapter = session && typeof sessionManager?.resolveAdapter === 'function'
      ? sessionManager.resolveAdapter(session.provider)
      : null;
    if (adapter) {
      syncAdapterRuntime(adapter, sessionId, nextConfig, targetMode, removedSnippets);
    }
  } catch (err) {
    console.warn('[SessionModeSync] Live adapter sync failed for ' + sessionId + ':', err?.message || err);
  }

  return { cleanedPrompt, stickyOverride: Boolean(nextConfig.stickySupervisorPromptActive) };
}

function syncAdapterRuntime(adapter, sessionId, nextConfig, targetMode, removedSnippets) {
  const isSupervisor = targetMode === 'supervisor';
  const sessionMode = isSupervisor ? 'supervisor' : 'awareness';

  // 1. Update ClaudeSdkAdapter.sessionConfigs map if present
  const savedCfg = adapter.sessionConfigs?.get?.(sessionId);
  if (savedCfg && typeof savedCfg === 'object') {
    savedCfg.supervisorMode = isSupervisor;
    savedCfg.enableAgent = isSupervisor;
    savedCfg.sessionMode = sessionMode;
    if (!isSupervisor && typeof savedCfg.systemPrompt === 'string') {
      savedCfg.systemPrompt = stripExactSnippets(savedCfg.systemPrompt, removedSnippets);
    } else if (!isSupervisor && savedCfg.systemPrompt && typeof savedCfg.systemPrompt === 'object' && typeof savedCfg.systemPrompt.append === 'string') {
      savedCfg.systemPrompt = {
        ...savedCfg.systemPrompt,
        append: stripExactSnippets(savedCfg.systemPrompt.append, removedSnippets),
      };
    }
  }

  const native = adapter.sessions?.get?.(sessionId);
  if (!native || typeof native !== 'object') return;

  if (native.config && typeof native.config === 'object') {
    native.config.supervisorMode = isSupervisor;
    native.config.enableAgent = isSupervisor;
    native.config.sessionMode = sessionMode;
  }

  if (native.mcpBridgeConfig && typeof native.mcpBridgeConfig === 'object') {
    native.mcpBridgeConfig.sessionMode = sessionMode;
  }

  // 2. OpenAiApiAdapter: strip supervisor prompt directly from live SystemPromptBuilder
  if (!isSupervisor && native.systemPromptBuilder?.config) {
    const currentPrompt = native.systemPromptBuilder.config.userSystemPrompt;
    if (typeof currentPrompt === 'string' && currentPrompt) {
      const cleaned = stripExactSnippets(currentPrompt, removedSnippets);
      if (cleaned !== currentPrompt) {
        if (typeof native.systemPromptBuilder.updateConfig === 'function') {
          native.systemPromptBuilder.updateConfig({ userSystemPrompt: cleaned || undefined });
        } else {
          native.systemPromptBuilder.config.userSystemPrompt = cleaned || undefined;
        }
        if (native.config && typeof native.config.systemPrompt === 'string') {
          native.config.systemPrompt = cleaned;
        } else if (native.config?.systemPrompt && typeof native.config.systemPrompt.append === 'string') {
          native.config.systemPrompt = { ...native.config.systemPrompt, append: cleaned };
        }
        if (typeof adapter.syncContextBudgetEstimates === 'function' && native.contextManager && native.toolRegistry) {
          adapter.syncContextBudgetEstimates(native.contextManager, native.systemPromptBuilder, native.toolRegistry);
        }
      }
    }
  }

  // 3. CursorAcpAdapter: update persistentPromptPrefix in place
  if (!isSupervisor && typeof native.persistentPromptPrefix === 'string' && native.persistentPromptPrefix) {
    const cleaned = stripExactSnippets(native.persistentPromptPrefix, removedSnippets);
    if (cleaned !== native.persistentPromptPrefix) {
      native.persistentPromptPrefix = cleaned;
    }
  }
}

module.exports = {
  SUPERVISOR_BLOCK_SOURCES,
  MUTABLE_PROMPT_ADAPTERS,
  hasSupervisorPromptText,
  stripExactSnippets,
  stripSupervisorFromBlocks,
  hasMutableSystemPromptAdapter,
  syncSessionModeChange,
  syncAdapterRuntime,
};
