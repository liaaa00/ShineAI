// ShineAI Self-Hosted Domestic Update Mirror (zero external dependencies, Node 20+)
//
// Security & reliability guarantees:
//   - Pulls published Windows x64 installers from GitHub Releases over HTTPS with
//     allowlisted GitHub hosts only, HTTP Range resumable downloads, and full
//     SHA-256 verification against the release's `.sha256` file and asset digest.
//   - Never publishes a release into `/updates/releases.json` until the local file
//     is 100% downloaded, SHA-256 verified, and atomically moved into place.
//   - Signs the canonical JSON payload with an Ed25519 private key stored outside
//     the served directory so desktop clients can verify authenticity even over
//     bare public-IP HTTP (`http://<IP>:<PORT>/updates/...`).
//   - Serves `/updates/download/<tag>/<filename>` with strict allowlist path checks,
//     symlink rejection, and RFC 9110 `Range` (`206 Partial Content`) streaming.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_REPO = 'liaaa00/ShineAI';
const GITHUB_ALLOWED_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);
const TAG_RE = /^v\d+\.\d+\.\d+(?:-[A-Za-z0-9._-]+)?$/;
const ASSET_NAME_RE = /^ShineAI-(\d+\.\d+\.\d+)-windows-x64-setup\.exe$/;
const SERVABLE_FILE_RE = /^ShineAI-\d+\.\d+\.\d+-(?:windows-x64-setup\.exe|macos-arm64\.dmg|macos-arm64\.zip|macos-x64\.zip)(?:\.sha256)?$/;
const MAX_PACKAGE_BYTES = 4 * 1024 ** 3;
const DEFAULT_SYNC_INTERVAL_MS = 15 * 60 * 1000;
const DEFAULT_CHUNK_TIMEOUT_MS = 60 * 1000;
const DEFAULT_MAX_DOWNLOAD_ATTEMPTS = 20;

function safeTokenEqual(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (!b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function versionParts(value) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value || '')) return null;
  const parts = value.split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

export function compareVersions(a, b) {
  const aa = versionParts(a);
  const bb = versionParts(b);
  if (!aa || !bb) throw new Error('Invalid semantic version');
  for (let i = 0; i < 3; i += 1) {
    if (aa[i] !== bb[i]) return aa[i] > bb[i] ? 1 : -1;
  }
  return 0;
}

export function parseChecksum(text, filename) {
  const match = /^([a-f0-9]{64})[ \t]+\*?([^\r\n]+)\r?\n?$/i.exec(String(text || ''));
  if (!match || match[2] !== filename) {
    throw new Error(`Checksum mismatch or malformed .sha256 for ${filename}`);
  }
  return match[1].toLowerCase();
}

export async function hashFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

export function signManifestEnvelope(manifestObj, privateKeyPem) {
  const payload = JSON.stringify(manifestObj);
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKeyPem).toString('base64');
  return JSON.stringify({
    version: 1,
    algorithm: 'ed25519',
    payload,
    signature: sig,
  }, null, 2) + '\n';
}

export function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return { invalid: true };
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { invalid: true };
  let start;
  let end;
  if (!startStr) {
    const suffixLen = Number(endStr);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr ? Number(endStr) : totalSize - 1;
  }
  if (
    !Number.isSafeInteger(start)
    || !Number.isSafeInteger(end)
    || start < 0
    || start >= totalSize
    || end < start
  ) {
    return { invalid: true };
  }
  end = Math.min(end, totalSize - 1);
  return { start, end, length: end - start + 1 };
}

function validateGithubAssetUrl(value, repo, name) {
  const url = new URL(value);
  const prefix = `/${repo}/releases/download/`;
  if (
    url.protocol !== 'https:'
    || url.hostname !== 'github.com'
    || url.username
    || url.password
    || url.port
    || url.search
    || url.hash
    || !url.pathname.startsWith(prefix)
  ) {
    throw new Error(`Untrusted GitHub asset URL: ${value}`);
  }
  const parts = url.pathname.slice(prefix.length).split('/');
  if (parts.length !== 2 || decodeURIComponent(parts[1]) !== name) {
    throw new Error(`Unexpected GitHub asset path: ${value}`);
  }
  return url.href;
}

export function pickLatestGithubRelease(releases, repo = DEFAULT_REPO) {
  if (!Array.isArray(releases)) throw new Error('GitHub releases response is not an array');
  const candidates = [];
  for (const release of releases) {
    if (release?.draft || !release?.published_at || !Array.isArray(release?.assets)) continue;
    const tag = String(release.tag_name || '').trim();
    if (!TAG_RE.test(tag)) continue;
    if (release.prerelease && !/^v\d+\.\d+\.\d+-local\./.test(tag)) continue;
    for (const asset of release.assets) {
      const match = ASSET_NAME_RE.exec(asset?.name || '');
      if (!match || !versionParts(match[1])) continue;
      const checksumAsset = release.assets.find((a) => a?.name === `${asset.name}.sha256`);
      if (
        !checksumAsset
        || asset.state !== 'uploaded'
        || checksumAsset.state !== 'uploaded'
        || !Number.isSafeInteger(asset.size)
        || asset.size <= 0
        || asset.size > MAX_PACKAGE_BYTES
        || checksumAsset.size > 2048
      ) {
        continue;
      }
      const url = validateGithubAssetUrl(asset.browser_download_url, repo, asset.name);
      const checksumUrl = validateGithubAssetUrl(checksumAsset.browser_download_url, repo, checksumAsset.name);
      candidates.push({
        version: match[1],
        tag,
        name: asset.name,
        size: asset.size,
        url,
        checksumUrl,
        digest: /^sha256:[a-f0-9]{64}$/i.test(asset.digest || '') ? asset.digest.slice(7).toLowerCase() : null,
        notes: typeof release.body === 'string' ? release.body.slice(0, 12000) : '',
        publishedAt: String(release.published_at),
        prerelease: Boolean(release.prerelease),
      });
    }
  }
  candidates.sort(
    (a, b) => compareVersions(b.version, a.version) || String(b.publishedAt).localeCompare(String(a.publishedAt))
  );
  return candidates[0] || null;
}

function parseContentRange(header, expectedStart, expectedTotal) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(String(header || '').trim());
  if (!match) return false;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  return start === expectedStart && end === expectedTotal - 1 && total === expectedTotal;
}

async function atomicWriteFile(filePath, content) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, content, 'utf8');
  await fsp.rename(tmp, filePath);
}

export function createUpdateMirror({
  enabled = String(process.env.UPDATES_MIRROR_ENABLED || '').trim() === '1',
  autoPull = String(process.env.UPDATES_AUTO_PULL || '').trim() === '1',
  updatesDir = process.env.UPDATES_DIR || path.join(__dirname, 'updates'),
  signingKeyPath = process.env.UPDATES_SIGNING_KEY || path.join(__dirname, 'keys', 'update-signing.pem'),
  uploadToken = process.env.UPDATES_UPLOAD_TOKEN || '',
  repo = process.env.UPDATES_REPO || DEFAULT_REPO,
  syncIntervalMs = Number(process.env.UPDATES_SYNC_INTERVAL_MS || DEFAULT_SYNC_INTERVAL_MS),
  keepVersions = Math.max(1, Number(process.env.UPDATES_KEEP_VERSIONS || 2)),
  githubToken = process.env.UPDATES_SYNC_TOKEN || process.env.GITHUB_TOKEN || '',
  chunkTimeoutMs = DEFAULT_CHUNK_TIMEOUT_MS,
  maxDownloadAttempts = DEFAULT_MAX_DOWNLOAD_ATTEMPTS,
  retryDelayMs = 3000,
  fetchImpl = globalThis.fetch,
  logger = console,
} = {}) {
  const rootDir = path.resolve(updatesDir);
  const filesDir = path.join(rootDir, 'files');
  const partialDir = path.join(rootDir, 'partial');
  const manifestFile = path.join(rootDir, 'releases.json');
  const effectiveUploadToken = String(uploadToken || '').trim();

  const state = {
    enabled: Boolean(enabled),
    ready: false,
    latestVersion: null,
    latestTag: null,
    syncing: false,
    progressPct: 0,
    receivedBytes: 0,
    totalBytes: 0,
    lastSyncAt: null,
    lastError: null,
  };

  let initialTimer = null;
  let intervalTimer = null;
  let activeSyncPromise = null;
  let stopped = false;

  function loadSigningKey() {
    if (!signingKeyPath || !fs.existsSync(signingKeyPath)) {
      throw new Error(`Update signing key not found at ${signingKeyPath}`);
    }
    return fs.readFileSync(signingKeyPath, 'utf8');
  }

  function refreshReadyFromDisk() {
    try {
      if (!fs.existsSync(manifestFile)) return false;
      const envelope = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      const parsed = JSON.parse(String(envelope?.payload || '{}'));
      const latest = Array.isArray(parsed?.releases) ? parsed.releases[0] : null;
      if (latest?.version && latest?.tag_name) {
        state.ready = true;
        state.latestVersion = latest.version;
        state.latestTag = latest.tag_name;
        return true;
      }
    } catch {}
    return false;
  }

  refreshReadyFromDisk();

  async function githubFetch(url, signal, extraHeaders = null) {
    let current = url;
    for (let redirects = 0; redirects < 6; redirects += 1) {
      const target = new URL(current);
      if (
        target.protocol !== 'https:'
        || target.username
        || target.password
        || target.port
        || !GITHUB_ALLOWED_HOSTS.has(target.hostname)
      ) {
        throw new Error(`Refusing untrusted redirect host: ${target.href}`);
      }
      const headers = {
        'User-Agent': 'ShineAI-Update-Mirror',
        Accept: target.hostname === 'api.github.com'
          ? 'application/vnd.github+json'
          : 'application/octet-stream',
        ...(target.hostname === 'api.github.com' && githubToken
          ? { Authorization: `Bearer ${githubToken}` }
          : {}),
        ...(extraHeaders && target.hostname !== 'api.github.com' ? extraHeaders : {}),
      };
      const res = await fetchImpl(target.href, { signal, redirect: 'manual', headers });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location');
        await res.body?.cancel?.().catch(() => {});
        if (!loc) throw new Error('Empty redirect from GitHub');
        current = new URL(loc, target).href;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        throw new Error(`GitHub HTTP ${res.status} for ${target.hostname}${target.pathname}`);
      }
      return res;
    }
    throw new Error('Too many GitHub redirects');
  }

  async function fetchText(url, maxBytes) {
    const res = await githubFetch(url, AbortSignal.timeout(30_000));
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > maxBytes) throw new Error('GitHub text response exceeded limit');
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function downloadVerifiedInstaller(candidate, expectedChecksum) {
    await fsp.mkdir(partialDir, { recursive: true });
    const partPath = path.join(partialDir, `${candidate.name}.${expectedChecksum.slice(0, 12)}.part`);
    let received = 0;
    try {
      const st = await fsp.lstat(partPath);
      if (st.isFile() && !st.isSymbolicLink() && st.size > 0 && st.size <= candidate.size) {
        received = st.size;
      } else {
        await fsp.rm(partPath, { force: true }).catch(() => {});
      }
    } catch {}

    state.totalBytes = candidate.size;
    state.receivedBytes = received;
    state.progressPct = candidate.size > 0 ? Math.round((received / candidate.size) * 1000) / 10 : 0;

    for (let attempt = 1; attempt <= maxDownloadAttempts && received < candidate.size && !stopped; attempt += 1) {
      const controller = new AbortController();
      let timer = null;
      let handle = null;
      const resetTimeout = () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), chunkTimeoutMs);
        timer.unref?.();
      };
      try {
        resetTimeout();
        const wantResume = received > 0;
        const res = await githubFetch(
          candidate.url,
          controller.signal,
          wantResume ? { Range: `bytes=${received}-` } : null
        );
        let writeOffset = 0;
        if (wantResume && res.status === 206) {
          if (!parseContentRange(res.headers.get('content-range'), received, candidate.size)) {
            await res.body?.cancel?.().catch(() => {});
            throw new Error('Invalid Content-Range header during mirror sync');
          }
          writeOffset = received;
          handle = await fsp.open(partPath, 'r+');
        } else {
          const contentLength = res.headers.get('content-length');
          if (contentLength && Number(contentLength) !== candidate.size) {
            await res.body?.cancel?.().catch(() => {});
            throw new Error(`Unexpected Content-Length ${contentLength} (expected ${candidate.size})`);
          }
          received = 0;
          writeOffset = 0;
          handle = await fsp.open(partPath, 'w');
        }

        for await (const chunk of res.body) {
          if (stopped) {
            controller.abort();
            throw new Error('Mirror sync stopped');
          }
          resetTimeout();
          if (received + chunk.length > candidate.size) {
            throw new Error('Downloaded bytes exceeded expected installer size');
          }
          let chunkOffset = 0;
          while (chunkOffset < chunk.length) {
            const written = await handle.write(chunk, chunkOffset, chunk.length - chunkOffset, writeOffset);
            chunkOffset += written.bytesWritten;
            writeOffset += written.bytesWritten;
          }
          received = writeOffset;
          state.receivedBytes = received;
          state.progressPct = Math.round((received / candidate.size) * 1000) / 10;
        }
        clearTimeout(timer);
        await handle.close();
        handle = null;
        if (received < candidate.size) {
          throw new Error(`Connection closed early at ${received}/${candidate.size}`);
        }
      } catch (err) {
        clearTimeout(timer);
        controller.abort();
        await handle?.close?.().catch(() => {});
        logger?.warn?.(`[update-mirror] sync attempt ${attempt}/${maxDownloadAttempts} interrupted (${received}/${candidate.size}): ${err?.message || err}`);
        if (stopped || attempt >= maxDownloadAttempts) throw err;
        const waitMs = Math.min(15_000, retryDelayMs * attempt);
        if (waitMs > 0) await new Promise((resolve) => { const t = setTimeout(resolve, waitMs); t.unref?.(); });
      }
    }

    if (received !== candidate.size) {
      throw new Error(`Incomplete download (${received}/${candidate.size})`);
    }
    const actualHash = await hashFileSha256(partPath);
    if (actualHash !== expectedChecksum) {
      await fsp.rm(partPath, { force: true }).catch(() => {});
      throw new Error(`SHA-256 verification failed: expected ${expectedChecksum}, got ${actualHash}`);
    }
    return partPath;
  }

  async function rebuildSignedManifest() {
    const privateKeyPem = loadSigningKey();
    await fsp.mkdir(filesDir, { recursive: true });
    const entries = await fsp.readdir(filesDir, { withFileTypes: true }).catch(() => []);
    const records = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !TAG_RE.test(entry.name)) continue;
      const tagDir = path.join(filesDir, entry.name);
      const metaPath = path.join(tagDir, 'meta.json');
      try {
        const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
        const exePath = path.join(tagDir, meta.name);
        const shaPath = path.join(tagDir, `${meta.name}.sha256`);
        const exeStat = await fsp.lstat(exePath);
        const shaStat = await fsp.lstat(shaPath);
        if (!exeStat.isFile() || exeStat.isSymbolicLink() || exeStat.size !== meta.size) continue;
        if (!shaStat.isFile() || shaStat.isSymbolicLink()) continue;
        records.push({ ...meta, checksumSize: shaStat.size });
      } catch {}
    }

    records.sort(
      (a, b) => compareVersions(b.version, a.version) || String(b.publishedAt).localeCompare(String(a.publishedAt))
    );

    // Prune older cached tags beyond keepVersions
    const keepTags = new Set(records.slice(0, keepVersions).map((r) => r.tag));
    for (const entry of entries) {
      if (entry.isDirectory() && !keepTags.has(entry.name)) {
        await fsp.rm(path.join(filesDir, entry.name), { recursive: true, force: true }).catch(() => {});
      }
    }
    const kept = records.slice(0, keepVersions);
    const manifestObj = {
      schemaVersion: 1,
      repo,
      generatedAt: new Date().toISOString(),
      releases: kept.map((r) => ({
        version: r.version,
        tag_name: r.tag,
        published_at: r.publishedAt,
        prerelease: Boolean(r.prerelease),
        draft: false,
        body: r.notes || '',
        assets: [
          {
            name: r.name,
            size: r.size,
            state: 'uploaded',
            digest: `sha256:${r.sha256}`,
            download_path: `/updates/download/${r.tag}/${r.name}`,
          },
          {
            name: `${r.name}.sha256`,
            size: r.checksumSize,
            state: 'uploaded',
            download_path: `/updates/download/${r.tag}/${r.name}.sha256`,
          },
        ],
      })),
    };

    const envelope = signManifestEnvelope(manifestObj, privateKeyPem);
    await atomicWriteFile(manifestFile, envelope);

    if (kept.length > 0) {
      state.ready = true;
      state.latestVersion = kept[0].version;
      state.latestTag = kept[0].tag;
    } else {
      state.ready = false;
      state.latestVersion = null;
      state.latestTag = null;
    }
    return manifestObj;
  }

  async function syncOnce() {
    if (!state.enabled) return { ok: false, skipped: 'disabled' };
    if (activeSyncPromise) return activeSyncPromise;
    activeSyncPromise = (async () => {
      state.syncing = true;
      state.lastError = null;
      try {
        // Ensure signing key exists before spending bandwidth downloading ~1 GB.
        loadSigningKey();
        const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=15`;
        const releases = JSON.parse(await fetchText(apiUrl, 2 * 1024 ** 2));
        const candidate = pickLatestGithubRelease(releases, repo);
        if (!candidate) {
          state.lastSyncAt = new Date().toISOString();
          return { ok: true, latestVersion: null };
        }

        const checksumText = await fetchText(candidate.checksumUrl, 2048);
        const expectedChecksum = parseChecksum(checksumText, candidate.name);
        if (candidate.digest && expectedChecksum !== candidate.digest) {
          throw new Error(`Checksum file digest mismatch vs GitHub API digest for ${candidate.name}`);
        }

        const tagDir = path.join(filesDir, candidate.tag);
        const destExe = path.join(tagDir, candidate.name);
        const destSha = path.join(tagDir, `${candidate.name}.sha256`);
        const destMeta = path.join(tagDir, 'meta.json');

        let alreadySynced = false;
        try {
          const st = await fsp.lstat(destExe);
          if (st.isFile() && !st.isSymbolicLink() && st.size === candidate.size) {
            const existingHash = await hashFileSha256(destExe);
            if (existingHash === expectedChecksum) alreadySynced = true;
          }
        } catch {}

        if (!alreadySynced) {
          logger?.info?.(`[update-mirror] syncing ${candidate.version} (${candidate.tag}, ${candidate.size} bytes)...`);
          const verifiedPart = await downloadVerifiedInstaller(candidate, expectedChecksum);
          await fsp.mkdir(tagDir, { recursive: true });
          await fsp.rename(verifiedPart, destExe);
        } else {
          state.totalBytes = candidate.size;
          state.receivedBytes = candidate.size;
          state.progressPct = 100;
        }

        await atomicWriteFile(destSha, `${expectedChecksum}  ${candidate.name}\n`);
        await atomicWriteFile(destMeta, JSON.stringify({
          version: candidate.version,
          tag: candidate.tag,
          name: candidate.name,
          size: candidate.size,
          sha256: expectedChecksum,
          publishedAt: candidate.publishedAt,
          prerelease: candidate.prerelease,
          notes: candidate.notes,
        }, null, 2) + '\n');

        await rebuildSignedManifest();
        state.lastSyncAt = new Date().toISOString();
        logger?.info?.(`[update-mirror] ready: ${candidate.version} (${candidate.tag})`);
        return { ok: true, latestVersion: candidate.version, tag: candidate.tag, reused: alreadySynced };
      } catch (err) {
        state.lastError = String(err?.message || err);
        logger?.warn?.(`[update-mirror] sync failed: ${state.lastError}`);
        return { ok: false, error: state.lastError };
      } finally {
        state.syncing = false;
        activeSyncPromise = null;
      }
    })();
    return activeSyncPromise;
  }

  function verifyUploadAuth(req, res) {
    if (!state.enabled || !effectiveUploadToken) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'upload_disabled' }));
      return false;
    }
    const rawAuth = String(req.headers.authorization || '').trim();
    const token = /^Bearer\s+(.+)$/i.test(rawAuth) ? rawAuth.replace(/^Bearer\s+/i, '').trim() : '';
    if (!safeTokenEqual(token, effectiveUploadToken)) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
      return false;
    }
    return true;
  }

  const chunkProgress = new Map(); // uploadKey -> { total, offsets: Map<number, number> }

  function handleChunkPut(req, res, pathname, searchParams) {
    if (!verifyUploadAuth(req, res)) return;
    const prefix = '/updates/chunk/';
    const parts = pathname.slice(prefix.length).split('/');
    if (parts.length !== 2) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'invalid_chunk_path' }));
      return;
    }
    let tag;
    let fileName;
    try {
      tag = decodeURIComponent(parts[0]);
      fileName = decodeURIComponent(parts[1]);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'bad_encoding' }));
      return;
    }
    if (!TAG_RE.test(tag) || !SERVABLE_FILE_RE.test(fileName)) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'invalid_tag_or_filename' }));
      return;
    }
    const offset = Number(searchParams.get('offset'));
    const total = Number(searchParams.get('total'));
    if (
      !Number.isSafeInteger(offset)
      || !Number.isSafeInteger(total)
      || offset < 0
      || total <= 0
      || total > MAX_PACKAGE_BYTES
      || offset >= total
    ) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'invalid_chunk_bounds' }));
      return;
    }
    const rootPartial = path.resolve(partialDir);
    const destDir = path.resolve(rootPartial, tag);
    const destPath = path.resolve(destDir, `${fileName}.upload`);
    if (!destPath.startsWith(rootPartial + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden' }));
      return;
    }
    const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
    const chunks = [];
    let len = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      len += chunk.length;
      if (len > MAX_CHUNK_BYTES || offset + len > total) {
        failed = true;
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'chunk_too_large' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', (err) => {
      if (failed) return;
      failed = true;
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'chunk_stream_error', detail: err?.message || String(err) }));
      }
    });
    req.on('end', async () => {
      if (failed || res.writableEnded || res.destroyed) return;
      try {
        const buf = Buffer.concat(chunks, len);
        const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
        const expectedChunkSha = String(req.headers['x-chunk-sha256'] || '').trim().toLowerCase();
        if (expectedChunkSha && actualSha !== expectedChunkSha) {
          res.writeHead(422, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'chunk_sha256_mismatch', expected: expectedChunkSha, actual: actualSha }));
          return;
        }
        await fsp.mkdir(destDir, { recursive: true });
        let handle;
        try {
          handle = await fsp.open(destPath, 'r+');
        } catch (openErr) {
          if (openErr?.code === 'ENOENT') {
            try {
              handle = await fsp.open(destPath, 'wx+');
            } catch (raceErr) {
              if (raceErr?.code === 'EEXIST') handle = await fsp.open(destPath, 'r+');
              else throw raceErr;
            }
          } else {
            throw openErr;
          }
        }
        try {
          let written = 0;
          while (written < buf.length) {
            const w = await handle.write(buf, written, buf.length - written, offset + written);
            written += w.bytesWritten;
          }
        } finally {
          await handle.close();
        }
        const key = `${tag}/${fileName}`;
        let rec = chunkProgress.get(key);
        if (!rec || rec.total !== total) {
          rec = { total, offsets: new Map() };
          chunkProgress.set(key, rec);
        }
        rec.offsets.set(offset, buf.length);
        let receivedSum = 0;
        for (const sz of rec.offsets.values()) receivedSum += sz;
        state.syncing = receivedSum < total;
        state.totalBytes = total;
        state.receivedBytes = Math.min(total, receivedSum);
        state.progressPct = Math.min(100, Math.round((state.receivedBytes / total) * 1000) / 10);
        state.lastError = null;
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, offset, length: buf.length, sha256: actualSha }));
      } catch (err) {
        state.lastError = String(err?.message || err);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'chunk_write_failed', detail: state.lastError }));
        }
      }
    });
  }

  function handleUploadPut(req, res, pathname) {
    if (!verifyUploadAuth(req, res)) return;
    const prefix = '/updates/upload/';
    const parts = pathname.slice(prefix.length).split('/');
    if (parts.length !== 2) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'invalid_upload_path' }));
      return;
    }
    let tag;
    let fileName;
    try {
      tag = decodeURIComponent(parts[0]);
      fileName = decodeURIComponent(parts[1]);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'bad_encoding' }));
      return;
    }
    if (!TAG_RE.test(tag) || !SERVABLE_FILE_RE.test(fileName)) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'invalid_tag_or_filename' }));
      return;
    }
    const rootPartial = path.resolve(partialDir);
    const destDir = path.resolve(rootPartial, tag);
    const destPath = path.resolve(destDir, `${fileName}.upload`);
    if (!destPath.startsWith(rootPartial + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden' }));
      return;
    }
    const declaredLen = Number(req.headers['content-length'] || 0);
    if (declaredLen > MAX_PACKAGE_BYTES) {
      res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'payload_too_large' }));
      return;
    }

    fs.mkdirSync(destDir, { recursive: true });
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(destPath);
    let received = 0;
    let settled = false;
    state.syncing = true;
    state.totalBytes = declaredLen || 0;
    state.receivedBytes = 0;
    state.progressPct = 0;
    state.lastError = null;

    const fail = (status, errorCode, detail) => {
      if (settled) return;
      settled = true;
      state.syncing = false;
      state.lastError = detail || errorCode;
      try { out.destroy(); } catch {}
      fs.rm(destPath, { force: true }, () => {});
      if (!res.headersSent) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: errorCode, detail }));
      } else if (!res.destroyed) {
        res.destroy();
      }
    };

    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > MAX_PACKAGE_BYTES) {
        fail(413, 'payload_too_large', 'Upload exceeded max package limit');
        req.destroy();
        return;
      }
      hash.update(chunk);
      state.receivedBytes = received;
      if (declaredLen > 0) {
        state.progressPct = Math.min(100, Math.round((received / declaredLen) * 1000) / 10);
      }
    });
    req.on('aborted', () => fail(499, 'client_aborted', 'Upload stream aborted by client'));
    req.on('error', (err) => fail(500, 'upload_stream_error', err?.message || String(err)));
    out.on('error', (err) => fail(500, 'disk_write_error', err?.message || String(err)));
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      state.syncing = false;
      const sha256 = hash.digest('hex');
      logger?.info?.(`[update-mirror] uploaded ${tag}/${fileName} (${received} bytes, sha256=${sha256.slice(0, 12)}...)`);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, tag, name: fileName, size: received, sha256 }));
    });

    req.pipe(out);
  }

  function handleFinalizePost(req, res) {
    if (!verifyUploadAuth(req, res)) return;
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 64 * 1024) {
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'metadata_too_large' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', async () => {
      if (res.writableEnded || res.destroyed) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const tag = String(body?.tag || '').trim();
        const name = String(body?.name || '').trim();
        const expectedSha = String(body?.sha256 || '').trim().toLowerCase();
        const match = ASSET_NAME_RE.exec(name);
        if (!TAG_RE.test(tag) || !match || !versionParts(match[1]) || !/^[a-f0-9]{64}$/.test(expectedSha)) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'invalid_finalize_payload' }));
          return;
        }
        const version = match[1];
        const uploadedPath = path.resolve(partialDir, tag, `${name}.upload`);
        if (!uploadedPath.startsWith(path.resolve(partialDir) + path.sep)) {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'forbidden' }));
          return;
        }
        const st = await fsp.lstat(uploadedPath).catch(() => null);
        if (!st || !st.isFile() || st.isSymbolicLink() || st.size <= 0) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'uploaded_file_missing' }));
          return;
        }
        const actualSha = await hashFileSha256(uploadedPath);
        if (actualSha !== expectedSha) {
          await fsp.rm(uploadedPath, { force: true }).catch(() => {});
          res.writeHead(422, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'sha256_mismatch', expected: expectedSha, actual: actualSha }));
          return;
        }

        const tagDir = path.join(filesDir, tag);
        const destExe = path.join(tagDir, name);
        const destSha = path.join(tagDir, `${name}.sha256`);
        const destMeta = path.join(tagDir, 'meta.json');
        await fsp.mkdir(tagDir, { recursive: true });
        await fsp.rename(uploadedPath, destExe);
        await atomicWriteFile(destSha, `${expectedSha}  ${name}\n`);
        await atomicWriteFile(destMeta, JSON.stringify({
          version,
          tag,
          name,
          size: st.size,
          sha256: expectedSha,
          publishedAt: String(body?.publishedAt || new Date().toISOString()),
          prerelease: Boolean(body?.prerelease ?? tag.includes('-local.')),
          notes: typeof body?.notes === 'string' ? body.notes.slice(0, 12000) : '',
        }, null, 2) + '\n');

        await rebuildSignedManifest();
        chunkProgress.delete(`${tag}/${name}`);
        state.syncing = false;
        state.totalBytes = st.size;
        state.receivedBytes = st.size;
        state.progressPct = 100;
        state.lastSyncAt = new Date().toISOString();
        state.lastError = null;
        logger?.info?.(`[update-mirror] finalized & signed ${version} (${tag}, ${st.size} bytes)`);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, version, tag, size: st.size, sha256: expectedSha }));
      } catch (err) {
        state.lastError = String(err?.message || err);
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'finalize_failed', detail: state.lastError }));
      }
    });
  }

  function handleHttpRequest(req, res, pathname, searchParams = new URLSearchParams()) {
    if (!pathname.startsWith('/updates/')) return false;
    if (req.method === 'PUT' && pathname.startsWith('/updates/chunk/')) {
      handleChunkPut(req, res, pathname, searchParams);
      return true;
    }
    if (req.method === 'PUT' && pathname.startsWith('/updates/upload/')) {
      handleUploadPut(req, res, pathname);
      return true;
    }
    if (req.method === 'POST' && pathname === '/updates/finalize') {
      handleFinalizePost(req, res);
      return true;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return true;
    }

    if (pathname === '/updates/status') {
      const body = JSON.stringify(getStatus());
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    }

    if (pathname === '/updates/releases.json') {
      if (!state.enabled) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ error: 'mirror_disabled' }));
        return true;
      }
      fs.readFile(manifestFile, (err, data) => {
        if (err) {
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ error: 'mirror_warming_up', syncing: state.syncing }));
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Content-Length': data.length,
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : data);
      });
      return true;
    }

    const dlPrefix = '/updates/download/';
    if (pathname.startsWith(dlPrefix)) {
      if (!state.enabled) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return true;
      }
      const rest = pathname.slice(dlPrefix.length);
      const parts = rest.split('/');
      if (parts.length !== 2) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return true;
      }
      let tag;
      let fileName;
      try {
        tag = decodeURIComponent(parts[0]);
        fileName = decodeURIComponent(parts[1]);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return true;
      }
      if (!TAG_RE.test(tag) || !SERVABLE_FILE_RE.test(fileName)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return true;
      }
      const rootFiles = path.resolve(filesDir);
      const resolved = path.resolve(rootFiles, tag, fileName);
      if (!resolved.startsWith(rootFiles + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return true;
      }
      fs.lstat(resolved, (err, stat) => {
        if (err || !stat.isFile() || stat.isSymbolicLink()) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return true;
        }
        const total = stat.size;
        const isSha = fileName.endsWith('.sha256');
        const commonHeaders = {
          'Content-Type': isSha ? 'text/plain; charset=utf-8' : 'application/octet-stream',
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
          ETag: `"${stat.size}-${Math.floor(stat.mtimeMs)}"`,
        };
        const rangeHeader = req.headers.range;
        if (rangeHeader) {
          const parsed = parseByteRange(rangeHeader, total);
          if (!parsed || parsed.invalid) {
            res.writeHead(416, { ...commonHeaders, 'Content-Range': `bytes */${total}` });
            res.end();
            return;
          }
          res.writeHead(206, {
            ...commonHeaders,
            'Content-Range': `bytes ${parsed.start}-${parsed.end}/${total}`,
            'Content-Length': parsed.length,
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          const stream = fs.createReadStream(resolved, { start: parsed.start, end: parsed.end });
          stream.on('error', () => { if (!res.destroyed) res.destroy(); });
          res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
          stream.pipe(res);
          return;
        }

        res.writeHead(200, {
          ...commonHeaders,
          'Content-Length': total,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(resolved);
        stream.on('error', () => { if (!res.destroyed) res.destroy(); });
        res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
        stream.pipe(res);
      });
      return true;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return true;
  }

  function start({ initialDelayMs = 2000 } = {}) {
    if (!state.enabled || !autoPull) return false;
    stopped = false;
    if (initialTimer) clearTimeout(initialTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    initialTimer = setTimeout(() => {
      initialTimer = null;
      void syncOnce();
    }, Math.max(0, Number(initialDelayMs) || 0));
    initialTimer.unref?.();
    if (Number(syncIntervalMs) > 0) {
      intervalTimer = setInterval(() => {
        void syncOnce();
      }, Number(syncIntervalMs));
      intervalTimer.unref?.();
    }
    return true;
  }

  function stop() {
    stopped = true;
    if (initialTimer) { clearTimeout(initialTimer); initialTimer = null; }
    if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
  }

  function getStatus() {
    return { ...state };
  }

  return {
    handleHttpRequest,
    syncOnce,
    rebuildSignedManifest,
    start,
    stop,
    getStatus,
    paths: { rootDir, filesDir, partialDir, manifestFile },
  };
}
