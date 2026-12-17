// Verify the existing disclosure controls in a real renderer with synthetic conversation history.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, completeOnboarding, openIsolatedDevApp } from './electron-test-helper.mjs';

const data = path.join(process.env.FEIBO_TMP || path.join(root, '.test-data'), `conversation-review-${Date.now()}`);
const workspace = path.join(data, 'workspace');
const output = path.join(data, "screenshots");
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(workspace, { recursive: true });

let app, page, sessionId;

// 每一步是一段正文或一次工具调用；正文与工具交替出现，与 WorkBuddy 截图同构。
const PRD = 'fixture-project/docs/prd/PRD-V0.2.md';
const FIXTURE = [
  {
    prompt: '帮我把 PRD 第 4 节的内部编号改成业务语言',
    steps: [
      { text: '我先确认第 4 节里内部编号出现的位置：' },
      { tool: 'Bash', input: { command: 'rg -n "SLC-|UC-" docs/prd' }, result: '3 处匹配' },
      { text: '共 3 处，都在第 4 节。先读一下上下文，避免改坏引用：' },
      { tool: 'Read', input: { file_path: PRD }, result: 'PRD-V0.2.md 共 320 行' },
      { tool: 'Grep', input: { pattern: '接口文档', path: 'fixture-project/docs/prd' }, result: '1 处引用' },
      { text: '开始替换，并跑一次构建校验：' },
      { tool: 'Edit', input: { file_path: PRD }, result: '已替换 12 处编号' },
      { tool: 'Bash', input: { command: 'npm run build' }, result: '构建成功' },
            { text: '### 已完成第 4 节的调整\n\n内部编号已换成业务术语，接口文档中的对应引用也已同步。\n\n- 审批规则与适用范围保持一致。\n- 构建通过，可以继续检查导出。\n\n```text\nBuild complete · 12 references updated\n```' },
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
      { tool: 'Read', input: { file_path: 'fixture-project/tmp/out.pdf' }, result: '已读取 out.pdf' },
      { text: '导出成功，正在核对页数：' },
      { tool: 'search_mcp_tools', input: {query:'web search'}, result: 'Tool execution error: Error: CallTool timed out after 15s for tool search_mcp_tools.', isError:true },
      ...Array.from({length:16},(_,i)=>[
        {text:`核验第 ${i+1} 项。`},
        {tool:'Read',input:{file_path:`fixture/step-${i}.md`},result:`已核验 ${i+1}`}
      ]).flat(),
      { tool: 'Bash', input: { command: 'pdfinfo tmp/out.pdf' }, pending: true },
    ],
  },
];

try {
  ({ app, page } = await openIsolatedDevApp(data, { auth: 19993, meeting: 18993 }, { SHINEAI_TEST_LANGUAGE: 'zh-CN' }));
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
      const start = turn.live ? now - 420000 : now - 1200000;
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

  const transcript = page.locator('[data-shine-transcript]:visible');
  await transcript.waitFor();
  const prompt = transcript.locator('.wb-user-bubble').first();
  const tool = transcript.locator('[data-tool-use-id="tool-1-1"] .wb-tool-row');
  await prompt.waitFor();
  await tool.waitFor();
  const style = await page.locator('link[href="./assets/dev-conversation.css"]').evaluate(el => Boolean(el.sheet));
  assert.equal(style, true);
  const code = transcript.locator('.markdown-code-block').first();
  await code.waitFor();
  const composer = page.locator('[data-composer-send]').first();
  await composer.waitFor();
  const positions = async () => {
    await transcript.evaluate(el => { el.scrollTop = 0; });
    await page.waitForTimeout(120);
  };
  await positions();
  const corner = await prompt.evaluate(el => getComputedStyle(el).borderBottomRightRadius);
  assert.equal(corner, '0px');
  const turn = transcript.locator('button.sa-summary[data-shine-turn-marker]').first();
  assert.equal(await turn.getAttribute('aria-expanded'), 'true');
  assert.doesNotMatch(await turn.innerText(), /内部编号/);
  const longRows = transcript.locator('[data-tool-use-id^="tool-1-"] .wb-tool-row');
  assert.equal(await longRows.count(),21);
  assert.equal(await longRows.locator('[data-running=true]').count(),1);
  assert.equal(await transcript.locator('.wb-tool-group > button,[data-testid="wb-live-window-fold"],.sa-plan').count(),0);
  assert.doesNotMatch((await longRows.allTextContents()).join(' '),/search_mcp_tools|node scripts|EACCES|RUN|pdfinfo/);
  assert.match(await longRows.filter({hasText:'查找可用工具'}).innerText(),/失败.*超时/);
  assert.equal(await transcript.locator('[data-shine-tool-detail]').count(),0);
  await turn.press('Enter');
  assert.equal(await turn.getAttribute('aria-expanded'), 'false');
  assert.equal(await longRows.count(),21);
  assert.equal(await transcript.locator('[data-tool-use-id^="tool-0-"]').count(),0);
  assert.equal(await transcript.getByText('我先确认第 4 节里内部编号出现的位置：', { exact: true }).count(), 0);
  assert.equal(await code.isVisible(), true);
  await transcript.screenshot({ path: path.join(output, 'collapsed-turn.png') });
  await turn.press('Enter');
  assert.equal(await turn.getAttribute('aria-expanded'), 'true');
  await transcript.getByText('我先确认第 4 节里内部编号出现的位置：', { exact: true }).waitFor();
  assert.equal(await transcript.locator('[data-tool-use-id^="tool-0-"] .wb-tool-row').count(),5);
  await positions();
  await transcript.screenshot({ path: path.join(output, 'expanded-turn.png') });
  const steps = transcript.locator('[data-shine-tool-steps]').filter({has:page.locator('[data-tool-use-id="tool-0-3"]')});
  await steps.waitFor();
  assert.equal(await steps.locator('.wb-tool-row[aria-expanded="false"]').count(), 2);
  assert.equal(await steps.locator('[data-shine-tool-detail]').count(), 0);
  await positions();
  await transcript.screenshot({ path: path.join(output, 'expanded-group.png') });
  const step = steps.locator('.wb-tool-row').first();
  await step.press('Space');
  assert.equal(await step.getAttribute('aria-expanded'), 'true');
  assert.match(await steps.locator('[data-shine-tool-detail]').innerText(), /320 行/);
  await positions();
  await transcript.screenshot({ path: path.join(output, 'tool-detail.png') });
  await tool.click();
  assert.equal(await tool.getAttribute('aria-expanded'), 'true');
  assert.match(await tool.innerText(), /失败/);
  const failedDetail = transcript.locator('[data-tool-use-id="tool-1-1"] [data-shine-tool-detail]');
  assert.match(await failedDetail.innerText(), /EACCES/);
  assert.match(await failedDetail.innerText(), /node scripts\/export\.mjs/);
  assert.equal(await step.getAttribute('aria-expanded'),'true');
  const lookup = longRows.filter({hasText:'查找可用工具'});
  await lookup.press('Enter');
  assert.equal(await transcript.locator('[data-shine-tool-detail]').filter({hasText:'CallTool timed out after 15s'}).count(),1);
  await lookup.press('Enter');
  assert.equal(await transcript.locator('[data-shine-tool-detail]').count(),2);
  await transcript.locator('[data-testid="live-process-tip"], [data-testid="waiting-model-placeholder"]').waitFor();
  await tool.scrollIntoViewIfNeeded();
  await transcript.screenshot({ path: path.join(output, 'failure-detail.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html')).setSize(1000, 800));
  await page.waitForTimeout(250);
  await positions();
  const geometry = await transcript.evaluate(el => ({ client: el.clientWidth, scroll: el.scrollWidth, inner: getComputedStyle(el).paddingLeft }));
  assert.ok(geometry.scroll <= geometry.client + 1, JSON.stringify(geometry));
  assert.equal(await composer.isVisible(), true);
  await transcript.screenshot({ path: path.join(output, 'narrow.png') });
  console.log(JSON.stringify({ output, corner, geometry, visibleLiveSteps:await longRows.count(), turnExpanded:true, failureExpanded:true, timeoutDetails:true, composerVisible:true }));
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
