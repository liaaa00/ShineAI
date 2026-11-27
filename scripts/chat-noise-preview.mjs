// 对话区预览：启动隔离的 Electron 实例，注入固定样例消息，截图核对 WorkBuddy 形态。
// 输出：01-collapsed（结束轮折叠）、02-expanded（展开结束轮）、03-live（进行中一轮）。
// 样例消息是渲染夹具，不是模型真实产出；只使用隔离测试配置，不触碰真实用户数据。
import fs from 'node:fs';
import path from 'node:path';
import { root, openTestApp, completeOnboarding } from './electron-test-helper.mjs';

const data = path.join(root, '.test-data', `chat-noise-preview-${Date.now()}`);
const workspace = path.join(data, 'workspace');
const output = path.join(root, 'artifacts', 'chat-noise-preview');
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(workspace, { recursive: true });

let app, page, sessionId;

// 每一步是一段正文或一次工具调用；正文与工具交替出现，与 WorkBuddy 截图同构。
const PRD = 'D:/projects/lite-hr/docs/prd/PRD-V0.2.md';
const FIXTURE = [
  {
    prompt: '帮我把 PRD 第 4 节的内部编号改成业务语言',
    steps: [
      { text: '我先确认第 4 节里内部编号出现的位置：' },
      { tool: 'Bash', input: { command: 'rg -n "SLC-|UC-" docs/prd' }, result: '3 处匹配' },
      { text: '共 3 处，都在第 4 节。先读一下上下文，避免改坏引用：' },
      { tool: 'Read', input: { file_path: PRD }, result: 'PRD-V0.2.md 共 320 行' },
      { tool: 'Grep', input: { pattern: '接口文档', path: 'D:/projects/lite-hr/docs/prd' }, result: '1 处引用' },
      { text: '开始替换，并跑一次构建校验：' },
      { tool: 'Edit', input: { file_path: PRD }, result: '已替换 12 处编号' },
      { tool: 'Bash', input: { command: 'npm run build' }, result: '构建成功' },
      { text: '第 4 节的内部编号已经全部替换为业务语言，接口文档中的引用也同步更新了，构建通过。' },
    ],
  },
  {
    prompt: '再把导出脚本跑一遍',
    live: true,
    steps: [
      { text: '我来运行导出脚本，先确认输出目录可写：' },
      { tool: 'Bash', input: { command: 'node scripts/export.mjs' }, result: 'Error: EACCES: permission denied, open dist/out.pdf', isError: true },
      { text: '输出目录没有写权限，换到临时目录再试一次：' },
      { tool: 'Bash', input: { command: 'node scripts/export.mjs --out tmp' }, result: '导出完成' },
      { tool: 'Read', input: { file_path: 'D:/projects/lite-hr/tmp/out.pdf' }, result: '已读取 out.pdf' },
      { text: '导出成功，正在核对页数：' },
      { tool: 'Bash', input: { command: 'pdfinfo tmp/out.pdf' }, pending: true },
    ],
  },
];

try {
  ({ app, page } = await openTestApp(data, { auth: 19993, meeting: 18993 }, undefined, { SHINEAI_TEST_LANGUAGE: 'zh-CN' }));
  await completeOnboarding(page);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html')).setSize(1440, 1100));

  const created = await page.evaluate(async ({ workspace }) => {
    const p = await window.shineAI.provider.create({
      id: 'chat-noise-preview', name: '对话区预览', adapterType: 'openai-api',
      command: 'api', enabled: true, apiBaseUrl: 'http://127.0.0.1:1/v1', apiKey: 'preview-only', defaultModel: 'preview-model',
    });
    return window.shineAI.session.create({
      name: '对话区预览', workingDirectory: workspace,
      providerId: p.provider?.id || p.data?.id || p.id, model: 'preview-model',
      permissionMode: 'full_auto', worktreeEnabled: false,
    });
  }, { workspace });
  sessionId = created.sessionId || created.session?.id || created.id || created.data?.id;
  if (!sessionId) throw Error('session id missing: ' + JSON.stringify(created).slice(0, 300));

  await page.evaluate(async ({ id, fixture }) => {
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
    const messages = [];
    fixture.forEach((turn, t) => {
      // 结束轮放在 20 分钟前；进行中一轮从 3 分钟前开始，时间一直延续到现在。
      const start = turn.live ? now - 180000 : now - 1200000;
      let at = start;
      const stamp = step => new Date(at += step).toISOString();
      messages.push({ id: `u-${t}`, sessionId: id, role: 'user', content: turn.prompt, timestamp: stamp(0) });
      turn.steps.forEach((step, s) => {
        if (step.text) {
          messages.push({ id: `a-${t}-${s}`, sessionId: id, role: 'assistant', content: step.text, timestamp: stamp(8000) });
          return;
        }
        const toolUseId = `tool-${t}-${s}`;
        messages.push({ id: `${toolUseId}-use`, sessionId: id, role: 'tool_use', toolUseId, toolName: step.tool, toolInput: step.input, content: step.tool, timestamp: stamp(4000) });
        if (step.pending) return;
        messages.push({ id: `${toolUseId}-result`, sessionId: id, role: 'tool_result', toolUseId, toolName: step.tool, toolInput: step.input, toolResult: step.result, content: step.result, isError: !!step.isError, timestamp: stamp(6000) });
      });
    });
    // 进行中一轮：会话状态为 running 且刚有活动，渲染层才会走「处理中」分支。
    const sessions = store.getState().sessions.map(s => s.id === id ? { ...s, status: 'running' } : s);
    const lastActivities = { ...store.getState().lastActivities, [id]: { type: 'tool_use', detail: 'pdfinfo', timestamp: new Date().toISOString() } };
    store.setState({ sessions, lastActivities, conversations: { [id]: messages }, conversationLoading: {}, streamingSessions: new Set([id]) });
    window.__previewKeepAlive = setInterval(() => {
      const cur = store.getState();
      // 主进程状态刷新会把会话改回 waiting_input，预览期间持续覆盖为进行中。
      store.setState({
        sessions: cur.sessions.map(s => s.id === id ? { ...s, status: 'running' } : s),
        streamingSessions: new Set([...(cur.streamingSessions || []), id]),
        lastActivities: { ...cur.lastActivities, [id]: { ...cur.lastActivities[id], timestamp: new Date().toISOString() } },
      });
    }, 300);
  }, { id: sessionId, fixture: FIXTURE });

  await page.waitForTimeout(2500);

  const collect = () => page.evaluate(() => {
    const visible = el => el.offsetParent !== null && getComputedStyle(el).display !== 'none';
    const lines = [...document.querySelectorAll('.wb-tool-group')].filter(visible).map(el => ({
      text: el.querySelector('button')?.innerText.replace(/\s+/g, ' ').trim(),
      failed: el.dataset.failed === 'true',
    }));
    const headers = [...document.querySelectorAll('button[aria-expanded]')].filter(visible)
      .map(el => el.innerText.replace(/\s+/g, ' ').trim()).filter(t => /已处理|已完成/.test(t));
    return { lines, headers };
  });
  const report = (title, data) => {
    console.log(`=== ${title} ===`);
    for (const header of data.headers) console.log('  [轮次头]', header);
    for (const line of data.lines) console.log('  ', line.failed ? '[失败]' : '[工具]', line.text);
  };

  console.log('store state:', JSON.stringify(await page.evaluate(async id => {
    const module = await import('./assets/index-0LVJEr5c.js');
    const source = await (await fetch('./assets/index-0LVJEr5c.js')).text();
    const store = module[(source.match(/useSessionStore as (\w+)/) || [])[1]];
    const st = store.getState();
    return { streaming: st.streamingSessions?.has(id), status: st.sessions.find(s => s.id === id)?.status };
  }, sessionId)));
  const live = await collect();
  report('默认视图', live);
  await page.screenshot({ path: path.join(output, '01-collapsed.png') });

  // 展开结束的那一轮，查看它的完整过程。
  const settled = page.locator('button[aria-expanded]').filter({ hasText: /已完成/ }).first();
  if (await settled.count()) { await settled.click(); await page.waitForTimeout(800); }
  const expanded = await collect();
  report('展开结束轮', expanded);
  await page.screenshot({ path: path.join(output, '02-expanded.png'), fullPage: true });

  // 进行中一轮滚到可见区域单独截图。
  await page.locator('.wb-tool-group[data-failed="true"]').first().scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(output, '03-live.png') });
  fs.writeFileSync(path.join(output, 'stats.json'), JSON.stringify({ live, expanded }, null, 2));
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
