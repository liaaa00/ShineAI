import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

if (process.argv.includes('--serve')) {
  const trace = process.argv[process.argv.indexOf('--serve') + 1];
  let thread, sequence = 0, attempts = 0, scenario;
  const output = data => console.log(JSON.stringify(data));
  const notify = (method, params) => output({ jsonrpc: '2.0', method, params });
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const reply = result => output({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') reply({ serverInfo: { version: '0.172.0-fixture' } });
    else if (method === 'thread/start' || method === 'thread/resume') {
      thread = params.threadId || `recovery-thread-${process.pid}`; reply({ thread: { id: thread } });
    } else if (method === 'turn/start') {
      const text = params.input.map(i => i.text || '').join('\n');
      scenario ||= text.match(/RECOVERY_(SUCCESS|EXHAUST|STOP)/)?.[1];
      const turn = { id: `turn-${++sequence}`, status: 'inProgress', items: [] }; attempts++;
      fs.appendFileSync(trace, JSON.stringify({ method, scenario, attempt: attempts, threadId: params.threadId, hidden: text.includes('TRANSIENT_STREAM_RECOVERY') }) + '\n');
      reply({ turn });
      setTimeout(() => {
        if (attempts === 1 || scenario === 'EXHAUST') {
          const error = { message: 'unexpected status 502 Bad Gateway: upstream unavailable' };
          // Exercise the path previously mistaken for WebSocket fallback.
          notify('error', { threadId: thread, turnId: turn.id, error: { message: 'Reconnecting 5/5', additionalDetails: error.message + ', url: https://fixture.invalid/v1/responses' } });
          notify('error', { threadId: thread, turnId: turn.id, error });
          notify('turn/completed', { threadId: thread, turn: { ...turn, status: 'failed', error } });
        } else {
          const item = { id: `reply-${turn.id}`, type: 'agentMessage', text: 'RECOVERY_OK' };
          notify('item/started', { threadId: thread, turnId: turn.id, item });
          notify('item/agentMessage/delta', { threadId: thread, turnId: turn.id, itemId: item.id, delta: item.text });
          setTimeout(() => {
            notify('item/completed', { threadId: thread, turnId: turn.id, item });
            notify('turn/completed', { threadId: thread, turn: { ...turn, status: 'completed', error: null, items: [item] } });
          }, 1500);
        }
      }, 1000);
    } else if (method === 'mcpServerStatus/list') reply({ data: [], nextCursor: null });
    else reply({});
  }
} else {
  const directory = fs.mkdtempSync(path.join(process.env.FEIBO_TMP || path.join(root, '.test-data'), 'codex-recovery-'));
  const trace = path.join(directory, 'rpc.jsonl');
  const command = path.join(directory, 'fixture.cmd');
  fs.writeFileSync(command, `@echo off\r\n"${process.execPath}" "${fileURLToPath(import.meta.url)}" --serve "${trace}"\r\n`);
  const report = { checks: {}, errors: [], directory, scope: 'Workspace Electron and real Codex adapter; local simulated RPC, no customer credentials' };
  let app, page;
  const until = async (read, accept, timeout = 25000) => {
    const end = Date.now() + timeout; let value;
    do { value = await read(); if (accept(value)) return value; await delay(100); } while (Date.now() < end);
    throw Error('Timed out: ' + JSON.stringify(value));
  };
  try {
    ({ app, page } = await openIsolatedDevApp(path.join(directory, 'profile'), { auth: 19861, meeting: 18661 }, {
      SHINEAI_TEST_LANGUAGE: 'zh-CN', SHINEAI_BROWSER_CDP: '0', SHINEAI_TRANSIENT_RECOVERY_DELAYS_MS: '3000,1000,1000'
    }));
    page.on('pageerror', error => report.errors.push(error.message));
    await completeOnboarding(page);
    const source = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
    const aliases = Object.fromEntries(['useSessionStore','useUIStore'].map(name => [name, source.match(new RegExp(`${name} as (\\w+)`))[1]]));
    await page.evaluate(async aliases => {
      const bundle = await import('./assets/index-0LVJEr5c.js');
      window.__recoverySessions = bundle[aliases.useSessionStore];
      bundle[aliases.useUIStore].getState().setActiveWorkspace('project');
      bundle[aliases.useUIStore].setState({ newSessionEntryActive: false });
    }, aliases);
    const providerId = await page.evaluate(async ({ command }) => {
      await window.shineAI.settings.update('backgroundAiAnalysisEnabled', false);
      const result = await window.shineAI.provider.create({ name: '恢复专项模拟服务', adapterType: 'codex-appserver', command, executablePath: command,
        enabled: true, apiKey: 'fixture-only', apiBaseUrl: 'http://127.0.0.1:1', defaultModel: 'fixture' });
      if (!result.success) throw Error(JSON.stringify(result));
      return result.provider?.id || result.data?.id || result.id;
    }, { command });
    for (const scenario of ['SUCCESS', 'EXHAUST', 'STOP']) {
      const name = `续接验证 ${scenario}`;
      const id = await page.evaluate(async ({ providerId, directory, name }) => {
        const result = await window.shineAI.session.create({ name, providerId, workingDirectory: directory, model: 'fixture', worktreeEnabled: false, permissionMode: 'manual' });
        if (!result.success) throw Error(JSON.stringify(result)); return result.sessionId || result.id;
      }, { providerId, directory, name });
      const read = () => page.evaluate(async id => ({
        status: (await window.shineAI.session.getAll()).find(s => s.id === id)?.status,
        recovery: await window.development.streamRecovery.get(id),
        history: await window.shineAI.session.getConversation(id)
      }), id);
      await until(read, s => ['waiting_input', 'idle'].includes(s.status));
      await page.evaluate(() => window.__recoverySessions.getState().fetchSessions());
      await page.locator(`[data-tour="session-list"] [data-session-id="${id}"]`).first().click();
      await page.locator('[data-shine-composer] [data-shine-composer-editor]:visible').first().waitFor();
      const sent = await page.evaluate(({ id, scenario }) => window.shineAI.session.sendMessage(id, `RECOVERY_${scenario}`), { id, scenario });
      assert.equal(sent.success, true, JSON.stringify(sent));
      await until(read, s => s.recovery?.active);
      await page.locator('[data-live-phase="recovering"]').waitFor({ timeout: 10000 });
      if (scenario === 'STOP') {
        await page.locator('[data-testid="stop-generating-row"] button:visible').first().click();
        await delay(3700);
        const state = await read(); assert.equal(state.recovery.active, false);
        report.checks.stopCancelsBackoff = true;
      } else if (scenario === 'SUCCESS') {
        await until(read, s => !s.recovery.active && s.status === 'running');
        await page.locator('[data-live-phase="recovering"]').waitFor({ state: 'detached', timeout: 10000 });
        const state = await until(read, s => s.status === 'waiting_input' && s.history.some(m => m.role === 'assistant' && m.content === 'RECOVERY_OK'));
        assert.equal(state.recovery.exhausted, false);
        report.checks.recoveryClearsOnOutput = true;
      } else {
        const state = await until(read, s => s.recovery.exhausted && s.status === 'waiting_input');
        assert.equal(state.recovery.attempt, 3);
        await page.locator('[data-testid="transient-recovery-continue-btn"]').waitFor();
        await page.locator('[data-live-phase="recovering"]').waitFor({ state: 'detached' });
        report.checks.threeRetriesThenManualContinue = true;
      }
      const state = await read();
      assert.ok(!state.history.some(m => /Codex 仍在工作中|WebSocket 连接受限|Codex 错误:/.test(m.content || '')));
      assert.deepEqual(state.history.filter(m => m.role === 'user').map(m => m.content), [`RECOVERY_${scenario}`]);
    }
    const calls = fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(calls.filter(c => c.scenario === 'SUCCESS').length, 2);
    assert.equal(calls.filter(c => c.scenario === 'EXHAUST').length, 4);
    assert.equal(calls.filter(c => c.scenario === 'STOP').length, 1);
    assert.ok(calls.filter(c => c.attempt > 1).every(c => c.hidden));
    report.checks.realRetryTransportAndNoDuplicateFailures = true;
    report.checks.noMisleadingFallbackOrRepeatedErrorBubbles = true;
    report.calls = calls;
    await page.screenshot({ path: path.join(directory, 'result.png') });
    assert.deepEqual(report.errors, []);
  } catch (error) {
    report.errors.push(error.stack || String(error));
    if (page && !page.isClosed()) report.ui = await page.locator('body').innerText().catch(() => 'unavailable');
    process.exitCode = 1;
  }
  finally { if (app) await app.close(); fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2)); }
}
