// Push a verified Windows x64 installer from GitHub Release (or local file)
// to the ShineAI domestic update mirror via authenticated streaming PUT + finalize.
//
// Usage (in GitHub Actions publish job or admin CLI):
//   SHINEAI_MIRROR_URL=http://192.144.191.108:18765 \
//   SHINEAI_MIRROR_UPLOAD_TOKEN=<secret> \
//   RELEASE_TAG=v1.0.19-local.20261228.r29 \
//   node scripts/push-mirror-release.mjs

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { execFileSync } from 'node:child_process';

const mirrorBase = String(process.env.SHINEAI_MIRROR_URL || 'http://192.144.191.108:18765').trim().replace(/\/+$/, '');
const uploadToken = String(process.env.SHINEAI_MIRROR_UPLOAD_TOKEN || '').trim();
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

const workDir = path.resolve('artifacts/mirror-push');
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

function streamPut(targetUrl, filePath, token) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const transport = parsed.protocol === 'https:' ? https : http;
    const size = fs.statSync(filePath).size;
    const req = transport.request(parsed, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'Content-Length': size,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(JSON.parse(text));
        else reject(new Error(`Mirror PUT failed (${res.statusCode}): ${text.slice(0, 300)}`));
      });
    });
    req.setTimeout(30 * 60 * 1000, () => req.destroy(new Error('Mirror upload timed out')));
    req.on('error', reject);
    const stream = fs.createReadStream(filePath);
    stream.on('error', (err) => { req.destroy(err); reject(err); });
    stream.pipe(req);
  });
}

const uploadUrl = `${mirrorBase}/updates/upload/${encodeURIComponent(tag)}/${encodeURIComponent(exeAsset.name)}`;
console.log(`[push-mirror] Streaming ${exeAsset.name} (${(exeAsset.size / 1048576).toFixed(1)} MB) -> ${mirrorBase}...`);
const t0 = Date.now();
const putRes = await streamPut(uploadUrl, exeFile, uploadToken);
const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`[push-mirror] Upload finished in ${secs}s (sha256=${putRes.sha256})`);
if (putRes.sha256 !== expectedSha) {
  throw new Error(`Uploaded SHA-256 mismatch: expected ${expectedSha}, mirror reported ${putRes.sha256}`);
}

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
