import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import * as browserE2ee from '../src/remote-mobile/remote-e2ee.mjs';

const require = createRequire(import.meta.url);
const nodeE2ee = require('../src/main/extensions/remote-e2ee.cjs');

test('pure-JS SHA-256 and HKDF-SHA256 match FIPS 180-4 / RFC 5869 and Node crypto', () => {
  assert.equal(
    browserE2ee.toHex(browserE2ee.sha256('')),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
  assert.equal(
    browserE2ee.toHex(browserE2ee.sha256('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
  // RFC 5869 Test Case 1
  const ikm = browserE2ee.fromHex('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b');
  const salt = browserE2ee.fromHex('000102030405060708090a0b0c');
  const info = browserE2ee.fromHex('f0f1f2f3f4f5f6f7f8f9');
  const okm = browserE2ee.hkdfSha256(ikm, salt, info, 42);
  assert.equal(
    browserE2ee.toHex(okm),
    '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865'
  );
  const nodeOkm = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, 42)).toString('hex');
  assert.equal(browserE2ee.toHex(okm), nodeOkm);
});

test('pure-JS X25519 matches official RFC 7748 test vectors and Node OpenSSL X25519', () => {
  // RFC 7748 Section 6.1
  const alicePriv = browserE2ee.fromHex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
  const alicePubExpected = '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a';
  const bobPriv = browserE2ee.fromHex('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
  const bobPubExpected = 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f';
  const sharedExpected = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742';

  const basepoint = new Uint8Array(32);
  basepoint[0] = 9;
  const alicePub = browserE2ee.x25519ScalarMult(alicePriv, basepoint);
  const bobPub = browserE2ee.x25519ScalarMult(bobPriv, basepoint);
  assert.equal(browserE2ee.toHex(alicePub), alicePubExpected);
  assert.equal(browserE2ee.toHex(bobPub), bobPubExpected);

  const s1 = browserE2ee.x25519SharedSecret(alicePriv, bobPub);
  const s2 = browserE2ee.x25519SharedSecret(bobPriv, alicePub);
  assert.equal(browserE2ee.toHex(s1), sharedExpected);
  assert.equal(browserE2ee.toHex(s2), sharedExpected);

  // Interop with Node OpenSSL X25519
  const host = nodeE2ee.generateX25519KeyPair();
  const phone = browserE2ee.generateX25519KeyPair();
  const hostShared = nodeE2ee.x25519SharedSecret(host.privateKey, phone.publicKey);
  const phoneShared = browserE2ee.x25519SharedSecret(phone.privateKey, host.publicKey);
  assert.equal(Buffer.from(hostShared).toString('hex'), browserE2ee.toHex(phoneShared));
});

test('pure-JS ChaCha20-Poly1305 matches RFC 8439 Section 2.8.2 test vector', () => {
  const key = browserE2ee.fromHex('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f');
  const nonce = browserE2ee.fromHex('070000004041424344454647');
  const aad = browserE2ee.fromHex('50515253c0c1c2c3c4c5c6c7');
  const pt = browserE2ee.utf8ToBytes("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
  const expectedCt =
    'd31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d6'
    + '3dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b36'
    + '92ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc'
    + '3ff4def08e4b7a9de576d26586cec64b6116';
  const expectedTag = '1ae10b594f09e26a7e902ecbd0600691';

  const sealed = browserE2ee.aeadEncrypt(key, nonce, pt, aad);
  assert.equal(browserE2ee.toHex(sealed), expectedCt + expectedTag);
  const decrypted = browserE2ee.aeadDecrypt(key, nonce, sealed, aad);
  assert.equal(browserE2ee.bytesToUtf8(decrypted), browserE2ee.bytesToUtf8(pt));

  // Cross-decrypt with Node native OpenSSL ChaCha20-Poly1305 AND pure-JS fallback (Electron/BoringSSL path)
  const nodeDec = nodeE2ee.aeadDecrypt(key, nonce, sealed, aad);
  assert.equal(Buffer.from(nodeDec).toString('utf8'), browserE2ee.bytesToUtf8(pt));

  const fallbackSealed = nodeE2ee.aeadEncryptPureJs(key, nonce, pt, aad);
  assert.equal(Buffer.from(fallbackSealed).toString('hex'), expectedCt + expectedTag);
  const fallbackDec = nodeE2ee.aeadDecryptPureJs(key, nonce, sealed, aad);
  assert.equal(Buffer.from(fallbackDec).toString('utf8'), browserE2ee.bytesToUtf8(pt));
});

test('Node host and browser phone complete mutual E2EE handshake, exchange frames, and reject tampering/replays', () => {
  const hostId = 'host-alpha';
  const deviceId = 'phone-android-1';
  const hostLong = nodeE2ee.generateX25519KeyPair();
  const phoneLong = browserE2ee.generateX25519KeyPair();

  // Ephemeral handshake
  const ephPhone = browserE2ee.generateX25519KeyPair();
  const nonceP = browserE2ee.randomBytes(16);
  const phoneStatic = browserE2ee.x25519SharedSecret(phoneLong.privateKey, hostLong.publicKey);
  const helloAuth = browserE2ee.computeHelloAuth(phoneStatic, hostId, deviceId, ephPhone.publicKey, nonceP);

  // Host verifies helloAuth
  const hostStatic = nodeE2ee.x25519SharedSecret(hostLong.privateKey, phoneLong.publicKey);
  const expectedHello = nodeE2ee.computeHelloAuth(hostStatic, hostId, deviceId, ephPhone.publicKey, nonceP);
  assert.equal(nodeE2ee.ctEqual(helloAuth, expectedHello), true);

  // Host responds with ephemeral key & ack
  const ephHost = nodeE2ee.generateX25519KeyPair();
  const nonceH = nodeE2ee.randomBytes(16);
  const hostKeys = nodeE2ee.deriveSessionKeys({
    staticShared: hostStatic,
    ephemeralShared: nodeE2ee.x25519SharedSecret(ephHost.privateKey, ephPhone.publicKey),
    hostId, deviceId, nonceP, nonceH,
    ephPhonePub: ephPhone.publicKey,
    ephHostPub: ephHost.publicKey,
  });

  // Phone verifies ack & derives identical keys
  const phoneKeys = browserE2ee.deriveSessionKeys({
    staticShared: phoneStatic,
    ephemeralShared: browserE2ee.x25519SharedSecret(ephPhone.privateKey, ephHost.publicKey),
    hostId, deviceId, nonceP, nonceH,
    ephPhonePub: ephPhone.publicKey,
    ephHostPub: ephHost.publicKey,
  });
  assert.equal(browserE2ee.ctEqual(phoneKeys.ack, hostKeys.ack), true);

  const hostChan = nodeE2ee.createEncryptedChannel({
    sendKey: hostKeys.keyHostToPhone, recvKey: hostKeys.keyPhoneToHost,
    sendDir: 'h2p', recvDir: 'p2h', hostId, deviceId,
  });
  const phoneChan = browserE2ee.createEncryptedChannel({
    sendKey: phoneKeys.keyPhoneToHost, recvKey: phoneKeys.keyHostToPhone,
    sendDir: 'p2h', recvDir: 'h2p', hostId, deviceId,
  });

  // Bidirectional messages with Unicode/Chinese
  const f1 = phoneChan.encrypt({ type: 'send_message', sessionId: 's1', text: '把登录页改成深色主题 🌙' });
  assert.deepEqual(hostChan.decrypt(f1), { type: 'send_message', sessionId: 's1', text: '把登录页改成深色主题 🌙' });

  const f2 = hostChan.encrypt({ type: 'approval_request', id: 'ap-1', toolName: 'Bash', summary: '运行测试' });
  assert.deepEqual(phoneChan.decrypt(f2), { type: 'approval_request', id: 'ap-1', toolName: 'Bash', summary: '运行测试' });

  // Replay rejected
  assert.throws(() => hostChan.decrypt(f1), /Replay/);
  assert.throws(() => phoneChan.decrypt(f2), /Replay/);

  // Tampered ciphertext rejected
  const f3 = phoneChan.encrypt({ type: 'abort', sessionId: 's1' });
  const tamperedBytes = browserE2ee.fromBase64Url(f3.ct);
  tamperedBytes[0] ^= 0xff;
  assert.throws(() => hostChan.decrypt({ seq: f3.seq, ct: browserE2ee.toBase64Url(tamperedBytes) }));
});
