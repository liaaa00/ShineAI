import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

const output = path.join(process.env.FEIBO_TMP || path.join(root, '.test-data'), `live-conversation-${Date.now()}`);
const profile = path.join(output, 'profile');
const workspace = path.join(output, 'workspace');
fs.mkdirSync(workspace, { recursive: true });
const historySize = 800;
const report = { historySize, chunkIntervalMs: 35, checks: {}, timings: {}, errors: [] };
const requests = [];
const auxiliaryRequests = [];
let chunks = 0;
let app, page;

function event(res, delta, finish = null) {
  res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
}
const server = http.createServer(async (req, res) => {
  try {
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    // Session metadata can request a non-streaming completion independently of the turn.
    if (body.stream !== true) {
      auxiliaryRequests.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '长会话运行样例' }, finish_reason: 'stop' }] }));
      return;
    }
    const current = { index: requests.length, body };
    requests.push(current);
    current.disconnected = new Promise(resolve => res.once('close', () => resolve(Date.now())));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (current.index < 3) {
      event(res, { content: `准备检查 ${current.index + 1}。\n\n` });
      event(res, { tool_calls: [{ index: 0, id: `fixture-plan-${current.index}`, type: 'function', function: { name: 'update_plan', arguments: JSON.stringify({ steps: [{ step: `本地样例 ${current.index + 1}`, status: 'in_progress' }] }) } }] });
      event(res, {}, 'tool_calls');
      res.end('data: [DONE]\n\n');
      return;
    }
    if (current.index === 3) {
      for (let i = 0; i < 2400 && !res.destroyed; i++) {
        event(res, { content: `${i % 4 === 0 ? '\n\n' : ''}流式片段 ${i}：本地样例 ` });
        chunks++;
        await delay(report.chunkIntervalMs);
      }
    } else {
      event(res, { content: '补充消息已到达本地样例接口。' });
    }
    if (!res.destroyed) {
      event(res, {}, 'stop');
      res.end('data: [DONE]\n\n');
    }
  } catch (error) {
    report.errors.push(error.message);
    res.destroy();
  }
});

async function until(predicate, label, timeout = 12000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (await predicate()) return;
    await delay(30);
  }
  throw Error(`Timed out: ${label}`);
}
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = q => Math.round(sorted[Math.ceil(sorted.length * q) - 1] * 10) / 10;
  return { samples: sorted.length, p50Ms: at(.5), p95Ms: at(.95), maxMs: at(1) };
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  ({ app, page } = await openIsolatedDevApp(profile, { auth: 19852, meeting: 18652 }, { SHINEAI_TEST_LANGUAGE: 'zh-CN' }));
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.errors.push(error.message));
  await completeOnboarding(page);
  const source = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  const aliases = Object.fromEntries(['useSessionStore', 'useUIStore'].map(name => [name, source.match(new RegExp(`${name} as (\\w+)`))[1]]));
  const ids = await page.evaluate(async ({ workspace, base, aliases }) => {
    const api = window.shineAI;
    await api.settings.update('backgroundAiAnalysisEnabled', false);
    const p = await api.provider.create({ id: 'local-stream-fixture', name: '流式回归样例', adapterType: 'openai-api', command: 'api', enabled: true, apiBaseUrl: base, apiKey: 'fixture-only', defaultModel: 'fixture' });
    const providerId = p.provider?.id || p.data?.id || p.id;
    const ids = [];
    for (const name of ['长会话运行样例', '独立草稿样例']) {
      const result = await api.session.create({ name, workingDirectory: workspace, providerId, model: 'fixture', permissionMode: 'full_auto', worktreeEnabled: false });
      if (!result.success) throw Error(JSON.stringify(result));
      ids.push(result.sessionId || result.id);
    }
    const bundle = await import('./assets/index-0LVJEr5c.js');
    await bundle[aliases.useSessionStore].getState().fetchSessions();
    bundle[aliases.useUIStore].getState().setActiveWorkspace('project');
    bundle[aliases.useUIStore].setState({ newSessionEntryActive: false });
    return ids;
  }, { workspace, base: `http://127.0.0.1:${server.address().port}/v1`, aliases });
  const [liveId, otherId] = ids;
  await app.evaluate(({ app }, { profile, root, ids, historySize }) => {
    if (app.getPath('userData') !== profile) throw Error('Unexpected fixture profile');
    const path = process.getBuiltinModule('path');
    const require = process.getBuiltinModule('module').createRequire(path.join(root, 'out/main/index.js'));
    const db = new (require('better-sqlite3'))(path.join(profile, 'dev', 'claudeops.db'), { fileMustExist: true });
    try {
      const insert = db.prepare("INSERT INTO conversation_messages(session_id,message_id,role,type,content,timestamp) VALUES(?,?,?,'text',?,?)");
      db.transaction(() => {
        for (const [id, count] of [[ids[0], historySize], [ids[1], 2]]) {
          for (let i = 0; i < count; i++) {
            const text = id === ids[1] ? `独立会话记录 ${i}` : `长历史记录 ${i}\n\n**样例内容**\n\n用于观察流式输出期间的阅读位置。\n\n- 第一项\n- 第二项`;
            insert.run(id, `${id}-history-${i}`, i % 2 ? 'assistant' : 'user', text, new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString());
          }
        }
      })();
    } finally { db.close(); }
  }, { profile, root, ids, historySize });
  const row = id => page.locator(`[data-tour="session-list"] [data-session-id="${id}"]`).first();
  const transcript = page.locator('[data-shine-transcript]:visible').first();
  const composer = page.locator('[data-shine-composer] [data-shine-composer-editor]:visible').first();
  const readComposer = () => composer.evaluate(el => el.value ?? el.textContent ?? '');
  const stop = page.locator('[data-testid="stop-generating-row"] button:visible').first();
  const send = page.locator('[data-shine-composer] [data-composer-send]:visible').first();
  const state = () => page.evaluate(id => window.development.inputFlow.get(id), liveId);
  await row(liveId).click();
  await transcript.getByText(/长历史记录 799/).first().waitFor();
  await composer.fill('开始本地流式验证');
  await send.click();
  await until(() => chunks >= 10, 'live SSE chunks');
  await stop.waitFor();
  await transcript.getByText(/流式片段 0/).first().waitFor();
  const toolGroup = transcript.locator('.wb-tool-group').last();
  assert.equal(await toolGroup.locator(':scope > button[aria-expanded]').count(),0);
  await toolGroup.locator('.wb-tool-row').first().click();
  await toolGroup.locator('[data-shine-tool-detail]').first().waitFor();
  report.checks.toolDetailsDuringStreaming = true;

  await transcript.hover();
  await page.mouse.wheel(0, -2500);
  const readAnchor = () => transcript.evaluate(el => {
    const top = el.getBoundingClientRect().top;
    const node = [...el.querySelectorAll('[data-message-id]')].find(item => item.getBoundingClientRect().bottom > top + 4);
    return { id: node?.dataset.messageId, offset: node?.getBoundingClientRect().top - top, top: el.scrollTop, bottom: el.scrollHeight - el.scrollTop - el.clientHeight };
  });
  await until(async () => (await readAnchor()).bottom > 500, 'move away from streaming tail');
  const before = await readAnchor();
  assert.ok(before.id);
  const beforeChunks = chunks;
  // An occluded window throttles requestAnimationFrame to ~1s even when the main thread is idle,
  // which used to look like a 700-900ms typing stall. Focus the window and also sample the
  // event-loop delay through a MessageChannel, which is not tied to compositor vsync.
  await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes('/renderer/index.html')) || BrowserWindow.getAllWindows()[0]; win?.show(); win?.focus(); });
  await composer.focus();
  await composer.evaluate(el => {
    window.__liveInputFrames = [];
    window.__liveInputMacro = [];
    el.addEventListener('input', event => {
      const time = event.timeStamp;
      requestAnimationFrame(() => window.__liveInputFrames.push(performance.now() - time));
      const channel = new MessageChannel();
      channel.port1.onmessage = () => window.__liveInputMacro.push(performance.now() - time);
      channel.port2.postMessage(0);
    });
  });
  const draft = 'typing through streaming output';
  await page.keyboard.type(draft, { delay: 25 });
  await until(() => chunks >= beforeChunks + 20, 'SSE continues while typing');
  assert.equal(await readComposer(), draft);
  await until(async () => await page.evaluate(() => window.__liveInputFrames.length) >= draft.length, 'input event frame samples');
  await until(async () => await page.evaluate(() => window.__liveInputMacro.length) >= draft.length, 'input event macro samples');
  report.timings.inputEventToFrame = stats(await page.evaluate(() => window.__liveInputFrames));
  report.timings.inputEventToMacrotask = stats(await page.evaluate(() => window.__liveInputMacro));
  assert.ok(report.timings.inputEventToFrame.p95Ms <= 120, `input event to frame is too slow: ${JSON.stringify(report.timings.inputEventToFrame)}`);
  assert.ok(report.timings.inputEventToMacrotask.p95Ms <= 120, `input event handling is too slow: ${JSON.stringify(report.timings.inputEventToMacrotask)}`);
  const after = await readAnchor();
  report.reading = { before, after };
  assert.equal(after.id, before.id, 'streaming moved the visible message');
  assert.ok(Math.abs(after.offset - before.offset) <= 16, 'streaming shifted the reading position');
  report.checks.readingAnchorDuringStreaming = true;

  let started = performance.now();
  await row(otherId).click();
  await transcript.getByText('独立会话记录 1', { exact: true }).waitFor();
  report.timings.switchAwayMs = Math.round(performance.now() - started);
  const otherDraft = '独立会话的新草稿';
  assert.equal(await readComposer(), '');
  await composer.fill(otherDraft);
  started = performance.now();
  await row(liveId).click();
  await stop.waitFor();
  await until(async () => await readComposer() === draft, 'return restores draft');
  report.timings.switchBackMs = Math.round(performance.now() - started);
  const returned = await readAnchor();
  report.reading.returned = returned;
  assert.equal(returned.id, before.id, 'reopening the conversation lost the reading position');
  assert.ok(Math.abs(returned.offset - before.offset) <= 16, 'reopening shifted the reading position');
  report.checks.switchRestoresDraftAndReading = true;

  const queued = '排队撤回测试';
  await composer.fill(queued);
  await send.click();
  await until(async () => (await state()).inputs.some(input => input.text === queued && input.canCancel), 'new message is cancellable');
  await composer.fill(draft);
  const queueCard = page.getByTestId('input-flow-card');
  await queueCard.waitFor();
  if (await queueCard.getAttribute('data-expanded') !== 'true') {
    await queueCard.locator('.shine-queue-card-title').click();
  }
  await page.getByTestId('input-flow-status').getByRole('button', { name: '撤回', exact: true }).click();
  await until(async () => await readComposer() === `${draft}\n\n${queued}`, 'withdraw restores draft with appended text');
  assert.ok(!requests.some(entry => JSON.stringify(entry.body).includes(queued)));
  report.checks.queueWithdrawRestoresDraft = true;
  const stoppedText = '停止后取回这条尚未发送的消息';
  const existingDraft = `${draft}\n\n${queued}`;
  await composer.fill(stoppedText);
  await send.click();
  const stoppedInput = () => state().then(value => value.inputs.find(input => input.text === stoppedText));
  await until(async () => (await stoppedInput())?.canCancel, 'second input is still in the local queue');
  await composer.fill(existingDraft);
  await stop.evaluate(button => button.addEventListener('click', () => { window.__liveStopStarted = Date.now(); }, { once: true, capture: true }));
  const disconnected = requests[3].disconnected;
  await stop.click();
  await stop.waitFor({ state: 'hidden' });
  const idleAt = Date.now();
  const stoppedAt = await page.evaluate(() => window.__liveStopStarted);
  report.timings.stopToIdleUiMs = idleAt - stoppedAt;
  report.timings.stopToHttpDisconnectMs = (await disconnected) - stoppedAt;
  assert.ok(report.timings.stopToHttpDisconnectMs >= 0);
  const stoppedNotice = page.getByTestId('input-flow-stopped').filter({ hasText: stoppedText });
  await stoppedNotice.getByText('停止时未发送', { exact: true }).waitFor();
  assert.equal((await stoppedInput()).stoppedWhileQueued, true);
  assert.equal(await readComposer(), existingDraft);
  await stoppedNotice.getByRole('button', { name: '放回输入框', exact: true }).click();
  await until(async () => await readComposer() === `${existingDraft}\n\n${stoppedText}`, 'stopped input is appended to the draft');
  await stoppedNotice.waitFor({ state: 'hidden' });
  assert.equal(requests.length, 4, 'stopping or restoring must not send another request');
  assert.ok(![...requests.map(entry => entry.body), ...auxiliaryRequests].some(body => JSON.stringify(body).includes(stoppedText)));
  report.checks.stopRecoversUnsentInputWithoutReplay = true;
  await row(otherId).click();
  await until(async () => await readComposer() === otherDraft, 'independent draft is restored');
  report.checks.stopAndIndependentDraft = true;
  await row(liveId).click();
  const recoveredDraft = `${existingDraft}\n\n${stoppedText}`;
  await until(async () => await readComposer() === recoveredDraft, 'recovered draft survives switching again');
  await send.click();
  await until(() => requests.length >= 5, 'manual send after stop reaches the fixture');
  assert.equal(requests.length, 5);
  const manualUserMessage = requests[4].body.messages.filter(message => message.role === 'user').at(-1);
  assert.ok(JSON.stringify(manualUserMessage).includes(stoppedText), 'only an explicit send delivers the recovered text');
  await transcript.getByText('补充消息已到达本地样例接口。', { exact: true }).waitFor();
  report.checks.explicitSendAfterStop = true;
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.errors.push(error.stack || String(error));
  process.exitCode = 1;
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png'), timeout: 5000 }).catch(() => {});
} finally {
  report.output = output;
  report.requests = requests.length;
  report.streamChunks = chunks;
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (server.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  if (app) await app.close();
}
