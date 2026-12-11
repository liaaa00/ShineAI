import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

const parent = path.join(root, '.test-data');
fs.mkdirSync(parent, { recursive: true });
const profile = fs.mkdtempSync(path.join(parent, 'feature-retirement-'));
const ports = { auth: 19851, meeting: 18651 };
const launch = () => openIsolatedDevApp(profile, ports, { SHINEAI_TEST_LANGUAGE: 'zh-CN' });
let app, page;
try {
  ({ app, page } = await launch());
  await completeOnboarding(page);
  const result = await page.evaluate(async profile => {
    const api = window.shineAI;
    await api.settings.update('backgroundAiAnalysisEnabled', false);
    const provider = await api.provider.create({ id: 'retired-fixture', name: '隔离样本', adapterType: 'openai-api', command: 'api', enabled: true, apiKey: 'fixture-only', apiBaseUrl: 'http://127.0.0.1:1/v1', defaultModel: 'fixture' });
    const config = { name: '旧原型会话样本', workingDirectory: profile, providerId: provider.provider?.id || provider.data?.id || provider.id, model: 'fixture', worktreeEnabled: false };
    const ordinary = await api.session.create(config);
    const blocked = {};
    for (const [name, action] of Object.entries({
      prototype: () => api.session.create({ ...config, sessionType: 'prototype' }),
      workflowBuilder: () => api.session.create({ ...config, workflowBuilderMode: true }),
      workflow: () => api.workflow.start({ id: 'retired-fixture' }),
      schedule: () => api.scheduler.createTask({ name: '拒绝的样本', action: { type: 'workflow' } }),
      preview: () => api.prototype.openWindow('retired-fixture')
    })) {
      try { await action(); blocked[name] = ''; }
      catch (error) { blocked[name] = error.message; }
    }
    return { ordinary, blocked };
  }, profile);
  assert.equal(result.ordinary.success, true);
  for (const [name, error] of Object.entries(result.blocked)) assert.match(error, /已下线/, name);
  const id = result.ordinary.sessionId || result.ordinary.id;
  await app.evaluate(({ app }, { profile, root, id }) => {
    if (app.getPath('userData') !== profile) throw Error('Unexpected profile');
    const path = process.getBuiltinModule('path');
    const require = process.getBuiltinModule('module').createRequire(path.join(root, 'out/main/index.js'));
    const db = new (require('better-sqlite3'))(path.join(profile, 'dev', 'claudeops.db'), { fileMustExist: true });
    try {
      db.transaction(() => {
        const saved = db.prepare('SELECT config FROM sessions WHERE id = ?').get(id);
        if (!saved) throw Error('Missing isolated session');
        const config = { ...JSON.parse(saved.config), sessionType: 'prototype', sessionMode: 'prototype' };
        db.prepare('UPDATE sessions SET config = ?, status = ? WHERE id = ?').run(JSON.stringify(config), 'waiting_input', id);
        db.prepare("INSERT INTO conversation_messages(session_id,message_id,role,type,content,timestamp) VALUES(?,?,'assistant','text',?,?)")
          .run(id, 'retired-message', '原型历史仍可阅读', new Date().toISOString());
        db.prepare('INSERT INTO scheduled_tasks (id,name,enabled,schedule_type,schedule_config,action_type,action_config,next_run_at) VALUES (?,?,1,?,?,?,?,?)')
          .run('retired-task', '旧工作流定时样本', 'cron', JSON.stringify({ type: 'cron', cron: '* * * * *' }), 'workflow', JSON.stringify({ type: 'workflow', workflowConfig: { workflowId: 'retired-fixture' } }), '2020-01-01T00:00:00.000Z');
      })();
    } finally { db.close(); }
  }, { profile, root, id });
  await app.close();
  app = undefined;
  ({ app, page } = await launch());
  const history = await page.evaluate(async id => {
    const api = window.shineAI;
    const task = (await api.scheduler.listTasks()).find(task => task.id === 'retired-task');
    const runs = await api.scheduler.getHistory('retired-task', 10);
    let triggerError = '', enableError = '', sendError = '';
    const resume = await api.session.resume(id);
    try { await api.scheduler.triggerNow('retired-task'); } catch (error) { triggerError = error.message; }
    try { await api.scheduler.toggleTask('retired-task', true); } catch (error) { enableError = error.message; }
    try {
      const result = await api.session.sendMessage(id, '不应发送的旧原型消息');
      sendError = result?.error || '';
    } catch (error) { sendError = error.message; }
    return { task, runs, triggerError, enableError, sendError, resume };
  }, id);
  assert.equal(history.resume.success, false);
  assert.equal(history.resume.errorCode, 'FEATURE_RETIRED');
  assert.equal(history.task.enabled, false);
  assert.equal(history.task.retired, true);
  assert.equal(history.task.action.workflowConfig.workflowId, 'retired-fixture');
  assert.deepEqual(history.runs, []);
  assert.match(history.triggerError, /已下线/);
  assert.match(history.enableError, /已下线/);
  assert.match(history.sendError, /已下线/);
  const bundle = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  const aliases = Object.fromEntries(['useSessionStore', 'useUIStore'].map(name => [name, bundle.match(new RegExp(`${name} as (\\w+)`))[1]]));
  await page.evaluate(async ({ id, aliases }) => {
    const bundle = await import('./assets/index-0LVJEr5c.js');
    await bundle[aliases.useSessionStore].getState().fetchSessions();
    bundle[aliases.useUIStore].getState().setActiveWorkspace('project');
    bundle[aliases.useUIStore].setState({ newSessionEntryActive: false });
    await bundle[aliases.useSessionStore].getState().openSessionForChat(id);
  }, { id, aliases });
  const conversation = page.locator('[data-conversation-scope]:visible').first();
  await conversation.getByText('原型历史仍可阅读', { exact: true }).waitFor();
  await conversation.locator('[data-shine-retired-surface]').waitFor();
  assert.equal(await conversation.locator('[data-shine-composer] [data-shine-composer-editor]').count(), 0);
  console.log(JSON.stringify({ checks: ['ordinary-session', 'blocked-retired-writes', 'retired-schedule', 'read-only-prototype'], profile }));
} finally { if (app) await app.close(); }
