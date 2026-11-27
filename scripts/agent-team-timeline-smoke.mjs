import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

const output = path.join(root, '.test-data', `agent-team-${Date.now()}`);
const profile = path.join(output, 'profile');
const workspace = path.join(output, 'workspace');
fs.mkdirSync(workspace, { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: workspace, stdio: 'pipe' });
git('init', '-q', '-b', 'main');
git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'Fixture');

let reviewTaskId;
const sentTools = new Set();
const report = { scope: 'Isolated desktop; real team manager with a deterministic local model and explicit user closeout.', events: [], modelRequests: [], checks: {} };
const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: ['fixture-leader', 'fixture-worker', 'fixture-review'].map(id => ({ id, object: 'model' })) }));
      return;
    }
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    const request = { at: Date.now(), model: body.model, stream: body.stream === true };
    report.modelRequests.push(request);
    if (!request.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '桌面团队测试' }, finish_reason: 'stop' }] }));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      await delay(120);
      const send = (delta, finish_reason) => res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
      const tool = body.model === 'fixture-worker' ? 'team_complete_task' : body.model === 'fixture-review' ? 'team_evaluate_task' : null;
      const names = (body.tools ?? []).map(entry => entry.function?.name).filter(Boolean);
      const direct = tool && names.find(name => name === tool || name.endsWith(`__${tool}`));
      const gateway = names.find(name => /(^|__)call_mcp_tool$/.test(name));
      if (reviewTaskId && tool && (direct || gateway) && !sentTools.has(tool)) {
        sentTools.add(tool);
        const args = { taskId: reviewTaskId, summary: 'Isolated fixture verified a read-only finding. No files changed.' };
        if (tool === 'team_evaluate_task') Object.assign(args, { passed: true, dimensions: ['completeness', 'accuracy', 'codeQuality', 'adherence', 'innovation'].map(name => ({ name, score: 10, comment: 'Verified deterministic fixture evidence.' })), suggestions: [] });
        send({ tool_calls: [{ index: 0, id: `fixture-${tool}`, type: 'function', function: { name: direct || gateway, arguments: JSON.stringify(direct ? args : { server_id: '__builtin__', tool_name: tool, arguments: args }) } }] }, null);
        send({}, 'tool_calls');
      } else {
        send({ content: '已收到测试任务。' }, null);
        send({}, 'stop');
      }
      res.end('data: [DONE]\n\n');
    }
    request.finishedAt = Date.now();
  } catch (error) { report.fixtureError = error.message; res.destroy(); }
});

let app;
let page;
let instanceId;
async function until(check, label) {
  const deadline = Date.now() + 22000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(80);
  }
  throw new Error(`Timed out: ${label}`);
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  ({ app, page } = await openIsolatedDevApp(profile, { auth: 19861, meeting: 18661 }, { SHINEAI_TEST_LANGUAGE: 'zh-CN' }));
  await completeOnboarding(page);
  const name = '团队阶段实测样例';
  const definition = await page.evaluate(async ({ name, port }) => {
    const api = window.shineAI;
    const provider = await api.provider.create({ id: 'team-fixture', name: '团队本地样例', adapterType: 'openai-api', command: 'api', enabled: true, apiKey: 'fixture-only', apiBaseUrl: `http://127.0.0.1:${port}/v1`, defaultModel: 'fixture-leader', availableModels: ['fixture-leader', 'fixture-worker', 'fixture-review'] });
    if (provider.success === false) throw new Error(JSON.stringify(provider));
    const providerId = provider.provider?.id || provider.data?.id || provider.id;
    window.__teamEvents = [];
    window.__stopTeamEvents = api.team.onEvent(event => window.__teamEvents.push({ at: Date.now(), type: event.type, instanceId: event.instanceId, status: event.data?.status, role: event.data?.roleName }));
    return api.team.createDefinition({ name, evaluationMode: 'reviewer_pool', reviewerCount: 1, reviewerProviderId: providerId, reviewerModel: 'fixture-review', roles: [
      { roleName: 'leader', displayName: '负责人', providerId, modelId: 'fixture-leader', systemPrompt: 'Respond briefly. Do not create tasks, change files, or finalize.' },
      { roleName: 'worker', displayName: '执行成员', providerId, modelId: 'fixture-worker', systemPrompt: 'Respond briefly. Do not change files.' }
    ] });
  }, { name, port: server.address().port });
  assert.ok(definition.id, JSON.stringify(definition));
  report.startedAt = Date.now();
  const instance = await page.evaluate(({ teamId, workspace }) => window.shineAI.team.start({ teamId, workingDirectory: workspace, task: '只用于本地团队时间线测试。', autoAccept: false, autoClaimEnabled: false }), { teamId: definition.id, workspace });
  report.startReturnedAt = Date.now();
  instanceId = instance.id;
  assert.ok(instanceId, JSON.stringify(instance));
  assert.ok(instance.members.some(member => member.roleName === 'worker'));
  report.checks.started = true;
  const snapshot = () => page.evaluate(async id => {
    const team = window.shineAI.team;
    const [instance, tasks, queue, reviewers] = await Promise.all([team.getInstance(id), team.getTasks(id), team.getQueueStatus(id), team.getReviewerPoolStatus(id)]);
    return { status: instance.status, members: instance.members.map(({ roleName, status }) => ({ roleName, status })), tasks: tasks.map(({ type, status, assignedTo, submissionStatus }) => ({ type, status, assignedTo, submissionStatus })), messageQueue: queue.total, reviewQueue: reviewers?.totalQueueLength ?? 0, reviewers: reviewers?.instanceCount ?? 0 };
  }, instanceId);
  await until(() => report.modelRequests.some(request => request.model === 'fixture-leader' && request.stream), 'Leader model request');
  report.afterStart = await snapshot();
  reviewTaskId = await page.evaluate(async instanceId => {
    const team = window.shineAI.team;
    const task = await team.createTask({ instanceId, title: 'Fixture documentation check', description: 'Read the fixture result without writing files.', assignedTo: 'worker', expectedDeliverableType: 'finding' });
    if (!task?.id) throw new Error(`Task creation failed: ${JSON.stringify(task)}`);
    let blocked = false;
    try { await team.finalizeByUser({ instanceId }); } catch (error) { blocked = /尚未验收/.test(error.message); }
    if (!blocked) throw Error('Pending work incorrectly allowed manual delivery');
    const preserved = (await team.getTasks(instanceId)).find(item => item.id === task.id);
    if (preserved?.status !== 'pending' || (await team.getInstance(instanceId)).status !== 'running') throw Error('Blocked delivery mutated live team');
    const claim = await team.claimTask({ taskId: task.id, roleName: 'worker' });
    if (claim?.success === false) throw new Error(`Task claim failed: ${JSON.stringify(claim)}`);
    return task.id;
  }, instanceId);
  report.workerRequestedAt = Date.now();
  await page.evaluate(id => window.shineAI.team.sendToRole({ instanceId: id, fromRole: 'user', toRole: 'worker', content: '请提交测试任务。' }), instanceId);
  await until(() => report.modelRequests.some(request => request.model === 'fixture-worker' && request.stream && request.finishedAt), 'worker model response');
  report.afterWorker = await until(async () => {
    const value = await snapshot();
    return value.tasks.some(task => task.type === 'task' && task.submissionStatus === 'accepted') && sentTools.has('team_evaluate_task') && value;
  }, 'worker submission and reviewer acceptance');
  report.checks.memberResponded = true;
  report.checks.reviewerAccepted = true;
  const log = fs.readFileSync(path.join(profile, 'dev', 'logs', 'main.log'), 'utf8');
  const timingLine = log.split(/\r?\n/).find(line => line.includes(`startTeam timing instance=${instanceId} `));
  assert.ok(timingLine, 'missing TeamLifecycle phase timings');
  report.startupPhasesMs = Object.fromEntries([...timingLine.matchAll(/(prepare|goalAnchor|integration|spawnMembers|total)=(\d+)ms/g)].map(([, key, value]) => [key, Number(value)]));
  assert.equal(Object.keys(report.startupPhasesMs).length, 5);
  const bundle = fs.readFileSync(path.join(root, 'out/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  const aliases = Object.fromEntries(['useUIStore', 'useTeamStore'].map(name => [name, bundle.match(new RegExp(`${name} as (\\w+)`))[1]]));
  await page.evaluate(async ({ aliases, instanceId }) => {
    const module = await import('./assets/index-0LVJEr5c.js');
    const team = module[aliases.useTeamStore].getState();
    await team.loadTeamInstances();
    team.setActiveInstanceId(instanceId);
    module[aliases.useUIStore].getState().setActiveWorkspace('project');
    module[aliases.useUIStore].getState().openViewFromSidebar('teams');
  }, { aliases, instanceId });
  const phasePanel = page.locator('[data-team-phases]:visible').last();
  await phasePanel.waitFor();
  await until(async () => (await phasePanel.getAttribute('data-team-phases')) === 'running', 'live team phase panel');
  assert.match(await phasePanel.innerText(), /等待合入/);
  assert.match(await phasePanel.innerText(), /等待评审/);
  const splitTip = page.getByRole('dialog', { name: '分屏提示', exact: true });
  if (await splitTip.isVisible()) await splitTip.getByRole('button', { name: '关闭', exact: true }).click();
  await phasePanel.screenshot({ path: path.join(output, 'phases.png') });
  report.checks.phasePanelVisible = true;
  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/renderer/index.html'));
    main.setSize(1000, 760);
  });
  await page.waitForTimeout(200);
  const phaseBounds = await phasePanel.evaluate(element => ({ width: element.clientWidth, scrollWidth: element.scrollWidth }));
  assert.ok(phaseBounds.scrollWidth <= phaseBounds.width + 1, JSON.stringify(phaseBounds));
  await phasePanel.screenshot({ path: path.join(output, 'phases-narrow.png') });
  report.checks.phasePanelNarrow = true;
  await page.waitForTimeout(600);
  await app.evaluate(({ ipcMain }) => {
    globalThis.__teamReads = {};
    for (const channel of ['team:get-instance', 'team:get-tasks']) {
      const original = ipcMain._invokeHandlers.get(channel);
      if (!original) throw Error(`Missing test instrumentation channel ${channel}`);
      ipcMain._invokeHandlers.set(channel, (...args) => { globalThis.__teamReads[channel] = (globalThis.__teamReads[channel] ?? 0) + 1; return original(...args); });
    }
  });
  for (let index = 0; index < 20; index++) {
    await app.evaluate(({ BrowserWindow }, instanceId) => {
      BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/renderer/index.html')).webContents.send('team:event', { type: 'team:message', instanceId, data: [] });
    }, instanceId);
    await delay(150);
  }
  await page.waitForTimeout(300);
  report.messageEventReadCounts = await app.evaluate(() => globalThis.__teamReads);
  report.closeoutRequestedAt = Date.now();
  await page.evaluate(id => window.shineAI.team.finalizeByUser({ instanceId: id }), instanceId);
  report.afterCloseout = await until(async () => { const value = await snapshot(); return value.status === 'completed' && value; }, 'team closeout');
  report.closeoutObservedAt = Date.now();
  await until(async () => await phasePanel.getAttribute('data-team-phases') === 'completed', 'team phase summary closes');
  assert.match(await phasePanel.innerText(), /团队已收尾/);
  await phasePanel.screenshot({ path: path.join(output, 'phases-completed.png') });
  report.checks.closed = true;
} catch (error) {
  report.error = error.stack || error.message;
  throw error;
} finally {
  if (page) report.events = await page.evaluate(id => {
    window.__stopTeamEvents?.();
    return (window.__teamEvents ?? []).filter(event => event.instanceId === id);
  }, instanceId).catch(() => []);
  if (app) await app.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  const filename = path.join(output, 'report.json');
  fs.writeFileSync(filename, JSON.stringify(report, null, 2));
  console.log(filename);
}
