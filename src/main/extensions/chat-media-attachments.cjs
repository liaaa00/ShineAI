'use strict';

// Unified Video / Audio / Image multimodal attachment support for ShineAI.
// - OpenAiApiAdapter (/chat/completions): embeds videos (<=20MB) as `video_url` data URIs
//   and audios (<=15MB) as `input_audio`, compatible with Gemini gateways (e.g. 中转站) & OpenAI.
// - OpenAiApiAdapter (/responses): uploads videos (<=512MB) via OpenAI Files API (`purpose=user_data`)
//   to emit native `{ type: "input_video_reference", execution: "server", file_id }` + server tool
//   `{ type: "video_read", execution: "server" }`; if `/files` is unsupported (404/405/501/400),
//   falls back cleanly to `input_file` (<=20MB) or local path text hint.
// - CodexAdapter (`@openai/codex` app-server `turn/start`): emits schema-verified `localImage` and
//   `localAudio` UserInput items, and when `ffmpeg` is available extracts keyframes + audio track
//   for attached videos (gracefully falling back to structured text hint if `ffmpeg` is absent).

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { checkSystemPathBlacklist, isSensitiveSystemOrCredentialPath } = require('./directory-access.cjs');

const MAX_INLINE_VIDEO_BYTES = 20 * 1024 * 1024; // 20 MB inline base64 cap for /chat/completions & input_file fallback
const MAX_FILES_API_VIDEO_BYTES = 512 * 1024 * 1024; // 512 MB OpenAI Files API cap (gateway enforces its own limit e.g. 128 MiB)
const MAX_INLINE_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB inline base64 cap for audio
const MAX_MEDIA_ITEMS_PER_TURN = 4;
const UPLOAD_CACHE_TTL_MS = 20 * 60 * 1000; // 20m client cache TTL (safely below gateway's 30m in-memory TTL)

const IMAGE_MIME_BY_EXT = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'],
  ['.avif', 'image/avif'],
  ['.tif', 'image/tiff'],
  ['.tiff', 'image/tiff'],
]);

const VIDEO_MIME_BY_EXT = new Map([
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
  ['.m4v', 'video/mp4'],
  ['.mkv', 'video/x-matroska'],
  ['.avi', 'video/x-msvideo'],
  ['.mpeg', 'video/mpeg'],
  ['.mpg', 'video/mpeg'],
]);

const AUDIO_INFO_BY_EXT = new Map([
  ['.mp3', { mimeType: 'audio/mpeg', format: 'mp3' }],
  ['.wav', { mimeType: 'audio/wav', format: 'wav' }],
  ['.m4a', { mimeType: 'audio/mp4', format: 'm4a' }],
  ['.ogg', { mimeType: 'audio/ogg', format: 'ogg' }],
  ['.aac', { mimeType: 'audio/aac', format: 'aac' }],
  ['.flac', { mimeType: 'audio/flac', format: 'flac' }],
]);

const TAGGED_ATTACHMENT_RE = /\[(?:\u6587\u4ef6|\u89c6\u9891|\u97f3\u9891|\u56fe\u7247|file|video|audio|image)\s*:\s*([^\]\r\n]+?)\s*\]/gi;

function cleanCandidatePath(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/^['"`]+|['"`]+$/g, '').trim();
  if (/^file:\/\//i.test(s)) {
    try {
      const { fileURLToPath } = require('node:url');
      s = fileURLToPath(s);
    } catch {
      s = s.replace(/^file:\/\/\/?/i, '');
    }
  }
  return s.trim();
}

function classifyMediaPath(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (IMAGE_MIME_BY_EXT.has(ext)) {
    return { kind: 'image', ext, mimeType: IMAGE_MIME_BY_EXT.get(ext) };
  }
  if (VIDEO_MIME_BY_EXT.has(ext)) {
    return { kind: 'video', ext, mimeType: VIDEO_MIME_BY_EXT.get(ext) };
  }
  if (AUDIO_INFO_BY_EXT.has(ext)) {
    const info = AUDIO_INFO_BY_EXT.get(ext);
    return { kind: 'audio', ext, mimeType: info.mimeType, format: info.format };
  }
  return null;
}

function isReadableSafeLocalFile(filePath) {
  if (!filePath || typeof filePath !== 'string' || filePath.includes('\0')) return false;
  if (!path.isAbsolute(filePath)) return false;
  if (isSensitiveSystemOrCredentialPath(filePath)) return false;
  if (checkSystemPathBlacklist(filePath)) return false;
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

function extractMediaAttachments(text, { includeImages = false, includeVideo = true, includeAudio = true } = {}) {
  const src = String(text || '');
  if (!src) return [];
  const results = [];
  const seen = new Set();

  const tryPush = (rawPath) => {
    const cleaned = cleanCandidatePath(rawPath);
    if (!cleaned) return;
    const info = classifyMediaPath(cleaned);
    if (!info) return;
    if (info.kind === 'image' && !includeImages) return;
    if (info.kind === 'video' && !includeVideo) return;
    if (info.kind === 'audio' && !includeAudio) return;
    const key = process.platform === 'win32' ? path.normalize(cleaned).toLowerCase() : path.normalize(cleaned);
    if (seen.has(key)) return;
    if (!isReadableSafeLocalFile(cleaned)) return;
    seen.add(key);
    let size = 0;
    let mtimeMs = 0;
    try {
      const st = fs.statSync(cleaned);
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch {
      return;
    }
    results.push({
      kind: info.kind,
      path: cleaned,
      name: path.basename(cleaned),
      ext: info.ext,
      mimeType: info.mimeType,
      ...(info.format ? { format: info.format } : {}),
      size,
      mtimeMs,
    });
  };

  // 1. Explicit tagged attachments: [文件: ...], [视频: ...], [音频: ...], [图片: ...]
  TAGGED_ATTACHMENT_RE.lastIndex = 0;
  let m;
  while ((m = TAGGED_ATTACHMENT_RE.exec(src)) !== null) {
    tryPush(m[1]);
    if (results.length >= MAX_MEDIA_ITEMS_PER_TURN * 2) break;
  }

  // 2. Standalone local path lines (e.g. pasted path on its own line)
  for (const line of src.replace(/\r/g, '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('[')) continue;
    if (/^[A-Za-z]:\\/.test(trimmed) || trimmed.startsWith('/')) {
      tryPush(trimmed);
    }
  }

  return results;
}

function stripSpecificMediaTags(text, items) {
  let out = String(text || '');
  if (!out || !Array.isArray(items) || !items.length) return out.trim();
  const pathSet = new Set(items.map((it) => (process.platform === 'win32' ? path.normalize(it.path).toLowerCase() : path.normalize(it.path))));
  TAGGED_ATTACHMENT_RE.lastIndex = 0;
  out = out.replace(TAGGED_ATTACHMENT_RE, (full, inner) => {
    const cleaned = cleanCandidatePath(inner);
    const key = cleaned ? (process.platform === 'win32' ? path.normalize(cleaned).toLowerCase() : path.normalize(cleaned)) : '';
    return key && pathSet.has(key) ? '' : full;
  });
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function buildLocalMediaHints(items) {
  if (!Array.isArray(items) || !items.length) return '';
  const lines = [];
  for (const it of items) {
    const tag = it.kind === 'video' ? '[视频本地路径:' : it.kind === 'audio' ? '[音频本地路径:' : '[图片本地路径:';
    const sizeMb = (it.size / (1024 * 1024)).toFixed(2);
    lines.push(`${tag} ${it.path}] (${sizeMb} MB)`);
  }
  return lines.join('\n');
}

function buildOpenAiUserContent({
  rawText,
  imageItems = [],
  baseText = '',
  supportsVision = true,
  mediaDisabledAtRuntime = false,
  logger = console,
}) {
  const mediaItems = extractMediaAttachments(rawText, {
    includeImages: false,
    includeVideo: true,
    includeAudio: true,
  }).slice(0, MAX_MEDIA_ITEMS_PER_TURN);

  if (!mediaItems.length) {
    return null; // Caller keeps its existing image/text path untouched
  }

  const canAttachMedia = supportsVision && !mediaDisabledAtRuntime;
  const cleanedText = stripSpecificMediaTags(baseText || rawText, mediaItems);
  const hints = buildLocalMediaHints(mediaItems);
  const combinedText = [cleanedText, hints].filter(Boolean).join('\n\n');

  if (!canAttachMedia) {
    const fallbackLines = mediaItems.map((it) =>
      it.kind === 'video'
        ? `[用户发送了视频: ${it.path}（当前模型不支持直接解析视频，请结合本地路径处理）]`
        : `[用户发送了音频: ${it.path}（当前模型不支持直接解析音频，请结合本地路径处理）]`
    );
    const merged = [cleanedText, ...fallbackLines].filter(Boolean).join('\n\n');
    return { content: merged, mediaCount: mediaItems.length, degraded: true };
  }

  const parts = [];
  if (combinedText) {
    parts.push({ type: 'text', text: combinedText });
  }

  // Embed images first (same behavior as AgentLoop)
  for (const img of imageItems || []) {
    try {
      const buf = fs.readFileSync(img.path);
      const ext = (img.path.split('.').pop() || 'png').toLowerCase();
      const sub = ({ jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', bmp: 'bmp', svg: 'svg+xml', ico: 'x-icon', tiff: 'tiff', avif: 'avif' })[ext] || 'png';
      parts.push({ type: 'image_url', image_url: { url: `data:image/${sub};base64,${buf.toString('base64')}` } });
    } catch (err) {
      logger.warn?.('[MediaAttachments] Failed to read image:', img.path, err?.message || err);
      parts.push({ type: 'text', text: `[图片无法读取: ${img.path}]` });
    }
  }

  // Embed video & audio attachments
  for (const item of mediaItems) {
    if (item.kind === 'video') {
      if (item.size <= MAX_INLINE_VIDEO_BYTES) {
        try {
          const buf = fs.readFileSync(item.path);
          const dataUrl = `data:${item.mimeType};base64,${buf.toString('base64')}`;
          parts.push({
            type: 'video_url',
            video_url: { url: dataUrl },
            _shineMedia: { kind: 'video', path: item.path, name: item.name, mimeType: item.mimeType, size: item.size, mtimeMs: item.mtimeMs },
          });
          logger.info?.(`[MediaAttachments] Embedded video: ${item.name} (${(item.size / (1024 * 1024)).toFixed(2)} MB)`);
        } catch (err) {
          logger.warn?.('[MediaAttachments] Failed to read video:', item.path, err?.message || err);
          parts.push({ type: 'text', text: `[视频无法读取: ${item.path}]` });
        }
      } else if (item.size <= MAX_FILES_API_VIDEO_BYTES) {
        // Too large for inline base64 /chat/completions, but eligible for OpenAI Files API on /responses!
        parts.push({
          type: 'video_url',
          video_url: { url: '' },
          _shineMedia: { kind: 'video', path: item.path, name: item.name, mimeType: item.mimeType, size: item.size, mtimeMs: item.mtimeMs, filesApiOnly: true },
        });
        logger.info?.(`[MediaAttachments] Staged large video for Files API: ${item.name} (${(item.size / (1024 * 1024)).toFixed(1)} MB)`);
      } else {
        parts.push({
          type: 'text',
          text: `[视频文件过大 (${(item.size / (1024 * 1024)).toFixed(1)} MB > 512 MB 上限)，未自动上传: ${item.path}]`,
        });
      }
    } else if (item.kind === 'audio') {
      if (item.size <= MAX_INLINE_AUDIO_BYTES) {
        try {
          const buf = fs.readFileSync(item.path);
          parts.push({
            type: 'input_audio',
            input_audio: { data: buf.toString('base64'), format: item.format || 'mp3' },
            _shineMedia: { kind: 'audio', path: item.path, name: item.name, mimeType: item.mimeType, size: item.size, mtimeMs: item.mtimeMs },
          });
          logger.info?.(`[MediaAttachments] Embedded audio: ${item.name} (${(item.size / 1024).toFixed(1)} KB)`);
        } catch (err) {
          logger.warn?.('[MediaAttachments] Failed to read audio:', item.path, err?.message || err);
          parts.push({ type: 'text', text: `[音频无法读取: ${item.path}]` });
        }
      } else {
        parts.push({
          type: 'text',
          text: `[音频文件过大 (${(item.size / (1024 * 1024)).toFixed(1)} MB > 15 MB 上限)，未自动内嵌: ${item.path}]`,
        });
      }
    }
  }

  return {
    content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts,
    mediaCount: mediaItems.length,
    degraded: false,
  };
}

// Sanitize outgoing /chat/completions request body:
// - strips internal `_shineMedia` metadata so upstream sees clean OpenAI-compatible blocks
// - replaces `filesApiOnly` (>20MB) video placeholders with clear text hints when on /chat/completions
function sanitizeChatCompletionsBody(body) {
  if (!body || !Array.isArray(body.messages)) return body;
  let changed = false;
  const messages = body.messages.map((msg) => {
    if (!msg || !Array.isArray(msg.content)) return msg;
    const hasCustom = msg.content.some((p) => p && (p._shineMedia || p.type === 'video_url' || p.type === 'input_audio' || p.type === 'input_video_reference'));
    if (!hasCustom) return msg;
    changed = true;
    const nextParts = [];
    for (const part of msg.content) {
      if (!part || typeof part !== 'object') continue;
      if (part.type === 'video_url') {
        const url = part.video_url?.url || '';
        if (!url) {
          const p = part._shineMedia?.path || '';
          const sizeMb = part._shineMedia?.size ? `${(part._shineMedia.size / (1024 * 1024)).toFixed(1)} MB` : '';
          nextParts.push({
            type: 'text',
            text: `[视频超过 /chat/completions 20 MB 内嵌上限 (${sizeMb})，请改用 Responses API 模型或压缩后重试: ${p}]`,
          });
          continue;
        }
        nextParts.push({ type: 'video_url', video_url: { url } });
        continue;
      }
      if (part.type === 'input_audio') {
        if (part.input_audio?.data) {
          nextParts.push({ type: 'input_audio', input_audio: { data: part.input_audio.data, format: part.input_audio.format || 'mp3' } });
        }
        continue;
      }
      const { _shineMedia, ...rest } = part;
      nextParts.push(rest);
    }
    return { ...msg, content: nextParts };
  });
  return changed ? { ...body, messages } : body;
}

function isNonEmptyMultimodalPart(part) {
  if (!part || typeof part !== 'object') return false;
  if (part.type === 'text' || part.type === 'input_text') return Boolean(part.text && String(part.text).trim());
  if (part.type === 'image_url') return Boolean(part.image_url?.url);
  if (part.type === 'input_image') return Boolean(part.image_url || part.file_id);
  if (part.type === 'video_url') return Boolean(part.video_url?.url || part._shineMedia?.path);
  if (part.type === 'input_video_reference') return Boolean(part.file_id);
  if (part.type === 'input_file') return Boolean(part.file_data || part.file_id || part.file_url);
  if (part.type === 'input_audio') return Boolean(part.input_audio?.data);
  return true;
}

// Upload video file via OpenAI Files API (`POST <baseUrl>/files`, purpose=user_data)
// with TTL-aware per-client caching so multi-turn conversations reuse fresh `file_id`s
// and automatically re-upload before gateway TTL expiry.
async function uploadVideoToFilesApi(apiClient, mediaMeta, signal) {
  const baseUrl = String(apiClient?.config?.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl || !mediaMeta?.path) return null;
  if (apiClient._filesApiUnsupported) return null;

  const cache = (apiClient._uploadedVideoFileCache ??= new Map());
  const cacheKey = `${baseUrl}|${mediaMeta.path}|${mediaMeta.size}|${mediaMeta.mtimeMs}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.fileId && Date.now() - cached.uploadedAt < UPLOAD_CACHE_TTL_MS) {
    return cached.fileId;
  }

  const endpoint = `${baseUrl}/files`;
  const bytes = await fs.promises.readFile(mediaMeta.path);
  const form = new FormData();
  form.append('purpose', 'user_data');
  form.append('file', new Blob([bytes], { type: mediaMeta.mimeType || 'video/mp4' }), mediaMeta.name || 'video.mp4');

  const headers = {};
  if (apiClient?.config?.apiKey) headers.Authorization = `Bearer ${apiClient.config.apiKey}`;
  if (apiClient?.userAgent) headers['User-Agent'] = apiClient.userAgent;

  try {
    const fetchFn = typeof apiClient?.fetchWithTimeout === 'function'
      ? (u, init) => apiClient.fetchWithTimeout(u, init)
      : fetch;
    const res = await fetchFn(endpoint, { method: 'POST', headers, body: form, signal });
    if (!res.ok) {
      // Only permanently disable /files for this client when the endpoint itself is absent/unimplemented.
      // Single-file rejections (400 bad container, 413 exceeds staging limit, 429 owner limit) must NOT poison future valid uploads.
      if ([404, 405, 501].includes(res.status)) {
        apiClient._filesApiUnsupported = true;
      }
      const errBody = await res.json().catch(() => null);
      const errMsg = errBody?.error?.message || errBody?.message || `HTTP ${res.status}`;
      mediaMeta._lastUploadError = String(errMsg).slice(0, 240);
      return null;
    }
    const json = await res.json().catch(() => null);
    const fileId = typeof json?.id === 'string' && json.id.trim() ? json.id.trim() : '';
    if (!fileId) return null;
    cache.set(cacheKey, { fileId, uploadedAt: Date.now() });
    delete mediaMeta._lastUploadError;
    return fileId;
  } catch (err) {
    mediaMeta._lastUploadError = err?.message || 'upload failed';
    return null;
  }
}

function isStagedVideoExpiredError(errOrMessage) {
  const msg = errOrMessage instanceof Error ? errOrMessage.message : String(errOrMessage || '');
  const lower = msg.toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('was not found or has expired') ||
    lower.includes('file_not_found') ||
    lower.includes('no such file object') ||
    (lower.includes('video file') && lower.includes('expired'))
  );
}

function invalidateUploadedVideoFiles(apiClient, messages) {
  let cleared = 0;
  if (apiClient?._uploadedVideoFileCache instanceof Map) {
    apiClient._uploadedVideoFileCache.clear();
  }
  if (Array.isArray(messages)) {
    for (const msg of messages) {
      if (!msg || !Array.isArray(msg.content)) continue;
      for (const part of msg.content) {
        if (part && part._shineUploadedFileId) {
          delete part._shineUploadedFileId;
          cleared += 1;
        }
      }
    }
  }
  return cleared > 0;
}

async function prepareResponsesMediaUploads(apiClient, messages, signal) {
  if (!apiClient || !Array.isArray(messages)) return;
  for (const msg of messages) {
    if (!msg || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (!part || part.type !== 'video_url' || !part._shineMedia?.path) continue;
      if (part._shineUploadedFileId && part._shineUploadedAt && Date.now() - part._shineUploadedAt < UPLOAD_CACHE_TTL_MS) {
        continue;
      }
      const fileId = await uploadVideoToFilesApi(apiClient, part._shineMedia, signal);
      if (fileId) {
        part._shineUploadedFileId = fileId;
        part._shineUploadedAt = Date.now();
      } else {
        delete part._shineUploadedFileId;
        delete part._shineUploadedAt;
      }
    }
  }
}

// Convert a ChatCompletions-shaped multimodal content block into an OpenAI Responses API input content block.
function convertPartToResponsesInput(part) {
  if (!part || typeof part !== 'object') return null;
  if (part.type === 'text') {
    return { type: 'input_text', text: part.text };
  }
  if (part.type === 'image_url' && part.image_url?.url) {
    return {
      type: 'input_image',
      image_url: part.image_url.url,
      ...(part.image_url.detail ? { detail: part.image_url.detail } : {}),
    };
  }
  if (part.type === 'input_video_reference' && part.file_id) {
    return {
      type: 'input_video_reference',
      execution: part.execution || 'server',
      file_id: part.file_id,
    };
  }
  if (part.type === 'video_url') {
    if (part._shineUploadedFileId) {
      return {
        type: 'input_video_reference',
        execution: 'server',
        file_id: part._shineUploadedFileId,
      };
    }
    const dataUrl = part.video_url?.url || '';
    if (dataUrl) {
      return {
        type: 'input_file',
        filename: part._shineMedia?.name || 'video.mp4',
        file_data: dataUrl,
      };
    }
    const p = part._shineMedia?.path || '';
    const reason = part._shineMedia?._lastUploadError ? `（原因：${part._shineMedia._lastUploadError}）` : '';
    return {
      type: 'input_text',
      text: `[视频无法通过当前接口的 /files 上传${reason}，本地路径: ${p}]`,
    };
  }
  if (part.type === 'input_audio' && part.input_audio?.data) {
    return {
      type: 'input_audio',
      input_audio: { data: part.input_audio.data, format: part.input_audio.format || 'mp3' },
    };
  }
  if (part.type === 'input_file' && (part.file_data || part.file_id || part.file_url)) {
    const { _shineMedia, ...clean } = part;
    return clean;
  }
  return null;
}

function responsesInputHasVideoReference(inputItems) {
  if (!Array.isArray(inputItems)) return false;
  for (const item of inputItems) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'input_video_reference') return true;
    if (Array.isArray(item.content)) {
      if (item.content.some((c) => c && c.type === 'input_video_reference')) return true;
    }
  }
  return false;
}

function attachResponsesVideoReadToolIfNeeded(requestBody) {
  if (!requestBody || typeof requestBody !== 'object') return requestBody;
  if (!responsesInputHasVideoReference(requestBody.input)) return requestBody;
  const tools = Array.isArray(requestBody.tools) ? [...requestBody.tools] : [];
  if (!tools.some((t) => t && t.type === 'video_read')) {
    tools.push({ type: 'video_read', execution: 'server' });
  }
  requestBody.tools = tools;
  return requestBody;
}

function looksLikeMediaUnsupportedError(message) {
  if (isStagedVideoExpiredError(message)) return false;
  const lower = String(message || '').toLowerCase();
  if (!lower) return false;
  return [
    'image',
    'vision',
    'image_url',
    'video_url',
    'input_video',
    'video_read',
    'input_audio',
    'input_file',
    'multimodal',
    'does not support',
    'not support image',
    'not support video',
    'not support audio',
    'invalid content type',
    'invalid_request_error',
    'content type is not supported',
    'unsupported content',
  ].some((needle) => lower.includes(needle));
}

function downgradeMediaBlocksInMessages(messages) {
  if (!Array.isArray(messages)) return false;
  let changed = false;
  const mediaTypes = new Set(['image_url', 'video_url', 'input_audio', 'input_video_reference', 'input_file']);
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || !Array.isArray(msg.content)) continue;
    if (!msg.content.some((p) => p && mediaTypes.has(p.type))) continue;
    changed = true;
    const mapped = msg.content.map((p) => {
      if (!p || !mediaTypes.has(p.type)) return p;
      const localPath = p._shineMedia?.path ? `（本地路径：${p._shineMedia.path}）` : '';
      if (p.type === 'video_url' || p.type === 'input_video_reference' || p.type === 'input_file') {
        return { type: 'text', text: `[视频内容已移除：当前模型或接口不支持直接解析视频${localPath}]` };
      }
      if (p.type === 'input_audio') {
        return { type: 'text', text: `[音频内容已移除：当前模型或接口不支持直接解析音频${localPath}]` };
      }
      return { type: 'text', text: `[图片内容已移除：当前模型不支持图片识别${localPath}]` };
    });
    const allText = mapped.every((p) => p && p.type === 'text');
    messages[i] = allText
      ? { ...msg, content: mapped.map((p) => p.text).join('\n') }
      : { ...msg, content: mapped };
  }
  return changed;
}

// ==================== CodexAdapter (`@openai/codex` app-server) Support ====================

let cachedFfmpegPath;
function resolveFfmpegPath() {
  if (cachedFfmpegPath !== undefined) return cachedFfmpegPath;
  const envPath = String(process.env.SHINEAI_FFMPEG_PATH || '').trim();
  if (envPath && fs.existsSync(envPath)) {
    cachedFfmpegPath = envPath;
    return cachedFfmpegPath;
  }
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const out = execFileSync(cmd, ['ffmpeg'], { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const first = String(out || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    cachedFfmpegPath = first || '';
  } catch {
    cachedFfmpegPath = '';
  }
  return cachedFfmpegPath;
}

function extractVideoKeyframesAndAudio(videoItem, { ffmpegPath = resolveFfmpegPath(), cacheRoot = path.join(os.tmpdir(), 'shineai-codex-video-cache'), maxFrames = 6 } = {}) {
  if (!ffmpegPath || !videoItem?.path) return null;
  const key = crypto.createHash('sha1').update(`${videoItem.path}|${videoItem.size}|${videoItem.mtimeMs}`).digest('hex').slice(0, 16);
  const outDir = path.join(cacheRoot, key);
  fs.mkdirSync(outDir, { recursive: true });

  const existingFrames = fs.readdirSync(outDir)
    .filter((f) => /^frame-\d+\.jpg$/i.test(f))
    .sort()
    .map((f) => path.join(outDir, f));
  const audioOut = path.join(outDir, 'audio.mp3');
  if (existingFrames.length > 0) {
    return {
      frames: existingFrames.slice(0, maxFrames),
      audioPath: fs.existsSync(audioOut) && fs.statSync(audioOut).size > 0 ? audioOut : '',
    };
  }

  try {
    // Extract up to `maxFrames` evenly distributed keyframes scaled to <=960px wide
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', videoItem.path,
      '-vf', `fps=1/2,scale='min(960,iw)':-2`,
      '-frames:v', String(maxFrames),
      '-q:v', '4',
      path.join(outDir, 'frame-%02d.jpg'),
    ], { timeout: 15000, windowsHide: true, stdio: 'ignore' });
  } catch {}

  try {
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', videoItem.path,
      '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', '-t', '180',
      audioOut,
    ], { timeout: 15000, windowsHide: true, stdio: 'ignore' });
  } catch {}

  const frames = fs.readdirSync(outDir)
    .filter((f) => /^frame-\d+\.jpg$/i.test(f))
    .sort()
    .slice(0, maxFrames)
    .map((f) => path.join(outDir, f));
  const audioPath = fs.existsSync(audioOut) && fs.statSync(audioOut).size > 0 ? audioOut : '';
  if (!frames.length && !audioPath) return null;
  return { frames, audioPath };
}

// Build `@openai/codex@0.172.0` schema-compliant `turn/start` `input: Array<UserInput>`.
// Verified against `codex app-server generate-ts` v2/UserInput.ts:
//   - { type: "text", text }
//   - { type: "localImage", path }
//   - { type: "localAudio", path }
function buildCodexTurnInput(text, options = {}) {
  const baseText = String(text || '');
  const items = extractMediaAttachments(baseText, {
    includeImages: true,
    includeVideo: true,
    includeAudio: true,
  });

  if (!items.length) {
    return [{ type: 'text', text: baseText }];
  }

  const input = [];
  const notes = [];
  const mediaInputs = [];

  for (const item of items) {
    if (item.kind === 'image') {
      mediaInputs.push({ type: 'localImage', path: item.path });
    } else if (item.kind === 'audio') {
      mediaInputs.push({ type: 'localAudio', path: item.path });
    } else if (item.kind === 'video') {
      const extracted = extractVideoKeyframesAndAudio(item, options);
      if (extracted) {
        for (const framePath of extracted.frames) {
          mediaInputs.push({ type: 'localImage', path: framePath });
        }
        if (extracted.audioPath) {
          mediaInputs.push({ type: 'localAudio', path: extracted.audioPath });
        }
        notes.push(`[已为视频 ${item.name} 自动抽取 ${extracted.frames.length} 张关键帧${extracted.audioPath ? ' + 音轨' : ''}，原视频路径: ${item.path}]`);
      } else {
        const sizeMb = (item.size / (1024 * 1024)).toFixed(2);
        notes.push(`[视频本地路径: ${item.path} (${sizeMb} MB)。提示：当前内置 Codex CLI 协议仅原生支持 localImage/localAudio 且本机未检测到 ffmpeg，若需直接看视频请安装 ffmpeg 或切换到 Gemini / OpenAI Responses API 通道]`);
      }
    }
  }

  const finalText = notes.length ? `${baseText}\n\n${notes.join('\n')}` : baseText;
  input.push({ type: 'text', text: finalText });
  for (const m of mediaInputs) input.push(m);
  return input;
}

// Safely join a normalized upstream base URL (which may already end in `/v1`) with an incoming
// local proxy request path (which may also start with `/v1/...`), avoiding `/v1/v1/...` 404s.
function joinProxyTargetUrl(baseUrl, reqPath) {
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  let suffix = String(reqPath || '/');
  if (!suffix.startsWith('/')) suffix = '/' + suffix;
  if (/\/v1$/i.test(cleanBase) && /^\/v1(\/|\?|$)/i.test(suffix)) {
    suffix = suffix.slice(3) || '/';
  }
  return cleanBase + suffix;
}

// Async Codex turn input builder:
// When a custom Responses gateway (`session.config.apiBaseUrl`) is active, uploads attached videos
// directly to `POST <baseUrl>/files` (`purpose=user_data`) and stages `session._pendingCodexVideoRefs`
// so the local Codex proxy injects official `input_video_reference` + `video_read` into `/responses`
// — enabling full video understanding in Codex CLI even on Windows PCs without local ffmpeg!
async function prepareCodexTurnInput(session, text, options = {}) {
  const baseText = String(text || '');
  const items = extractMediaAttachments(baseText, {
    includeImages: true,
    includeVideo: true,
    includeAudio: true,
  });
  if (!items.length) {
    return [{ type: 'text', text: baseText }];
  }

  const rawBaseUrl = String(session?.config?.apiBaseUrl || '').trim();
  const apiKey = String(session?.config?.apiKey || '').trim();
  let normalizedBaseUrl = '';
  if (rawBaseUrl) {
    try {
      const { normalizeCodexBaseUrl } = require('./codex-endpoint.cjs');
      normalizedBaseUrl = normalizeCodexBaseUrl(rawBaseUrl);
    } catch {
      normalizedBaseUrl = rawBaseUrl.replace(/\/+$/, '');
    }
  }

  const proxyClient = normalizedBaseUrl
    ? {
        config: { baseUrl: normalizedBaseUrl, apiKey },
        userAgent: 'ShineAI-Codex-VideoBridge',
        _uploadedVideoFileCache: (session._codexUploadedVideoCache ??= new Map()),
        get _filesApiUnsupported() { return Boolean(session._codexFilesApiUnsupported); },
        set _filesApiUnsupported(v) { session._codexFilesApiUnsupported = Boolean(v); },
      }
    : null;

  const pendingRefs = [];
  const notes = [];
  const mediaInputs = [];

  for (const item of items) {
    if (item.kind === 'image') {
      mediaInputs.push({ type: 'localImage', path: item.path });
      continue;
    }
    if (item.kind === 'audio') {
      mediaInputs.push({ type: 'localAudio', path: item.path });
      continue;
    }
    if (item.kind === 'video') {
      // 1. Prefer uploading to the gateway's /v1/files so server-side video_read / OpenAIVideoBridge handles it
      if (proxyClient && item.size <= MAX_FILES_API_VIDEO_BYTES) {
        const fileId = await uploadVideoToFilesApi(proxyClient, item, options.signal);
        if (fileId) {
          pendingRefs.push({ fileId, name: item.name, path: item.path, mimeType: item.mimeType, size: item.size });
          const sizeMb = (item.size / (1024 * 1024)).toFixed(2);
          notes.push(`[已附带视频文件: ${item.name} (${sizeMb} MB，已通过服务端 /v1/files 通道加载，请直接分析视频画面内容)，本地路径: ${item.path}]`);
          continue;
        }
      }
      // 2. Fallback: local ffmpeg keyframes + audio track if installed
      const extracted = extractVideoKeyframesAndAudio(item, options);
      if (extracted) {
        for (const framePath of extracted.frames) {
          mediaInputs.push({ type: 'localImage', path: framePath });
        }
        if (extracted.audioPath) {
          mediaInputs.push({ type: 'localAudio', path: extracted.audioPath });
        }
        notes.push(`[已为视频 ${item.name} 自动抽取 ${extracted.frames.length} 张关键帧${extracted.audioPath ? ' + 音轨' : ''}，原视频路径: ${item.path}]`);
      } else {
        const sizeMb = (item.size / (1024 * 1024)).toFixed(2);
        const reason = item._lastUploadError ? `（/v1/files 上传未成功：${item._lastUploadError}）` : '';
        notes.push(`[视频本地路径: ${item.path} (${sizeMb} MB)${reason}。若需直接看视频请确认中转站已开启 /v1/files 视频桥接，或本机安装 ffmpeg]`);
      }
    }
  }

  if (session && pendingRefs.length > 0) {
    session._pendingCodexVideoRefs = pendingRefs;
  }

  const finalText = notes.length ? `${baseText}\n\n${notes.join('\n')}` : baseText;
  return [{ type: 'text', text: finalText }, ...mediaInputs];
}

// Called inside CodexAdapter's local HTTP proxy on `POST /responses`.
// Consumes `session._pendingCodexVideoRefs` and injects official `input_video_reference`
// + `{ type: "video_read", execution: "server" }` into the outgoing Responses payload.
function injectPendingCodexProxyVideos(session, requestBody) {
  const pending = Array.isArray(session?._pendingCodexVideoRefs) ? session._pendingCodexVideoRefs : null;
  if (!pending || !pending.length || !requestBody || typeof requestBody !== 'object') {
    return false;
  }
  const input = requestBody.input;
  if (!Array.isArray(input) || !input.length) return false;

  // Find the latest user message item in `input`
  let targetIdx = -1;
  for (let i = input.length - 1; i >= 0; i -= 1) {
    const item = input[i];
    if (item && typeof item === 'object' && item.role === 'user') {
      targetIdx = i;
      break;
    }
  }
  if (targetIdx < 0) return false;

  const userItem = input[targetIdx];
  let contentArr;
  if (Array.isArray(userItem.content)) {
    contentArr = [...userItem.content];
  } else if (typeof userItem.content === 'string') {
    contentArr = userItem.content ? [{ type: 'input_text', text: userItem.content }] : [];
  } else {
    contentArr = [];
  }

  const existingIds = new Set(
    contentArr
      .filter((c) => c && c.type === 'input_video_reference' && c.file_id)
      .map((c) => c.file_id),
  );
  let injected = 0;
  for (const ref of pending) {
    if (!ref?.fileId || existingIds.has(ref.fileId)) continue;
    contentArr.push({
      type: 'input_video_reference',
      execution: 'server',
      file_id: ref.fileId,
    });
    existingIds.add(ref.fileId);
    injected += 1;
  }

  // Consume once applied so subsequent tool-loop rounds in the same turn don't re-inject duplicates
  session._pendingCodexVideoRefs = [];
  if (injected === 0) return false;

  input[targetIdx] = { ...userItem, content: contentArr };
  attachResponsesVideoReadToolIfNeeded(requestBody);
  return true;
}

module.exports = {
  MAX_INLINE_VIDEO_BYTES,
  MAX_FILES_API_VIDEO_BYTES,
  MAX_INLINE_AUDIO_BYTES,
  UPLOAD_CACHE_TTL_MS,
  classifyMediaPath,
  extractMediaAttachments,
  buildOpenAiUserContent,
  sanitizeChatCompletionsBody,
  isNonEmptyMultimodalPart,
  uploadVideoToFilesApi,
  isStagedVideoExpiredError,
  invalidateUploadedVideoFiles,
  prepareResponsesMediaUploads,
  convertPartToResponsesInput,
  responsesInputHasVideoReference,
  attachResponsesVideoReadToolIfNeeded,
  looksLikeMediaUnsupportedError,
  downgradeMediaBlocksInMessages,
  extractVideoKeyframesAndAudio,
  buildCodexTurnInput,
  joinProxyTargetUrl,
  prepareCodexTurnInput,
  injectPendingCodexProxyVideos,
};
