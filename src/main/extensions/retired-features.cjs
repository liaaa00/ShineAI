'use strict';

const message = '工作流和设计功能已下线，历史记录仍可查看。';
const retiredModes = new Set(['prototype', 'workflow_builder', 'workflow-builder', 'workflow']);
const retiredSurfaces = new Set(['design', 'workflow', 'prototype', 'prototype-canvas']);
const historicalReads = new Set([
  'design-page:get-all', 'design-comment:list', 'design-snapshot:list', 'design-snapshot:diff',
  'prototype-project:get', 'prototype-project:get-all', 'prototype-project:get-by-session',
  'prototype-project:get-sessions', 'prototype:getIterations', 'prototype:getProjectDetail',
  'prototype-group:get', 'prototype-group:list', 'prototype-link:list', 'prototype-route:get-all',
  'workflow:list', 'workflow:get', 'workflow:get-all', 'workflow:list-versions',
  'orchestrator:get-execution', 'orchestrator:get-active-executions', 'orchestrator:get-recent-executions',
]);

function retiredSession(value) {
  const config = value?.config ?? value;
  return config?.workflowBuilderMode === true || [config?.mode, config?.sessionMode, config?.sessionType].some(mode => retiredModes.has(mode));
}

function retiredWorkflow(value) {
  return value?.type === 'workflow' || value?.mode === 'workflow' ||
    value?.executionMode === 'workflow' || value?.execution?.mode === 'workflow' || value?.drive?.execution?.mode === 'workflow' ||
    value?.action?.type === 'workflow';
}

function retiredError() {
  return Object.assign(new Error(message), { code: 'FEATURE_RETIRED' });
}

function installRetiredFeaturePolicy(ipcMain) {
  const handle = ipcMain.handle.bind(ipcMain);
  const workflowWrites = new Set(['goals:create', 'goals:start', 'goals:update', 'scheduler:create-task', 'scheduler:update-task', 'hook:create', 'hook:update']);
  const windowOpens = new Set(['surface-window:open', 'workspace-window:open']);
  ipcMain.handle = (channel, handler) => {
    const exclusive = /^(?:prototype[-:]|design-(?:page|comment|snapshot):|workflow(?:-builder)?:|orchestrator:)/.test(channel);
    if (exclusive && !historicalReads.has(channel)) return handle(channel, () => { throw retiredError(); });
    let blocked;
    if (channel === 'session:create') blocked = args => retiredSession(args[0]);
    if (windowOpens.has(channel)) blocked = ([kind]) => retiredSurfaces.has(kind?.kind ?? kind?.workspace ?? kind);
    if (workflowWrites.has(channel)) blocked = args => args.some(retiredWorkflow);
    if (!blocked) return handle(channel, handler);
    return handle(channel, (event, ...args) => {
      if (blocked(args)) throw retiredError();
      return handler(event, ...args);
    });
  };
}

module.exports = { message, retiredSession, retiredWorkflow, retiredError, installRetiredFeaturePolicy };
