import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

const parent = path.join(root, '.test-data');
fs.mkdirSync(parent, { recursive: true });
const profile = fs.mkdtempSync(path.join(parent, 'collaboration-dispatch-'));
const requested = new Set();
const catalog = new Map();
const childRequests = new Map();
const toolResults = new Map();
const notices = new Map();
const running = new Set();
const contextSeen = new Set();
const completionResultsSeen = new Set();
const recursive = process.argv.includes('--recursive');
const childModel = recursive ? 'child-fixture' : 'fixture';
function toolCalls(send, res, name, entries) {
  send({ tool_calls: entries.map(([letter, prompt], index) => {
    const input = { name: `fixture-${letter}`, prompt, worktreeEnabled: false, oneShot: true };
    return { index, id: `fixture-call-${letter}`, type: 'function', function: { name, arguments: JSON.stringify(name.endsWith('spawn_agent') ? input : { server_id: '__builtin__', tool_name: 'spawn_agent', arguments: input }) } };
  }) });
  send({}, 'tool_calls');
  res.end('data: [DONE]\n\n');
}
let failure, release, releaseParent;
const held = new Promise(resolve => { release = resolve; });
const parentHeld = new Promise(resolve => { releaseParent = resolve; });
const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ object: 'list', data: ['fixture', childModel].map(id => ({ id, object: 'model' })) }));
      return;
    }
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    const messages = body.messages || [];
    const user = messages.filter(m => m.role === 'user').map(m => JSON.stringify(m.content)).join('\n');
    if (!body.stream) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'Collaboration fixture' }, finish_reason: 'stop' }] }));
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: 'collab-fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    const parentMarker = Array.from(user.matchAll(/SHINE_PARENT_(OFF|ON)/g)).at(-1)?.[0];
    const child = parentMarker ? undefined : user.match(/SHINE_CHILD_[ABG]/)?.[0];
    if (parentMarker) {
      for (const letter of ['A', 'B']) {
        if (user.includes(`Finished SHINE_CHILD_${letter}.`)) completionResultsSeen.add(letter);
      }
    }
    assert.doesNotMatch(user, /ShineAI 当前轮设置/);
    const marker = Array.from(user.matchAll(/SHINE_NOTICE_[12]/g)).at(-1)?.[0] || parentMarker;
    if (marker) {
      const instructions = messages.filter(m => m.role === 'system' || m.role === 'developer').map(m => JSON.stringify(m.content)).join('\n');
      const delivered = instructions.match(/ShineAI 当前轮设置：[^。]+/g) || [];
      if (!notices.has(marker)) notices.set(marker, delivered);
    }
    if (marker === 'SHINE_NOTICE_1' && user.includes('SHINE_PARENT_ON')) contextSeen.add(marker);
    const names = (body.tools || []).map(tool => tool.function?.name || tool.name);
    const direct = names.find(name => /(^|__)spawn_agent$/.test(name));
    const gateway = names.find(name => /(^|__)call_mcp_tool$/.test(name));
    if (!child && marker === 'SHINE_NOTICE_1' && !requested.has(marker)) {
      requested.add(marker);
      if (direct || gateway) return toolCalls(send, res, direct || gateway, [['while-disabled', 'DISABLED_SPAWN_SENTINEL']]);
    }
    if (!child && marker === 'SHINE_NOTICE_1' && messages.some(m => m.role === 'tool')) {
      toolResults.set(marker, messages.filter(m => m.role === 'tool').map(m => m.content));
    }
    if (!child && marker === 'SHINE_PARENT_ON' && requested.has(marker) && !recursive) {
      running.add(marker);
      await parentHeld;
      if (res.destroyed) return;
    }
    if (child) {
      childRequests.set(child, body.model);
      if (recursive && child === 'SHINE_CHILD_A') {
        const results = messages.filter(m => m.role === 'tool').map(m => m.content);
        if (results.length) toolResults.set(child, results);
        if (!requested.has(child)) {
          requested.add(child);
          assert.ok(direct || gateway, 'the first-level child can call the managed delegation tool');
          await until(() => childRequests.has('SHINE_CHILD_B'), 'sibling holds a tree slot');
          return toolCalls(send, res, direct || gateway, [['G', 'SHINE_CHILD_G Reply with a short text only.'], ['over-cap', 'CAPACITY_SENTINEL']]);
        }
      }
      if (recursive && child === 'SHINE_CHILD_G') {
        const results = messages.filter(m => m.role === 'tool').map(m => m.content);
        if (results.length) toolResults.set(child, results);
        if (!requested.has(child) && (direct || gateway)) {
          requested.add(child);
          return toolCalls(send, res, direct || gateway, [['over-depth', 'DEPTH_SENTINEL']]);
        }
      }
      await held;
      if (res.destroyed) return;
      send({ content: `Finished ${child}.` });
    } else if (parentMarker && !requested.has(parentMarker)) {
      requested.add(parentMarker);
      const names = (body.tools || []).map(tool => tool.function?.name || tool.name);
      catalog.set(parentMarker, names);
      const direct = names.find(name => /(^|__)spawn_agent$/.test(name));
      const gateway = names.find(name => /(^|__)call_mcp_tool$/.test(name));
      if (parentMarker === 'SHINE_PARENT_ON') assert.ok(direct, `enabled session must expose spawn_agent directly; got ${JSON.stringify(names)}`);
      if (direct || gateway) {
        const letters = parentMarker.endsWith('ON') ? ['A', 'B'] : ['A'];
        send({ tool_calls: letters.map((letter, index) => {
          const input = { name: `fixture-${letter}`, prompt: `SHINE_CHILD_${letter} Reply with a short text only.`, worktreeEnabled: false, oneShot: true };
          return { index, id: `fixture-call-${letter}`, type: 'function', function: { name: direct || gateway, arguments: JSON.stringify(direct ? input : { server_id: '__builtin__', tool_name: 'spawn_agent', arguments: input }) } };
        }) });
        send({}, 'tool_calls');
        res.end('data: [DONE]\n\n');
        return;
      }
      send({ content: 'No delegation tool in the fixture request.' });
    } else {
      if (parentMarker && messages.some(m => m.role === 'tool')) toolResults.set(parentMarker, messages.filter(m => m.role === 'tool').map(m => m.content));
      send({ content: 'Parent fixture finished.' });
    }
    send({}, 'stop');
    res.end('data: [DONE]\n\n');
  } catch (error) { failure = error; res.destroy(); }
});

let app;
async function until(check, label, timeout = 28000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (failure) throw failure;
    if (await check()) return;
    await delay(50);
  }
  throw Error(`Timed out: ${label}; ${JSON.stringify({ catalog: [...catalog], toolResults: [...toolResults], children: [...childRequests] })}`);
}
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const localNetwork = Object.fromEntries(Object.keys(process.env)
    .filter(name => /^(?:https?_proxy|all_proxy|no_proxy)$/i.test(name))
    .map(name => [name, '']));
  const ui = await openIsolatedDevApp(profile, { auth: 19856, meeting: 18656 }, {
    ...localNetwork, NO_PROXY: '127.0.0.1,localhost', SHINEAI_TEST_LANGUAGE: 'zh-CN',
  });
  app = ui.app;
  const { page } = ui;
  await completeOnboarding(page);
  const ids = await page.evaluate(async ({ profile, port, recursive, childModel }) => {
    const api = window.shineAI;
    await api.settings.update('backgroundAiAnalysisEnabled', false);
    const result = await api.provider.create({ id: 'collaboration-local', name: '本地协作样例', adapterType: 'openai-api', command: 'api', enabled: true, apiKey: 'fixture-only', apiBaseUrl: `http://127.0.0.1:${port}/v1`, defaultModel: 'fixture', availableModels: ['fixture', childModel] });
    if (result.success === false) throw Error(JSON.stringify(result));
    const providerId = result.provider?.id || result.data?.id || result.id;
    const ids = {};
    for (const [label, enabled] of [['off', false], ['on', true]]) {
      const created = await api.session.create({ name: `Collaboration ${label}`, providerId, model: 'fixture', workingDirectory: profile, permissionMode: 'full_auto', worktreeEnabled: false, supervisorMode: enabled, enableAgent: enabled, sessionMode: enabled ? 'supervisor' : 'normal' });
      if (!created.success) throw Error(JSON.stringify(created));
      ids[label] = created.sessionId || created.id;
    }
    if (recursive) await window.development.collaboration.save({ maxDepth: 2, maxActive: 3, route: { providerId, model: childModel } });
    return ids;
  }, { profile, port: server.address().port, recursive, childModel });
  const send = (id, message) => page.evaluate(({ id, message }) => window.shineAI.session.sendMessage(id, message), { id, message });
  const agents = id => page.evaluate(id => window.shineAI.agent.list(id), id);
  assert.equal((await send(ids.off, 'SHINE_PARENT_OFF')).success, true);
  await until(() => requested.has('SHINE_PARENT_OFF'), 'disabled parent submits first turn');
  await until(async () => ['waiting_input', 'idle'].includes((await page.evaluate(() => window.shineAI.session.getAll())).find(s => s.id === ids.off)?.status), 'disabled parent settles');
  assert.equal((await agents(ids.off)).length, 0);
  assert.equal(childRequests.size, 0);
  const toggle = (id, mode) => page.evaluate(({id, mode}) => window.shineAI.session.setMode(id, mode), {id, mode});
  const enabled = await toggle(ids.off, 'supervisor');
  assert.equal(enabled.success, true, JSON.stringify(enabled));
  assert.equal(enabled.requiresRestart, false);
  ids.on = ids.off;
  assert.equal((await send(ids.on, 'SHINE_PARENT_ON')).success, true);
  if (recursive) {
    await until(() => toolResults.has('SHINE_CHILD_A') && toolResults.has('SHINE_CHILD_G'), 'second-level dispatch and both rejected calls');
    assert.deepEqual([...childRequests].sort(), ['A', 'B', 'G'].map(letter => [`SHINE_CHILD_${letter}`, childModel]));
    assert.match(JSON.stringify(toolResults.get('SHINE_CHILD_A')), /并发上限/);
    assert.match(JSON.stringify(toolResults.get('SHINE_CHILD_G')), /层级上限/);
  } else {
    await until(() => childRequests.size === 2, 'two child requests are held concurrently');
    assert.deepEqual([...childRequests].sort(), [['SHINE_CHILD_A', 'fixture'], ['SHINE_CHILD_B', 'fixture']], JSON.stringify([...toolResults]));
  }
  const active = await agents(ids.on);
  assert.equal(active.filter(a => ['running', 'pending'].includes(a.status)).length, 2);
  const sessionStatus = async () => (await page.evaluate(() => window.shineAI.session.getAll())).find(s => s.id === ids.on)?.status;
  const settled = async () => ['waiting_input', 'idle'].includes(await sessionStatus());
  if (!recursive) {
    await until(() => running.has('SHINE_PARENT_ON'), 'parent is in a running model request');
    assert.equal(await sessionStatus(), 'running');
  }
  const disabled = await toggle(ids.on, 'normal');
  assert.equal(disabled.success, true, JSON.stringify(disabled));
  assert.equal(disabled.requiresRestart, false);
  assert.equal((await agents(ids.on)).filter(a => ['running', 'pending'].includes(a.status)).length, 2);
  if (!recursive) {
    const queued = await send(ids.on, 'SHINE_NOTICE_1');
    assert.equal(queued.success, true, JSON.stringify(queued));
    assert.equal(queued.dispatch?.strategy, 'queue_after_turn', JSON.stringify(queued));
    assert.equal(queued.dispatch.scheduled, true);
    assert.equal(notices.has('SHINE_NOTICE_1'), false);
  }
  releaseParent();
  release();
  await until(async () => (await agents(ids.on)).filter(a => a.status === 'completed').length === 2, 'both children complete after disabling');
  assert.match(notices.get('SHINE_PARENT_ON')?.join(' '), /已启用/);
  for (const [index, text] of ['SHINE_NOTICE_1', 'SHINE_NOTICE_2'].entries()) {
    if (recursive || index > 0) {
      await until(settled, 'parent settles before next message');
      assert.equal((await send(ids.on, text)).success, true);
    }
    await until(() => notices.has(text), text);
    await until(settled, 'notice round settles');
    assert.equal(notices.get(text).length, index === 0 ? 1 : 0);
    if (index === 0) assert.match(notices.get(text)[0], /已关闭/);
  }
  assert.ok(contextSeen.has('SHINE_NOTICE_1'), 'the previous user turn remains in model context');
  assert.match(JSON.stringify(toolResults.get('SHINE_NOTICE_1')), /未启用/);
  assert.equal((await agents(ids.on)).length, 2, 'disabled turn cannot create another child');
  const messages = await page.evaluate(async id => (await window.shineAI.session.getConversationPaged(id, { mode: 'dialogue', limit: 100 })).messages, ids.on);
  const users = messages.filter(message => message.role === 'user').map(message => message.content);
  assert.ok(users.includes('SHINE_PARENT_ON') && users.includes('SHINE_NOTICE_2'), JSON.stringify(users));
  assert.ok(users.some(text => text.trim() === 'SHINE_NOTICE_1'), 'queued history keeps the user text');
  // Completion delivery may be batched while the parent is busy, or arrive in
  // separate turns as system events while it is idle. Verify both payloads at
  // the model boundary and both notices in history, without requiring a batch.
  assert.deepEqual([...completionResultsSeen].sort(), ['A', 'B'], 'both child results reach the parent model');
  for (const letter of ['A', 'B']) {
    assert.ok(messages.some(message =>
      (message.role === 'user' && message.content?.includes(`Finished SHINE_CHILD_${letter}.`)) ||
      (message.role === 'system' && message.content?.includes(`子 Agent 已完成：fixture-${letter}`))),
    `child ${letter} completion reaches parent history`);
  }
  assert.ok(users.every(text => !text.includes('ShineAI 当前轮设置')));
  console.log(JSON.stringify({ profile, sessionId: ids.on, direct: catalog.get('SHINE_PARENT_ON').filter(name => /spawn_agent$/.test(name)), checks: ['off-no-child', 'two-concurrent-same-model-children', 'disable-preserves-running-children', ...(!recursive ? ['queued-at-turn-boundary'] : []), 'blocks-new-child', 'one-shot-disabled-notice', 'clean-user-history', 'context-preserved', 'both-results-delivered', ...(recursive ? ['second-level-dispatch', 'tree-capacity-limit', 'depth-limit', 'configured-child-model'] : [])] }));
} finally {
  releaseParent();
  release();
  if (app) await app.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
