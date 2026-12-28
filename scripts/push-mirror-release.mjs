// Push a verified Windows x64 installer from GitHub Release (or local file)
// to the ShineAI domestic update mirror using parallel verified 4MB chunks + finalize.
//
// Usage (in GitHub Actions publish job or admin CLI):
//   SHINEAI_MIRROR_URL=http://192.144.191.108:18765 \
//   SHINEAI_MIRROR_UPLOAD_TOKEN=<secret> \
//   RELEASE_TAG=v1.0.19-local.20261228.r29 \
//   node scripts/push-mirror-release.mjs

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { execFileSync } from 'node:child_process';

const mirrorBase = String(process.env.SHINEAI_MIRROR_URL || 'http://192.144.191.108:18765').trim().replace(/\/+$/, '');
const uploadToken = String(process.env.SHINEAI_MIRROR_UPLOAD_TOKEN || '').trim();
const chunkSize = Math.max(512 * 1024, Math.min(8 * 1024 * 1024, Number(process.env.MIRROR_CHUNK_BYTES || 4 * 1024 * 1024)));
const concurrency = Math.max(1, Math.min(24, Number(process.env.MIRROR_PUSH_CONCURRENCY || 16)));
const maxChunkRetries = Math.max(1, Number(process.env.MIRROR_CHUNK_RETRIES || 8));
let tag = String(process.env.RELEASE_TAG || '').trim();

if (!uploadToken) {
  console.log('[push-mirror] SHINEAI_MIRROR_UPLOAD_TOKEN not set; skipping mirror upload.');
  process.exit(0);
}
if (!tag) {
  const list = JSON.parse(
    execFileSync('gh', ['release', 'list', '--limit', '15', '--json', 'tagName,isDraft,publishedAt'], { encoding: 'utf8' })
  );
  const latest = (list || []).find((r) => !r.isDraft && r.publishedAt && /^v\d+\.\d+\.\d+(?:-[A-Za-z0-9._-]+)?$/.test(r.tagName || ''));
  if (!latest) throw new Error('No published release found to mirror');
  tag = latest.tagName;
  console.log(`[push-mirror] Auto-selected latest published release: ${tag}`);
}
if (!/^v\d+\.\d+\.\d+(?:-[A-Za-z0-9._-]+)?$/.test(tag)) {
  throw new Error(`Invalid or missing RELEASE_TAG: ${tag}`);
}

const release = JSON.parse(
  execFileSync('gh', ['release', 'view', tag, '--json', 'tagName,publishedAt,isPrerelease,body,assets'], { encoding: 'utf8' })
);
const exeAsset = (release.assets || []).find((a) => /^ShineAI-\d+\.\d+\.\d+-windows-x64-setup\.exe$/.test(a.name || ''));
const shaAsset = exeAsset && (release.assets || []).find((a) => a.name === `${exeAsset.name}.sha256`);
if (!exeAsset || !shaAsset) {
  throw new Error(`Windows installer or .sha256 not found in release ${tag}`);
}

const workDir = path.resolve(process.env.MIRROR_WORK_DIR || 'artifacts/mirror-push');
fs.mkdirSync(workDir, { recursive: true });
const exeFile = path.join(workDir, exeAsset.name);
const shaFile = path.join(workDir, shaAsset.name);

if (!fs.existsSync(exeFile) || fs.statSync(exeFile).size !== exeAsset.size) {
  console.log(`[push-mirror] Downloading ${exeAsset.name} (${exeAsset.size} bytes) from GitHub Release ${tag}...`);
  execFileSync('gh', ['release', 'download', tag, '--pattern', exeAsset.name, '--pattern', shaAsset.name, '--dir', workDir, '--clobber'], { stdio: 'inherit' });
} else if (!fs.existsSync(shaFile)) {
  execFileSync('gh', ['release', 'download', tag, '--pattern', shaAsset.name, '--dir', workDir, '--clobber'], { stdio: 'inherit' });
}

const expectedSha = fs.readFileSync(shaFile, 'utf8').trim().split(/\s+/)[0].toLowerCase();
if (!/^[a-f0-9]{64}$/.test(expectedSha)) throw new Error('Malformed .sha256 file');

async function hashFile(filePath) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

const localSha = await hashFile(exeFile);
if (localSha !== expectedSha) {
  throw new Error(`Local SHA-256 mismatch before push: expected ${expectedSha}, got ${localSha}`);
}

const parsedBase = new URL(mirrorBase);
const isHttps = parsedBase.protocol === 'https:';
const transport = isHttps ? https : http;
const agent = new transport.Agent({ keepAlive: true, maxSockets: concurrency });

function putChunk(targetUrl, buf, chunkSha, token) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const req = transport.request(parsed, {
      method: 'PUT',
      agent,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'Content-Length': buf.length,
        'X-Chunk-Sha256': chunkSha,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(JSON.parse(text));
        else reject(new Error(`Chunk PUT failed (${res.statusCode}): ${text.slice(0, 200)}`));
      });
    });
    req.setTimeout(120 * 1000, () => req.destroy(new Error('Chunk upload timed out')));
    req.on('error', reject);
    req.end(buf);
  });
}

const totalSize = fs.statSync(exeFile).size;
const offsets = [];
for (let off = 0; off < totalSize; off += chunkSize) offsets.push(off);

console.log(
  `[push-mirror] Uploading ${exeAsset.name} (${(totalSize / 1048576).toFixed(1)} MB) in ${offsets.length} chunks `
  + `(chunk=${(chunkSize / 1048576).toFixed(1)}MB, concurrency=${concurrency}) -> ${mirrorBase}...`
);

const t0 = Date.now();
const handle = await fsp.open(exeFile, 'r');
let nextIndex = 0;
let completedBytes = 0;
let lastPctBucket = 0;

async function uploadSlice(offset) {
  const length = Math.min(chunkSize, totalSize - offset);
  const buf = Buffer.allocUnsafe(length);
  let readTotal = 0;
  while (readTotal < length) {
    const r = await handle.read(buf, readTotal, length - readTotal, offset + readTotal);
    if (r.bytesRead === 0) throw new Error(`Unexpected EOF reading offset ${offset}`);
    readTotal += r.bytesRead;
  }
  const chunkSha = crypto.createHash('sha256').update(buf).digest('hex');
  const url = `${mirrorBase}/updates/chunk/${encodeURIComponent(tag)}/${encodeURIComponent(exeAsset.name)}?offset=${offset}&total=${totalSize}`;
  for (let attempt = 1; attempt <= maxChunkRetries; attempt += 1) {
    try {
      const res = await putChunk(url, buf, chunkSha, uploadToken);
      if (res.sha256 !== chunkSha) throw new Error('Server chunk sha256 mismatch');
      completedBytes += length;
      const pct = Math.floor((completedBytes / totalSize) * 100);
      const bucket = Math.floor(pct / 10);
      if (bucket > lastPctBucket || completedBytes === totalSize) {
        lastPctBucket = bucket;
        const elapsed = Math.max(0.1, (Date.now() - t0) / 1000);
        const kbps = (completedBytes / 1024 / elapsed).toFixed(0);
        console.log(`[push-mirror] ${pct}% (${(completedBytes / 1048576).toFixed(1)}/${(totalSize / 1048576).toFixed(1)} MB) @ ${kbps} KB/s`);
      }
      return;
    } catch (err) {
      if (attempt >= maxChunkRetries) throw err;
      await new Promise((r) => setTimeout(r, Math.min(8000, attempt * 1500)));
    }
  }
}

try {
  const workers = Array.from({ length: Math.min(concurrency, offsets.length) }, async () => {
    for (;;) {
      const idx = nextIndex++;
      if (idx >= offsets.length) return;
      await uploadSlice(offsets[idx]);
    }
  });
  await Promise.all(workers);
} finally {
  await handle.close();
  agent.destroy();
}

const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`[push-mirror] All chunks uploaded in ${secs}s (${(totalSize / 1024 / Math.max(0.1, Number(secs))).toFixed(0)} KB/s avg). Finalizing & signing...`);

const finRes = await fetch(`${mirrorBase}/updates/finalize`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${uploadToken}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    tag,
    name: exeAsset.name,
    sha256: expectedSha,
    publishedAt: release.publishedAt,
    prerelease: Boolean(release.isPrerelease),
    notes: typeof release.body === 'string' ? release.body : '',
  }),
});
const finText = await finRes.text();
if (!finRes.ok) {
  throw new Error(`Mirror finalize failed (${finRes.status}): ${finText.slice(0, 300)}`);
}
console.log(`[push-mirror] Finalized & Ed25519-signed on mirror: ${finText}`);
