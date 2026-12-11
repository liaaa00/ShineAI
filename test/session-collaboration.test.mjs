import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { patchCollaborationMain, patchCollaborationRenderer, patchCollaborationAgent } from '../scripts/patch-session-collaboration.mjs';

const require = createRequire(import.meta.url);
const { collaborationMode, liveSessionMode, appendCodexSingleTrackFeatures, assertModelDelegation, assertLegacyDelegation, checkDispatch, assertTreeCapacity, configureDispatch, registerCollaborationSettings } = require('../src/main/extensions/session-collaboration.cjs');
const enabled = { supervisorMode: true };

test('legacy Supervisor maps to enabled; default is off and other modes are unchanged', () => {
  assert.equal(collaborationMode({}), 'off');
  assert.equal(collaborationMode({ sessionMode: 'awareness' }), 'off');
  assert.equal(collaborationMode(enabled), 'on');
  assert.equal(collaborationMode({ sessionMode: 'supervisor' }), 'on');
  for (const config of [{ missionMode: true }, { sessionMode: 'team-leader' }, { sessionType: 'prototype' }]) {
    assert.equal(collaborationMode(config), 'other');
    assert.doesNotThrow(() => assertModelDelegation(config));
  }
  assert.throws(() => assertModelDelegation({}), /未启用/);
  assert.throws(() => assertModelDelegation({ ...enabled, parentSessionId: 'parent' }), /子会话/);
  assert.doesNotThrow(() => assertModelDelegation(enabled));
});

test('tree settings apply to the next attempt and count cousins and reservations together', t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-collaboration-unit-'));
  const handlers = new Map();
  const register = () => registerCollaborationSettings({ handle: (key, fn) => handlers.set(key, fn) }, profile);
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  register();
  const save = value => handlers.get('dev:collaboration:save')(null, value);
  const a = { parentSessionId: 'root', info: { name: 'alpha', status: 'running' } };
  const b = { parentSessionId: 'child', info: { name: 'beta', status: 'pending' } };
  const configs = new Map([['root', { ...enabled, permissionMode: 'manual', disallowedTools: ['Write'] }], ['child', { parentSessionId: 'root' }], ['grandchild', { parentSessionId: 'child' }]]);
  const manager = { sessionManager: { getSession: id => ({ config: configs.get(id) }) }, agents: new Map([['a', a], ['b', b]]), childToAgent: new Map([['child', 'a'], ['grandchild', 'b']]), inflightSpawns: new Set(['child::beta', 'root::next']) };
  assert.throws(() => checkDispatch(manager, 'child'), /层级上限/);
  assert.throws(() => save({ maxDepth: 9, maxActive: 3 }), /无效/);
  const prefs = { maxDepth: 2, maxActive: 3, route: { providerId: 'provider', model: 'worker' } };
  save(prefs);
  const scope = checkDispatch(manager, 'child');
  assert.equal(scope.depth, 1);
  assert.throws(() => checkDispatch(manager, 'grandchild'), /层级上限/);
  assert.throws(() => assertTreeCapacity(manager, scope), /并发上限/);
  manager.inflightSpawns.delete('root::next');
  assert.doesNotThrow(() => assertTreeCapacity(manager, scope));
  const options = { permissionMode: 'full_auto', disallowedTools: ['Edit'] };
  configureDispatch(options, scope);
  assert.deepEqual(options, { permissionMode: 'manual', autoAccept: false, oneShot: true, disallowedTools: ['Edit', 'Write'], ...prefs.route });
  register();
  assert.deepEqual(handlers.get('dev:collaboration:get')(), prefs);
  save({ maxDepth: 0, maxActive: 8, route: null });
  assert.throws(() => checkDispatch(manager, 'root'), /层级上限/);
  save({ maxDepth: 1, maxActive: 8, route: null });
});

test('legacy model tool cannot bypass ordinary collaboration or its capacity gate', () => {
  assert.throws(() => assertLegacyDelegation({}), /未启用/);
  assert.throws(() => assertLegacyDelegation(enabled), /spawn_agent/);
  assert.throws(() => assertLegacyDelegation({ ...enabled, parentSessionId: 'parent' }), /子会话/);
  assert.doesNotThrow(() => assertLegacyDelegation({ missionMode: true }));
});

test('a running turn keeps its delegation mode until the next dispatch', () => {
  const { saveTurnMode, hasPendingMode, prepareTurn } = require('../src/main/extensions/session-collaboration.cjs');
  const session = { status: 'running', config: { sessionMode: 'normal' } };
  const manager = { sessionManager: { getSession: () => session } };
  saveTurnMode(session, session.config);
  session.config = { ...enabled, collaborationChanged: true };
  assert.equal(hasPendingMode(session), true);
  assert.throws(() => checkDispatch(manager, 'root'), /未启用/);
  session.status = 'waiting_input';
  assert.match(prepareTurn(session).collaborationInstruction, /已启用.*spawn_agent/);
  session.status = 'running';
  saveTurnMode(session, session.config);
  session.config = { sessionMode: 'awareness', collaborationChanged: true };
  assert.equal(hasPendingMode(session), true);
  assert.equal(checkDispatch(manager, 'root').mode, 'on');
  session.status = 'waiting_input';
  assert.match(prepareTurn(session).collaborationInstruction, /协作已关闭/);
  session.status = 'running';
  assert.throws(() => checkDispatch(manager, 'root'), /未启用/);
});

test('a pending notice survives retry and restart, and stale acceptance cannot consume a newer toggle', () => {
  const { updateTurnConfig, prepareTurn, modelInput, modelInstruction, cleanUserMessage } = require('../src/main/extensions/session-collaboration.cjs');
  const session = { config: updateTurnConfig({}, enabled) };
  let saved;
  const persist = config => { saved = JSON.parse(JSON.stringify(config)); };
  const previous = prepareTurn(session, {}, persist);
  session.config = updateTurnConfig(session.config, { ...session.config, supervisorMode: false });
  previous.onCollaborationAccepted();
  assert.equal(saved, undefined);
  const restored = { config: JSON.parse(JSON.stringify(session.config)) };
  const undelivered = prepareTurn(restored, {}, persist);
  assert.match(undelivered.collaborationInstruction, /已关闭/);
  assert.deepEqual(prepareTurn(restored, {}, persist).collaborationInstruction, undelivered.collaborationInstruction);
  const user = { role: 'user', content: '  原文\n\n第二行' };
  const wire = modelInput(user.content, undelivered);
  assert.deepEqual(cleanUserMessage({ ...user, content: wire }), user);
  assert.equal(cleanUserMessage({ role: 'assistant', content: wire }).content, wire);
  assert.equal(modelInstruction('plan', undelivered), `plan\n\n${undelivered.collaborationInstruction}`);
  undelivered.onCollaborationAccepted();
  assert.equal(prepareTurn({ config: saved }), undefined);
  assert.equal(modelInput(user.content, undefined), user.content);

  // Non-user lifecycle events (e.g. agent_completion) still carry the latest instruction
  // so the model won't spawn after disable, without consuming the user's pending turn notice.
  const lifecycleSession = { config: updateTurnConfig(enabled, { supervisorMode: false }) };
  let lifecycleSaved;
  const lifecyclePersist = config => { lifecycleSaved = JSON.parse(JSON.stringify(config)); };
  const internalTurn = prepareTurn(lifecycleSession, {}, lifecyclePersist, 'agent_completion');
  assert.match(internalTurn.collaborationInstruction, /已关闭/);
  internalTurn.onCollaborationAccepted();
  assert.equal(lifecycleSaved, undefined);
  const nextUserTurn = prepareTurn(lifecycleSession, {}, lifecyclePersist, 'user');
  assert.match(nextUserTurn.collaborationInstruction, /已关闭/);
  nextUserTurn.onCollaborationAccepted();
  assert.equal(prepareTurn({ config: lifecycleSaved }, undefined, lifecyclePersist, 'user'), undefined);
});

test('the recovered bundles carry the collaboration integration idempotently', () => {
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  const renderer = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');
  const agent = fs.readFileSync(new URL('../src/main/agent/AgentMCPServer.js', import.meta.url), 'utf8');
  assert.ok(main.includes('.checkDispatch(this,a05)'));
  assert.ok(main.includes('.assertTreeCapacity(this,collaborationScope);'));
  assert.ok(main.includes('.assertRoute(this,collaborationScope,'));
  assert.ok(main.includes('/* shine-codex-single-track */'));
  assert.ok(main.includes('/* shine-direct-spawn-prompts */'));
  assert.ok(main.includes('/* shine-direct-spawn-prompts-v2 */'));
  assert.ok(agent.includes('/* shine-direct-agent-tools */'));
  assert.ok(renderer.includes('data-shine-collaboration'));
  assert.ok(renderer.includes('data-shine-collaboration-chip'));
  assert.ok(renderer.includes('createCollaborationSettings('));
  assert.equal(patchCollaborationMain(main) === main, true);
  assert.equal(patchCollaborationRenderer(renderer) === renderer, true);
  assert.equal(patchCollaborationAgent(agent) === agent, true);
});

test('manual mode single-track helpers, direct-dispatch prompt and legacy cleanup stay consistent', () => {
  const { prepareTurn, cleanUserMessage } = require('../src/main/extensions/session-collaboration.cjs');
  assert.equal(liveSessionMode({}), 'normal');
  assert.equal(liveSessionMode({ sessionMode: 'awareness' }), 'normal');
  assert.equal(liveSessionMode({ supervisorMode: true }), 'supervisor');
  assert.equal(liveSessionMode({ missionMode: true, sessionMode: 'mission' }), 'mission');

  const toml = ['model = "gpt-5"'];
  appendCodexSingleTrackFeatures(toml);
  appendCodexSingleTrackFeatures(toml);
  assert.equal(toml.join('\n').match(/multi_agent = false/g)?.length, 1);

  const onTurn = prepareTurn({ status: 'waiting_input', config: { supervisorMode: true, collaborationChanged: true } });
  assert.match(onTurn.collaborationInstruction, /用户手动开启/);
  assert.match(onTurn.collaborationInstruction, /无需先执行 list_mcp_servers \/ search_mcp_tools \/ list_providers/);
  assert.match(onTurn.collaborationInstruction, /单文件或独立任务也可按需派发/);

  const offTurn = prepareTurn({ status: 'waiting_input', config: { sessionMode: 'normal', collaborationChanged: true } });
  assert.match(offTurn.collaborationInstruction, /当前会话直接完成任务/);
  assert.match(offTurn.collaborationInstruction, /不要调用引擎内置子代理/);

  const legacyOn = '[ShineAI 当前轮设置：已启用子智能体协作。仅对适合独立并行的任务，根据需要使用 spawn_agent（若工具按需加载，先用 search_mcp_tools 搜索，再调用已注册的工具）。遵守模型、权限和并发限制。]\n\n用户原话';
  assert.equal(cleanUserMessage({ role: 'user', content: legacyOn }).content, '用户原话');
});


test('numeric fields explain invalid values and clear errors on correction', async t => {
  const {createCollaborationSettings} = await import('../src/renderer/assets/dev-collaboration-settings.mjs');
  const saved = {maxDepth: 2, maxActive: 4, route: null};
  const original = globalThis.window;
  globalThis.window = { development: {collaboration: {get: async () => saved}} };
  t.after(() => { if (original === undefined) delete globalThis.window; else globalThis.window = original; });
  const values = [saved, saved, false, ''];
  let cursor;
  const React = {useEffect() {}, useId: () => 'settings', useState() {
    const index = cursor++;
    return [values[index], value => {values[index] = typeof value === 'function' ? value(values[index]) : value;}];
  }};
  const node = (tag,props) => ({tag,...props});
  const Panel = createCollaborationSettings({React,jsx:{jsx:node,jsxs:node}});
  function render() {
    cursor = 0;
    const nodes = [];
    function visit(n) { if (!n || typeof n !== 'object') return; nodes.push(n); [n.children].flat(Infinity).forEach(visit); }
    visit(Panel({providers:[],zh:true}));
    return nodes;
  }
  for (const [index,invalid,valid,range] of [[0,'9','0','0–8'],[1,'','32','1–32'],[1,'1.5','1','1–32']]) {
    const input = () => render().filter(n=>n.tag==='input')[index];
    const change = value => input().onChange({target:{value}});
    change(invalid);
    assert.equal(input()['aria-invalid'],true);
    const hint = render().find(n=>n.id && n.id===input()['aria-describedby']);
    assert.ok(hint?.children.includes(range));
    assert.equal(render().find(n=>n.tag==='button').disabled,true);
    change(valid);
    assert.ok(!input()['aria-invalid']);
    assert.equal(input()['aria-describedby'],undefined);
    assert.equal(render().find(n=>n.tag==='button').disabled,false);
  }
});
