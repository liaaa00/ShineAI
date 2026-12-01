import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

if (process.argv.includes('--serve')) {
  const traceFile = process.argv[process.argv.indexOf('--serve') + 1];
  let threadId;
  let sequence = 0;
  const send = message => console.log(JSON.stringify(message));
  const notify = (method, params) => send({ jsonrpc: '2.0', method, params });
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const reply = result => send({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') reply({ serverInfo: { version: '0.156.1-fixture' } });
    else if (method === 'thread/start' || method === 'thread/resume') {
      threadId = method === 'thread/start' ? `fixture-thread-${process.pid}-${++sequence}` : params.threadId;
      fs.appendFileSync(traceFile, JSON.stringify({ method, threadId }) + '\n');
      reply({ thread: { id: threadId } });
    }
    else if (method === 'turn/start') {
      const turn = { id: `turn-${++sequence}`, status: 'inProgress', items: [] };
      const text = params.input.map(item => item.text || '').join('\n');
      const marker = text.match(/CODEX_COLLAB_(BEFORE|ON|OFF|AFTER)/)?.[1];
      fs.appendFileSync(traceFile, JSON.stringify({ threadId: params.threadId, marker, notice: text.match(/\[ShineAI 当前轮设置：[^\]]+\]/)?.[0] }) + '\n');
      reply({ turn });
      setTimeout(() => {
        const childId = `${threadId}-child`;
        notify('thread/started', { thread: { id: childId } });
        notify('thread/status/changed', { threadId: childId, status: { type: 'active' } });
        const item = { id: `message-${turn.id}`, type: 'agentMessage', text: `Fixture reply ${marker}` };
        notify('item/started', { threadId, turnId: turn.id, item });
        notify('item/agentMessage/delta', { threadId, turnId: turn.id, itemId: item.id, delta: item.text });
        notify('item/completed', { threadId, turnId: turn.id, item });
        notify('turn/completed', { threadId, turn: { ...turn, status: 'completed', items: [item], error: null } });
      }, 100);
    } else if (method === 'mcpServerStatus/list') reply({ data: [], nextCursor: null });
    else reply({});
  }
} else {
  const profile = fs.mkdtempSync(path.join(root, '.test-data', 'collaboration-codex-rpc-'));
  const traceFile = path.join(profile, 'rpc.jsonl');
  const command = path.join(profile, process.platform === 'win32' ? 'codex-fixture.cmd' : 'codex-fixture');
  const script = fileURLToPath(import.meta.url);
  const bashQuote = value => `'${value.replaceAll("'", "'\\''")}'`;
  fs.writeFileSync(command, process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "${script}" --serve "${traceFile}" 2>>"${path.join(profile, 'fixture-stderr.log')}"\r\n`
    : `#!/bin/sh\nexec ${bashQuote(process.execPath)} ${bashQuote(script)} --serve ${bashQuote(traceFile)}\n`, { mode: 0o700 });
  let app;
  try {
    const ui = await openIsolatedDevApp(profile, { auth: 19857, meeting: 18657 }, { SHINEAI_TEST_LANGUAGE: 'zh-CN' });
    app = ui.app;
    const { page } = ui;
    app.process().stderr.on('data', data => fs.appendFileSync(path.join(profile, 'electron-stderr.log'), data));
    await completeOnboarding(page);
    const sessionId = await page.evaluate(async ({ command, profile }) => {
      const api = window.shineAI;
      await api.settings.update('backgroundAiAnalysisEnabled', false);
      const config = { id: 'collaboration-codex-rpc', name: 'Codex protocol fixture', adapterType: 'codex-appserver', command, executablePath: command,
        enabled: true, apiKey: 'local-fixture-only', apiBaseUrl: 'http://127.0.0.1:1', defaultModel: 'fixture' };
      const provider = await api.provider.create(config);
      if (!provider.success) throw Error(JSON.stringify(provider));
      const created = await api.session.create({ name: config.name, workingDirectory: profile, providerId: provider.provider?.id || provider.data?.id || provider.id,
        model: 'fixture', worktreeEnabled: false, permissionMode: 'manual' });
      if (!created.success) throw Error(JSON.stringify(created));
      return created.sessionId || created.id;
    }, { command, profile });
    const readStatus = id => page.evaluate(async sessionId =>
      (await window.shineAI.session.getAll()).find(session => session.id === sessionId)?.status, id);
    const readyDeadline = Date.now() + 20000;
    let initialStatus = await readStatus(sessionId);
    while (!['idle', 'waiting_input'].includes(initialStatus) && Date.now() < readyDeadline) {
      if (['error', 'completed', 'terminated'].includes(initialStatus)) break;
      await delay(100);
      initialStatus = await readStatus(sessionId);
    }
    assert.ok(['idle', 'waiting_input'].includes(initialStatus),
      `Codex fixture did not become ready, status ${initialStatus}, profile ${profile}`);
    let history;
    for (const [marker, mode] of [['BEFORE'], ['ON', 'supervisor'], ['OFF', 'normal'], ['AFTER']]) {
      if (mode) {
        const changed = await page.evaluate(({ sessionId, mode }) => window.shineAI.session.setMode(sessionId, mode), { sessionId, mode });
        assert.equal(changed.success, true, JSON.stringify(changed));
        assert.equal(changed.requiresRestart, false);
      }
      const sent = await page.evaluate(({ sessionId, marker }) => window.shineAI.session.sendMessage(sessionId, `CODEX_COLLAB_${marker}`), { sessionId, marker });
      assert.equal(sent.success, true, JSON.stringify(sent));
      const deadline = Date.now() + 20000;
      let completed = false;
      let status;
      while (Date.now() < deadline) {
        ({ history, status } = await page.evaluate(async id => ({ history: await window.shineAI.session.getConversation(id), status: (await window.shineAI.session.getAll()).find(s => s.id === id)?.status }), sessionId));
        if (['idle', 'waiting_input'].includes(status) && history.some(message => message.role === 'assistant' && message.content === `Fixture reply ${marker}`)) {
          completed = true;
          break;
        }
        if (['error', 'completed', 'terminated'].includes(status)) break;
        await delay(100);
      }
      assert.ok(completed, `Codex fixture did not complete ${marker}, status ${status}, profile ${profile}`);
    }
    const records = fs.readFileSync(traceFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const threadEvents = records.filter(record => record.method);
    assert.deepEqual(threadEvents.map(record => record.method), ['thread/start']);
    const calls = records.filter(record => !record.method);
    assert.deepEqual(calls.map(call => call.marker), ['BEFORE', 'ON', 'OFF', 'AFTER']);
    assert.deepEqual([...new Set(calls.map(call => call.threadId))], [threadEvents[0].threadId]);
    assert.equal(calls[0].notice, undefined);
    assert.match(calls[1].notice, /已启用子智能体协作/);
    assert.match(calls[2].notice, /子智能体协作已关闭/);
    assert.equal(calls[3].notice, undefined);
    assert.deepEqual(history.filter(message => message.role === 'user').map(message => message.content), calls.map(call => `CODEX_COLLAB_${call.marker}`));
    console.log(JSON.stringify({ profile, sessionId, protocol: 'fixture', checks: ['same-codex-thread', 'one-notice-per-change', 'clean-user-history'] }));
  } finally { if (app) await app.close(); }
}
