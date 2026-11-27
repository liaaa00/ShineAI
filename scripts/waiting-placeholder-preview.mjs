// 「等待模型响应」占位预览：用户消息已发出、模型还没回任何内容时的对话末尾两行灰字。
// 夹具只放一条用户消息 + running 状态，不触碰真实用户数据。
import fs from 'node:fs';
import path from 'node:path';
import { root, openTestApp, completeOnboarding } from './electron-test-helper.mjs';

const data = path.join(root, '.test-data', `waiting-placeholder-${Date.now()}`);
const workspace = path.join(data, 'workspace');
const output = path.join(root, 'artifacts', 'waiting-placeholder-preview');
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(workspace, { recursive: true });

let app, page, sessionId;

try {
  ({ app, page } = await openTestApp(data, { auth: 19994, meeting: 18994 }, undefined, { SHINEAI_TEST_LANGUAGE: 'zh-CN' }));
  await completeOnboarding(page);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html')).setSize(1440, 900));

  const created = await page.evaluate(async ({ workspace }) => {
    const p = await window.shineAI.provider.create({
      id: 'waiting-preview', name: '等待占位预览', adapterType: 'openai-api',
      command: 'api', enabled: true, apiBaseUrl: 'http://127.0.0.1:1/v1', apiKey: 'preview-only', defaultModel: 'preview-model',
    });
    return window.shineAI.session.create({
      name: '等待占位预览', workingDirectory: workspace,
      providerId: p.provider?.id || p.data?.id || p.id, model: 'preview-model',
      permissionMode: 'full_auto', worktreeEnabled: false,
    });
  }, { workspace });
  sessionId = created.sessionId || created.session?.id || created.id || created.data?.id;
  if (!sessionId) throw Error('session id missing: ' + JSON.stringify(created).slice(0, 300));

  await page.evaluate(async ({ id }) => {
    const module = await import('./assets/index-0LVJEr5c.js');
    const source = await (await fetch('./assets/index-0LVJEr5c.js')).text();
    const alias = name => (source.match(new RegExp(name + ' as (\\w+)')) || [])[1];
    const store = module[alias('useSessionStore')];
    const ui = module[alias('useUIStore')];
    await store.getState().fetchSessions();
    store.setState({ selectedSessionId: id });
    ui.getState().setActiveWorkspace('project');
    ui.setState({ newSessionEntryActive: false });
    await store.getState().openSessionForChat(id);

    const now = Date.now();
    // 只有用户消息：消息已发出、模型还没回任何内容。
    const messages = [{ id: 'u-0', sessionId: id, role: 'user', content: '你好', timestamp: new Date(now - 8000).toISOString() }];
    const sessions = store.getState().sessions.map(s => s.id === id ? { ...s, status: 'running' } : s);
    store.setState({ sessions, conversations: { [id]: messages }, conversationLoading: {}, streamingSessions: new Set([id]) });
    window.__previewKeepAlive = setInterval(() => {
      const cur = store.getState();
      store.setState({
        sessions: cur.sessions.map(s => s.id === id ? { ...s, status: 'running' } : s),
        streamingSessions: new Set([...(cur.streamingSessions || []), id]),
      });
    }, 300);
  }, { id: sessionId });

  await page.waitForTimeout(2500);

  const info = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="waiting-model-placeholder"]');
    return {
      present: !!el,
      text: el ? el.innerText.replace(/\s+/g, ' ').trim() : null,
      visible: el ? el.offsetParent !== null : false,
    };
  });
  console.log('placeholder:', JSON.stringify(info));
  await page.screenshot({ path: path.join(output, 'waiting-placeholder.png') });
  if (!info.present) throw Error('waiting placeholder not rendered');
} catch (error) {
  console.error('preview failed:', error.stack || error);
  process.exitCode = 1;
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
} finally {
  if (app) {
    const child = app.process();
    let timer;
    const closed = await Promise.race([app.close().then(() => true), new Promise(r => { timer = setTimeout(() => r(false), 10000); })]);
    clearTimeout(timer);
    if (!closed && child.exitCode === null && child.signalCode === null) child.kill();
  }
  console.log('output:', output);
}
