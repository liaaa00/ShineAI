import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

const artifactsDir = path.join(root, 'artifacts', 'dual-session-fluency');
fs.mkdirSync(artifactsDir, { recursive: true });
const output = path.join(process.env.FEIBO_TMP || path.join(root, '.test-data'), `dual-fluency-${Date.now()}`);
const profile = path.join(output, 'profile');
const workspace = path.join(output, 'workspace');
fs.mkdirSync(workspace, { recursive: true });

const report = {
  date: new Date().toISOString(),
  checks: {},
  metrics: {},
  errors: [],
  scope: 'Isolated local dual-stream SSE benchmark (standalone SessionChatWindow + split-2 + wallpaper material ON); no remote model calls'
};

let streamAChunks = 0;
let streamBChunks = 0;
let stopStreaming = false;
let app, page, chatWindowPage;

function sendSse(res, delta, finish = null) {
  res.write(`data: ${JSON.stringify({ id: 'dual-fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
}

const server = http.createServer(async (req, res) => {
  try {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (body.stream !== true) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '双开流畅度测试' }, finish_reason: 'stop' }] }));
      return;
    }
    const lastUser = [...(body.messages || [])].reverse().find(m => m.role === 'user')?.content || '';
    const isSessionB = String(lastUser).includes('SESSION_B');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });

    const codeSample = '```ts\nconst streamRate = 40;\nfunction compute(x: number) { return x * 2; }\n```\n\n';
    for (let i = 0; i < 160 && !res.destroyed && !stopStreaming; i++) {
      if (i % 5 === 0) {
        sendSse(res, { reasoning_content: `思考片段 ${i} ` });
      }
      const token = i === 15 ? codeSample : `${isSessionB ? 'B' : 'A'}-${i}${i % 6 === 0 ? '\n\n' : ' '}`;
      sendSse(res, { content: token });
      if (isSessionB) streamBChunks++;
      else streamAChunks++;
      await delay(25);
    }
    if (!res.destroyed) {
      sendSse(res, {}, 'stop');
      res.end('data: [DONE]\n\n');
    }
  } catch (err) {
    report.errors.push(err.message);
    res.destroy();
  }
});

async function until(predicate, label, timeout = 15000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (await predicate()) return;
    await delay(30);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function installPerfProbe(targetPage) {
  await targetPage.evaluate(() => {
    const state = {
      longTasks: [],
      frameGapsMs: [],
      active: true,
      rafId: 0
    };
    window.__dualPerfProbe = state;
    try {
      const obs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.longTasks.push({ startTime: Math.round(entry.startTime), duration: Math.round(entry.duration * 10) / 10 });
        }
      });
      obs.observe({ type: 'longtask', buffered: false });
      state.obs = obs;
    } catch {}
    let last = performance.now();
    const tick = (now) => {
      if (!state.active) return;
      state.frameGapsMs.push(Math.round((now - last) * 10) / 10);
      last = now;
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  });
}

async function collectPerfProbe(targetPage) {
  return targetPage.evaluate(() => {
    const state = window.__dualPerfProbe;
    if (!state) return null;
    state.active = false;
    if (state.rafId) cancelAnimationFrame(state.rafId);
    try { state.obs?.disconnect(); } catch {}
    const sortedGaps = [...state.frameGapsMs].sort((a, b) => a - b);
    const sortedTasks = [...state.longTasks].map(t => t.duration).sort((a, b) => a - b);
    const maxGap = sortedGaps.length ? sortedGaps[sortedGaps.length - 1] : 0;
    const p95Gap = sortedGaps.length ? sortedGaps[Math.min(sortedGaps.length - 1, Math.floor(sortedGaps.length * 0.95))] : 0;
    const maxLongTask = sortedTasks.length ? sortedTasks[sortedTasks.length - 1] : 0;
    const tasksOver150 = sortedTasks.filter(d => d >= 150).length;
    const tasksOver300 = sortedTasks.filter(d => d >= 300).length;
    return {
      framesSampled: sortedGaps.length,
      p95FrameGapMs: p95Gap,
      maxFrameGapMs: maxGap,
      longTaskCount: sortedTasks.length,
      longTasksOver150Ms: tasksOver150,
      longTasksOver300Ms: tasksOver300,
      maxLongTaskMs: maxLongTask
    };
  });
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  ({ app, page } = await openIsolatedDevApp(profile, { auth: 19862, meeting: 18662 }, { SHINEAI_TEST_LANGUAGE: 'zh-CN' }));
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.errors.push(`main: ${error.message}`));
  await completeOnboarding(page);

  const source = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  const aliases = Object.fromEntries(['useSessionStore', 'useUIStore'].map(name => [name, source.match(new RegExp(`${name} as (\\w+)`))[1]]));

  // Enable glass wallpaper + material system to stress dev-occlusion + dev-material
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1280;
    c.height = 720;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 1280, 720);
    g.addColorStop(0, '#9ec4dd');
    g.addColorStop(1, '#e8d7b6');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1280, 720);
    return c.toDataURL().split(',')[1];
  });
  await page.evaluate(async (base64Png) => {
    const got = await window.development.appearance.get();
    const config = got.config;
    config.enabled = true;
    for (const mode of ['light', 'dark']) {
      config[mode].strength = 100;
      config[mode].transparency = 100;
      config[mode].wallpaper = { data: base64Png, ext: 'png', source: 'dual-fluency' };
    }
    const saved = await window.development.appearance.save(config);
    if (!saved?.success) throw new Error('Failed to save appearance wallpaper');
  }, png);

  const ids = await page.evaluate(async ({ workspace, base, aliases }) => {
    const api = window.shineAI;
    await api.settings.update('backgroundAiAnalysisEnabled', false);
    const p = await api.provider.create({
      id: 'dual-stream-fixture',
      name: '双开流式测试',
      adapterType: 'openai-api',
      command: 'api',
      enabled: true,
      apiBaseUrl: base,
      apiKey: 'fixture-only',
      defaultModel: 'fixture'
    });
    const providerId = p.provider?.id || p.data?.id || p.id;
    const createdIds = [];
    for (const name of ['双开会话A', '双开会话B', '后台标签C']) {
      const result = await api.session.create({
        name,
        workingDirectory: workspace,
        providerId,
        model: 'fixture',
        permissionMode: 'full_auto',
        worktreeEnabled: false
      });
      if (!result.success) throw new Error(JSON.stringify(result));
      createdIds.push(result.sessionId || result.id);
    }
    const bundle = await import('./assets/index-0LVJEr5c.js');
    await bundle[aliases.useSessionStore].getState().fetchSessions();
    bundle[aliases.useUIStore].getState().setActiveWorkspace('project');
    bundle[aliases.useUIStore].setState({ newSessionEntryActive: false });
    bundle[aliases.useSessionStore].getState().selectSession(createdIds[0]);
    return createdIds;
  }, { workspace, base: `http://127.0.0.1:${server.address().port}/v1`, aliases });

  const [sessionA, sessionB, sessionC] = ids;

  // Open standalone SessionChatWindow for sessionB
  await page.evaluate(async (sid) => {
    await window.shineAI.sessionChatWindow.openWindow(sid, '双开会话B');
  }, sessionB);
  await until(() => Boolean(app.windows().find(w => w.url().includes('session-chat-window'))), 'standalone SessionChatWindow open');
  chatWindowPage = app.windows().find(w => w.url().includes('session-chat-window'));
  assert.ok(chatWindowPage, 'standalone SessionChatWindow page must exist');
  chatWindowPage.on('pageerror', error => report.errors.push(`chatWindow: ${error.message}`));
  await chatWindowPage.locator('[data-shine-composer]').waitFor({ state: 'visible', timeout: 15000 });

  // Phase 1: Concurrent streaming across MainWindow (sessionA) + SessionChatWindow (sessionB)
  await installPerfProbe(page);
  await installPerfProbe(chatWindowPage);

  await Promise.all([
    page.evaluate(async (sid) => {
      await window.shineAI.session.sendMessage(sid, 'SESSION_A 请并发流式输出');
    }, sessionA),
    chatWindowPage.evaluate(async (sid) => {
      await window.shineAI.session.sendMessage(sid, 'SESSION_B 请并发流式输出');
    }, sessionB)
  ]);

  await until(() => streamAChunks >= 20 && streamBChunks >= 20, 'both SSE streams delivering');

  // Verify typing responsiveness inside MainWindow while both windows stream concurrently
  const mainComposer = page.locator('[data-shine-composer] [data-shine-composer-editor]:visible').first();
  const typeStart = performance.now();
  await mainComposer.click();
  await page.keyboard.type('typing_while_dual_streaming');
  const typeElapsedMs = Math.round((performance.now() - typeStart) * 10) / 10;
  const typedText = await mainComposer.evaluate(el => el.value ?? el.textContent ?? '');
  assert.ok(typedText.includes('typing_while_dual_streaming'), 'composer must accept input cleanly while dual streaming');

  await until(() => streamAChunks >= 55 && streamBChunks >= 55, 'sustained dual-window stream');
  const mainDualMetrics = await collectPerfProbe(page);
  const childDualMetrics = await collectPerfProbe(chatWindowPage);
  report.metrics.dualWindows = {
    streamAChunks,
    streamBChunks,
    typeElapsedMs,
    mainWindow: mainDualMetrics,
    sessionChatWindow: childDualMetrics
  };

  // Verify standalone SessionChatWindow only buffered sessionB in its store
  const scopedCheck = await chatWindowPage.evaluate(async ({ sessionA, sessionB, alias }) => {
    const bundle = await import('./assets/index-0LVJEr5c.js');
    const conversations = bundle[alias].getState().conversations;
    return {
      hasSessionAInStandalone: Array.isArray(conversations[sessionA]) && conversations[sessionA].length > 0,
      hasSessionBInStandalone: Array.isArray(conversations[sessionB]) && conversations[sessionB].length > 0
    };
  }, { sessionA, sessionB, alias: aliases.useSessionStore });
  assert.equal(scopedCheck.hasSessionAInStandalone, false, 'standalone SessionChatWindow must ignore sessionA messages');
  assert.equal(scopedCheck.hasSessionBInStandalone, true, 'standalone SessionChatWindow must receive sessionB messages');
  report.checks.standaloneWindowScopedIsolation = true;

  // Assert bounded blocking during dual-window streaming (historical freeze had >7000ms longtasks)
  assert.ok(mainDualMetrics.maxLongTaskMs < 600, `mainWindow maxLongTaskMs too high: ${mainDualMetrics.maxLongTaskMs}`);
  assert.ok(childDualMetrics.maxLongTaskMs < 600, `sessionChatWindow maxLongTaskMs too high: ${childDualMetrics.maxLongTaskMs}`);
  report.checks.dualWindowFluency = true;

  // Phase 2: Close child window, open split-2 in MainWindow + background tab C, stream A & B concurrently
  await chatWindowPage.close();
  chatWindowPage = null;

  const chunksABeforeSplit = streamAChunks;
  const chunksBBeforeSplit = streamBChunks;
  await page.evaluate(({ sessionA, sessionB, sessionC, aliases }) => {
    import('./assets/index-0LVJEr5c.js').then((bundle) => {
      const ui = bundle[aliases.useUIStore].getState();
      const sess = bundle[aliases.useSessionStore].getState();
      sess.selectSession(sessionA);
      sess.selectSession(sessionB);
      sess.selectSession(sessionC);
      sess.selectSession(sessionA);
      ui.setSessionDisplayMode('split-2');
    });
  }, { sessionA, sessionB, sessionC, aliases });
  await delay(300);

  await installPerfProbe(page);
  await page.evaluate(async ({ sessionA, sessionB }) => {
    await Promise.all([
      window.shineAI.session.sendMessage(sessionA, 'SESSION_A split-2 并发流'),
      window.shineAI.session.sendMessage(sessionB, 'SESSION_B split-2 并发流')
    ]);
  }, { sessionA, sessionB });

  await until(() => (streamAChunks - chunksABeforeSplit) >= 40 && (streamBChunks - chunksBBeforeSplit) >= 40, 'split-2 concurrent streaming');
  const split2Metrics = await collectPerfProbe(page);
  report.metrics.split2 = split2Metrics;
  assert.ok(split2Metrics.maxLongTaskMs < 600, `split-2 maxLongTaskMs too high: ${split2Metrics.maxLongTaskMs}`);
  report.checks.split2Fluency = true;
  assert.equal(report.errors.length, 0, report.errors.join('\n'));
} catch (err) {
  report.errors.push(err?.stack || String(err));
  process.exitCode = 1;
} finally {
  stopStreaming = true;
  if (app) await app.close().catch(() => {});
  server.close();
  fs.writeFileSync(path.join(artifactsDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
