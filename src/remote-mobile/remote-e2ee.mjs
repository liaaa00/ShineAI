// Zero-dependency pure-JS E2EE primitives for ShineAI Mobile Remote.
// Works identically over bare http://<public-ip>, Capacitor https://localhost, and Node.js.
// Implements:
//   - SHA-256 (FIPS 180-4)
//   - HMAC-SHA256 (RFC 2104) & HKDF-SHA256 (RFC 5869)
//   - X25519 (RFC 7748) over GF(2^255 - 19) using BigInt
//   - ChaCha20-Poly1305 AEAD (RFC 8439)
//   - Authenticated forward-secret ShineAI session handshake & encrypted framing

const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder();

export function utf8ToBytes(str) {
  return UTF8_ENC.encode(String(str ?? ''));
}

export function bytesToUtf8(bytes) {
  return UTF8_DEC.decode(bytes);
}

export function concatBytes(...arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

export function ctEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function randomBytes(length) {
  const out = new Uint8Array(length);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  throw new Error('CSPRNG unavailable (crypto.getRandomValues missing)');
}

export function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = typeof btoa === 'function'
    ? btoa(bin)
    : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(str) {
  const clean = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 ? '='.repeat(4 - (clean.length % 4)) : '';
  if (typeof atob === 'function') {
    const bin = atob(clean + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(clean + pad, 'base64'));
}

export function toHex(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}

export function fromHex(hex) {
  const clean = String(hex || '').replace(/\s+/g, '');
  if (clean.length % 2 !== 0) throw new Error('Invalid hex length');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// ==================== SHA-256 (FIPS 180-4) ====================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_IV = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

export function sha256(data) {
  const input = data instanceof Uint8Array ? data : utf8ToBytes(data);
  const bitLenHi = Math.floor((input.length * 8) / 0x100000000);
  const bitLenLo = (input.length * 8) >>> 0;
  const paddedLen = (((input.length + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(paddedLen);
  buf.set(input);
  buf[input.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const H = new Uint32Array(SHA256_IV);
  const W = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const w15 = W[i - 15];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const w2 = W[i - 2];
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let a = H[0], b = H[1], c = H[2], d = H[3];
    let e = H[4], f = H[5], g = H[6], h = H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, H[i], false);
  return out;
}

export function hmacSha256(key, data) {
  const k0 = key instanceof Uint8Array ? key : utf8ToBytes(key);
  const msg = data instanceof Uint8Array ? data : utf8ToBytes(data);
  const blockKey = new Uint8Array(64);
  if (k0.length > 64) blockKey.set(sha256(k0));
  else blockKey.set(k0);
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    ipad[i] = blockKey[i] ^ 0x36;
    opad[i] = blockKey[i] ^ 0x5c;
  }
  return sha256(concatBytes(opad, sha256(concatBytes(ipad, msg))));
}

export function hkdfExtract(salt, ikm) {
  const s = salt && salt.length ? salt : new Uint8Array(32);
  return hmacSha256(s, ikm);
}

export function hkdfExpand(prk, info, length = 32) {
  const infoBytes = info instanceof Uint8Array ? info : utf8ToBytes(info);
  const n = Math.ceil(length / 32);
  if (n > 255) throw new Error('HKDF length too large');
  const out = new Uint8Array(n * 32);
  let prev = new Uint8Array(0);
  for (let i = 1; i <= n; i++) {
    prev = hmacSha256(prk, concatBytes(prev, infoBytes, new Uint8Array([i])));
    out.set(prev, (i - 1) * 32);
  }
  return out.subarray(0, length);
}

export function hkdfSha256(ikm, salt, info, length = 32) {
  return hkdfExpand(hkdfExtract(salt, ikm), info, length);
}

// ==================== X25519 (RFC 7748) ====================

const P25519 = (1n << 255n) - 19n;
const A24 = 121665n;
const X25519_BASEPOINT = new Uint8Array(32);
X25519_BASEPOINT[0] = 9;

function modP(n) {
  const r = n % P25519;
  return r >= 0n ? r : r + P25519;
}

function powModP(base, exp) {
  let result = 1n;
  let b = modP(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P25519;
    b = (b * b) % P25519;
    e >>= 1n;
  }
  return result;
}

function decodeLittleEndian256(bytes) {
  let n = 0n;
  for (let i = 31; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

function encodeLittleEndian256(n) {
  const out = new Uint8Array(32);
  let v = modP(n);
  for (let i = 0; i < 32; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function x25519ScalarMult(scalarBytes, uBytes) {
  if (scalarBytes.length !== 32 || uBytes.length !== 32) {
    throw new Error('X25519 requires 32-byte scalar and 32-byte u-coordinate');
  }
  const kBytes = new Uint8Array(scalarBytes);
  kBytes[0] &= 248;
  kBytes[31] &= 127;
  kBytes[31] |= 64;
  const k = decodeLittleEndian256(kBytes);

  const uMasked = new Uint8Array(uBytes);
  uMasked[31] &= 127;
  const x1 = decodeLittleEndian256(uMasked) % P25519;

  let x2 = 1n;
  let z2 = 0n;
  let x3 = x1;
  let z3 = 1n;
  let swap = 0n;

  for (let t = 254n; t >= 0n; t--) {
    const kt = (k >> t) & 1n;
    swap ^= kt;
    if (swap) {
      let tmp = x2; x2 = x3; x3 = tmp;
      tmp = z2; z2 = z3; z3 = tmp;
    }
    swap = kt;

    const A = modP(x2 + z2);
    const AA = modP(A * A);
    const B = modP(x2 - z2);
    const BB = modP(B * B);
    const E = modP(AA - BB);
    const C = modP(x3 + z3);
    const D = modP(x3 - z3);
    const DA = modP(D * A);
    const CB = modP(C * B);
    const daPlusCb = modP(DA + CB);
    const daMinusCb = modP(DA - CB);
    x3 = modP(daPlusCb * daPlusCb);
    z3 = modP(x1 * modP(daMinusCb * daMinusCb));
    x2 = modP(AA * BB);
    z2 = modP(E * modP(AA + modP(A24 * E)));
  }
  if (swap) {
    let tmp = x2; x2 = x3; x3 = tmp;
    tmp = z2; z2 = z3; z3 = tmp;
  }
  const invZ2 = powModP(z2, P25519 - 2n);
  return encodeLittleEndian256(modP(x2 * invZ2));
}

export function generateX25519KeyPair() {
  const privateKey = randomBytes(32);
  const publicKey = x25519ScalarMult(privateKey, X25519_BASEPOINT);
  return { privateKey, publicKey };
}

export function x25519SharedSecret(privateKey, peerPublicKey) {
  const secret = x25519ScalarMult(privateKey, peerPublicKey);
  let zero = 0;
  for (let i = 0; i < 32; i++) zero |= secret[i];
  if (zero === 0) throw new Error('Invalid X25519 peer public key (low-order point)');
  return secret;
}

// ==================== ChaCha20-Poly1305 (RFC 8439) ====================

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

export function chacha20Block(key, counter, nonce) {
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

export function chacha20Xor(key, counter, nonce, data) {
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

export function poly1305Mac(oneTimeKey32, msg) {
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

export function aeadEncrypt(key32, nonce12, plaintext, aad = new Uint8Array(0)) {
  if (key32.length !== 32 || nonce12.length !== 12) {
    throw new Error('ChaCha20-Poly1305 requires 32-byte key and 12-byte nonce');
  }
  const pt = plaintext instanceof Uint8Array ? plaintext : utf8ToBytes(plaintext);
  const ad = aad instanceof Uint8Array ? aad : utf8ToBytes(aad);
  const otk = chacha20Block(key32, 0, nonce12).subarray(0, 32);
  const ciphertext = chacha20Xor(key32, 1, nonce12, pt);
  const tag = poly1305Mac(otk, buildPoly1305Input(ad, ciphertext));
  return concatBytes(ciphertext, tag);
}

export function aeadDecrypt(key32, nonce12, sealed, aad = new Uint8Array(0)) {
  if (key32.length !== 32 || nonce12.length !== 12) {
    throw new Error('ChaCha20-Poly1305 requires 32-byte key and 12-byte nonce');
  }
  if (!(sealed instanceof Uint8Array) || sealed.length < 16) {
    throw new Error('Ciphertext too short');
  }
  const ad = aad instanceof Uint8Array ? aad : utf8ToBytes(aad);
  const ciphertext = sealed.subarray(0, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  const otk = chacha20Block(key32, 0, nonce12).subarray(0, 32);
  const expectedTag = poly1305Mac(otk, buildPoly1305Input(ad, ciphertext));
  if (!ctEqual(tag, expectedTag)) {
    throw new Error('Authentication tag mismatch');
  }
  return chacha20Xor(key32, 1, nonce12, ciphertext);
}

// ==================== ShineAI E2EE Session Framing ====================

export function seqToNonce12(seq) {
  if (!Number.isSafeInteger(seq) || seq <= 0) throw new Error('Invalid frame sequence number');
  const nonce = new Uint8Array(12);
  writeU64LE(nonce, 4, seq);
  return nonce;
}

export function computePairProof(pairSecretBytes, hostPubBytes, devicePubBytes, pairCode) {
  return hmacSha256(
    pairSecretBytes,
    concatBytes(utf8ToBytes('shineai-pair-v1|'), hostPubBytes, devicePubBytes, utf8ToBytes('|' + String(pairCode || '')))
  );
}

export function computeHelloAuth(staticShared, hostId, deviceId, ephPhonePub, nonceP) {
  return hmacSha256(
    staticShared,
    concatBytes(utf8ToBytes(`shineai-hello-v1|${hostId}|${deviceId}|`), ephPhonePub, nonceP)
  );
}

export function deriveSessionKeys({ staticShared, ephemeralShared, hostId, deviceId, nonceP, nonceH, ephPhonePub, ephHostPub }) {
  const prk = hkdfExtract(concatBytes(nonceP, nonceH), concatBytes(staticShared, ephemeralShared));
  const keyHostToPhone = hkdfExpand(prk, `shineai-h2p-v1|${hostId}|${deviceId}`, 32);
  const keyPhoneToHost = hkdfExpand(prk, `shineai-p2h-v1|${hostId}|${deviceId}`, 32);
  const ack = hmacSha256(
    prk,
    concatBytes(utf8ToBytes(`shineai-ack-v1|${hostId}|${deviceId}|`), ephHostPub, nonceH, ephPhonePub, nonceP)
  );
  return { keyHostToPhone, keyPhoneToHost, ack };
}

export function createEncryptedChannel({ sendKey, recvKey, sendDir, recvDir, hostId, deviceId }) {
  let sendSeq = 0;
  let lastRecvSeq = 0;
  return {
    encrypt(payload) {
      sendSeq += 1;
      const aad = utf8ToBytes(`shineai-frame-v1|${sendDir}|${hostId}|${deviceId}|${sendSeq}`);
      const sealed = aeadEncrypt(sendKey, seqToNonce12(sendSeq), utf8ToBytes(JSON.stringify(payload)), aad);
      return { seq: sendSeq, ct: toBase64Url(sealed) };
    },
    decrypt(frame) {
      const seq = Number(frame?.seq);
      if (!Number.isSafeInteger(seq) || seq <= lastRecvSeq) {
        throw new Error(`Replay or out-of-order frame seq=${seq} (last=${lastRecvSeq})`);
      }
      const aad = utf8ToBytes(`shineai-frame-v1|${recvDir}|${hostId}|${deviceId}|${seq}`);
      const pt = aeadDecrypt(recvKey, seqToNonce12(seq), fromBase64Url(frame.ct), aad);
      lastRecvSeq = seq;
      return JSON.parse(bytesToUtf8(pt));
    },
    stats() {
      return { sendSeq, lastRecvSeq };
    },
  };
}
