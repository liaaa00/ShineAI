import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { patchHarnessV3Main, patchHarnessV3AgentMcp } from '../scripts/patch-harness-v3.mjs';

const require = createRequire(import.meta.url);
const offload = require('../src/main/extensions/tool-output-offload.cjs');
const harnessOpt = require('../src/main/extensions/harness-optimization.cjs');
const { DoomLoopGuard, canonicalArgsKey } = require('../src/main/extensions/doom-loop-guard.cjs');
const { ToolRoundRecovery } = require('../src/main/extensions/tool-round-recovery.cjs');
const subRoles = require('../src/main/extensions/subagent-roles.cjs');
const dispatchPool = require('../src/main/extensions/agent-dispatch-pool.cjs');
const collab = require('../src/main/extensions/session-collaboration.cjs');
const tolerantEdit = require('../src/main/extensions/tolerant-edit.cjs');

test('Harness v3 patches are applied and idempotent across main and AgentMCPServer', () => {
  const mainSrc = fs.readFileSync(path.resolve('src/main/index.js'), 'utf8');
  const mcpSrc = fs.readFileSync(path.resolve('src/main/agent/AgentMCPServer.js'), 'utf8');
  assert.equal(patchHarnessV3Main(mainSrc).changed, false, 'main patch must be idempotent');
  assert.equal(patchHarnessV3AgentMcp(mcpSrc).changed, false, 'AgentMCPServer patch must be idempotent');
  assert.match(mainSrc, /shine-harness-v3-offload-doom/);
  assert.match(mainSrc, /shine-harness-v3-tolerant-edit/);
  assert.match(mainSrc, /shine-harness-v3-apply-patch-def/);
  assert.match(mainSrc, /shine-harness-v3-inproc-explore/);
  assert.match(mainSrc, /shine-harness-v3-warm-reuse/);
  assert.match(mcpSrc, /shine-harness-v3-mcp-role-schema/);
});

test('tool-output-offload saves >10KB output to temp disk, allows safe read check, and preserves path on stale compaction', () => {
  const tmpOffload = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-offload-test-'));
  const prevDir = process.env.SHINEAI_TOOL_OFFLOAD_DIR;
  process.env.SHINEAI_TOOL_OFFLOAD_DIR = tmpOffload;
  try {
    const big = 'HEAD_TOKEN\n' + 'middle-line-data\n'.repeat(900) + 'TAIL_TOKEN\n';
    assert.ok(big.length > 12000);

    const san = harnessOpt.sanitizeToolOutputForContext('bash', `\x1b[31m${big}\x1b[0m`, {
      sessionId: 'sess-123',
      toolCallId: 'call_abc',
    });
    assert.doesNotMatch(san, /\x1b\[/, 'ANSI stripped before offload');
    assert.match(san, /HEAD_TOKEN/);
    assert.match(san, /TAIL_TOKEN/);
    assert.match(san, /output saved to:/);

    const m = san.match(/output saved to:\s*([^\s]+)/);
    assert.ok(m && m[1], 'must report offloaded file path');
    const savedPath = m[1];
    assert.equal(fs.existsSync(savedPath), true, 'offloaded log file must exist on disk');
    assert.equal(fs.readFileSync(savedPath, 'utf8'), big, 'disk file must hold FULL unsliced output');
    assert.equal(offload.isInsideOffloadRoot(savedPath), true);
    assert.equal(offload.isInsideOffloadRoot(path.join(tmpOffload, '..', 'evil.txt')), false);

    // read_file is already paginated and must NOT be offloaded
    const readOut = harnessOpt.sanitizeToolOutputForContext('read_file', big, { sessionId: 'sess-123', toolCallId: 'call_r1' });
    assert.equal(readOut.length, big.length);

    // Stale compaction keeps the disk pointer alive
    const msgs = [
      { role: 'user', content: 'run tests' },
      { role: 'assistant', tool_calls: [{ id: 'c0', function: { name: 'bash', arguments: '{"command":"npm test"}' } }] },
      { role: 'tool', tool_call_id: 'c0', content: san },
      { role: 'assistant', tool_calls: [{ id: 'c1', function: { name: 'glob', arguments: '{"pattern":"*"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'a.js' },
      { role: 'assistant', tool_calls: [{ id: 'c2', function: { name: 'glob', arguments: '{"pattern":"*"}' } }] },
      { role: 'tool', tool_call_id: 'c2', content: 'b.js' },
      { role: 'assistant', tool_calls: [{ id: 'c3', function: { name: 'glob', arguments: '{"pattern":"*"}' } }] },
      { role: 'tool', tool_call_id: 'c3', content: 'c.js' },
    ];
    const compacted = harnessOpt.compressToolResultsSmart(msgs, { freezePrefix: false });
    const c0Msg = compacted.messages.find((x) => x.tool_call_id === 'c0');
    assert.match(c0Msg.content, /full output still on disk at/, 'stale compacted stub preserves disk path');
  } finally {
    if (prevDir === undefined) delete process.env.SHINEAI_TOOL_OFFLOAD_DIR;
    else process.env.SHINEAI_TOOL_OFFLOAD_DIR = prevDir;
    fs.rmSync(tmpOffload, { recursive: true, force: true });
  }
});

test('DoomLoopGuard catches canonical-arg repeats, no-op read loops, edit thrash, and 2-step oscillations while respecting denials', () => {
  assert.equal(
    canonicalArgsKey('read_file', '{"limit":100,"file_path":"a.js"}'),
    canonicalArgsKey('read_file', '{"file_path":"a.js","limit":100}')
  );

  // 1. Identical no-op read_file repeated 3 rounds -> warning hint + pre-block; successful write clears block
  const g1 = new DoomLoopGuard();
  const makeRead = (id) => ({
    toolName: 'read_file',
    toolCall: { id, function: { arguments: '{"file_path":"src/app.js","offset":0}' } },
    toolResult: '1 | const x = 1;',
    isError: false,
  });
  assert.equal(g1.observeBatch([makeRead('r1')]).hints.size, 0);
  assert.equal(g1.observeBatch([makeRead('r2')]).hints.size, 0);
  const r3 = g1.observeBatch([makeRead('r3')]);
  assert.ok(r3.hints.has('r3'), '3rd identical read must emit steering hint');
  assert.ok(g1.getPreBlockReason('read_file', '{"offset":0,"file_path":"src/app.js"}'), 'must pre-block 4th identical read');

  // Successful edit clears block for that file
  g1.observeBatch([{
    toolName: 'edit_file',
    toolCall: { id: 'e1', function: { arguments: '{"file_path":"src/app.js","old_string":"1","new_string":"2"}' } },
    toolResult: 'Edited src/app.js',
    isError: false,
  }]);
  assert.equal(g1.getPreBlockReason('read_file', '{"file_path":"src/app.js","offset":0}'), null);

  // 2. Same-file edit thrash with slightly different old_string -> warn at 3, stop at 5
  const g2 = new DoomLoopGuard();
  for (let n = 1; n <= 5; n += 1) {
    const out = g2.observeBatch([{
      toolName: 'edit_file',
      toolCall: { id: `ef${n}`, function: { arguments: JSON.stringify({ file_path: 'src/x.js', old_string: `try_${n}`, new_string: 'ok' }) } },
      toolResult: 'Edit failed: old_string not found',
      isError: true,
    }]);
    if (n === 3) assert.match(out.hints.get('ef3') || '', /Do NOT guess old_string/);
    if (n < 5) assert.equal(out.shouldStop, false);
    if (n === 5) assert.equal(out.shouldStop, true);
  }

  // 3. 2-step oscillation (A -> B -> A -> B -> A -> B)
  const g3 = new DoomLoopGuard();
  const stepA = (id) => ({
    toolName: 'read_file',
    toolCall: { id, function: { arguments: '{"file_path":"f.js"}' } },
    toolResult: '1 | a',
    isError: false,
  });
  const stepB = (id) => ({
    toolName: 'edit_file',
    toolCall: { id, function: { arguments: '{"file_path":"f.js","old_string":"bad","new_string":"good"}' } },
    toolResult: 'Edit failed',
    isError: true,
  });
  let oscHint = '';
  for (let c = 0; c < 3; c += 1) {
    g3.observeBatch([stepA(`a${c}`)]);
    const res = g3.observeBatch([stepB(`b${c}`)]);
    if (res.hints.has(`b${c}`)) oscHint = res.hints.get(`b${c}`);
  }
  assert.match(oscHint, /alternating loop/i);

  // 4. ToolRoundRecovery attaches _doomHint and respects soft permission denials
  const tr = new ToolRoundRecovery();
  const loopStub = {
    resolveToolFailureIdentity: (name) => ({ trackKey: name, displayName: name }),
    isSoftToolFailure: (t) => t === 'denied',
  };
  for (let i = 0; i < 6; i += 1) {
    assert.equal(tr.observe(loopStub, [{ toolName: 'bash', toolCall: { id: `d${i}`, function: { arguments: '{"command":"rm x"}' } }, toolResult: 'denied', isError: true }]), false);
  }
});

test('subagent-roles prunes tools/MCP/worktree by role, enables in-process explore, and routes fast tier strictly inside dispatch pool', async () => {
  // explore role: read-only, no worktree, in-process OpenAI, fast tier
  const exp = subRoles.resolveSubagentRoleProfile({ role: 'explore', prompt: 'find auth flow', worktreeEnabled: true });
  assert.equal(exp.role, 'explore');
  assert.equal(exp.worktreeEnabled, false);
  assert.equal(exp.skipOpenAiMcpBridge, true);
  assert.equal(exp.disableExternalMcps, true);
  assert.equal(exp.modelTier, 'fast');
  assert.ok(exp.disallowedTools.includes('write_file'));
  assert.ok(exp.disallowedTools.includes('edit_file'));
  assert.ok(exp.disallowedTools.includes('apply_patch'));
  assert.ok(exp.disallowedTools.includes('bash'));
  assert.ok(exp.disallowedTools.includes('search_skills'));
  assert.ok(exp.disallowedTools.includes('list_mcp_servers'));

  // verify role: allows bash, blocks writes
  const ver = subRoles.resolveSubagentRoleProfile({ role: 'verify', prompt: 'run unit tests' });
  assert.equal(ver.role, 'verify');
  assert.ok(ver.disallowedTools.includes('write_file'));
  assert.ok(!ver.disallowedTools.includes('bash'));

  // coder role: keeps write tools, prunes cold discovery unless allowMcp / prompt cue
  const cod = subRoles.resolveSubagentRoleProfile({ role: 'coder', prompt: 'implement login button' });
  assert.ok(!cod.disallowedTools.includes('write_file'));
  assert.ok(!cod.disallowedTools.includes('apply_patch'));
  assert.ok(cod.disallowedTools.includes('search_skills'));
  assert.ok(cod.disallowedTools.includes('list_mcp_servers'));

  const codMcp = subRoles.resolveSubagentRoleProfile({ role: 'coder', prompt: '使用 browser_screenshot 检查页面' });
  assert.equal(codMcp.keepMcp, true);
  assert.ok(!codMcp.disallowedTools.includes('list_mcp_servers'));

  // Fast model scoring: prefers flash/mini/haiku, never picks opus/o3/reasoner
  assert.equal(subRoles.scoreFastModel('claude-opus-4'), 0);
  assert.equal(subRoles.scoreFastModel('o3-pro'), 0);
  assert.equal(subRoles.scoreFastModel('deepseek-reasoner'), 0);
  assert.ok(subRoles.scoreFastModel('gemini-2.5-flash') > 0);
  assert.ok(subRoles.scoreFastModel('gpt-4o-mini') > 0);
  assert.equal(subRoles.pickFastModelFromList(['claude-opus-4', 'gpt-4o-mini', 'o3']), 'gpt-4o-mini');

  // Dispatch pool routes fast tier strictly inside checked pool
  const providers = {
    'p-heavy': { id: 'p-heavy', defaultModel: 'claude-opus-4', availableModels: ['claude-opus-4', 'claude-3-5-haiku'] },
    'p-unchecked': { id: 'p-unchecked', defaultModel: 'gemini-2.5-flash', availableModels: ['gemini-2.5-flash'] },
  };
  const route = await dispatchPool.resolveSpawnRoute({
    requestedProviderId: '',
    requestedModel: '',
    explicitProvider: false,
    parentProviderId: 'p-heavy',
    parentModel: 'claude-opus-4',
    modelTier: 'fast',
    pool: {
      restricted: true,
      allowedAgentProviders: ['p-heavy'],
      allowedAgentModels: { 'p-heavy': ['claude-opus-4', 'claude-3-5-haiku'] },
    },
    getProvider: (id) => providers[id] || null,
    isAvailable: async () => true,
  });
  assert.equal(route.ok, true);
  assert.equal(route.providerId, 'p-heavy', 'must stay strictly inside checked pool');
  assert.equal(route.model, 'claude-3-5-haiku', 'must auto-select fast model from checked pool');

  // Warm reuse: configureDispatch preserves explicit oneShot:false, defaults omitted oneShot to true
  const optDefault = { permissionMode: 'full_auto' };
  collab.configureDispatch(optDefault, { branch: [{ permissionMode: 'full_auto' }] });
  assert.equal(optDefault.oneShot, true);

  const optWarm = { permissionMode: 'full_auto', oneShot: false };
  collab.configureDispatch(optWarm, { branch: [{ permissionMode: 'full_auto' }] });
  assert.equal(optWarm.oneShot, false);
});

test('tolerant-edit matches whitespace/indent/anchor drift safely, rejects ambiguous matches, and executes atomic multi-file apply_patch', async () => {
  // Stage 3: trailing whitespace
  const s3 = tolerantEdit.findUniqueReplacementMatch('const a = 1;   \nconst b = 2;\n', 'const a = 1;\nconst b = 2;', 'const a = 10;\nconst b = 20;');
  assert.equal(s3.ok, true);
  assert.equal(s3.stage, 'trim_trailing');

  // Stage 4: indentation drift + automatic re-indentation of newString!
  const pySrc = 'def run():\n    if True:\n        x = 1\n        y = 2\n';
  const s4 = tolerantEdit.findUniqueReplacementMatch(pySrc, '  if True:\n      x = 1\n      y = 2', '  if True:\n      x = 10\n      y = 20');
  assert.equal(s4.ok, true);
  assert.equal(s4.stage, 'indent_normalized');
  const patchedPy = pySrc.slice(0, s4.index) + s4.replacement + pySrc.slice(s4.index + s4.length);
  assert.equal(patchedPy, 'def run():\n    if True:\n        x = 10\n        y = 20\n');

  // Stage 6: block-anchor match
  const jsSrc = 'function greet(name) {\n  const msg = "Hello, " + name + "!";\n  return msg;\n}\n';
  const s6 = tolerantEdit.findUniqueReplacementMatch(
    jsSrc,
    'function greet(name) {\n  const msg = "Hello " + name;\n  return msg;\n}',
    'function greet(name) {\n  return `Hi ${name}`;\n}'
  );
  assert.equal(s6.ok, true);
  assert.equal(s6.stage, 'block_anchor');

  // Ambiguous duplicate block MUST fail with reason='multiple'
  const dup = '  foo();\n  bar();\n\n  foo();\n  bar();\n';
  const ambig = tolerantEdit.findUniqueReplacementMatch(dup, 'foo();\nbar();', 'baz();');
  assert.equal(ambig.ok, false);
  assert.equal(ambig.reason, 'multiple');

  // Atomic multi-file apply_patch
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-patch-test-'));
  try {
    const f1 = path.join(ws, 'a.js');
    const f2 = path.join(ws, 'old.txt');
    const f3 = path.join(ws, 'del.txt');
    const fNew = path.join(ws, 'nested/created.txt');
    const fMoved = path.join(ws, 'moved.txt');
    fs.writeFileSync(f1, 'function add(a, b) {\n    return a + b;\n}\n', 'utf8');
    fs.writeFileSync(f2, 'line1\nline2\n', 'utf8');
    fs.writeFileSync(f3, 'obsolete\n', 'utf8');

    const pathGuard = {
      async assertPathAllowed(p) {
        const resolved = path.isAbsolute(p) ? path.resolve(p) : path.resolve(ws, p);
        const rel = path.relative(ws, resolved);
        if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('outside workspace');
        return resolved;
      },
    };

    // Failing second file MUST leave first file untouched (atomicity!)
    const badPatch = [
      '*** Begin Patch',
      '*** Update File: a.js',
      '@@',
      ' function add(a, b) {',
      '-    return a + b;',
      '+    return a * b;',
      ' }',
      '*** Update File: old.txt',
      '@@',
      '-DOES_NOT_EXIST',
      '+NOPE',
      '*** End Patch',
    ].join('\n');
    await assert.rejects(() => tolerantEdit.executeApplyPatch(pathGuard, { patch: badPatch }), /hunk #1 failed/);
    assert.match(fs.readFileSync(f1, 'utf8'), /return a \+ b;/, 'failed patch must NOT mutate earlier files');

    // Valid multi-file add + fuzzy-indent update + move + delete
    const goodPatch = [
      '*** Begin Patch',
      '*** Add File: nested/created.txt',
      '+hello world',
      '+second line',
      '*** Update File: a.js',
      '@@',
      ' function add(a, b) {',
      '-  return a + b;',
      '+  return (a + b) * 2;',
      ' }',
      '*** Update File: old.txt',
      '*** Move to: moved.txt',
      '@@',
      ' line1',
      '-line2',
      '+line2-updated',
      '*** Delete File: del.txt',
      '*** End Patch',
    ].join('\n');
    const res = await tolerantEdit.executeApplyPatch(pathGuard, { patch: goodPatch });
    assert.match(res, /4 file operations/);
    assert.equal(fs.readFileSync(fNew, 'utf8'), 'hello world\nsecond line');
    assert.equal(fs.readFileSync(f1, 'utf8'), 'function add(a, b) {\n  return (a + b) * 2;\n}\n');
    assert.equal(fs.existsSync(f2), false);
    assert.equal(fs.readFileSync(fMoved, 'utf8'), 'line1\nline2-updated\n');
    assert.equal(fs.existsSync(f3), false);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
