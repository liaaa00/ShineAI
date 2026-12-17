import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { normalizeGatewayInput, patchCollaborationAgent, patchGatewayLoop } from '../scripts/patch-session-collaboration.mjs';

const require = createRequire(import.meta.url);
const guard = require('../src/main/chunks/AgentMCPServerPathGuard-B4oe9EWb.js');
const gate = require('../src/main/extensions/tool-gate-policy.cjs');
const normalize = input => normalizeGatewayInput('call_mcp_tool', input);
const payload = Object.freeze({ text: 'fixture', timeout: 60000, arguments: { label: 'target-owned' } });
const call = Object.freeze({ server_id: 'fixture', tool_name: 'local_echo', arguments: payload });

test('a single redundant arguments wrapper forwards the original route and untouched payload', () => {
  const wrapped = Object.freeze({ arguments: call });
  const actual = normalize(wrapped);
  assert.equal(actual, call);
  assert.equal(actual.arguments, payload);
  assert.equal(normalize(actual), actual);
  assert.equal(guard.resolveCallToolBudgetMs('call_mcp_tool', actual), 61000);
  const timed = { ...call, timeout: 90 };
  assert.equal(guard.resolveCallToolBudgetMs('call_mcp_tool', normalize({ arguments: timed })), 91000);
});

test('flat routes and target-owned fields are never reinterpreted as gateway metadata', () => {
  const top = { ...call, server_id: 'other', arguments: call };
  assert.equal(normalize(top), top);
  const inner = { ...call, arguments: call };
  assert.equal(normalize({ arguments: inner }), inner);
  for (const name of ['search_mcp_tools', 'local_echo', 'spawn_agent']) {
    const data = { arguments: call };
    assert.equal(normalizeGatewayInput(name, data), data);
  }
});

test('ambiguous or malformed envelopes stay with the existing validator', () => {
  const cases = [null, [], 'text', {}, { arguments: [call] }, { arguments: JSON.stringify(call) },
    { arguments: { arguments: call } }, { server_id: 'outer', arguments: call },
    { tool_name: 'outer', arguments: call }, { arguments: call, timeout: 5 },
    Object.create({ arguments: call }), { arguments: Object.create(call) }];
  for (const invalid of [{ server_id: ' ' }, { tool_name: 1 }, { arguments: null },
    { arguments: 'not-json' }, { arguments: [] }, { extra: true }]) {
    cases.push({ arguments: { ...call, ...invalid } });
  }
  for (const input of cases) assert.equal(normalize(input), input);
});

test('normalization preserves gate, deny-list, and prototype restrictions', () => {
  const request = { ...call, tool_name: 'write_file' };
  const input = normalize({ arguments: request });
  assert.equal(input, request);
  const name = 'mcp__shineai-agent__call_mcp_tool';
  assert.equal(gate.evaluateToolRule(name, input).decision, 'ask');
  assert.equal(gate.evaluateToolRule(name, input, ['deny']).decision, 'deny');
  assert.equal(guard.isToolDisallowed(input.tool_name, ['write_file']), true);
  assert.equal(guard.isPrototypeExternalMcpToolAllowed(input.server_id, input.tool_name), false);
});

test('the API loop presents the same route to permissions, dispatch and retry tracking', () => {
  const source = readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('const f2e=new Set(["call_mcp_tool"]);');
  const end = source.indexOf('["isSoftToolFailure"](a02){', start);
  assert.ok(start > 0 && end > start);
  const loop = source.slice(start, end).replaceAll('\r\n', '\n');
  const decl = loop.slice(0, loop.indexOf('function y2e('));
  const parse = loop.match(/let a0H,a0I;try\{(a0H=[^;]+;)/)?.[1];
  assert.ok(parse && loop.indexOf(parse) < loop.indexOf('["requestPermission"](a0E,a0H)'));
  assert.ok(loop.indexOf(parse) < loop.indexOf('["execute"](a0E,a0H,'));
  const identity = loop.slice(loop.indexOf('["resolveToolFailureIdentity"](a02,a03){'));
  const api = runInNewContext(`${decl}({parse(a0E,a0F){let a0H;${parse}return a0H;},${identity}})`, {a7z: null});
  const name = 'call_mcp_tool';
  const flat = JSON.stringify(call), nested = JSON.stringify({arguments:call});
  const key = raw => api.resolveToolFailureIdentity(name, raw).trackKey;
  assert.deepEqual(JSON.parse(JSON.stringify(api.parse(name, nested))), call);
  assert.equal(key(flat), key(nested));
  assert.notEqual(key(nested), key(JSON.stringify({arguments:{...call,tool_name:'other'}})));
  const old = loop.replace(decl, 'const f2e=new Set(["call_mcp_tool"]);')
    .replace(`shineNormalizeGatewayInput(a0E,JSON["parse"](a0F||'{}'))`, `JSON["parse"](a0F||'{}')`)
    .replace(`shineNormalizeGatewayInput(a02,JSON['parse'](a03||'{}'))`, `JSON['parse'](a03||'{}')`);
  assert.ok(patchGatewayLoop(old).replaceAll('\r\n','\n') === loop);
  assert.ok(patchGatewayLoop(loop) === loop);
});

test('the shipped handler normalizes once before observation, timeout and dispatch; replaying the patch is stable', () => {
  const source = readFileSync(new URL('../src/main/agent/AgentMCPServer.js', import.meta.url), 'utf8');
  const marker = '/* shine-mcp-envelope */';
  const wrapped = `{name:_0x56dd89,arguments:shineRawArgs}=_0x17db0e[_0x1d3231(0xb15)],${marker}_0x4e6d49=(${normalizeGatewayInput.toString()})(_0x56dd89,shineRawArgs);`;
  const original = '{name:_0x56dd89,arguments:_0x4e6d49}=_0x17db0e[_0x1d3231(0xb15)];';
  const normalized = source.replaceAll('\r\n', '\n');
  assert.equal(normalized.split(marker).length, 2);
  assert.ok(normalized.includes(wrapped.replaceAll('\r\n', '\n')));
  const prior = normalized.replace(wrapped.replaceAll('\r\n', '\n'), original);
  assert.ok(patchCollaborationAgent(prior).replaceAll('\r\n', '\n') === normalized);
  assert.ok(patchCollaborationAgent(source) === source);
  const tail = normalized.slice(normalized.indexOf(marker));
  const observe = tail.indexOf("'args':_0x4e6d49");
  const timeout = tail.indexOf('(_0x56dd89,_0x4e6d49)', observe);
  const route = tail.indexOf("_0x4e6d49?.['tool_nam'+'e']");
  assert.ok(observe > 0 && timeout > observe && route > timeout);
});
