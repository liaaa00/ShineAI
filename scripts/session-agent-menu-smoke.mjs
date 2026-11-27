import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

const data = fs.mkdtempSync(path.join(root, '.test-data', 'session-agent-menu-'));
let app;
try {
  const ui = await openIsolatedDevApp(data, { auth: 19987, meeting: 18987 }, { SHINEAI_TEST_LANGUAGE: 'zh-CN' });
  ({ app } = ui);
  const { page } = ui;
  await completeOnboarding(page);
  const ids = await page.evaluate(async directory => {
    const api = window.shineAI;
    const created = await api.provider.create({ id: 'agent-menu-fixture', name: '测试服务', adapterType: 'openai-api', command: 'api', enabled: true, apiBaseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-only', defaultModel: 'fixture' });
    const providerId = created.provider?.id || created.data?.id || created.id;
    const ids = {};
    for (const [key, name] of [['parent', '会话顶部验证'], ['child', '界面交互检查'], ['other', '独立会话']]) {
      const result = await api.session.create({ name, providerId, model: 'fixture', workingDirectory: directory, worktreeEnabled: false });
      if (!result.success) throw Error(JSON.stringify(result));
      ids[key] = result.sessionId || result.id;
    }
    const bundle = await import('./assets/index-0LVJEr5c.js');
    const source = await (await fetch('./assets/index-0LVJEr5c.js')).text();
    const alias = name => source.match(new RegExp(name + ' as (\\w+)'))[1];
    const sessions = bundle[alias('useSessionStore')];
    const state = bundle[alias('useUIStore')];
    window.agentMenuFixture = sessions;
    await sessions.getState().fetchSessions();
    sessions.setState({ selectedSessionId: ids.parent });
    state.getState().setActiveWorkspace('project');
    state.setState({ newSessionEntryActive: false });
    await sessions.getState().openSessionForChat(ids.parent);
    return ids;
  }, data);
  const header = page.locator('[data-shine-session-header]:visible').filter({ hasText: '会话顶部验证' }).first();
  const trigger = header.locator('[data-shine-agent-trigger]');
  const panel = page.locator('[data-shine-agent-list]');
  await header.waitFor();
  assert.equal(await trigger.count(), 0);
  await page.evaluate(ids => {
    const store = window.agentMenuFixture;
    const now = Date.now();
    store.setState(state => ({ agents: { ...state.agents, [ids.parent]: [
      { agentId: 'layout', childSessionId: ids.child, name: '界面交互检查', status: 'running', prompt: '验证标题栏和弹层布局', createdAt: new Date(now).toISOString() },
      { agentId: 'history', name: '历史会话检查', status: 'completed', prompt: '核对旧任务仍可查看', createdAt: new Date(now - 60000).toISOString() },
      { agentId: 'failure', name: '测试样例检查', status: 'failed', failureSummary: '样例缺少输入', createdAt: new Date(now - 90000).toISOString() }
    ] } }));
  }, ids);
  await trigger.waitFor();
  assert.match(await trigger.getAttribute('aria-label'), /^3\s/);
  await trigger.press('Enter');
  await panel.waitFor();
  assert.equal(await panel.locator('button').count(), 3);
  const child = panel.locator(`[data-agent-child="${ids.child}"]`);
  assert.equal(await child.getAttribute('data-agent-status'), 'running');
  assert.ok(await panel.getByText('样例缺少输入').isVisible());
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate(node => node === document.activeElement));
  await trigger.click();
  await page.evaluate(id => window.agentMenuFixture.setState(state => ({ agents: { ...state.agents, [id]: state.agents[id].map(row => row.agentId === 'layout' ? { ...row, status: 'completed' } : row) } })), ids.parent);
  await panel.locator('[data-agent-child][data-agent-status="completed"]').waitFor();
  await page.screenshot({ path: path.join(data, 'session-agent-menu.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('/renderer/index.html')).setSize(1000, 760));
  await panel.waitFor({ state: 'hidden' });
  await trigger.click();
  await panel.waitFor();
  assert.ok(await panel.evaluate(node => {
    const r = node.getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }));
  await child.click();
  await page.waitForFunction(id => window.agentMenuFixture.getState().selectedSessionId === id, ids.child, { timeout: 7000 });
  await page.locator('[data-shine-session-header]:visible').filter({ hasText: '界面交互检查' }).first().waitFor();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-shine-session-header]:visible').filter({ hasText: '界面交互检查' }).locator('[data-shine-agent-trigger]').count(), 0);
  console.log(JSON.stringify({ data, checks: ['session-scope', 'keyboard-and-focus', 'running-to-completed', 'failed-details', 'narrow-window', 'open-child'] }));
} finally {
  if (app) await app.close();
}
