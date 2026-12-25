'use strict';

// Unified Extensible Harness Lifecycle Bus.
// Solves Risk #3 (patch-anchor sprawl in recovered bundles): centralizes all per-turn
// harness capabilities (`beforePrompt`, `beforeTool`, `afterBatch`, `onCompact`,
// `beforeTurnComplete`) behind ONE clean composable facade with `.registerPlugin()` so
// future upgrades never require adding new string anchors to `src/main/index.js`.

const { PlanProgressTracker } = require('./plan-progress-tracker.cjs');
const { ContinuationEngine } = require('./continuation-engine.cjs');
const { TurnEditAccumulator, runIncrementalSemanticCheck } = require('./semantic-diagnostics.cjs');
const { inspectToolCallGuardrails } = require('./quality-guardrails.cjs');
const { getSessionAgentMode, filterToolDefinitionsForMode } = require('./agent-modes.cjs');
const { buildAdaptiveHarnessAugmentation, diffPromptSections } = require('./prompt-architecture.cjs');
const { TrajectoryObserver } = require('./trajectory-instincts.cjs');

const globalPlugins = new Map(); // name -> plugin object

function registerPlugin(plugin) {
  if (!plugin || typeof plugin !== 'object' || typeof plugin.name !== 'string' || !plugin.name.trim()) {
    throw new Error('Harness lifecycle plugin must specify a non-empty `name`');
  }
  const name = plugin.name.trim();
  globalPlugins.set(name, plugin);
  return () => {
    if (globalPlugins.get(name) === plugin) globalPlugins.delete(name);
  };
}

function unregisterPlugin(name) {
  return globalPlugins.delete(String(name || '').trim());
}

function listPlugins() {
  return [...globalPlugins.keys()];
}

function createTurnLifecycle({
  sessionId = '',
  workspaceRoot = '',
  language = 'zh',
  userDataDir = '',
  maxPlanAgeMs,
  now,
  plugins = [],
} = {}) {
  const planTracker = new PlanProgressTracker({ sessionId, workspaceRoot, userDataDir, maxPlanAgeMs, now });
  const continuation = new ContinuationEngine({ language });
  const editAccumulator = new TurnEditAccumulator(workspaceRoot);
  const trajectoryObserver = new TrajectoryObserver({ workspaceRoot, userDataDir });
  let lastPromptSections = null;

  const activePlugins = () => [...globalPlugins.values(), ...(Array.isArray(plugins) ? plugins : [])];

  return {
    planTracker,
    continuation,
    editAccumulator,
    trajectoryObserver,

    resolveMode(overridePlanMode) {
      return getSessionAgentMode(sessionId, { userDataDir, planModeEnabled: overridePlanMode });
    },

    beforePrompt({ modelId = '', modelName = '', providerId = '', declaredTools = [], queryText = '', isChild = false, planModeEnabled } = {}) {
      const mode = this.resolveMode(planModeEnabled);
      const filteredTools = filterToolDefinitionsForMode(declaredTools, mode);
      const aug = buildAdaptiveHarnessAugmentation({
        modelId,
        modelName,
        providerId,
        language,
        agentMode: mode,
        sessionId,
        workspaceRoot,
        declaredTools: filteredTools,
        queryText,
        userDataDir,
        isChild,
      });
      const sectionDiff = lastPromptSections ? diffPromptSections(lastPromptSections, aug.sections) : aug.sections;
      lastPromptSections = aug.sections;

      let extraText = '';
      for (const p of activePlugins()) {
        if (typeof p.beforePrompt !== 'function') continue;
        try {
          const out = p.beforePrompt({ sessionId, workspaceRoot, mode, modelId, providerId, declaredTools: filteredTools, queryText });
          if (typeof out === 'string' && out.trim()) {
            extraText = extraText ? `${extraText}\n\n${out.trim()}` : out.trim();
          }
        } catch {}
      }

      const text = [aug.text, extraText].filter(Boolean).join('\n\n');
      return {
        mode,
        family: aug.family,
        tools: filteredTools,
        sections: aug.sections,
        sectionDiff,
        text,
      };
    },

    beforeTool({ toolName = '', rawArgs = null, latestUserText = '', planModeEnabled } = {}) {
      const mode = this.resolveMode(planModeEnabled);
      const gr = inspectToolCallGuardrails({ toolName, rawArgs, latestUserText, agentMode: mode });
      if (gr.blocked) return gr;

      for (const p of activePlugins()) {
        if (typeof p.beforeTool !== 'function') continue;
        try {
          const res = p.beforeTool({ sessionId, workspaceRoot, mode, toolName, rawArgs, latestUserText });
          if (res && res.blocked) return res;
        } catch {}
      }
      return { blocked: false };
    },

    afterBatch(results) {
      continuation.noteToolRound();
      const planNudge = planTracker.observeBatch(results);
      editAccumulator.observeBatch(results);
      const learnedInstincts = trajectoryObserver.observeBatch(results);

      for (const p of activePlugins()) {
        if (typeof p.afterBatch !== 'function') continue;
        try {
          p.afterBatch({ sessionId, workspaceRoot, results, learnedInstincts });
        } catch {}
      }

      return {
        planNudge,
        learnedInstincts,
        dirtyFiles: editAccumulator.getDirtyFiles(),
      };
    },

    onCompact({ isFirstStep = false } = {}) {
      const breaker = continuation.noteCompaction({ isFirstStep });
      const resumeHint = planTracker.getCompactionResumeHint();
      return { ...breaker, resumeHint };
    },

    async beforeTurnComplete({
      text = '',
      hadToolCalls = false,
      latestUserText = '',
      userForbidsTesting = false,
      planModeEnabled,
      semanticTimeoutMs,
    } = {}) {
      const mode = this.resolveMode(planModeEnabled);
      let semanticSummary = '';
      let semanticResult = { ok: true, checked: false, tools: [], errors: [], summary: '' };

      if (!userForbidsTesting && mode !== 'plan' && editAccumulator.getDirtyFiles().length > 0) {
        try {
          semanticResult = await runIncrementalSemanticCheck({
            editedFiles: editAccumulator.getDirtyFiles(),
            workspaceRoot,
            timeoutMs: semanticTimeoutMs,
          });
          if (semanticResult.ok) editAccumulator.markCheckedClean();
          else semanticSummary = semanticResult.summary;
        } catch {}
      }

      const decision = continuation.decideBeforeTurnComplete({
        text,
        hadToolCalls,
        planState: planTracker.getState(),
        semanticDiagnostics: semanticSummary,
        agentMode: mode,
        userForbidsTesting,
        latestUserText,
      });

      return {
        decision,
        semanticResult,
        planState: planTracker.getState(),
        mode,
      };
    },
  };
}

module.exports = {
  registerPlugin,
  unregisterPlugin,
  listPlugins,
  createTurnLifecycle,
};
