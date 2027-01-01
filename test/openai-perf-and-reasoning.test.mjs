import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  formatEffortShortLabel,
  formatModelButtonLabelWithEffort,
  localizeEffortOption,
} from '../src/renderer/assets/dev-reasoning-control.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ho = require('../src/main/extensions/harness-optimization.cjs');
const mcpPerf = require('../src/main/extensions/openai-mcp-bridge-perf.cjs');

test('Upgrade #1: filterDirectMcpToolsForOpenAi slims bulky awareness MCP schemas while keeping core & mode-specific tools', () => {
  const sampleTools = [
    { name: 'search_skills' },
    { name: 'invoke_skill' },
    { name: 'search_mcp_tools' },
    { name: 'call_mcp_tool' },
    { name: 'list_mcp_servers' },
    { name: 'shineai_capabilities' },
    { name: 'memory_recall' },
    { name: 'memory_save' },
    { name: 'spawn_agent' },
    { name: 'wait_agent_idle' },
    { name: 'list_providers' },
    { name: 'create_team_definition' },
    { name: 'start_team' },
    { name: 'prototype_create_page' },
    { name: 'workflow_add_step' },
    { name: 'list_sessions' },
    { name: 'get_session_messages' },
    { name: 'search_sessions' },
    { name: 'device_list' },
    { name: 'org_my_tasks' },
    { name: 'shineai_write_file' },
    { name: 'shineai_edit_file' },
    { name: 'library_search' },
    { name: 'memory_delete' },
  ];

  // Default awareness mode: core gateway/skills/memory-recall+save + 3 session-history tools stay direct
  const awareness = mcpPerf.filterDirectMcpToolsForOpenAi(sampleTools, { sessionMode: 'awareness' });
  assert.equal(awareness.slimmed, true);
  assert.equal(awareness.totalCount, sampleTools.length);
  assert.deepEqual(
    awareness.directTools.map((t) => t.name),
    [
      'search_skills',
      'invoke_skill',
      'search_mcp_tools',
      'call_mcp_tool',
      'list_mcp_servers',
      'shineai_capabilities',
      'memory_recall',
      'memory_save',
      'list_sessions',
      'get_session_messages',
      'search_sessions',
    ],
  );
  assert.equal(awareness.hiddenCount, sampleTools.length - 11);

  // Supervisor mode unlocks sub-agent orchestration tools
  const sup = mcpPerf.filterDirectMcpToolsForOpenAi(sampleTools, { sessionMode: 'supervisor' });
  assert.ok(sup.directTools.some((t) => t.name === 'spawn_agent'));
  assert.ok(sup.directTools.some((t) => t.name === 'list_providers'));
  assert.ok(!sup.directTools.some((t) => t.name === 'create_team_definition'));
  assert.ok(!sup.directTools.some((t) => t.name === 'device_list'));

  // Mission mode unlocks both sub-agent and team tools
  const mission = mcpPerf.filterDirectMcpToolsForOpenAi(sampleTools, { sessionMode: 'mission' });
  assert.ok(mission.directTools.some((t) => t.name === 'spawn_agent'));
  assert.ok(mission.directTools.some((t) => t.name === 'create_team_definition'));

  // Prototype mode unlocks prototype_* tools
  const proto = mcpPerf.filterDirectMcpToolsForOpenAi(sampleTools, { sessionMode: 'prototype' });
  assert.ok(proto.directTools.some((t) => t.name === 'prototype_create_page'));

  // Env escape hatch preserves all tools
  const full = mcpPerf.filterDirectMcpToolsForOpenAi(sampleTools, {
    sessionMode: 'awareness',
    env: { SHINEAI_FULL_MCP_TOOLS: '1' },
  });
  assert.equal(full.slimmed, false);
  assert.equal(full.directTools.length, sampleTools.length);

  // Custom stub without search_mcp_tools/call_mcp_tool never hides anything
  const noDiscovery = mcpPerf.filterDirectMcpToolsForOpenAi([{ name: 'custom_a' }, { name: 'custom_b' }]);
  assert.equal(noDiscovery.slimmed, false);
  assert.equal(noDiscovery.directTools.length, 2);
});

test('Upgrade #2: MCP fast Node spawn spec, ASAR safety, pre-warm deduplication, and cancellation cleanup', async () => {
  // Unpacked pure-JS script + Node 22 -> prefers Node with Electron fallback
  const okProbe = () => ({ status: 0, stdout: 'v22.14.0\n' });
  const spec = mcpPerf.resolveFastMcpSpawnSpec(
    'E:\\AI\\ShineAI\\resources\\app\\out\\main\\agent\\AgentMCPServer.js',
    { ELECTRON_RUN_AS_NODE: '1', CLAUDEOPS_SESSION_ID: 's1' },
    { useCache: false, spawnSync: okProbe, existsSync: () => true, electronPath: 'E:\\AI\\ShineAI\\ShineAI.exe' },
  );
  assert.equal(spec.primary.kind, 'node');
  assert.equal(spec.primary.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(spec.fallback.kind, 'electron');
  assert.equal(spec.fallback.env.ELECTRON_RUN_AS_NODE, '1');

  // Inside real .asar archive -> must use Electron directly (Node cannot read .asar)
  const asarSpec = mcpPerf.resolveFastMcpSpawnSpec(
    'C:\\App\\resources\\app.asar\\out\\main\\agent\\AgentMCPServer.js',
    {},
    { useCache: false, spawnSync: okProbe, electronPath: 'C:\\App\\ShineAI.exe' },
  );
  assert.equal(asarSpec.primary.kind, 'electron');
  assert.equal(asarSpec.fallback, null);

  // Node < 18 rejected cleanly -> falls back to Electron
  const oldNodeSpec = mcpPerf.resolveFastMcpSpawnSpec(
    'E:\\AI\\out\\main\\agent\\AgentMCPServer.js',
    {},
    { useCache: false, spawnSync: () => ({ status: 0, stdout: 'v16.20.0\n' }), existsSync: () => true, electronPath: 'E:\\AI\\ShineAI.exe' },
  );
  assert.equal(oldNodeSpec.primary.kind, 'electron');
  assert.equal(oldNodeSpec.fallback, null);

  // Deduplication: concurrent pre-warm + sendMessage only execute starter ONCE
  let starts = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const session = { mcpBridgeInitialized: false, mcpBridgeCancelled: false, mcpBridge: null };
  const p1 = mcpPerf.dedupeMcpBridgeInit(session, async () => {
    starts += 1;
    await gate;
    session.mcpBridgeInitialized = true;
    session.mcpBridge = { shutdown: async () => {} };
  });
  const p2 = mcpPerf.dedupeMcpBridgeInit(session, async () => {
    starts += 1;
  });
  assert.equal(p1, p2, 'concurrent init must reuse the exact same promise');
  release();
  await Promise.all([p1, p2]);
  assert.equal(starts, 1);

  // Cancellation during in-flight pre-warm immediately shuts down bridge on completion
  let shutdownCalls = 0;
  let releaseLate;
  const lateGate = new Promise((r) => { releaseLate = r; });
  const cancelledSession = { mcpBridgeInitialized: false, mcpBridgeCancelled: false, mcpBridge: null };
  const latePromise = mcpPerf.dedupeMcpBridgeInit(cancelledSession, async () => {
    await lateGate;
    cancelledSession.mcpBridge = { shutdown: async () => { shutdownCalls += 1; } };
  });
  mcpPerf.cancelMcpBridgePrewarm(cancelledSession);
  releaseLate();
  await latePromise;
  assert.equal(shutdownCalls, 1, 'cancelled in-flight bridge must shut down immediately');
  assert.equal(cancelledSession.mcpBridge, null);

  // Pre-warm skips one-shot disableAllTools sessions
  assert.equal(
    mcpPerf.scheduleMcpBridgePrewarm(
      { ensureMcpBridge: () => { throw new Error('must not run'); } },
      'memory-eval-1',
      { mcpBridgeConfig: { bridgePort: 12345 }, toolRegistry: { disableAllTools: true } },
    ),
    false,
  );
});

test('Upgrade #3: gemini-4 context/output budgets and adaptive first-byte timeout', () => {
  for (const mdl of ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'google/gemini-4-pro']) {
    assert.equal(ho.resolveModelContextWindow(mdl), 1_000_000, `${mdl} context window`);
    assert.equal(ho.resolveModelMaxOutputTokens(mdl), 65_536, `${mdl} max output tokens`);
  }

  // Deep reasoning efforts & reasoning models get 240s header timeout
  assert.equal(ho.resolveFirstByteTimeoutMs({ model: 'gpt-4o', reasoningEffort: 'high' }), 240_000);
  assert.equal(ho.resolveFirstByteTimeoutMs({ model: 'gpt-4o', reasoningEffort: 'xhigh' }), 240_000);
  assert.equal(ho.resolveFirstByteTimeoutMs({ model: 'gemini-4-neon', reasoningEffort: '' }), 240_000);
  assert.equal(ho.resolveFirstByteTimeoutMs({ model: 'deepseek-reasoner', reasoningEffort: 'medium' }), 240_000);

  // Low effort or standard non-reasoning models stay at 120s
  assert.equal(ho.resolveFirstByteTimeoutMs({ model: 'gpt-4o', reasoningEffort: '' }), 120_000);
  assert.equal(ho.resolveFirstByteTimeoutMs({ model: 'gpt-4o', reasoningEffort: 'medium' }), 120_000);
  assert.equal(ho.resolveFirstByteTimeoutMs({ model: 'gemini-4-neon', reasoningEffort: 'low' }), 120_000);

  // Explicit custom configured timeout is respected
  assert.equal(ho.resolveFirstByteTimeoutMs({ model: 'gemini-4-neon', reasoningEffort: 'high', configuredTimeout: 300_000 }), 300_000);
  assert.equal(ho.resolveFirstByteTimeoutMs({ model: 'gemini-4-neon', reasoningEffort: 'high', configuredTimeout: 120_000 }), 240_000);
});

test('Upgrade #4: inline reasoning effort labels, localized options, and main/renderer patch markers', () => {
  assert.equal(formatEffortShortLabel('', true), '');
  assert.equal(formatEffortShortLabel('low', true), '低');
  assert.equal(formatEffortShortLabel('medium', true), '中');
  assert.equal(formatEffortShortLabel('high', true), '高');
  assert.equal(formatEffortShortLabel('xhigh', true), '极高');
  assert.equal(formatEffortShortLabel('high', false), 'High');

  assert.equal(
    formatModelButtonLabelWithEffort({ baseLabel: 'gemini-4-neon', effort: 'high', showEffort: true, zh: true }),
    'gemini-4-neon · 高',
  );
  assert.equal(
    formatModelButtonLabelWithEffort({ baseLabel: 'gemini-4-neon', effort: '', showEffort: true, zh: true }),
    'gemini-4-neon',
  );
  assert.equal(
    formatModelButtonLabelWithEffort({ baseLabel: 'gemini-4-neon', effort: 'xhigh', showEffort: false, zh: true }),
    'gemini-4-neon',
  );

  const loc = localizeEffortOption({ value: 'low', label: 'Low' }, true);
  assert.equal(loc.label, '低');
  assert.match(loc.title, /最快响应/);

  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  for (const m of [
    '/* shine-be-v2-adaptive-fb-timeout */',
    '/* shine-be-v2-mcp-fast-node */',
    '/* shine-be-v2-mcp-slim-dedupe */',
    '/* shine-be-v2-mcp-prewarm */',
    '/* shine-be-v2-mcp-cancel-term */',
    '/* shine-be-v2-mcp-cancel-clean */',
  ]) {
    assert.ok(mainSrc.includes(m), `missing main marker: ${m}`);
  }

  const renSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  for (const m of [
    '/* shine-fe-v2-reasoning-ctrl-import */',
    '/* shine-fe-v2-reasoning-sync-clear */',
    '/* shine-fe-v2-model-effort-label */',
    '/* shine-fe-v2-reasoning-inline-strip */',
  ]) {
    assert.ok(renSrc.includes(m), `missing renderer marker: ${m}`);
  }

  const cssSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/dev-design-polish.css'), 'utf8');
  assert.ok(cssSrc.includes('.shine-effort-strip') && cssSrc.includes('.shine-effort-pill.is-active'));
});
