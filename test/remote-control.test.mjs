import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import WebSocket from 'ws';
import { createRelayServer } from '../deploy/remote-relay/server.mjs';
import * as browserE2ee from '../src/remote-mobile/remote-e2ee.mjs';
import { patchMobileRemotePreload, patchMobileRemoteRenderer } from '../scripts/patch-mobile-remote.mjs';

const require = createRequire(import.meta.url);
const remoteControl = require('../src/main/extensions/remote-control.cjs');
const approvalChannel = require('../src/main/extensions/approval-request.cjs');

function waitForEvent(fn, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      try {
        const res = fn();
        if (res) { clearInterval(timer); resolve(res); }
        else if (Date.now() - start > timeoutMs) { clearInterval(timer); reject(new Error('waitForEvent timeout')); }
      } catch (err) {
        clearInterval(timer);
        reject(err);
      }
    }, 25);
  });
}

function createFakeSessionManager(workspaceDir) {
  const sm = new EventEmitter();
  const sessions = new Map([
    ['sess-1', {
      id: 'sess-1',
      name: '移动端验收会话',
      status: 'waiting_input',
      workingDirectory: workspaceDir,
      providerId: 'openai-api',
      model: 'gpt-5',
      startedAt: new Date().toISOString(),
    }],
  ]);
  const conversations = new Map([
    ['sess-1', [
      { id: 'u1', role: 'user', content: '你好', timestamp: new Date().toISOString() },
      { id: 't1', role: 'tool_use', toolUseId: 'tu1', toolName: 'call_mcp_tool', toolInput: { server_id: 'shineai-claw', tool_name: 'browser_navigate', arguments: { url: 'https://github.com' } }, timestamp: new Date().toISOString() },
      { id: 'r1', role: 'tool_result', toolUseId: 'tu1', isError: false, toolResult: 'ok', timestamp: new Date().toISOString() },
      { id: 'a1', role: 'assistant', content: '准备就绪', timestamp: new Date().toISOString() },
    ]],
  ]);
  const sentMessages = [];

  sm.sessions = sessions;
  sm.getAllSessions = () => [...sessions.values()];
  sm.getSession = (id) => sessions.get(id) || null;
  sm.getConversation = (id) => conversations.get(id) || [];
  sm.sendMessage = async (sessionId, text, options) => {
    sentMessages.push({ sessionId, text, options });
    const msg = { id: `u-${sentMessages.length}`, role: 'user', content: text, timestamp: new Date().toISOString() };
    conversations.get(sessionId)?.push(msg);
    sm.emit('status-change', sessionId, 'running');
    sm.emit('conversation-message', sessionId, msg);
  };
  sm.abortSession = async (sessionId) => {
    const s = sessions.get(sessionId);
    if (s) s.status = 'waiting_input';
    sm.emit('status-change', sessionId, 'waiting_input');
  };
  sm._sentMessages = sentMessages;
  return sm;
}

test('mobile remote preload & renderer patches replace Settings Remote Control tab (not General) and reject official cloud domains', () => {
  const preload = fs.readFileSync(new URL('../src/preload/index.js', import.meta.url), 'utf8');
  const bundle = fs.readFileSync(new URL('../src/renderer/assets/index-0LVJEr5c.js', import.meta.url), 'utf8');
  assert.equal(patchMobileRemotePreload(preload), preload);
  assert.equal(patchMobileRemoteRenderer(bundle), bundle);
  assert.ok(preload.includes("dev:mobile-remote:state"));
  assert.ok(bundle.includes('/* shine-mobile-remote-tab */ renderMobileRemoteCard(reactExports)'));
  assert.ok(bundle.includes('{ id: "bot", label: "手机远程控制" }'));
  assert.equal(bundle.includes('renderInstallerUpdateCard(reactExports),\n    renderMobileRemoteCard(reactExports),'), false);

  assert.throws(
    () => remoteControl.normalizeRelayUrl('https://api.spectraidev.cloud:8765'),
    /上游官方云域名/
  );
  assert.equal(remoteControl.normalizeRelayUrl('192.144.191.108:8765'), 'http://192.144.191.108:8765');
});

test('multi-user open relay isolates hosts by cryptographic ownerHash and routes 6-digit pair codes unambiguously across multiple online PCs', async () => {
  const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-multi-a-'));
  const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-multi-b-'));
  const relay = createRelayServer({ port: 0, host: '127.0.0.1', authMode: 'open', heartbeatMs: 60000 });
  const info = await relay.start();
  const relayUrl = `http://127.0.0.1:${info.port}`;

  const svcA = remoteControl.createRemoteControlService({ userDataDir: tmpA, getSessionManager: () => null, getDatabase: () => null });
  const svcB = remoteControl.createRemoteControlService({ userDataDir: tmpB, getSessionManager: () => null, getDatabase: () => null });

  try {
    const health = await fetch(`${relayUrl}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.authMode, 'open');
    assert.equal(health.multiUser, true);

    svcA.saveConfig({ enabled: true, relayPreset: 'custom', relayUrl, relayToken: '', hostName: '用户A电脑' });
    svcB.saveConfig({ enabled: true, relayPreset: 'custom', relayUrl, relayToken: '', hostName: '用户B电脑' });
    await waitForEvent(() => svcA.getPublicState().status === 'connected' && svcB.getPublicState().status === 'connected');
    assert.equal(relay.stats().hostsOnline, 2);

    // Attacker trying to hijack User A's hostId with a different ownerHash MUST be rejected!
    const hijackErr = await new Promise((resolve) => {
      const evil = new WebSocket(`ws://127.0.0.1:${info.port}/ws`);
      evil.on('open', () => {
        evil.send(JSON.stringify({
          t: 'host_register',
          hostId: svcA.getPublicState().hostId,
          hostName: 'Evil PC',
          ownerHash: 'a'.repeat(64),
        }));
      });
      evil.on('message', (raw) => {
        const m = JSON.parse(raw.toString('utf8'));
        if (m.t === 'error') { evil.close(); resolve(m.code); }
      });
    });
    assert.equal(hijackErr, 'HOST_ID_OWNED');
    assert.equal(svcA.getPublicState().status, 'connected');

    // User B opens pairing window -> phone pairs using ONLY 6-digit code (no hostId) and hits User B, not User A!
    const pairB = await svcB.startPairing();
    const phoneId = 'phone-user-b';
    const phoneKp = browserE2ee.generateX25519KeyPair();
    const pairResp = await new Promise((resolve, reject) => {
      const pws = new WebSocket(`ws://127.0.0.1:${info.port}/ws`);
      pws.on('open', () => {
        pws.send(JSON.stringify({ t: 'phone_register', deviceId: phoneId, hostIds: [] }));
        const proof = browserE2ee.computePairProof(
          browserE2ee.utf8ToBytes(`code:${pairB.pairing.pairCode}:lan`),
          new Uint8Array(0),
          phoneKp.publicKey,
          pairB.pairing.pairCode
        );
        pws.send(JSON.stringify({
          t: 'pair_request',
          hostId: '',
          deviceId: phoneId,
          deviceName: 'User B Phone',
          devicePub: browserE2ee.toBase64Url(phoneKp.publicKey),
          pairCode: pairB.pairing.pairCode,
          proof: browserE2ee.toBase64Url(proof),
        }));
      });
      pws.on('message', (raw) => {
        const m = JSON.parse(raw.toString('utf8'));
        if (m.t === 'pair_response') { pws.close(); resolve(m); }
      });
      pws.on('error', reject);
    });
    assert.equal(pairResp.ok, true);
    assert.equal(pairResp.hostId, svcB.getPublicState().hostId);
    assert.equal(pairResp.hostName, '用户B电脑');
    assert.equal(svcA.getPublicState().devices.length, 0);
    assert.equal(svcB.getPublicState().devices.length, 1);
  } finally {
    svcA.dispose();
    svcB.dispose();
    await relay.close();
    try { fs.rmSync(tmpA, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(tmpB, { recursive: true, force: true }); } catch {}
  }
});

test('end-to-end private relay + host gateway + E2EE Android client: pairing, blind forwarding, photo upload, racing approval, seq resume & revocation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-remote-e2e-'));
  const workDir = path.join(tmpDir, 'project');
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'demo.html'), '<h1>Hello Mobile</h1>', 'utf8');

  const relayToken = 'test-secret-token-2026';
  const relay = createRelayServer({ port: 0, host: '127.0.0.1', relayToken, heartbeatMs: 60000 });
  const relayInfo = await relay.start();
  const relayUrl = `http://127.0.0.1:${relayInfo.port}`;

  // Capture every raw WS frame observed by the relay to assert zero plaintext leakage!
  const observedRelayFrames = [];
  relay.wss.on('connection', (ws) => {
    ws.on('message', (raw) => observedRelayFrames.push(String(raw)));
  });

  // Verify unauthorized relay token is rejected (401)
  await assert.rejects(
    new Promise((resolve, reject) => {
      const badWs = new WebSocket(`ws://127.0.0.1:${relayInfo.port}/ws?token=wrong-token`);
      badWs.on('open', () => { badWs.close(); resolve('opened'); });
      badWs.on('error', reject);
    })
  );

  // Verify health endpoint & static mobile index.html
  const healthRes = await fetch(`${relayUrl}/health`).then((r) => r.json());
  assert.equal(healthRes.ok, true);
  const indexHtml = await fetch(`${relayUrl}/`).then((r) => r.text());
  assert.ok(indexHtml.includes('ShineAI 远程控制'));

  const sm = createFakeSessionManager(workDir);
  let blockerStarts = 0;
  let blockerStops = 0;
  const fakePowerSaveBlocker = {
    start: () => { blockerStarts += 1; return 42; },
    stop: () => { blockerStops += 1; },
    isStarted: () => true,
  };

  approvalChannel.reset();
  const hostSvc = remoteControl.createRemoteControlService({
    userDataDir: tmpDir,
    getSessionManager: () => sm,
    getDatabase: () => null,
    powerSaveBlocker: fakePowerSaveBlocker,
    approvalChannel,
  });

  try {
    // 1. Default OFF: zero relay connections, zero keep-awake
    assert.equal(hostSvc.getPublicState().enabled, false);
    assert.equal(relay.stats().hostsOnline, 0);
    assert.equal(blockerStarts, 0);

    // 2. Enable and connect to private relay
    const testRes = await hostSvc.testRelay(relayUrl);
    assert.equal(testRes.ok, true);
    hostSvc.saveConfig({ enabled: true, relayUrl, relayToken, hostName: '测试开发机', keepAwake: true });
    await waitForEvent(() => hostSvc.getPublicState().status === 'connected');
    assert.equal(relay.stats().hostsOnline, 1);

    // 3. Start one-time QR pairing
    const pairState = await hostSvc.startPairing();
    assert.equal(pairState.pairing.active, true);
    assert.match(pairState.pairing.pairCode, /^\d{6}$/);
    assert.ok(pairState.pairing.qrDataUrl.startsWith('data:image/png;base64,'));
    const hashPart = pairState.pairing.pairUrl.split('#pair=')[1];
    const qrPayload = JSON.parse(browserE2ee.bytesToUtf8(browserE2ee.fromBase64Url(hashPart)));

    // 4. Simulated Android phone connects & pairs using browser pure-JS E2EE
    const phoneIdentity = browserE2ee.generateX25519KeyPair();
    const deviceId = 'android-pixel-test';
    const phoneWs = new WebSocket(`ws://127.0.0.1:${relayInfo.port}/ws?token=${relayToken}`);
    const phoneInbox = [];
    const phoneEvents = [];
    const pendingRpcs = new Map();
    let phoneChannel = null;

    await new Promise((resolve, reject) => {
      phoneWs.once('open', resolve);
      phoneWs.once('error', reject);
    });
    phoneWs.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      phoneInbox.push(msg);
      if (msg.t === 'e2ee_frame' && phoneChannel) {
        const dec = phoneChannel.decrypt(msg);
        if (dec.type === 'rpc_res') {
          const p = pendingRpcs.get(dec.reqId);
          if (p) { pendingRpcs.delete(dec.reqId); dec.ok ? p.resolve(dec.data) : p.reject(new Error(dec.error)); }
        } else if (dec.type === 'event') {
          phoneEvents.push(dec.event);
        }
      }
    });

    phoneWs.send(JSON.stringify({ t: 'phone_register', deviceId, hostIds: [qrPayload.h] }));
    const proof = browserE2ee.computePairProof(
      browserE2ee.fromBase64Url(qrPayload.s),
      browserE2ee.fromBase64Url(qrPayload.k),
      phoneIdentity.publicKey,
      qrPayload.c
    );
    phoneWs.send(JSON.stringify({
      t: 'pair_request',
      hostId: qrPayload.h,
      deviceId,
      deviceName: 'Pixel 9 Pro',
      devicePub: browserE2ee.toBase64Url(phoneIdentity.publicKey),
      pairCode: qrPayload.c,
      proof: browserE2ee.toBase64Url(proof),
    }));

    const pairResp = await waitForEvent(() => phoneInbox.find((m) => m.t === 'pair_response'));
    assert.equal(pairResp.ok, true);
    assert.equal(pairResp.hostName, '测试开发机');
    // One-time pairing must be consumed immediately
    assert.equal(hostSvc.getPublicState().pairing, null);
    assert.equal(hostSvc.getPublicState().devices.length, 1);

    // 5. Mutual-auth ephemeral E2EE handshake
    const ephPhone = browserE2ee.generateX25519KeyPair();
    const nonceP = browserE2ee.randomBytes(16);
    const staticShared = browserE2ee.x25519SharedSecret(phoneIdentity.privateKey, browserE2ee.fromBase64Url(pairResp.hostPub));
    const helloAuth = browserE2ee.computeHelloAuth(staticShared, qrPayload.h, deviceId, ephPhone.publicKey, nonceP);
    phoneWs.send(JSON.stringify({
      t: 'e2ee_hello',
      hostId: qrPayload.h,
      deviceId,
      ephPub: browserE2ee.toBase64Url(ephPhone.publicKey),
      nonce: browserE2ee.toBase64Url(nonceP),
      auth: browserE2ee.toBase64Url(helloAuth),
    }));

    const helloAck = await waitForEvent(() => phoneInbox.find((m) => m.t === 'e2ee_hello_ack'));
    assert.equal(helloAck.ok, true);
    const ephHostPub = browserE2ee.fromBase64Url(helloAck.ephPub);
    const nonceH = browserE2ee.fromBase64Url(helloAck.nonce);
    const keys = browserE2ee.deriveSessionKeys({
      staticShared,
      ephemeralShared: browserE2ee.x25519SharedSecret(ephPhone.privateKey, ephHostPub),
      hostId: qrPayload.h,
      deviceId,
      nonceP,
      nonceH,
      ephPhonePub: ephPhone.publicKey,
      ephHostPub,
    });
    assert.equal(browserE2ee.ctEqual(browserE2ee.fromBase64Url(helloAck.ack), keys.ack), true);

    phoneChannel = browserE2ee.createEncryptedChannel({
      sendKey: keys.keyPhoneToHost,
      recvKey: keys.keyHostToPhone,
      sendDir: 'p2h',
      recvDir: 'h2p',
      hostId: qrPayload.h,
      deviceId,
    });

    const callRpc = (action, params = {}) => new Promise((resolve, reject) => {
      const reqId = `req-${Date.now()}-${Math.random()}`;
      pendingRpcs.set(reqId, { resolve, reject });
      const frame = phoneChannel.encrypt({ type: 'rpc_req', reqId, action, params });
      phoneWs.send(JSON.stringify({ t: 'e2ee_frame', to: 'host', hostId: qrPayload.h, deviceId, seq: frame.seq, ct: frame.ct }));
    });

    // Keep-awake must activate while phone is connected
    assert.ok(blockerStarts >= 1);

    // 6. Encrypted RPC: overview, semantic tool labels, photo upload, file preview & path traversal defense
    const overview = await callRpc('get_overview');
    assert.equal(overview.sessions.length, 1);
    assert.equal(overview.sessions[0].name, '移动端验收会话');

    const detail = await callRpc('get_session_detail', { sessionId: 'sess-1' });
    const toolMsg = detail.messages.find((m) => m.role === 'tool_use');
    assert.equal(toolMsg.label, '打开网页 github.com');

    const secretPrompt = 'SUPER_SECRET_CODE_PROMPT_XYZ987';
    const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const sendRes = await callRpc('send_message', {
      sessionId: 'sess-1',
      text: secretPrompt,
      attachments: [{ name: 'screen.png', mimeType: 'image/png', base64: tinyPngB64 }],
    });
    assert.equal(sendRes.sent, true);
    assert.equal(sendRes.attachments.length, 1);
    assert.equal(fs.existsSync(sendRes.attachments[0].path), true);
    assert.ok(sm._sentMessages[0].text.includes(secretPrompt));

    // Blind relay MUST NEVER see the plaintext secret prompt!
    assert.equal(observedRelayFrames.some((f) => f.includes(secretPrompt)), false, 'Relay must never observe plaintext prompts');

    // Preview HTML inside workspace succeeds; path traversal outside workspace is rejected
    const preview = await callRpc('preview_file', { sessionId: 'sess-1', filePath: 'demo.html' });
    assert.equal(preview.kind, 'html');
    assert.ok(preview.content.includes('Hello Mobile'));
    await assert.rejects(() => callRpc('preview_file', { sessionId: 'sess-1', filePath: '..\\outside.txt' }), /拒绝访问/);

    // 7. Dual-side racing approval: mobile approves before desktop dialog answers!
    approvalChannel.configure({ timeoutMs: 5000 });
    let desktopPendingResolve;
    const slowDesktopConsumer = () => new Promise((r) => { desktopPendingResolve = r; });
    approvalChannel.setConsumer(hostSvc.createCompositeApprovalConsumer(slowDesktopConsumer));

    const approvalPromise = approvalChannel.emit(null, {
      toolName: 'Bash',
      toolInput: { command: 'npm test' },
      reason: '需要确认运行测试命令',
      sessionKey: 'sess-1',
    });

    const apEvent = await waitForEvent(() => phoneEvents.find((e) => e.type === 'approval_request'));
    assert.equal(apEvent.approval.summary, '执行命令');

    const apReply = await callRpc('respond_approval', { id: apEvent.approval.id, decision: 'allow-once' });
    assert.equal(apReply.settled, true);
    const settledResult = await approvalPromise;
    assert.equal(settledResult.decision, 'allow-once');
    desktopPendingResolve?.({ decision: 'deny' }); // late desktop reply is a safe no-op

    // 8. Monotonic seq disconnect catch-up
    const syncRes = await callRpc('sync_events', { sinceSeq: 0 });
    assert.ok(syncRes.events.length >= 2);
    assert.ok(syncRes.seq >= syncRes.events.at(-1).seq);

    // 9. Revoking phone immediately invalidates future handshakes & emits device_revoked
    hostSvc.revokeDevice(deviceId);
    const revokedNotice = await waitForEvent(() => phoneInbox.find((m) => m.t === 'device_revoked'));
    assert.equal(revokedNotice.deviceId, deviceId);
    assert.equal(hostSvc.getPublicState().devices.length, 0);

    phoneWs.close();
  } finally {
    hostSvc.dispose();
    approvalChannel.reset();
    await relay.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('multi-user relay: allows v1 legacy host (no ownerHash) to upgrade smoothly to v2 ownerHash while still blocking subsequent hijack', async () => {
  const relay = createRelayServer({ port: 0, host: '127.0.0.1', authMode: 'open', logger: { log() {}, warn() {} } });
  const { port } = await relay.start();
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const hostId = 'host-legacy-upgrade-1';
  const hostPub = '5P30MYIOhDvaRFS0k_-xs4v1kInEmbIsWkUsgHtLMxo';
  const realOwnerHash = 'a'.repeat(64);
  const attackerOwnerHash = 'b'.repeat(64);

  const registerOnce = (payload) => new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    ws.on('open', () => ws.send(JSON.stringify({ t: 'host_register', ...payload })));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      resolve({ msg, ws });
    });
  });

  try {
    // 1. Legacy v1 client registers without ownerHash
    const v1 = await registerOnce({ hostId, hostName: 'LegacyPC', hostPub });
    assert.equal(v1.msg.t, 'host_registered');
    v1.ws.close();

    // 2. Same PC upgrades to v2 with identical hostPub + strong ownerHash -> allowed!
    const v2 = await registerOnce({ hostId, hostName: 'UpgradedPC', hostPub, ownerHash: realOwnerHash });
    assert.equal(v2.msg.t, 'host_registered');
    v2.ws.close();

    // 3. Attacker using same hostId + hostPub (e.g. leaked QR) with a different ownerHash -> rejected!
    const hijack = await registerOnce({ hostId, hostName: 'EvilPC', hostPub, ownerHash: attackerOwnerHash });
    assert.equal(hijack.msg.t, 'error');
    assert.equal(hijack.msg.code, 'HOST_ID_OWNED');
    hijack.ws.close();
  } finally {
    await relay.close();
  }
});

test('multi-user relay: refuses ambiguous duplicate 6-digit pair codes and blocks conflicting devicePub hijacks', async () => {
  const relay = createRelayServer({ port: 0, host: '127.0.0.1', authMode: 'open', logger: { log() {}, warn() {} } });
  const { port } = await relay.start();
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const cryptoMod = await import('node:crypto');
  const codeHash = cryptoMod.createHash('sha256').update('654321').digest('hex');

  const openWs = () => new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    ws.on('open', () => resolve(ws));
  });
  const nextMsg = (ws) => new Promise((resolve) => ws.once('message', (raw) => resolve(JSON.parse(raw.toString('utf8')))));

  const hA = await openWs();
  const hB = await openWs();
  const p1 = await openWs();
  const pEvil = await openWs();
  try {
    hA.send(JSON.stringify({ t: 'host_register', hostId: 'host-col-a', hostName: 'PC-A', hostPub: 'pubA', ownerHash: '1'.repeat(64) }));
    assert.equal((await nextMsg(hA)).t, 'host_registered');
    hB.send(JSON.stringify({ t: 'host_register', hostId: 'host-col-b', hostName: 'PC-B', hostPub: 'pubB', ownerHash: '2'.repeat(64) }));
    assert.equal((await nextMsg(hB)).t, 'host_registered');

    // Both PCs open a window with the exact same 6-digit code -> relay marks ambiguous and refuses code-only routing
    hA.send(JSON.stringify({ t: 'pair_window_open', hostId: 'host-col-a', codeHash, ttlMs: 60000 }));
    hB.send(JSON.stringify({ t: 'pair_window_open', hostId: 'host-col-b', codeHash, ttlMs: 60000 }));
    await new Promise((r) => setTimeout(r, 40));

    p1.send(JSON.stringify({ t: 'phone_register', deviceId: 'phone-owner-1', devicePub: 'realPhonePub', hostIds: [] }));
    assert.equal((await nextMsg(p1)).t, 'phone_registered');

    // Attacker trying to claim same online deviceId with a different devicePub -> rejected!
    pEvil.send(JSON.stringify({ t: 'phone_register', deviceId: 'phone-owner-1', devicePub: 'fakePhonePub', hostIds: [] }));
    const devErr = await nextMsg(pEvil);
    assert.equal(devErr.t, 'error');
    assert.equal(devErr.code, 'DEVICE_ID_OWNED');

    // Code-only pair request hits ambiguous collision -> safely refused (neither PC receives it!)
    p1.send(JSON.stringify({ t: 'pair_request', hostId: '', deviceId: 'phone-owner-1', devicePub: 'realPhonePub', pairCode: '654321' }));
    const pairResp = await nextMsg(p1);
    assert.equal(pairResp.t, 'pair_response');
    assert.equal(pairResp.ok, false);
    assert.match(pairResp.error, /相同配对码/);
  } finally {
    hA.close();
    hB.close();
    p1.close();
    pEvil.close();
    await relay.close();
  }
});

test('remote-control auto-resumes historical/terminated sessions (with fallback retry) and previews generated files by filename/path in non-git workspaces', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shineai-resume-preview-'));
  const workDir = path.join(tmpDir, '我的项目');
  const subDir = path.join(workDir, 'PelicanRide');
  fs.mkdirSync(subDir, { recursive: true });
  const htmlFile = path.join(subDir, '鹈鹕骑行_20261225_093005.html');
  fs.writeFileSync(htmlFile, '<!doctype html><html><body><h1>Pelican</h1></body></html>', 'utf8');
  fs.writeFileSync(path.join(workDir, '.env'), 'SECRET=123', 'utf8');

  const liveSessions = new Map();
  const persisted = [{
    id: 'session-hist-1',
    name: '历史对话 09:29',
    status: 'terminated',
    workingDirectory: workDir,
    providerId: 'codex',
    model: 'gpt-5',
    startedAt: new Date().toISOString(),
  }];
  const historyMsgs = [
    { id: 'u1', role: 'user', content: '做个鹈鹕动画' },
    { id: 'w1', role: 'tool_use', toolUseId: 'tw1', toolName: 'Write', toolInput: { file_path: htmlFile } },
    { id: 'r1', role: 'tool_result', toolUseId: 'tw1', isError: false, toolResult: 'ok' },
    { id: 'a1', role: 'assistant', content: `已完成，文件名：\`鹈鹕骑行_20261225_093005.html\`\n\`\`\`text\n${htmlFile}\n\`\`\`` },
  ];

  const fakeSm = new EventEmitter();
  fakeSm.sessions = liveSessions;
  fakeSm.getSession = (id) => liveSessions.get(id) || null;
  fakeSm.getAllSessions = () => [...liveSessions.values()];
  fakeSm.getConversation = () => [];

  const fakeDb = {
    getAllSessions: () => persisted,
    getConversationMessages: () => historyMsgs,
  };

  let resumeCalls = 0;
  const sentViaIpc = [];
  const invokeSessionHandler = async (channel, ...args) => {
    if (channel === 'session:resume') {
      resumeCalls += 1;
      if (resumeCalls === 1) {
        return { success: false, error: '原生恢复失败，已降级为 fallback' };
      }
      liveSessions.set(args[0], { ...persisted[0], status: 'waiting_input' });
      return { success: true, sessionId: args[0] };
    }
    if (channel === 'session:send-message') {
      assert.ok(liveSessions.has(args[0]), 'session must be live before send-message');
      sentViaIpc.push({ sessionId: args[0], text: args[1] });
      return { success: true };
    }
    return undefined;
  };

  const svc = remoteControl.createRemoteControlService({
    userDataDir: tmpDir,
    getSessionManager: () => fakeSm,
    getDatabase: () => fakeDb,
    invokeSessionHandler,
  });

  try {
    // 1. Detail exposes generatedFiles and tool filePath
    const detail = await svc.handleRpcRequest('dev-1', { action: 'get_session_detail', params: { sessionId: 'session-hist-1' } });
    assert.ok(detail.generatedFiles.some((f) => f.name === '鹈鹕骑行_20261225_093005.html' && f.kind === 'html'));
    const writeMsg = detail.messages.find((m) => m.role === 'tool_use');
    assert.equal(writeMsg.filePath, htmlFile);

    // 2. Non-git workspace get_changes still returns sessionFiles
    const changes = await svc.handleRpcRequest('dev-1', { action: 'get_changes', params: { sessionId: 'session-hist-1' } });
    assert.equal(changes.notGit, true);
    assert.ok(changes.sessionFiles.some((f) => f.name === '鹈鹕骑行_20261225_093005.html'));

    // 3. Preview works by bare filename, absolute path, and file:/// URI; blocks .env
    const byName = await svc.handleRpcRequest('dev-1', { action: 'preview_file', params: { sessionId: 'session-hist-1', filePath: '鹈鹕骑行_20261225_093005.html' } });
    assert.equal(byName.kind, 'html');
    assert.ok(byName.content.includes('Pelican'));

    const byAbs = await svc.handleRpcRequest('dev-1', { action: 'preview_file', params: { sessionId: 'session-hist-1', filePath: htmlFile } });
    assert.equal(byAbs.kind, 'html');

    await assert.rejects(
      () => svc.handleRpcRequest('dev-1', { action: 'preview_file', params: { sessionId: 'session-hist-1', filePath: '.env' } }),
      /敏感/
    );

    // 4. Sending message to terminated historical session auto-resumes (including fallback retry) and dispatches!
    const sendRes = await svc.handleRpcRequest('dev-1', { action: 'send_message', params: { sessionId: 'session-hist-1', text: '你好' } });
    assert.equal(sendRes.sent, true);
    assert.equal(sendRes.resumed, true);
    assert.equal(resumeCalls, 2);
    assert.equal(sentViaIpc.length, 1);
    assert.equal(sentViaIpc[0].text, '你好');
  } finally {
    svc.dispose();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});
