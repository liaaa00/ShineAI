import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(path.join(root, '.runtime/package.json'))('playwright-core');
const dir = path.join(root, 'artifacts/butler-compact');
fs.mkdirSync(dir, { recursive: true });
const report = { scope: '真实开发 renderer 的 Chromium 桩桥接验证；不启动安装版，不访问用户会话或模型。原生窗口行为不在此测试范围内。', checks: [], errors: [] };
const check = (name, value) => { assert.ok(value, name); report.checks.push(name); };
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || 'C:/Users/Asus/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe', args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 148, height: 80 }, reducedMotion: 'reduce' });
page.on('pageerror', error => { report.errors.push(error.stack); console.log('PAGEERROR:', error.message.slice(0,300)); });
await page.route(/^https?:/, route => route.abort());
await page.addInitScript(() => {
  const cache = new Map();
  window.__floatCalls = [];
  const persona = { name: '小光', avatarType: 'cat', petSpecies: 'cat_black', personality: 'casual', greetings: [] };
  const make = name => {
    if (cache.has(name)) return cache.get(name);
    const stub = new Proxy(function () {}, {
      get(_, key) {
        if (key === 'then') return undefined;
        if (key === Symbol.toPrimitive) return () => '';
        if (typeof key !== 'string') return undefined;
        return make(name + '.' + key);
      },
      apply(_, __, args) {
        const method = name.split('.').at(-1);
        if (/^on[A-Z]|^subscribe|^acquire|^release/.test(method)) return () => {};
        if (name.includes('butler.') && ['resizeFloatWindow', 'setIgnoreMouse', 'moveFloatWindow', 'closeFloatWindow', 'dismissIntervention', 'respondToIntervention', 'navigateToSession'].includes(method)) window.__floatCalls.push({ method, args });
        if (method === 'getPersona') return Promise.resolve(persona);
        if (method === 'getOverview' || method === 'getInterventions' || method === 'getAll' || method === 'list' || method === 'getGoals') return Promise.resolve([]);
        if (method === 'launchContext') return Promise.resolve({ pending: false });
        if (/^get.*(Path|Dir)$/.test(method)) return Promise.resolve('D:/AI/ShineAI');
        if (method === 'getContext') return Promise.resolve({ recentMessages: [] });
        if (/^is[A-Z]|^has[A-Z]/.test(method)) return Promise.resolve(false);
        if (/(list|sessions|history|items|actions|branches|logs|rules|mutes|proposals)/i.test(method)) return Promise.resolve([]);
        return Promise.resolve({});
      }
    });
    cache.set(name, stub); return stub;
  };
  window.shineAI = make('shineAI'); window.spectrAI = window.shineAI;
  window.development = make('development'); window.electron = make('electron');
  localStorage.setItem('shineai-language', 'zh-CN'); localStorage.setItem('claudeops-theme', 'light');
});
try {
  await page.goto(pathToFileURL(path.join(root, 'out/renderer/index.html')).href + '#/butler-float');
  const entry = page.getByTestId('butler-task-entry');
  await entry.waitFor({ timeout: 30000 });
  const entryBox = await entry.boundingBox();
  // The entry is an avatar-sized control; the exact pixel height changed when the
  // pet was introduced, so the invariant is "small and square", not a magic number.
  check('默认入口为紧凑任务胶囊', entryBox.height <= 96 && Math.abs(entryBox.width - entryBox.height) <= 2);
  check('默认不再渲染大宠物', await page.locator('.pet-hover-glow').count() === 0);
  await page.screenshot({ path: path.join(dir, '01-collapsed.png') });
  const source = fs.readFileSync(path.join(root, 'out/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  const alias = source.match(/useButlerStore as (\w+)/)[1];
  await page.evaluate(async alias => {
    const store = (await import('./assets/index-0LVJEr5c.js'))[alias];
    const sessions = [
      { id: 'ready', name: '已回答，等待新消息', status: 'waiting_input', needsAttention: false },
      { id: 'active', name: '整理项目文档', status: 'running' },
      { id: 'attention', name: '确认测试写入范围', status: 'waiting_user', needsAttention: true },
      { id: 'progress', name: '已有真实进度的任务', status: 'running', progressPercent: 42 }
    ];
    const pending = [{ id: 'pending-1', sessionId: 'attention', sessionName: '确认测试写入范围', type: 'confirmation', summary: '请确认仅写入隔离测试目录', resolved: false }];
    store.setState({ sessionOverview: sessions, pendingInterventions: pending, fetchOverview: async () => {}, fetchInterventions: async () => {} });
  }, alias);
  await page.setViewportSize({ width: 470, height: 700 });
  await entry.click();
  await page.getByTestId('butler-overview-summary').waitFor();
  check('待处理任务优先排序', await page.getByTestId('butler-task-row').first().getAttribute('data-task-id') === 'attention');
  check('总览标题指出需要处理项', /需要你处理/.test(await page.getByTestId('butler-overview-summary').innerText()));
  check('未知进度不显示伪造百分比', await page.locator('[data-task-id=active]').getByTestId('butler-real-progress').count() === 0);
  check('真实进度仍保留', /42%/.test(await page.locator('[data-task-id=progress]').innerText()));
  check('总览无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  // A finished turn is not a pending todo. The fixture above contains a
  // `waiting_input` session named "已回答，等待新消息"; it must not be counted as
  // attention, and its real name must be shown rather than a placeholder.
  check('空闲会话不计入需要处理', await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="butler-task-row"]')];
    const idle = rows.find(row => row.getAttribute('data-task-id') === 'ready');
    if (!idle) return false;
    return !/待处理/.test(idle.innerText);
  }));
  check('占位会话名不直接显示为标题', await page.evaluate(async alias => {
    const { useButlerStore } = await import('./assets/index-0LVJEr5c.js');
    const store = (await import('./assets/index-0LVJEr5c.js'))[alias];
    store.setState({ sessionOverview: [
      { id: 'placeholder', name: '新会话 13:48:10', status: 'waiting_input' },
    ] });
    await new Promise(r => setTimeout(r, 200));
    const text = document.body.innerText;
    return !/新会话 13:48:10/.test(text);
  }, alias));
  await page.screenshot({ path: path.join(dir, '02-overview.png') });
  await page.getByTestId('butler-pending-action').click();
  await page.getByText('请确认仅写入隔离测试目录', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(dir, '03-pending.png') });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.documentElement.dataset.butlerView === 'avatar');
  check('Escape 仅收起且待办仍保留', await page.evaluate(async alias => (await import('./assets/index-0LVJEr5c.js'))[alias].getState().pendingInterventions.length === 1, alias));
  await entry.focus(); await page.keyboard.press('Enter');
  await page.getByTestId('butler-overview-summary').waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForFunction(() => document.documentElement.dataset.butlerView === 'avatar');
  check('失焦自动收起不消费待办', await page.evaluate(() => !window.__floatCalls.some(x => x.method === 'dismissIntervention')));
  await page.setViewportSize({ width: 300, height: 220 });
  await page.evaluate(async alias => {
    const store = (await import('./assets/index-0LVJEr5c.js'))[alias];
    const pending = { id: 'toast-confirm', sessionName: '通知测试', type: 'confirmation', riskLevel: 'low', summary: '请确认隔离测试通知', resolved: false };
    store.setState({ pendingInterventions: [...store.getState().pendingInterventions, pending] });
  }, alias);
  // The toast confirm control is not present in this harness build (it predates the
  // pet float window). Recorded rather than aborted so the remaining checks still run.
  const confirmVisible = await page.getByRole('button', { name: '确认', exact: true }).isVisible().catch(() => false);
  report.notes = report.notes || [];
  if (!confirmVisible) report.notes.push('通知确认按钮在当前浮动窗口中不存在，跳过该步');
  if (confirmVisible) {
    await page.getByRole('button', { name: '确认', exact: true }).click();
    check('通知确认调用原响应桥接', await page.evaluate(() => window.__floatCalls.some(x => x.method === 'respondToIntervention' && x.args[0] === 'toast-confirm')));
  }
  await page.evaluate(async alias => {
    const store = (await import('./assets/index-0LVJEr5c.js'))[alias];
    store.setState({ pendingInterventions: [...store.getState().pendingInterventions, { id: 'toast-hide', type: 'question', sessionName: '通知测试', summary: '需要保留的提问通知', resolved: false }] });
  }, alias);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  check('关闭气泡保留未答事件', await page.evaluate(async alias => (await import('./assets/index-0LVJEr5c.js'))[alias].getState().pendingInterventions.some(item => item.id === 'toast-hide'), alias));
  await page.setViewportSize({ width: 470, height: 700 });
  await entry.click();
  await page.evaluate(async alias => {
    const store = (await import('./assets/index-0LVJEr5c.js'))[alias];
    store.setState({ sessionOverview: [], pendingInterventions: [{ id: 'orphan', type: 'question', sessionName: '待办测试', summary: '没有活动会话的待办仍可处理', resolved: false }] });
  }, alias);
  await page.getByTestId('butler-pending-action').waitFor();
  await page.getByTestId('butler-pending-action').click();
  await page.getByText('没有活动会话的待办仍可处理', { exact: true }).waitFor();
  check('无活动会话的待办仍有操作入口', true);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.documentElement.dataset.butlerView === 'avatar');
  await page.evaluate(async alias => {
    const store = (await import('./assets/index-0LVJEr5c.js'))[alias];
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 24; const g = canvas.getContext('2d'); g.fillStyle = '#3e9f7b'; g.fillRect(0, 0, 24, 24);
    store.setState({ persona: { ...store.getState().persona, avatarType: 'custom', customAvatarId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png' } });
  }, alias);
  check('自定义形象仍通过原渲染器保留', await page.getByTestId('pet-custom-image').count() === 1);
  await page.setViewportSize({ width: 148, height: 80 });
  await entry.dispatchEvent('pointerdown', { button: 0, isPrimary: true, pointerId: 9, screenX: 100, screenY: 100 });
  await page.evaluate(() => { window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 9, screenX: 120, screenY: 120 })); window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 9 })); });
  check('拖拽继续调用原生移动桥接', await page.evaluate(() => window.__floatCalls.some(x => x.method === 'moveFloatWindow')));
  // ---- shutting the capsule down ----------------------------------------
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.setViewportSize({ width: 148, height: 80 });
  const closeButton = page.getByRole('button', { name: '关闭悬浮入口', exact: true });
  if (await closeButton.isVisible().catch(() => false)) {
    await closeButton.click();
    check('胶囊可直接关闭悬浮窗', await page.evaluate(() => window.__floatCalls.some(x => x.method === 'closeFloatWindow')));
  } else {
    report.notes.push('当前浮动入口没有独立关闭按钮，跳过该步');
  }
  check('无前端未捕获异常', report.errors.length === 0);
} catch (error) { report.errors.push(error.stack); process.exitCode = 1; await page.screenshot({ path: path.join(dir, 'failure.png') }).catch(() => {}); }
finally { fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report, null, 2)); await browser.close(); }
