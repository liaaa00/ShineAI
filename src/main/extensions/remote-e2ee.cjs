'use strict';

// E2EE implementation for ShineAI Desktop matching src/remote-mobile/remote-e2ee.mjs
// bit-for-bit on the wire:
//   - X25519 (RFC 7748) via native node:crypto
//   - HMAC-SHA256 / HKDF-SHA256 via native node:crypto
//   - ChaCha20-Poly1305 AEAD (RFC 8439): uses native OpenSSL when available and
//     automatically falls back to pure-JS RFC 8439 inside Electron/BoringSSL
//     (where `crypto.createCipheriv('chacha20-poly1305', ...)` throws `Unknown cipher`).

const crypto = require('node:crypto');

// ASN.1 DER prefixes for raw 32-byte X25519 keys (RFC 8410)
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

function probeNativeChaCha20Poly1305() {
  try {
    const key = Buffer.alloc(32, 1);
    const nonce = Buffer.alloc(12, 2);
    const c = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
    c.update(Buffer.from('probe'));
    c.final();
    c.getAuthTag();
    return true;
  } catch {
    return false;
  }
}

const HAS_NATIVE_CHACHA20_POLY1305 = probeNativeChaCha20Poly1305();

function toBase64Url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function fromBase64Url(str) {
  return new Uint8Array(Buffer.from(String(str || '').trim(), 'base64url'));
}

function randomBytes(length) {
  return new Uint8Array(crypto.randomBytes(length));
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)).digest('hex');
}

function ctEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function generateX25519KeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519');
  const privDer = privateKey.export({ format: 'der', type: 'pkcs8' });
  const pubDer = publicKey.export({ format: 'der', type: 'spki' });
  return {
    privateKey: new Uint8Array(privDer.subarray(privDer.length - 32)),
    publicKey: new Uint8Array(pubDer.subarray(pubDer.length - 32)),
  };
}

function x25519SharedSecret(privateKey32, peerPublicKey32) {
  if (privateKey32.length !== 32 || peerPublicKey32.length !== 32) {
    throw new Error('X25519 requires 32-byte keys');
  }
  const privObj = crypto.createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, Buffer.from(privateKey32)]),
    format: 'der',
    type: 'pkcs8',
  });
  const pubObj = crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(peerPublicKey32)]),
    format: 'der',
    type: 'spki',
  });
  const secret = new Uint8Array(crypto.diffieHellman({ privateKey: privObj, publicKey: pubObj }));
  let zero = 0;
  for (let i = 0; i < 32; i++) zero |= secret[i];
  if (zero === 0) throw new Error('Invalid X25519 peer public key (low-order point)');
  return secret;
}

function hmacSha256(key, data) {
  return new Uint8Array(
    crypto.createHmac('sha256', Buffer.from(key)).update(Buffer.from(data)).digest()
  );
}

function hkdfExtract(salt, ikm) {
  const s = salt && salt.length ? Buffer.from(salt) : Buffer.alloc(32);
  return hmacSha256(s, Buffer.from(ikm));
}

function hkdfExpand(prk, info, length = 32) {
  const infoBuf = typeof info === 'string' ? Buffer.from(info, 'utf8') : Buffer.from(info);
  const n = Math.ceil(length / 32);
  const out = Buffer.alloc(n * 32);
  let prev = Buffer.alloc(0);
  for (let i = 1; i <= n; i++) {
    prev = crypto.createHmac('sha256', Buffer.from(prk))
      .update(prev)
      .update(infoBuf)
      .update(Buffer.from([i]))
      .digest();
    prev.copy(out, (i - 1) * 32);
  }
  return new Uint8Array(out.subarray(0, length));
}

function seqToNonce12(seq) {
  if (!Number.isSafeInteger(seq) || seq <= 0) throw new Error('Invalid frame sequence number');
  const buf = Buffer.alloc(12);
  buf.writeUInt32LE(seq >>> 0, 4);
  buf.writeUInt32LE(Math.floor(seq / 0x100000000) >>> 0, 8);
  return new Uint8Array(buf);
}

// ==================== Pure-JS ChaCha20-Poly1305 (RFC 8439) ====================
// Used automatically in Electron/BoringSSL where native `chacha20-poly1305` is unavailable.

function rotl32(v, n) {
  return ((v << n) | (v >>> (32 - n))) >>> 0;
}

function readU32LE(bytes, offset) {
  return (
    bytes[offset]
    | (bytes[offset + 1] << 8)
    | (bytes[offset + 2] << 16)
    | (bytes[offset + 3] << 24)
  ) >>> 0;
}

function writeU32LE(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function writeU64LE(bytes, offset, value) {
  const lo = value >>> 0;
  const hi = Math.floor(value / 0x100000000) >>> 0;
  writeU32LE(bytes, offset, lo);
  writeU32LE(bytes, offset + 4, hi);
}

function quarterRound(s, a, b, c, d) {
  s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32(s[b] ^ s[c], 7);
}

function chacha20Block(key, counter, nonce) {
  const state = new Uint32Array(16);
  state[0] = 0x61707865;
  state[1] = 0x3320646e;
  state[2] = 0x79622d32;
  state[3] = 0x6b206574;
  for (let i = 0; i < 8; i++) state[4 + i] = readU32LE(key, i * 4);
  state[12] = counter >>> 0;
  state[13] = readU32LE(nonce, 0);
  state[14] = readU32LE(nonce, 4);
  state[15] = readU32LE(nonce, 8);

  const working = new Uint32Array(state);
  for (let i = 0; i < 10; i++) {
    quarterRound(working, 0, 4, 8, 12);
    quarterRound(working, 1, 5, 9, 13);
    quarterRound(working, 2, 6, 10, 14);
    quarterRound(working, 3, 7, 11, 15);
    quarterRound(working, 0, 5, 10, 15);
    quarterRound(working, 1, 6, 11, 12);
    quarterRound(working, 2, 7, 8, 13);
    quarterRound(working, 3, 4, 9, 14);
  }
  const out = new Uint8Array(64);
  for (let i = 0; i < 16; i++) {
    writeU32LE(out, i * 4, (working[i] + state[i]) >>> 0);
  }
  return out;
}

function chacha20Xor(key, counter, nonce, data) {
  const out = new Uint8Array(data.length);
  let ctr = counter >>> 0;
  for (let offset = 0; offset < data.length; offset += 64) {
    const block = chacha20Block(key, ctr, nonce);
    ctr = (ctr + 1) >>> 0;
    const n = Math.min(64, data.length - offset);
    for (let i = 0; i < n; i++) out[offset + i] = data[offset + i] ^ block[i];
  }
  return out;
}

const P1305 = (1n << 130n) - 5n;
const POLY_R_MASK = 0x0ffffffc0ffffffc0ffffffc0fffffffn;

function decodeLittleEndian(bytes, start, len) {
  let n = 0n;
  for (let i = len - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[start + i]);
  return n;
}

function poly1305Mac(oneTimeKey32, msg) {
  const r = decodeLittleEndian(oneTimeKey32, 0, 16) & POLY_R_MASK;
  const s = decodeLittleEndian(oneTimeKey32, 16, 16);
  let acc = 0n;
  for (let offset = 0; offset < msg.length; offset += 16) {
    const chunkLen = Math.min(16, msg.length - offset);
    const n = decodeLittleEndian(msg, offset, chunkLen) | (1n << BigInt(chunkLen * 8));
    acc = ((acc + n) * r) % P1305;
  }
  acc = (acc + s) & ((1n << 128n) - 1n);
  const tag = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    tag[i] = Number((acc >> BigInt(i * 8)) & 0xffn);
  }
  return tag;
}

function buildPoly1305Input(aad, ciphertext) {
  const aadPad = (16 - (aad.length % 16)) % 16;
  const ctPad = (16 - (ciphertext.length % 16)) % 16;
  const buf = new Uint8Array(aad.length + aadPad + ciphertext.length + ctPad + 16);
  let pos = 0;
  buf.set(aad, pos); pos += aad.length + aadPad;
  buf.set(ciphertext, pos); pos += ciphertext.length + ctPad;
  writeU64LE(buf, pos, aad.length);
  writeU64LE(buf, pos + 8, ciphertext.length);
  return buf;
}

function aeadEncryptPureJs(key32, nonce12, plaintext, aad = new Uint8Array(0)) {
  const k = key32 instanceof Uint8Array ? key32 : new Uint8Array(key32);
  const n = nonce12 instanceof Uint8Array ? nonce12 : new Uint8Array(nonce12);
  if (k.length !== 32 || n.length !== 12) {
    throw new Error('ChaCha20-Poly1305 requires 32-byte key and 12-byte nonce');
  }
  const pt = plaintext instanceof Uint8Array ? plaintext : new Uint8Array(Buffer.from(plaintext));
  const ad = aad instanceof Uint8Array ? aad : new Uint8Array(Buffer.from(aad || ''));
  const otk = chacha20Block(k, 0, n).subarray(0, 32);
  const ciphertext = chacha20Xor(k, 1, n, pt);
  const tag = poly1305Mac(otk, buildPoly1305Input(ad, ciphertext));
  const out = new Uint8Array(ciphertext.length + 16);
  out.set(ciphertext, 0);
  out.set(tag, ciphertext.length);
  return out;
}

function aeadDecryptPureJs(key32, nonce12, sealed, aad = new Uint8Array(0)) {
  const k = key32 instanceof Uint8Array ? key32 : new Uint8Array(key32);
  const n = nonce12 instanceof Uint8Array ? nonce12 : new Uint8Array(nonce12);
  if (k.length !== 32 || n.length !== 12) {
    throw new Error('ChaCha20-Poly1305 requires 32-byte key and 12-byte nonce');
  }
  const buf = sealed instanceof Uint8Array ? sealed : new Uint8Array(sealed);
  if (buf.length < 16) throw new Error('Ciphertext too short');
  const ad = aad instanceof Uint8Array ? aad : new Uint8Array(Buffer.from(aad || ''));
  const ciphertext = buf.subarray(0, buf.length - 16);
  const tag = buf.subarray(buf.length - 16);
  const otk = chacha20Block(k, 0, n).subarray(0, 32);
  const expectedTag = poly1305Mac(otk, buildPoly1305Input(ad, ciphertext));
  if (!ctEqual(tag, expectedTag)) {
    throw new Error('Authentication tag mismatch');
  }
  return chacha20Xor(k, 1, n, ciphertext);
}

function aeadEncrypt(key32, nonce12, plaintext, aad = Buffer.alloc(0)) {
  if (!HAS_NATIVE_CHACHA20_POLY1305) {
    return aeadEncryptPureJs(key32, nonce12, plaintext, aad);
  }
  const cipher = crypto.createCipheriv('chacha20-poly1305', Buffer.from(key32), Buffer.from(nonce12), { authTagLength: 16 });
  if (aad && aad.length) cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()]);
  const tag = cipher.getAuthTag();
  return new Uint8Array(Buffer.concat([ct, tag]));
}

function aeadDecrypt(key32, nonce12, sealed, aad = Buffer.alloc(0)) {
  if (!HAS_NATIVE_CHACHA20_POLY1305) {
    return aeadDecryptPureJs(key32, nonce12, sealed, aad);
  }
  const buf = Buffer.from(sealed);
  if (buf.length < 16) throw new Error('Ciphertext too short');
  const ct = buf.subarray(0, buf.length - 16);
  const tag = buf.subarray(buf.length - 16);
  const decipher = crypto.createDecipheriv('chacha20-poly1305', Buffer.from(key32), Buffer.from(nonce12), { authTagLength: 16 });
  if (aad && aad.length) decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return new Uint8Array(pt);
}

function computeHostOwnerHash(hostSecretBytes, hostId, hostPubBytes) {
  return sha256Hex(
    Buffer.concat([
      Buffer.from('shineai-host-owner-v1|', 'utf8'),
      Buffer.from(hostSecretBytes),
      Buffer.from('|' + String(hostId || '') + '|', 'utf8'),
      Buffer.from(hostPubBytes),
    ])
  );
}

function computePairProof(pairSecretBytes, hostPubBytes, devicePubBytes, pairCode) {
  return hmacSha256(
    pairSecretBytes,
    Buffer.concat([
      Buffer.from('shineai-pair-v1|', 'utf8'),
      Buffer.from(hostPubBytes),
      Buffer.from(devicePubBytes),
      Buffer.from('|' + String(pairCode || ''), 'utf8'),
    ])
  );
}

function computeHelloAuth(staticShared, hostId, deviceId, ephPhonePub, nonceP) {
  return hmacSha256(
    staticShared,
    Buffer.concat([
      Buffer.from(`shineai-hello-v1|${hostId}|${deviceId}|`, 'utf8'),
      Buffer.from(ephPhonePub),
      Buffer.from(nonceP),
    ])
  );
}

function deriveSessionKeys({ staticShared, ephemeralShared, hostId, deviceId, nonceP, nonceH, ephPhonePub, ephHostPub }) {
  const prk = hkdfExtract(
    Buffer.concat([Buffer.from(nonceP), Buffer.from(nonceH)]),
    Buffer.concat([Buffer.from(staticShared), Buffer.from(ephemeralShared)])
  );
  const keyHostToPhone = hkdfExpand(prk, `shineai-h2p-v1|${hostId}|${deviceId}`, 32);
  const keyPhoneToHost = hkdfExpand(prk, `shineai-p2h-v1|${hostId}|${deviceId}`, 32);
  const ack = hmacSha256(
    prk,
    Buffer.concat([
      Buffer.from(`shineai-ack-v1|${hostId}|${deviceId}|`, 'utf8'),
      Buffer.from(ephHostPub),
      Buffer.from(nonceH),
      Buffer.from(ephPhonePub),
      Buffer.from(nonceP),
    ])
  );
  return { keyHostToPhone, keyPhoneToHost, ack };
}

function createEncryptedChannel({ sendKey, recvKey, sendDir, recvDir, hostId, deviceId }) {
  let sendSeq = 0;
  let lastRecvSeq = 0;
  return {
    encrypt(payload) {
      sendSeq += 1;
      const aad = Buffer.from(`shineai-frame-v1|${sendDir}|${hostId}|${deviceId}|${sendSeq}`, 'utf8');
      const sealed = aeadEncrypt(sendKey, seqToNonce12(sendSeq), Buffer.from(JSON.stringify(payload), 'utf8'), aad);
      return { seq: sendSeq, ct: toBase64Url(sealed) };
    },
    decrypt(frame) {
      const seq = Number(frame?.seq);
      if (!Number.isSafeInteger(seq) || seq <= lastRecvSeq) {
        throw new Error(`Replay or out-of-order frame seq=${seq} (last=${lastRecvSeq})`);
      }
      const aad = Buffer.from(`shineai-frame-v1|${recvDir}|${hostId}|${deviceId}|${seq}`, 'utf8');
      const pt = aeadDecrypt(recvKey, seqToNonce12(seq), fromBase64Url(frame.ct), aad);
      lastRecvSeq = seq;
      return JSON.parse(Buffer.from(pt).toString('utf8'));
    },
    stats() {
      return { sendSeq, lastRecvSeq };
    },
  };
}

module.exports = {
  HAS_NATIVE_CHACHA20_POLY1305,
  toBase64Url,
  fromBase64Url,
  randomBytes,
  sha256Hex,
  ctEqual,
  generateX25519KeyPair,
  x25519SharedSecret,
  hmacSha256,
  hkdfExtract,
  hkdfExpand,
  seqToNonce12,
  aeadEncrypt,
  aeadDecrypt,
  aeadEncryptPureJs,
  aeadDecryptPureJs,
  computeHostOwnerHash,
  computePairProof,
  computeHelloAuth,
  deriveSessionKeys,
  createEncryptedChannel,
};
