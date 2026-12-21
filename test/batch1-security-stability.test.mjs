import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { patchSecurityStabilityMain, patchSecurityStabilityAgent } from '../scripts/patch-security-and-stability.mjs';
import { patchBrowserErrorRenderer } from '../scripts/patch-browser-error.mjs';

const require = createRequire(import.meta.url);
const bridgeAuth = require('../src/main/extensions/bridge-auth.cjs');
const gate = require('../src/main/extensions/tool-gate-policy.cjs');
const { joinUpstreamUrl } = require('../src/main/extensions/claude-sse-proxy.cjs');
const imageAdapter = require('../src/main/extensions/image-async-adapter.cjs');

test('Batch 1: AgentBridge verifyBridgeClient enforces token and rejects browser Origin headers', () => {
  const tok = bridgeAuth.getBridgeToken();
  assert.ok(tok.length === 64);

  // Valid header token without Origin -> allowed
  assert.equal(bridgeAuth.verifyBridgeClient({ req: { headers: { 'x-shineai-bridge-token': tok }, url: '/' } }), true);
  // Valid query token without Origin -> allowed
  assert.equal(bridgeAuth.verifyBridgeClient({ req: { headers: {}, url: `/?token=${tok}` } }), true);
  // Missing token -> rejected
  assert.equal(bridgeAuth.verifyBridgeClient({ req: { headers: {}, url: '/' } }), false);
  // Wrong token -> rejected
  assert.equal(bridgeAuth.verifyBridgeClient({ req: { headers: { 'x-shineai-bridge-token': '0'.repeat(64) }, url: '/' } }), false);
  // Valid token WITH browser Origin header (CSWSH attempt) -> rejected!
  assert.equal(bridgeAuth.verifyBridgeClient({ req: { headers: { 'x-shineai-bridge-token': tok, origin: 'https://evil.example' }, url: '/' } }), false);
});

test('Batch 1: tool-gate-policy blocks env-prefix command injection, command substitution, single &, and path traversal', () => {
  // Env-prefix bypasses previously returned allow!
  assert.equal(gate.ruleDecision('Bash', { command: 'FOO=1 rm -rf ./src' }).decision, 'ask');
  assert.equal(gate.ruleDecision('Bash', { command: 'A=1 git push --force' }).decision, 'ask');
  assert.equal(gate.ruleDecision('Bash', { command: 'NODE_ENV=prod node -e "evil()"' }).decision, 'ask');
  // Pure env assignment + safe read-only still allowed
  assert.equal(gate.ruleDecision('Bash', { command: 'export A=1 && git status' }).decision, 'allow');
  assert.equal(gate.ruleDecision('Bash', { command: 'FOO=1 git status' }).decision, 'allow');

  // Command substitution & background `&`
  assert.equal(gate.ruleDecision('Bash', { command: 'echo $(rm -rf .)' }).decision, 'ask');
  assert.equal(gate.ruleDecision('Bash', { command: 'echo `whoami`' }).decision, 'ask');
  assert.equal(gate.ruleDecision('Bash', { command: 'ls & node evil.js' }).decision, 'ask');
  // Standard stderr redirection `2>&1` still allowed on read-only command
  assert.equal(gate.ruleDecision('Bash', { command: 'git status 2>&1' }).decision, 'allow');
  // npm run test:unit prefix allowed
  assert.equal(gate.ruleDecision('Bash', { command: 'npm run test:unit' }).decision, 'allow');

  // Path traversal out of workspace MUST NOT be allowed by workspace orientation
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shine-gate-'));
  try {
    const inside = gate.evaluateToolRuleWithOrientation({
      toolName: 'Write',
      toolInput: { file_path: path.join(tmp, 'src', 'ok.ts') },
      workspaceRoot: tmp,
    });
    assert.equal(inside.allow, true);

    const traversal = gate.evaluateToolRuleWithOrientation({
      toolName: 'Write',
      toolInput: { file_path: tmp + '/../../etc/passwd' },
      workspaceRoot: tmp,
    });
    assert.equal(traversal.allow, false);
    assert.equal(traversal.decision, 'ask');

    // High-risk ask detection prevents session-tool grant bypass
    assert.equal(gate.isHighRiskAsk('Bash', { command: 'git push --force' }, tmp), true);
    assert.equal(gate.isHighRiskAsk('Write', { file_path: tmp + '/../../etc/passwd' }, tmp), true);
    assert.equal(gate.isHighRiskAsk('Write', { file_path: path.join(tmp, 'a.ts') }, tmp), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Batch 1: claude-sse-proxy joinUpstreamUrl prevents protocol-relative origin escape', () => {
  const safe = joinUpstreamUrl('https://relay.example', '//evil.com/v1/messages');
  assert.equal(safe.origin, 'https://relay.example');
  assert.equal(safe.pathname, '/evil.com/v1/messages');
});

test('Batch 1: image-async-adapter enforces authToken and rejects cross-origin requests', async () => {
  const started = await imageAdapter.start({
    upstreamBase: 'http://127.0.0.1:1/v1',
    apiKey: 'secret-upstream-key',
    model: 'seedream-5.0',
    authToken: 'local-secret-token',
  });
  try {
    const unauth = await fetch(`${started.origin}/v1/models`);
    assert.equal(unauth.status, 401);

    const badOrigin = await fetch(`${started.origin}/v1/models`, {
      headers: { authorization: 'Bearer local-secret-token', origin: 'https://evil.example' },
    });
    assert.equal(badOrigin.status, 403);

    const ok = await fetch(`${started.origin}/v1/models`, {
      headers: { authorization: 'Bearer local-secret-token' },
    });
    assert.equal(ok.status, 200);
  } finally {
    await started.close();
  }
});

test('Batch 1: patches are applied and idempotent; browser error panel no longer calls undefined openInSystem', () => {
  const main = fs.readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  const agent = fs.readFileSync(new URL('../src/main/agent/AgentMCPServer.js', import.meta.url), 'utf8');
  const renderer = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');

  assert.ok(main.includes('/* shine-bridge-ws-auth-v1 */'));
  assert.ok(main.includes('/* shine-tool-executor-fail-closed-v1 */'));
  assert.ok(agent.includes('/* shine-mcp-ws-token-v1 */'));
  assert.equal(patchSecurityStabilityMain(main).changed, false);
  assert.equal(patchSecurityStabilityAgent(agent).changed, false);

  assert.equal(renderer.includes('void openInSystem(activeTab.url)'), false);
  assert.equal(patchBrowserErrorRenderer(renderer), renderer);
});
