import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { patchHarnessOptimizationMain } from '../scripts/patch-harness-optimization.mjs';

const require = createRequire(import.meta.url);
const ho = require('../src/main/extensions/harness-optimization.cjs');

test('sanitizeToolOutputForContext strips ANSI and carriage-return progress spam from bash without touching read_file', () => {
  const noisyBash = '\x1b[32mInstalling...\x1b[0m\nDownloading 10%\rDownloading 55%\rDownloading 100%\r\n\n\n\n\nDone!';
  const cleanBash = ho.sanitizeToolOutputForContext('bash', noisyBash);
  assert.equal(cleanBash, 'Installing...\nDownloading 100%\n\n\nDone!');

  // Code files returned by read_file must remain byte-exact
  const codeWithEsc = 'const ANSI = "\\x1b[31m";\r\n\n\n\n\nexport default 1;';
  assert.equal(ho.sanitizeToolOutputForContext('read_file', codeWithEsc), codeWithEsc);
});

test('compressToolResultsSmart preserves recent 3 rounds, compacts old/superseded reads, and respects KV-cache freezePrefix until pressure checkpoint', () => {
  const bigBody = (tag, len = 4000) => `${tag}_HEAD_` + 'x'.repeat(len) + `_${tag}_TAIL`;
  const msgs = [
    { role: 'user', content: 'build animation' },
    // Round 0: read app.js (will later be edited in round 1!)
    { role: 'assistant', content: '', tool_calls: [{ id: 'c0', function: { name: 'read_file', arguments: '{"file_path":"D:/proj/app.js"}' } }] },
    { role: 'tool', tool_call_id: 'c0', content: bigBody('R0_APP', 3500) },
    // Round 1: edit app.js + big bash log
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        { id: 'c1a', function: { name: 'edit_file', arguments: '{"file_path":"D:/proj/app.js","old_string":"a","new_string":"b"}' } },
        { id: 'c1b', function: { name: 'bash', arguments: '{"command":"npm run build"}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'c1a', content: 'Edited D:/proj/app.js' },
    { role: 'tool', tool_call_id: 'c1b', content: bigBody('R1_BASH', 4500) },
    // Rounds 2, 3, 4 (most recent 3 rounds -> MUST stay verbatim!)
    { role: 'assistant', content: '', tool_calls: [{ id: 'c2', function: { name: 'read_file', arguments: '{"file_path":"D:/proj/style.css"}' } }] },
    { role: 'tool', tool_call_id: 'c2', content: bigBody('R2_CSS', 3500) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c3', function: { name: 'bash', arguments: '{"command":"node verify.mjs"}' } }] },
    { role: 'tool', tool_call_id: 'c3', content: bigBody('R3_VERIFY', 3500) },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c4', function: { name: 'read_file', arguments: '{"file_path":"D:/proj/index.html"}' } }] },
    { role: 'tool', tool_call_id: 'c4', content: bigBody('R4_HTML', 3500) },
  ];

  // 1. Mid-turn with freezePrefix=true and staleChars (~8K) < 32KB threshold:
  //    MUST NOT mutate old rounds so KV-cache prefix stays 100% intact.
  const frozen = ho.compressToolResultsSmart(msgs, { freezePrefix: true });
  assert.equal(frozen.changed, false);
  assert.equal(frozen.shouldCommitCheckpoint, false);

  // 2. Turn boundary (freezePrefix=false):
  //    - c0 (superseded read of app.js) -> 1-line stub
  //    - c1b (old bash output) -> compacted head+tail stub
  //    - c2, c3, c4 (last 3 rounds) -> UNTOUCHED!
  const boundary = ho.compressToolResultsSmart(msgs, { freezePrefix: false });
  assert.equal(boundary.changed, true);
  assert.equal(boundary.stalePrunedCount, 2);
  assert.ok(boundary.savedChars > 6000, `should save >6K chars (saved ${boundary.savedChars})`);

  const byId = new Map(boundary.messages.filter(m => m.role === 'tool').map(m => [m.tool_call_id, m.content]));
  assert.match(byId.get('c0'), /superseded by a later read\/edit\/write/);
  assert.equal(ho.isCompactedToolStub(byId.get('c0')), true);
  assert.match(byId.get('c1b'), /R1_BASH_HEAD_/);
  assert.match(byId.get('c1b'), /R1_BASH_TAIL/);
  assert.match(byId.get('c1b'), /earlier tool output compacted/);
  assert.equal(ho.isCompactedToolStub(byId.get('c1b')), true);
  // Recent 3 rounds completely intact
  assert.equal(byId.get('c2'), msgs.find(m => m.tool_call_id === 'c2').content);
  assert.equal(byId.get('c3'), msgs.find(m => m.tool_call_id === 'c3').content);
  assert.equal(byId.get('c4'), msgs.find(m => m.tool_call_id === 'c4').content);

  // 3. Step-checkpoint under freezePrefix=true when stale pressure exceeds threshold
  const pressured = ho.compressToolResultsSmart(msgs, { freezePrefix: true, stalePressureChars: 5000 });
  assert.equal(pressured.changed, true);
  assert.equal(pressured.shouldCommitCheckpoint, true);
  let synced = 0;
  const fakeCm = { messages: msgs.map(m => ({ ...m })), syncCompactArtifactMessages() { synced += 1; } };
  const committed = ho.commitCompactedToolContents(fakeCm, pressured.messages);
  assert.equal(committed, 2);
  assert.equal(synced, 1);
  // Subsequent round with freezePrefix=true now sees 0 stale pressure -> 100% cache hit!
  const nextFrozen = ho.compressToolResultsSmart(fakeCm.messages, { freezePrefix: true, stalePressureChars: 5000 });
  assert.equal(nextFrozen.changed, false);
  assert.equal(nextFrozen.staleCandidateChars, 0);
});

test('runToolBatchSmart parallelizes reads and distinct-file writes while serializing same-file edits and bash barriers', async () => {
  const calls = [
    { id: '1', function: { name: 'read_file', arguments: '{"file_path":"D:/a.js"}' } },
    { id: '2', function: { name: 'grep', arguments: '{"pattern":"foo"}' } },
    { id: '3', function: { name: 'write_file', arguments: '{"file_path":"D:/b.js","content":"1"}' } },
    { id: '4', function: { name: 'write_file', arguments: '{"file_path":"D:/c.js","content":"2"}' } },
    { id: '5', function: { name: 'edit_file', arguments: '{"file_path":"D:/b.js","old_string":"1","new_string":"3"}' } },
    { id: '6', function: { name: 'bash', arguments: '{"command":"node D:/b.js"}' } },
  ];

  const waves = ho.planToolExecutionWaves(calls);
  assert.equal(waves.length, 4);
  assert.deepEqual(waves.map(w => ({ kind: w.kind, ids: w.items.map(x => x.toolCall.id) })), [
    { kind: 'read', ids: ['1', '2'] },
    { kind: 'write', ids: ['3', '4'] },
    { kind: 'write', ids: ['5'] },
    { kind: 'serial', ids: ['6'] },
  ]);

  const events = [];
  await ho.runToolBatchSmart(calls, 4, async (tc) => {
    events.push(`start:${tc.id}`);
    const delay = tc.id === '3' ? 40 : tc.id === '5' ? 20 : 5;
    await new Promise(r => setTimeout(r, delay));
    events.push(`end:${tc.id}`);
  });

  // Read wave (1, 2) starts concurrently before wave 2 starts
  assert.ok(events.indexOf('start:1') < events.indexOf('start:3'));
  assert.ok(events.indexOf('start:2') < events.indexOf('start:3'));
  // Distinct writes (3, 4) overlap in parallel
  assert.ok(events.indexOf('start:4') < events.indexOf('end:3'), 'distinct file writes should overlap concurrently');
  // Same-file edit (5) strictly waits for write (3) to finish!
  assert.ok(events.indexOf('end:3') < events.indexOf('start:5'), 'same-file edit must wait for prior write');
  // Bash (6) strictly waits for edit (5) to finish!
  assert.ok(events.indexOf('end:5') < events.indexOf('start:6'), 'bash must wait for prior edit');
});

test('shouldEnableCacheControl enables ephemeral caching for OpenRouter/Anthropic/Claude while keeping strict OpenAI/DeepSeek/MiniMax/Gemini safe', () => {
  assert.equal(ho.shouldEnableCacheControl('https://openrouter.ai/api/v1', 'anthropic/claude-sonnet-4'), true);
  assert.equal(ho.shouldEnableCacheControl('https://api.anthropic.com/v1', 'claude-opus-4-6'), true);
  assert.equal(ho.shouldEnableCacheControl('https://my-relay.example/v1', 'claude-sonnet-4-5'), true);

  assert.equal(ho.shouldEnableCacheControl('https://api.openai.com/v1', 'gpt-5'), false);
  assert.equal(ho.shouldEnableCacheControl('https://api.deepseek.com/v1', 'deepseek-chat'), false);
  assert.equal(ho.shouldEnableCacheControl('https://api.minimaxi.com/v1', 'MiniMax-M2.5'), false);
  assert.equal(ho.shouldEnableCacheControl('https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-pro'), false);
  assert.equal(ho.shouldEnableCacheControl('https://my-relay.example/v1', 'gpt-5.2'), false);
});

test('patchHarnessOptimizationMain is applied and idempotent in src/main/index.js', () => {
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  assert.ok(main.includes('/* shine-harness-cache-control-v1 */'));
  assert.ok(main.includes('/* shine-harness-intact-check-v1 */'));
  assert.ok(main.includes('/* shine-harness-smart-compress-v1 */'));
  assert.ok(main.includes('/* shine-harness-early-tools-v1 */'));
  assert.ok(main.includes('/* shine-harness-wave-exec-v1 */'));
  assert.ok(main.includes('/* shine-harness-sanitize-out-v1 */'));
  assert.equal(patchHarnessOptimizationMain(main).changed, false);
});
