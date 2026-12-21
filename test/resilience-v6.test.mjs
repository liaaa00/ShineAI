import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PlanProgressTracker,
  ClaudeTaskTracker,
  isUnconfiguredRelayMcp,
} from '../src/main/extensions/plan-progress-tracker.cjs';
import relayImageSettings from '../src/main/chunks/ImagePromptLibrary-Cos1P5sz.js';
import relayVideoSettings from '../src/main/chunks/relayVideoSettings-DKFXhQI8.js';
import { agentTurns } from '../src/renderer/assets/dev-agent-presentation.mjs';
import {
  buildCompactIdentityPrompt,
  buildSlimOpenAiBasePrompt,
} from '../src/main/extensions/system-prompt-hygiene.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeCall(toolName, argsObj, isError = false) {
  return {
    toolName,
    toolCall: { id: `c_${Math.random().toString(36).slice(2, 7)}`, function: { arguments: JSON.stringify(argsObj || {}) } },
    toolResult: isError ? 'error' : 'ok',
    isError,
  };
}

test('Resilience v6 #1: unconfigured relay-image & relay-video are gated off everywhere until configured in Settings', () => {
  // Neither relay-image nor relay-video falls back to chat provider apiBaseUrl when unconfigured
  assert.equal(
    relayImageSettings.resolveRelayImageConfig({}, { apiBaseUrl: 'https://chat.example/v1', apiKey: 'sk-chat' }),
    null
  );
  assert.equal(
    relayVideoSettings.resolveRelayVideoConfig({}, { apiBaseUrl: 'https://chat.example/v1', apiKey: 'sk-chat' }),
    null
  );

  // isUnconfiguredRelayMcp returns true when unconfigured, false once explicitly configured, and false for unrelated MCPs
  assert.equal(isUnconfiguredRelayMcp('relay-image', {}, relayImageSettings, relayVideoSettings), true);
  assert.equal(isUnconfiguredRelayMcp('relay-video', {}, relayImageSettings, relayVideoSettings), true);
  assert.equal(isUnconfiguredRelayMcp('shineai-claw', {}, relayImageSettings, relayVideoSettings), false);

  const configuredSettings = {
    imageGeneration: { apiBaseUrl: 'https://img.example/v1', apiKey: 'sk-img-key', model: 'gpt-image-2' },
    videoGeneration: { apiBaseUrl: 'https://vid.example/v1', apiKey: 'sk-vid-key', model: 'sora-2', protocol: 'openai' },
  };
  assert.equal(isUnconfiguredRelayMcp('relay-image', configuredSettings, relayImageSettings, relayVideoSettings), false);
  assert.equal(isUnconfiguredRelayMcp('relay-video', configuredSettings, relayImageSettings, relayVideoSettings), false);

  // Unconfigured setup reminders explicitly forbid searching/calling relay-image & relay-video MCPs
  const imgReminder = relayImageSettings.buildImageGenerationSetupReminder({}, { adapterType: 'openai-api' });
  assert.match(imgReminder, /请勿搜索或调用 generate_image \/ relay-image/);
  assert.equal(relayImageSettings.buildImageGenerationSetupReminder(configuredSettings, { adapterType: 'openai-api' }), '');

  const vidReminder = relayVideoSettings.buildVideoGenerationSetupReminder({});
  assert.match(vidReminder, /请勿搜索或调用 generate_video \/ get_last_video \/ relay-video/);
  assert.equal(relayVideoSettings.buildVideoGenerationSetupReminder(configuredSettings), '');
});

test('Resilience v6 #2a: PlanProgressTracker nudges stale 0/5 plans and multi-step unplan turns without false triggers', () => {
  const tracker = new PlanProgressTracker({ syncInterval: 6, createThreshold: 4, maxNudges: 5 });

  // Model creates a 5-step plan at 0/5 (step 1 in_progress)
  assert.equal(
    tracker.observeBatch([makeCall('update_plan', {
      steps: [
        { step: '搭建场景', status: 'in_progress' },
        { step: '建模座头鲸', status: 'pending' },
        { step: '镜头编排', status: 'pending' },
        { step: '浏览器验收', status: 'pending' },
        { step: '编写说明', status: 'pending' },
      ],
    })]),
    ''
  );
  assert.equal(tracker.hasPlan, true);
  assert.equal(tracker.completed, 0);
  assert.equal(tracker.total, 5);

  // 5 single-tool batches -> no nudge yet
  for (let i = 0; i < 5; i += 1) {
    assert.equal(tracker.observeBatch([makeCall('write_file', { file_path: `a${i}.js` })]), '');
  }
  // 6th batch hits syncInterval -> crisp nudge reminding model plan is still 0/5
  const nudge1 = tracker.observeBatch([makeCall('bash', { command: 'node --check a0.js' })]);
  assert.match(nudge1, /仍停留在 0\/5/);
  assert.match(nudge1, /update_plan/);

  // Model responds by updating plan to 3/5 -> resets action counter cleanly
  assert.equal(
    tracker.observeBatch([makeCall('update_plan', {
      steps: [
        { step: '搭建场景', status: 'completed' },
        { step: '建模座头鲸', status: 'completed' },
        { step: '镜头编排', status: 'completed' },
        { step: '浏览器验收', status: 'in_progress' },
        { step: '编写说明', status: 'pending' },
      ],
    })]),
    ''
  );
  assert.equal(tracker.completed, 3);

  // Once all 5/5 are completed, no further nudges are ever emitted
  assert.equal(
    tracker.observeBatch([makeCall('update_plan', {
      steps: [
        { step: '搭建场景', status: 'completed' },
        { step: '建模座头鲸', status: 'completed' },
        { step: '镜头编排', status: 'completed' },
        { step: '浏览器验收', status: 'completed' },
        { step: '编写说明', status: 'completed' },
      ],
    })]),
    ''
  );
  for (let i = 0; i < 10; i += 1) {
    assert.equal(tracker.observeBatch([makeCall('read_file', { file_path: 'README.md' })]), '');
  }

  // Separate turn with NO plan at all: read-only calls alone never trigger create nudge,
  // but 4 substantial write/bash actions emit a single gentle create-plan reminder
  const noPlan = new PlanProgressTracker({ syncInterval: 6, createThreshold: 4, maxNudges: 5 });
  for (let i = 0; i < 6; i += 1) {
    assert.equal(noPlan.observeBatch([makeCall('read_file', { file_path: `r${i}.js` })]), '');
  }
  for (let i = 0; i < 3; i += 1) {
    assert.equal(noPlan.observeBatch([makeCall('write_file', { file_path: `w${i}.js` })]), '');
  }
  const createNudge = noPlan.observeBatch([makeCall('edit_file', { file_path: 'w0.js' })]);
  assert.match(createNudge, /建议顺手调用 update_plan/);
  // Never repeats the create nudge
  for (let i = 0; i < 8; i += 1) {
    assert.equal(noPlan.observeBatch([makeCall('write_file', { file_path: `x${i}.js` })]), '');
  }
});

test('Resilience v6 #2b: ClaudeTaskTracker and dev-agent-presentation replay TaskCreate/TaskUpdate in real time', () => {
  const tracker = new ClaudeTaskTracker();
  const s1 = tracker.handleToolUse('sess-cc', 'TaskCreate', { subject: '搭建三维海洋场景', status: 'in_progress' });
  assert.equal(s1.source, 'claude-task');
  assert.deepEqual(s1.items, [{ content: '搭建三维海洋场景', status: 'in_progress' }]);

  const s2 = tracker.handleToolUse('sess-cc', 'TaskCreate', { subject: '建模座头鲸并验收' });
  assert.equal(s2.items.length, 2);

  const s3 = tracker.handleToolUse('sess-cc', 'TaskUpdate', { taskId: '1', status: 'completed' });
  assert.deepEqual(s3.items, [
    { content: '搭建三维海洋场景', status: 'completed' },
    { content: '建模座头鲸并验收', status: 'pending' },
  ]);

  const s4 = tracker.handleToolUse('sess-cc', 'TaskUpdate', { taskId: '2', status: 'in_progress' });
  assert.equal(s4.items[1].status, 'in_progress');

  // Historical message replay in dev-agent-presentation.mjs reconstructs identical real-time steps
  const user = { type: 'message', message: { id: 'u1', role: 'user', content: '做鲸鱼动画', timestamp: 1000 } };
  const tg1 = {
    type: 'tool_group',
    messages: [
      { role: 'tool_use', toolName: 'TaskCreate', toolUseId: 't1', timestamp: 1010, toolInput: { subject: '搭建三维海洋场景', status: 'in_progress' } },
      { role: 'tool_result', toolUseId: 't1', isError: false },
      { role: 'tool_use', toolName: 'TaskCreate', toolUseId: 't2', timestamp: 1015, toolInput: { subject: '建模座头鲸并验收' } },
      { role: 'tool_result', toolUseId: 't2', isError: false },
    ],
  };
  const tg2 = {
    type: 'tool_group',
    messages: [
      { role: 'tool_use', toolName: 'TaskUpdate', toolUseId: 't3', timestamp: 1050, toolInput: { taskId: '1', status: 'completed' } },
      { role: 'tool_result', toolUseId: 't3', isError: false },
      { role: 'tool_use', toolName: 'TaskUpdate', toolUseId: 't4', timestamp: 1060, toolInput: { taskId: '2', status: 'in_progress' } },
      { role: 'tool_result', toolUseId: 't4', isError: false },
    ],
  };

  const view = agentTurns([user, tg1, tg2], { live: true }).last;
  assert.equal(view.done, 1);
  assert.deepEqual(view.steps, [
    { label: '搭建三维海洋场景', state: 'done' },
    { label: '建模座头鲸并验收', state: 'active' },
  ]);

  // Same-millisecond live session-todos-update also wins (updatedAt === planAt)
  const sameMs = agentTurns([user, tg1, tg2], {
    live: true,
    todos: {
      updatedAt: 1060,
      items: [
        { content: '搭建三维海洋场景', status: 'completed' },
        { content: '建模座头鲸并验收', status: 'completed' },
      ],
    },
  }).last;
  assert.equal(sameMs.done, 2);
});

test('Resilience v6 #3: prompts, main, chunks, and renderer markers are all applied cleanly', () => {
  const idZh = buildCompactIdentityPrompt({ language: 'zh', isChild: false });
  assert.match(idZh, /实时任务进度/);
  assert.match(idZh, /禁止只建一次清单停在 `0\/N`/);
  assert.ok(idZh.length < 1800, `keep lean (got ${idZh.length})`);

  const oai = buildSlimOpenAiBasePrompt({
    workingDirectory: 'D:\\repo',
    additionalRootsSection: '- Additional roots: none',
    envInfo: { platform: 'Windows', osVersion: '11', shell: 'PowerShell', shellName: 'powershell.exe' },
    userSystemPrompt: idZh,
  });
  assert.match(oai, /never leave a finished task at 0\/N/);
  assert.ok(oai.length < 4000, `keep lean (got ${oai.length})`);

  const mainSrc = fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8');
  for (const marker of [
    '/* shine-resilience-v6-relay-mcp-gate */',
    '/* shine-resilience-v6-rw-mcp-gate */',
    '/* shine-resilience-v6-refresh-tp */',
    '/* shine-resilience-v6-plan-tracker */',
    '/* shine-resilience-v6-plan-nudge */',
    '/* shine-resilience-v6-claude-tasks */',
    '/* shine-resilience-v6-todowrite-cancel */',
  ]) {
    assert.ok(mainSrc.includes(marker), `missing main marker: ${marker}`);
  }

  const rendSrc = fs.readFileSync(path.join(root, 'src/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  assert.ok(rendSrc.includes('/* shine-resilience-v6-strip-tool-err-tag */'));
});
