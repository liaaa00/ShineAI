import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { patchMcpFileTools } from '../scripts/patch-mcp-file-tools.mjs';

const require = createRequire(import.meta.url);
const fileTools = require('../src/main/extensions/mcp-file-tools.cjs');
const guard = require('../src/main/chunks/AgentMCPServerPathGuard-B4oe9EWb.js');
const gate = require('../src/main/extensions/tool-gate-policy.cjs');

test('mcp-file-tools normalizes legacy spectrai_* aliases and updates Prototype guards', () => {
  assert.equal(fileTools.normalizeBuiltinFileToolName('spectrai_write_file'), 'shineai_write_file');
  assert.equal(fileTools.normalizeBuiltinFileToolName('spectrai_edit_file'), 'shineai_edit_file');
  assert.equal(fileTools.normalizeBuiltinFileToolName('spectrai_create_file'), 'shineai_create_file');
  assert.equal(fileTools.normalizeBuiltinFileToolName('spectrai_delete_file'), 'shineai_delete_file');
  assert.equal(fileTools.normalizeBuiltinFileToolName('shineai_write_file'), 'shineai_write_file');
  assert.equal(fileTools.normalizeBuiltinFileToolName('spawn_agent'), 'spawn_agent');

  assert.equal(fileTools.normalizeBuiltinToolName('spectrai_capabilities'), 'shineai_capabilities');
  assert.equal(fileTools.normalizeBuiltinToolName('spectrai_invoke'), 'shineai_invoke');
  assert.equal(fileTools.normalizeBuiltinToolName('spectrai_write_file'), 'shineai_write_file');
  assert.equal(fileTools.normalizeBuiltinToolName('shineai_capabilities'), 'shineai_capabilities');
  assert.equal(fileTools.normalizeBuiltinToolName('spawn_agent'), 'spawn_agent');

  const direct = fileTools.mergeDirectBuiltinTools(['search_mcp_tools']);
  for (const name of [
    'shineai_edit_file',
    'shineai_write_file',
    'shineai_create_file',
    'shineai_delete_file',
    'shineai_capabilities',
    'shineai_invoke',
  ]) {
    assert.ok(direct.includes(name), `mergeDirectBuiltinTools must include ${name}`);
  }
  assert.equal(direct.includes('office_generate'), false, 'office_generate must remain gateway-only');

  for (const name of ['shineai_edit_file', 'shineai_write_file', 'shineai_create_file', 'shineai_delete_file', 'office_generate']) {
    assert.ok(guard.PROTOTYPE_MCP_FILE_WRITE_TOOLS.includes(name), `PathGuard must include ${name}`);
  }

  // Prototype read-only guard must disallow canonical shineai_* file-write tools too.
  const protoConfig = guard.applyPrototypeSessionGuards({ sessionMode: 'prototype', disallowedTools: [] });
  for (const name of [
    'shineai_edit_file',
    'shineai_write_file',
    'shineai_create_file',
    'shineai_delete_file',
    'spectrai_edit_file',
    'spectrai_write_file',
    'office_generate',
  ]) {
    assert.ok(
      protoConfig.disallowedTools.includes(name),
      `applyPrototypeSessionGuards must disallow ${name}, got: ${protoConfig.disallowedTools.join(', ')}`,
    );
  }

  for (const name of ['shineai_edit_file', 'shineai_write_file', 'shineai_create_file', 'shineai_delete_file']) {
    assert.ok(gate.WRITE_TOOLS.has(name), `tool-gate-policy WRITE_TOOLS must include ${name}`);
  }
  assert.equal(patchMcpFileTools(), false, 'patch-mcp-file-tools must be idempotent');
});

test('AgentMCPServer exposes canonical shineai_* tools, normalizes legacy aliases, and uses ShineAI server label', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-mcp-file-tools-'));
  const bridgeMethods = [];
  const wss = new guard.WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(resolve => wss.once('listening', resolve));
  const port = wss.address().port;

  wss.on('connection', ws => {
    ws.on('message', raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'register') {
        ws.send(JSON.stringify({ type: 'registered', sessionId: msg.sessionId }));
        return;
      }
      if (msg.method) {
        bridgeMethods.push(msg.method);
        if (msg.method === 'shineai_capabilities') {
          ws.send(JSON.stringify({ type: 'response', id: msg.id, result: { ok: true, method: 'shineai_capabilities', query: msg.params?.query || '' } }));
          return;
        }
        if (msg.method === 'shineai_invoke') {
          ws.send(JSON.stringify({ type: 'response', id: msg.id, result: { ok: true, method: 'shineai_invoke', api: msg.params?.api || '' } }));
          return;
        }
        if (msg.method === 'mcp:list_servers') {
          ws.send(JSON.stringify({ type: 'response', id: msg.id, result: { servers: [], warnings: [] } }));
          return;
        }
        if (msg.method === 'mcp:search_tools') {
          ws.send(JSON.stringify({ type: 'response', id: msg.id, result: { tools: [], warnings: [] } }));
          return;
        }
        ws.send(JSON.stringify({ type: 'response', id: msg.id, error: `Unknown method: ${msg.method}` }));
      }
    });
  });

  const serverScript = path.resolve(new URL('../src/main/agent/AgentMCPServer.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  const child = spawn(process.execPath, [serverScript], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      CLAUDEOPS_SESSION_ID: 'test-file-tools-session',
      CLAUDEOPS_BRIDGE_PORT: String(port),
      CLAUDEOPS_WORK_DIR: workDir,
      CLAUDEOPS_SESSION_MODE: 'awareness',
      CLAUDEOPS_BUTLER_RUNTIME: 'true',
      CLAUDEOPS_GATEWAY_SERVERS: '[]',
      CLAUDEOPS_GATEWAY_TOOL_METAS: '[]',
    },
  });

  const pending = new Map();
  let stdoutBuf = '';
  let nextId = 1;
  let readyResolve;
  const ready = new Promise(resolve => { readyResolve = resolve; });

  child.stdout.on('data', chunk => {
    stdoutBuf += chunk.toString('utf8');
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) {
        const fn = pending.get(msg.id);
        pending.delete(msg.id);
        fn(msg);
      }
    }
  });
  child.stderr.on('data', chunk => {
    if (chunk.toString('utf8').includes('SESSION_MODE=')) readyResolve();
  });

  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 8000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

  try {
    await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(new Error('MCP server not ready')), 8000))]);
    const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
    assert.ok(init.result?.serverInfo);

    // tools/list directly exposes all canonical shineai_* file + butler tools and zero legacy spectrai_* names
    const listRes = await rpc('tools/list', {});
    const listedTools = listRes.result?.tools || [];
    const listedNames = listedTools.map(t => t.name);
    for (const name of [
      'shineai_write_file',
      'shineai_edit_file',
      'shineai_create_file',
      'shineai_delete_file',
      'shineai_capabilities',
      'shineai_invoke',
    ]) {
      assert.ok(listedNames.includes(name), `tools/list must directly expose ${name}, got: ${listedNames.join(', ')}`);
    }
    const legacyListed = listedNames.filter(n => n.startsWith('spectrai_'));
    assert.deepEqual(legacyListed, [], `tools/list must not expose legacy spectrai_* names: ${legacyListed.join(', ')}`);

    const capDef = listedTools.find(t => t.name === 'shineai_capabilities');
    const invokeDef = listedTools.find(t => t.name === 'shineai_invoke');
    assert.ok(capDef.description.includes('ShineAI'), `shineai_capabilities description should reference ShineAI: ${capDef.description}`);
    assert.ok(capDef.description.includes('shineai_invoke'), `shineai_capabilities description should reference shineai_invoke: ${capDef.description}`);
    assert.ok(!capDef.description.includes('spectrai_'), `shineai_capabilities description must not reference spectrai_: ${capDef.description}`);
    assert.ok(invokeDef.description.includes('shineai_capabilities'), `shineai_invoke description should reference shineai_capabilities: ${invokeDef.description}`);
    assert.ok(!invokeDef.description.includes('spectrai_'), `shineai_invoke description must not reference spectrai_: ${invokeDef.description}`);

    // list_mcp_servers reports ShineAI 内置工具 (never SpectrAI 内置工具)
    const serversRes = await rpc('tools/call', { name: 'list_mcp_servers', arguments: {} });
    const serversPayload = JSON.parse(serversRes.result.content[0].text);
    const builtinServer = serversPayload.servers.find(s => s.server_id === '__builtin__');
    assert.equal(builtinServer?.server_name, 'ShineAI 内置工具');

    // search_mcp_tools advertises canonical shineai_* names and ShineAI 内置工具 server_name
    const searchRes = await rpc('tools/call', {
      name: 'search_mcp_tools',
      arguments: { query: 'shineai_', server_id: '__builtin__' },
    });
    const searchPayload = JSON.parse(searchRes.result.content[0].text);
    const foundNames = searchPayload.tools.map(t => t.tool_name);
    for (const name of [
      'shineai_write_file',
      'shineai_edit_file',
      'shineai_create_file',
      'shineai_delete_file',
      'shineai_capabilities',
      'shineai_invoke',
    ]) {
      assert.ok(foundNames.includes(name), `search_mcp_tools should list ${name}, got: ${foundNames.join(', ')}`);
    }
    assert.ok(searchPayload.tools.every(t => t.server_name === 'ShineAI 内置工具'));

    const fileA = path.join(workDir, '中文文档.txt');
    const fileB = path.join(workDir, 'sub', 'created.txt');

    // 1. Direct shineai_write_file (UTF-8 without BOM)
    const writeRes = await rpc('tools/call', {
      name: 'shineai_write_file',
      arguments: { file_path: fileA, content: '第一行\n第二行\n' },
    });
    assert.notEqual(writeRes.result?.isError, true, JSON.stringify(writeRes));
    assert.equal(fs.readFileSync(fileA, 'utf8'), '第一行\n第二行\n');

    // 2. shineai_edit_file via call_mcp_tool
    const editRes = await rpc('tools/call', {
      name: 'call_mcp_tool',
      arguments: { server_id: '__builtin__', tool_name: 'shineai_edit_file', arguments: { file_path: fileA, old_string: '第二行', new_string: '第二行已更新' } },
    });
    assert.notEqual(editRes.result?.isError, true, JSON.stringify(editRes));
    assert.equal(fs.readFileSync(fileA, 'utf8'), '第一行\n第二行已更新\n');

    // 3. shineai_create_file
    const createRes = await rpc('tools/call', {
      name: 'call_mcp_tool',
      arguments: { server_id: '__builtin__', tool_name: 'shineai_create_file', arguments: { file_path: fileB, content: '新建文件内容' } },
    });
    assert.notEqual(createRes.result?.isError, true, JSON.stringify(createRes));
    assert.equal(fs.readFileSync(fileB, 'utf8'), '新建文件内容');

    // 4. Legacy spectrai_write_file alias still works both via call_mcp_tool and directly
    const legacyRes = await rpc('tools/call', {
      name: 'call_mcp_tool',
      arguments: { server_id: '__builtin__', tool_name: 'spectrai_write_file', arguments: { file_path: fileB, content: '兼容旧名写入' } },
    });
    assert.notEqual(legacyRes.result?.isError, true, JSON.stringify(legacyRes));
    assert.equal(fs.readFileSync(fileB, 'utf8'), '兼容旧名写入');

    const legacyDirectRes = await rpc('tools/call', {
      name: 'spectrai_write_file',
      arguments: { file_path: fileB, content: '兼容旧名直接写入' },
    });
    assert.notEqual(legacyDirectRes.result?.isError, true, JSON.stringify(legacyDirectRes));
    assert.equal(fs.readFileSync(fileB, 'utf8'), '兼容旧名直接写入');

    // 5. Direct shineai_delete_file
    const deleteRes = await rpc('tools/call', {
      name: 'shineai_delete_file',
      arguments: { file_path: fileA },
    });
    assert.notEqual(deleteRes.result?.isError, true, JSON.stringify(deleteRes));
    assert.equal(fs.existsSync(fileA), false);

    // 6. Butler tools: canonical AND legacy aliases all route to shineai_capabilities / shineai_invoke on the bridge
    const capDirect = await rpc('tools/call', { name: 'shineai_capabilities', arguments: { query: 'provider' } });
    assert.notEqual(capDirect.result?.isError, true, JSON.stringify(capDirect));
    assert.ok(capDirect.result.content[0].text.includes('shineai_capabilities'));

    const capLegacy = await rpc('tools/call', { name: 'spectrai_capabilities', arguments: { query: 'legacy' } });
    assert.notEqual(capLegacy.result?.isError, true, JSON.stringify(capLegacy));
    assert.ok(capLegacy.result.content[0].text.includes('shineai_capabilities'));

    const invokeDirect = await rpc('tools/call', { name: 'shineai_invoke', arguments: { api: 'provider.list' } });
    assert.notEqual(invokeDirect.result?.isError, true, JSON.stringify(invokeDirect));
    assert.ok(invokeDirect.result.content[0].text.includes('shineai_invoke'));

    const invokeLegacy = await rpc('tools/call', {
      name: 'call_mcp_tool',
      arguments: { server_id: '__builtin__', tool_name: 'spectrai_invoke', arguments: { api: 'provider.list' } },
    });
    assert.notEqual(invokeLegacy.result?.isError, true, JSON.stringify(invokeLegacy));
    assert.ok(invokeLegacy.result.content[0].text.includes('shineai_invoke'));

    // Zero file tools fell through to the bridge, and zero legacy spectrai_* methods were ever sent to the bridge!
    assert.deepEqual(bridgeMethods.filter(m => /file/i.test(m)), []);
    assert.deepEqual(bridgeMethods.filter(m => m.startsWith('spectrai_')), []);
    assert.equal(bridgeMethods.filter(m => m === 'shineai_capabilities').length, 2);
    assert.equal(bridgeMethods.filter(m => m === 'shineai_invoke').length, 2);
  } finally {
    const exited = child.exitCode !== null
      ? Promise.resolve()
      : new Promise(resolve => {
          const timer = setTimeout(resolve, 2000);
          child.once('exit', () => { clearTimeout(timer); resolve(); });
        });
    try { child.kill(); } catch {}
    await exited;
    wss.close();
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
