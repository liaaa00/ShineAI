import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { patchSessionReliabilityMain } from '../scripts/patch-session-reliability-fixes.mjs';

const require = createRequire(import.meta.url);
const modeSync = require('../src/main/extensions/session-mode-sync.cjs');
const collaboration = require('../src/main/extensions/session-collaboration.cjs');
const stallGuard = require('../src/main/extensions/agent-stall-guard.cjs');
const streamRecovery = require('../src/main/extensions/openai-stream-recovery.cjs');

test('Bug 1: stripExactSnippets removes ZH/EN Supervisor prompts while preserving other system instructions', () => {
  const zhPrompt = [
    '前置自定义规则',
    '## Supervisor 模式（最高优先级）\n\n你是调度者，不是执行者。\n### 禁止操作（硬性约束）\n- ❌ 禁止使用 Edit、Write\n### 工具网关\n\n| 分类 | 搜索关键词 |\n| 会话/团队 | `session` |',
    '当你面向用户直接输出答复时，请使用中文。',
  ].join('\n\n');
  const cleanedZh = modeSync.stripExactSnippets(zhPrompt, []);
  assert.ok(cleanedZh.includes('前置自定义规则'));
  assert.ok(cleanedZh.includes('当你面向用户直接输出答复时，请使用中文。'));
  assert.equal(modeSync.hasSupervisorPromptText(cleanedZh), false);

  const enPrompt = [
    'Base context',
    '## Supervisor Mode (Highest Priority)\n\nYou are the orchestrator, not the executor.\n### Tool Gateway\n| Category | Keywords |\n| Session/Team | `session` |\n\nBefore acting, search_mcp_tools first for matching external tools.',
    'Custom tail rule.',
  ].join('\n\n');
  const cleanedEn = modeSync.stripExactSnippets(enPrompt, []);
  assert.ok(cleanedEn.includes('Base context'));
  assert.ok(cleanedEn.includes('Custom tail rule.'));
  assert.equal(modeSync.hasSupervisorPromptText(cleanedEn), false);
});

test('Bug 1: syncSessionModeChange live-updates OpenAiApiAdapter prompt builder and MCP mode without sticky override', () => {
  const supBlock = {
    source: 'supervisor_mode_prompt',
    content: '## Supervisor Mode (Highest Priority)\n\nYou are the orchestrator, not the executor.',
  };
  const keepBlock = { source: 'chinese_reply', content: '请用中文回答。' };
  const prevConfig = {
    supervisorMode: true,
    enableAgent: true,
    sessionMode: 'supervisor',
    systemPromptBlocks: [supBlock, keepBlock],
    systemPromptAppend: `${supBlock.content}\n\n${keepBlock.content}`,
  };
  const nextConfig = {
    ...prevConfig,
    supervisorMode: false,
    enableAgent: false,
    sessionMode: 'awareness',
    systemPromptBlocks: [supBlock, keepBlock],
    systemPromptAppend: `${supBlock.content}\n\n${keepBlock.content}`,
  };

  let budgetSynced = false;
  const nativeSession = {
    config: { supervisorMode: true, enableAgent: true, sessionMode: 'supervisor' },
    mcpBridgeConfig: { sessionMode: 'supervisor' },
    contextManager: {},
    toolRegistry: {},
    systemPromptBuilder: {
      config: { userSystemPrompt: `${supBlock.content}\n\n${keepBlock.content}` },
      updateConfig(patch) { Object.assign(this.config, patch); },
    },
  };
  const adapter = {
    sessions: new Map([['s-oai', nativeSession]]),
    syncContextBudgetEstimates() { budgetSynced = true; },
  };
  const session = {
    provider: { id: 'oai', adapterType: 'openai-api' },
    systemPromptBlocks: [supBlock, keepBlock],
    assembledSystemPrompt: `${supBlock.content}\n\n${keepBlock.content}`,
  };
  const sessionManager = { resolveAdapter: () => adapter };

  const res = modeSync.syncSessionModeChange({
    sessionManager,
    sessionId: 's-oai',
    session,
    prevConfig,
    nextConfig,
    mode: 'normal',
    adapterType: 'openai-api',
  });

  assert.equal(res.cleanedPrompt, true);
  assert.equal(res.stickyOverride, false);
  assert.equal(nextConfig.stickySupervisorPromptActive, undefined);
  assert.equal(nextConfig.systemPromptAppend, '请用中文回答。');
  assert.equal(nativeSession.config.sessionMode, 'awareness');
  assert.equal(nativeSession.mcpBridgeConfig.sessionMode, 'awareness');
  assert.equal(nativeSession.systemPromptBuilder.config.userSystemPrompt, '请用中文回答。');
  assert.equal(budgetSynced, true);
});

test('Bug 1: immutable CLI session born in Supervisor mode gets persistent Turn 2+ direct-execution override when turned off', () => {
  const supBlock = {
    source: 'supervisor_mode_prompt',
    content: '## Supervisor 模式（最高优先级）\n\n你是调度者，不是执行者。',
  };
  const prevConfig = {
    supervisorMode: true,
    enableAgent: true,
    sessionMode: 'supervisor',
    systemPromptBlocks: [supBlock],
    systemPromptAppend: supBlock.content,
  };
  const nextConfig = collaboration.updateTurnConfig(prevConfig, {
    ...prevConfig,
    supervisorMode: false,
    enableAgent: false,
    sessionMode: 'awareness',
  });
  const claudeCfg = { supervisorMode: true, sessionMode: 'supervisor', systemPrompt: { append: supBlock.content } };
  const adapter = {
    sessionConfigs: new Map([['s-claude', claudeCfg]]),
    sessions: new Map(),
  };
  const session = {
    config: nextConfig,
    provider: { id: 'claude-code', adapterType: 'claude-sdk' },
    systemPromptBlocks: [supBlock],
    assembledSystemPrompt: supBlock.content,
  };

  const res = modeSync.syncSessionModeChange({
    sessionManager: { resolveAdapter: () => adapter },
    sessionId: 's-claude',
    session,
    prevConfig,
    nextConfig,
    mode: 'normal',
    adapterType: 'claude-sdk',
  });

  assert.equal(res.stickyOverride, true);
  assert.equal(nextConfig.stickySupervisorPromptActive, true);
  assert.equal(claudeCfg.sessionMode, 'awareness');
  assert.equal(claudeCfg.systemPrompt.append, '');

  // Turn 1 gets authoritative revocation notice
  let persisted = nextConfig;
  const turn1 = collaboration.prepareTurn(session, {}, cfg => { persisted = cfg; }, 'user');
  assert.match(turn1.collaborationInstruction, /子智能体协作已关闭/);
  assert.match(turn1.collaborationInstruction, /Supervisor \/ 调度者限制.*解除/);
  turn1.onCollaborationAccepted();
  session.config = persisted;

  // Turn 2+ STILL gets concise direct-execution override (not containing 'ShineAI 当前轮设置'), stripped from chat history
  const turn2 = collaboration.prepareTurn(session, {}, cfg => { persisted = cfg; }, 'user');
  assert.ok(turn2?.collaborationInstruction);
  assert.doesNotMatch(turn2.collaborationInstruction, /ShineAI 当前轮设置/);
  assert.match(turn2.collaborationInstruction, /直接执行模式/);
  const wire = collaboration.modelInput('帮我修改 app.ts', turn2);
  assert.equal(collaboration.cleanUserMessage({ role: 'user', content: wire }).content, '帮我修改 app.ts');

  // If model still calls spawn_agent while off, error keeps /未启用/ AND instructs direct execution without stopping
  assert.throws(() => collaboration.assertModelDelegation(session.config), /未启用/);
  assert.throws(() => collaboration.assertModelDelegation(session.config), /直接执行者/);
});

test('Bug 2: installChildProgressListeners refreshes activity on conversation-message and tool-status', () => {
  const sm = new EventEmitter();
  const activities = new Map();
  const outputs = new Map();
  const agentManager = {
    sessionManager: sm,
    childToAgent: new Map([['child-1', 'agent-1']]),
    oneShotDetector: {
      recordActivityAt: (id, ts) => activities.set(id, ts),
      recordOutputAt: (id, ts) => outputs.set(id, ts),
    },
    cleanup() {},
  };

  stallGuard.installChildProgressListeners(agentManager);
  sm.emit('conversation-message', 'child-1', { role: 'assistant', content: 'streaming chunk', timestamp: '2026-12-20T01:00:00.000Z', isDelta: true });
  assert.equal(activities.get('agent-1'), '2026-12-20T01:00:00.000Z');
  assert.equal(outputs.get('agent-1'), '2026-12-20T01:00:00.000Z');

  activities.clear();
  sm.emit('tool-status', 'child-1', { toolName: 'bash', status: 'completed' });
  assert.ok(activities.has('agent-1'));

  agentManager.cleanup();
  activities.clear();
  sm.emit('tool-status', 'child-1', { toolName: 'bash', status: 'completed' });
  assert.equal(activities.has('agent-1'), false);
});

test('Bug 2: evaluateAgentStall suppresses false stalls during in-flight tools, slow models, live adapter events, and recovery', () => {
  const now = Date.parse('2026-12-20T02:00:00.000Z');
  const ago = sec => new Date(now - sec * 1000).toISOString();

  function makeManager({ activityAgoSec = 150, inFlightTool = false, adapterLastEventAgoSec = null, recovering = false, oneShot = true, idleFlag = false } = {}) {
    let recorded = ago(activityAgoSec);
    const timers = new Map();
    if (inFlightTool) timers.set('tu-1', { sessionId: 'child-1', toolName: 'bash', startTime: now - activityAgoSec * 1000 });
    const native = adapterLastEventAgoSec != null ? { lastSubstantiveEventAt: now - adapterLastEventAgoSec * 1000 } : {};
    const sm = {
      toolExecutionTimers: timers,
      getSession: id => (id === 'child-1' ? { id, provider: { id: 'p1' } } : null),
      resolveAdapter: () => ({ sessions: new Map([['child-1', native]]) }),
    };
    const agent = { childSessionId: 'child-1', oneShot, info: { agentId: 'a1', createdAt: ago(600) } };
    const manager = {
      sessionManager: sm,
      agentIdleFlags: new Map(idleFlag ? [['a1', true]] : []),
      oneShotDetector: {
        getActivityAt: () => recorded,
        recordActivityAt: (_id, ts) => { recorded = ts; },
      },
    };
    const recoveryController = { isRecovering: () => recovering };
    return { manager, agent, recoveryController, getRecorded: () => recorded };
  }

  // 1. Slow reasoning model running 180s without tool (< 330s threshold): NOT stalled
  {
    const { manager, agent, recoveryController } = makeManager({ activityAgoSec: 180 });
    const res = stallGuard.evaluateAgentStall(manager, 'a1', agent, 'running', { now, recoveryController });
    assert.equal(res.suppress, true);
    assert.equal(res.reason, 'below_threshold');
  }

  // 2. Long bash/render tool running 360s (< 420s in-flight tool threshold): NOT stalled
  {
    const { manager, agent, recoveryController } = makeManager({ activityAgoSec: 360, inFlightTool: true });
    const res = stallGuard.evaluateAgentStall(manager, 'a1', agent, 'running', { now, recoveryController });
    assert.equal(res.suppress, true);
    assert.equal(res.reason, 'in_flight_tool_running');
  }

  // 3. Stale oneShotDetector (400s) but adapter just got event 10s ago: NOT stalled & syncs timestamp
  {
    const { manager, agent, recoveryController, getRecorded } = makeManager({ activityAgoSec: 400, adapterLastEventAgoSec: 10 });
    const res = stallGuard.evaluateAgentStall(manager, 'a1', agent, 'running', { now, recoveryController });
    assert.equal(res.suppress, true);
    assert.equal(getRecorded(), ago(10));
  }

  // 4. Active transient recovery: NOT stalled
  {
    const { manager, agent, recoveryController } = makeManager({ activityAgoSec: 500, recovering: true });
    const res = stallGuard.evaluateAgentStall(manager, 'a1', agent, 'waiting_input', { now, recoveryController });
    assert.equal(res.suppress, true);
    assert.equal(res.reason, 'transient_recovery_active');
  }

  // 5. Persistent non-oneShot agent explicitly idle in waiting_input: NOT stalled
  {
    const { manager, agent, recoveryController } = makeManager({ activityAgoSec: 200, oneShot: false, idleFlag: true });
    const res = stallGuard.evaluateAgentStall(manager, 'a1', agent, 'waiting_input', { now, recoveryController });
    assert.equal(res.suppress, true);
    assert.equal(res.reason, 'persistent_agent_idle');
  }

  // 6. Genuine stall: oneShot stuck in waiting_input for 150s (> 120s): REPORTED
  {
    const { manager, agent, recoveryController } = makeManager({ activityAgoSec: 150, oneShot: true });
    const res = stallGuard.evaluateAgentStall(manager, 'a1', agent, 'waiting_input', { now, recoveryController });
    assert.equal(res.suppress, false);
    assert.equal(res.reason, 'stalled');
  }

  // 7. Genuine stall: running with no tool for 350s (> 330s): REPORTED
  {
    const { manager, agent, recoveryController } = makeManager({ activityAgoSec: 350, inFlightTool: false });
    const res = stallGuard.evaluateAgentStall(manager, 'a1', agent, 'running', { now, recoveryController });
    assert.equal(res.suppress, false);
    assert.equal(res.reason, 'stalled');
  }
});

test('Bug 3: createGuardedIncomingReadableStream fails immediately on premature close instead of hanging', async () => {
  const fakeRes = new EventEmitter();
  fakeRes.complete = false;
  fakeRes.destroy = () => {};

  const stream = streamRecovery.createGuardedIncomingReadableStream({
    res: fakeRes,
    signal: null,
    streamIdleMs: 60_000,
  });
  const reader = stream.getReader();

  fakeRes.emit('data', Buffer.from('data: {"choices":[]}\n\n'));
  const first = await reader.read();
  assert.equal(first.done, false);

  const start = Date.now();
  fakeRes.emit('close');
  await assert.rejects(
    () => reader.read(),
    err => err && err.name === 'AbortError' && err.code === 'ECONNRESET',
  );
  assert.ok(Date.now() - start < 2000, 'premature close must fail immediately, not wait for streamIdleMs');
});

test('Bug 3: formatAutoRetryNotice removes contradictory "无法自动重发" and prepareSessionForRetry sanitizes context', () => {
  const notice = streamRecovery.formatAutoRetryNotice('API 连接中断，已保留部分响应内容，无法自动重发。请重试。', 1, 2);
  assert.doesNotMatch(notice, /无法自动重发/);
  assert.doesNotMatch(notice, /请重试/);
  assert.match(notice, /正在自动重试 \(1\/2\)/);

  // Empty/thinking-only assistant tail is popped and synced before retry
  let resetCalls = 0;
  let syncCalls = 0;
  const sessionEmpty = {
    apiClient: { resetResponsesContinuationForCompact() { resetCalls++; } },
    contextManager: {
      messages: [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: '', reasoning_content: 'thinking...' },
      ],
      syncCompactArtifactMessages() { syncCalls++; },
    },
    agentLoop: {},
  };
  const r1 = streamRecovery.prepareSessionForRetry(sessionEmpty);
  assert.equal(r1.droppedEmptyAssistant, true);
  assert.equal(r1.armedContinuation, false);
  assert.equal(sessionEmpty.contextManager.messages.length, 1);
  assert.equal(resetCalls, 1);
  assert.equal(syncCalls, 1);

  // Partial visible assistant tail is preserved and arms a one-shot outgoing continuation user message
  const sessionPartial = {
    apiClient: { resetResponsesContinuationForCompact() { resetCalls++; } },
    contextManager: {
      messages: [
        { role: 'user', content: 'write summary' },
        { role: 'assistant', content: '第一段已经写完' },
      ],
      syncCompactArtifactMessages() {},
    },
    agentLoop: {},
  };
  const r2 = streamRecovery.prepareSessionForRetry(sessionPartial);
  assert.equal(r2.droppedEmptyAssistant, false);
  assert.equal(r2.armedContinuation, true);
  assert.equal(sessionPartial.contextManager.messages.length, 2);

  const wire1 = streamRecovery.appendContinuationIfNeeded(sessionPartial.agentLoop, [
    { role: 'system', content: 'sys' },
    ...sessionPartial.contextManager.messages,
  ]);
  assert.equal(wire1.length, 4);
  assert.equal(wire1[3].role, 'user');
  assert.match(wire1[3].content, /无缝继续/);
  // Persisted contextManager was NOT mutated with a fake user bubble
  assert.equal(sessionPartial.contextManager.messages.length, 2);
  // Consumed after one use
  const wire2 = streamRecovery.appendContinuationIfNeeded(sessionPartial.agentLoop, [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'next' },
  ]);
  assert.equal(wire2.length, 2);
});

test('Bundle patcher for all 3 session reliability fixes is applied and idempotent', () => {
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  assert.ok(main.includes('/* shine-session-mode-sync-v1 */'));
  assert.ok(main.includes('/* shine-agent-stall-progress-v1 */'));
  assert.ok(main.includes('/* shine-agent-stall-guard-v1 */'));
  assert.ok(main.includes('/* shine-transport-abort-v1 */'));
  assert.ok(main.includes('/* shine-incoming-stream-guard-v1 */'));
  assert.ok(main.includes('/* shine-responses-abort-reset-v1 */'));
  assert.ok(main.includes('/* shine-agentloop-stream-recovery-v1 */'));
  assert.ok(main.includes('/* shine-openai-outer-retry-v1 */'));
  assert.equal(patchSessionReliabilityMain(main), main);
});
