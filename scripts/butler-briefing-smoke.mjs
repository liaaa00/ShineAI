// Verifies the briefing and the task overview against realistic session rows.
//
// The defect was visible in the shipped UI: a briefing listed "新会话 13:48:10"
// as a task that needed attention. This drives the real bundle with sessions that
// reproduce that state, so the check is about the rendered result rather than the
// internal helper.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(path.join(root, '.runtime/package.json'))('playwright-core');
const dir = path.join(root, 'artifacts/butler-briefing');
fs.mkdirSync(dir, { recursive: true });

const report = {
  scope: '真实开发 renderer 的 Chromium 桩桥接验证；不启动安装版，不访问用户会话或模型。',
  checks: {},
  errors: [],
};

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || 'C:/Users/Asus/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe',
  args: ['--allow-file-access-from-files'],
});
const page = await browser.newPage({ viewport: { width: 470, height: 700 }, reducedMotion: 'reduce' });
page.on('pageerror', error => report.errors.push(error.message));

await page.route(/^https?:/, route => route.abort());
await page.addInitScript(() => {
  const cache = new Map();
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
        if (method === 'getPersona') {
          return Promise.resolve({ name: '小光', avatarType: 'cat', petSpecies: 'cat_black', personality: 'casual', greetings: [] });
        }
        if (method === 'getOverview' || method === 'getInterventions' || method === 'getAll' || method === 'list' || method === 'getGoals') {
          return Promise.resolve([]);
        }
        if (method === 'launchContext') return Promise.resolve({ pending: false });
        if (method === 'getContext') return Promise.resolve({ recentMessages: [] });
        if (/^is[A-Z]|^has[A-Z]/.test(method)) return Promise.resolve(false);
        if (/^get.*(Path|Dir)$/.test(method)) return Promise.resolve('D:/AI/ShineAI');
        // Anything that reads a collection must resolve to an array: the float
        // window calls .filter() on the result of the team-instance load.
        if (/(list|sessions|instances|history|items|actions|branches|logs|rules|mutes|proposals)/i.test(method)) return Promise.resolve([]);
        return Promise.resolve({});
      },
    });
    cache.set(name, stub);
    return stub;
  };
  window.shineAI = make('shineAI');
  window.spectrAI = window.shineAI;
  window.development = make('development');
  window.electron = make('electron');
  localStorage.setItem('shineai-language', 'zh-CN');
  localStorage.setItem('claudeops-theme', 'light');
});

try {
  await page.goto(pathToFileURL(path.join(root, 'out/renderer/index.html')).href + '#/butler-float');
  await page.getByTestId('butler-task-entry').waitFor({ timeout: 30000 });

  const source = fs.readFileSync(path.join(root, 'out/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  const alias = source.match(/useButlerStore as (\w+)/)[1];

  // Sessions mirroring the reported state: completed-but-idle sessions carrying
  // auto-generated names, one genuinely blocked session, one active run.
  await page.evaluate(async alias => {
    const store = (await import('./assets/index-0LVJEr5c.js'))[alias];
    store.setState({
      sessionOverview: [
        { id: 's1', name: '新会话 13:48:10', status: 'waiting_input' },
        { id: 's2', name: '新会话 08:29:02', status: 'waiting_input' },
        { id: 's3', name: '分析 desktop-agent-ui 项目', status: 'waiting_confirmation', needsAttention: true },
        { id: 's4', name: '初音未来HTML页面制作', status: 'running' },
      ],
      pendingInterventions: [],
      fetchOverview: async () => {},
      fetchInterventions: async () => {},
    });
  }, alias);

  await page.getByTestId('butler-task-entry').click();
  await page.getByTestId('butler-overview-summary').waitFor();

  const summary = await page.getByTestId('butler-overview-summary').innerText();
  report.checks.summaryCountsOnlyBlocked = /需要你处理/.test(summary);
  // Only s3 is blocked; the two idle sessions must not inflate the count.
  report.checks.blockedCountIsOne = /需要你处理\D*1\b/.test(summary);

  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="butler-task-row"]')].map(row => ({
      id: row.getAttribute('data-task-id'),
      text: row.innerText.replace(/\s+/g, ' ').trim(),
    })),
  );
  report.rows = rows;
  const byId = Object.fromEntries(rows.map(row => [row.id, row.text]));
  report.checks.idleNotMarkedPending = !/待处理/.test(byId.s1 || '') && !/待处理/.test(byId.s2 || '');
  report.checks.blockedMarkedPending = /待处理/.test(byId.s3 || '');
  // The placeholder name must not be presented as the task title.
  report.checks.placeholderTitleHidden = !rows.some(row => /新会话 1?:?\d{2}:\d{2}/.test(row.text));

  await page.screenshot({ path: path.join(dir, 'overview.png') });
  await page.getByTestId('butler-stat-filter').first().click();
  await page.screenshot({ path: path.join(dir, 'filtered.png') });
} catch (error) {
  report.errors.push(error.stack);
  await page.screenshot({ path: path.join(dir, 'failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
}
