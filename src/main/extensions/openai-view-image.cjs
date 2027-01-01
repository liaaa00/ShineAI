'use strict';

// Native `view_image` tool for OpenAiApiAdapter so vision-capable OpenAI/Gemini/MiniMax/
// DeepSeek/Claude models can directly inspect local screenshots, mockups, and rendered PNG/
// JPEG/GIF/WebP/BMP assets through AgentLoop's existing `onToolImages` pipeline.
//
// Oversized screenshots (common for 1080p/4K WebGL/Canvas PNG captures at 1.6-10 MB) are
// automatically downscaled/re-encoded in-process via Electron's nativeImage so vision models
// never fail on normal screenshots while keeping token/payload overhead low.

const fs = require('node:fs');
const path = require('node:path');

const MAX_IMAGE_BYTES = Math.floor(1.5 * 1024 * 1024); // 1.5 MiB wire budget (~2 MiB base64)
const MAX_RAW_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MiB raw file safety cap before auto-compression
const AUTO_COMPRESS_TARGET_BYTES = Math.floor(1.35 * 1024 * 1024);

const EXT_TO_MIME = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
]);

const VIEW_IMAGE_TOOL_DEF = {
  name: 'view_image',
  description:
    'Inspect a local image file (PNG, JPEG, GIF, WebP, or BMP; oversized screenshots up to 20 MB are automatically downscaled/compressed) visually by attaching it to the conversation. Use this instead of read_file for screenshots, rendered frames, diagrams, and UI captures.',
  parameters: {
    type: 'object',
    properties: {
      file_path: {
        type: 'string',
        description: 'Absolute path to the image file to inspect.',
      },
    },
    required: ['file_path'],
    additionalProperties: false,
  },
};

function sniffImageMime(buf, ext) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 6 && (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')) {
    return 'image/gif';
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return 'image/bmp';
  }
  return EXT_TO_MIME.get(String(ext || '').toLowerCase()) || null;
}

function readImageDimensions(buf, mimeType) {
  try {
    if (mimeType === 'image/png' && buf.length >= 24) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (mimeType === 'image/gif' && buf.length >= 10) {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (mimeType === 'image/bmp' && buf.length >= 26) {
      return { width: Math.abs(buf.readInt32LE(18)), height: Math.abs(buf.readInt32LE(22)) };
    }
    if (mimeType === 'image/jpeg' && buf.length >= 4) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) break;
        const marker = buf[i + 1];
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const segLen = buf.readUInt16BE(i + 2);
        if (segLen < 2) break;
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        i += 2 + segLen;
      }
    }
  } catch {}
  return null;
}

function getElectronNativeImage() {
  try {
    const electron = require('electron');
    if (electron && electron.nativeImage && typeof electron.nativeImage.createFromBuffer === 'function') {
      return electron.nativeImage;
    }
  } catch {}
  return null;
}

function tryAutoCompressImage(buf, originalMimeType, targetBytes = AUTO_COMPRESS_TARGET_BYTES) {
  const nativeImage = getElectronNativeImage();
  if (!nativeImage) return null;
  let img;
  try {
    img = nativeImage.createFromBuffer(buf);
  } catch {
    return null;
  }
  if (!img || typeof img.isEmpty !== 'function' || img.isEmpty()) return null;

  const origSize = typeof img.getSize === 'function' ? img.getSize() : { width: 0, height: 0 };
  const attempts = [
    { maxEdge: 1600, quality: 84 },
    { maxEdge: 1600, quality: 72 },
    { maxEdge: 1280, quality: 72 },
    { maxEdge: 960, quality: 64 },
  ];

  for (const step of attempts) {
    let candidate = img;
    if (origSize.width > 0 && origSize.height > 0 && (origSize.width > step.maxEdge || origSize.height > step.maxEdge)) {
      const scale = step.maxEdge / Math.max(origSize.width, origSize.height);
      const width = Math.max(1, Math.round(origSize.width * scale));
      const height = Math.max(1, Math.round(origSize.height * scale));
      candidate = img.resize({ width, height, quality: 'good' });
    }
    const jpegBuf = candidate.toJPEG(step.quality);
    if (Buffer.isBuffer(jpegBuf) && jpegBuf.length > 0 && jpegBuf.length <= targetBytes) {
      const finalSize = typeof candidate.getSize === 'function' ? candidate.getSize() : readImageDimensions(jpegBuf, 'image/jpeg');
      return {
        buf: jpegBuf,
        mimeType: 'image/jpeg',
        dims: finalSize && finalSize.width > 0 ? finalSize : null,
        originalMimeType,
        originalBytes: buf.length,
        originalDims: origSize.width > 0 ? origSize : null,
      };
    }
  }
  return null;
}

async function executeViewImage(pathGuard, input, options = {}) {
  const rawPath = input?.file_path ?? input?.image_path ?? input?.filePath ?? input?.path;
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('view_image requires a non-empty file_path string.');
  }
  const absPath = pathGuard && typeof pathGuard.assertPathAllowed === 'function'
    ? await pathGuard.assertPathAllowed(rawPath.trim(), 'file_path', { access: 'read' })
    : path.resolve(rawPath.trim());

  let stat;
  try {
    stat = await fs.promises.stat(absPath);
  } catch (err) {
    if (err?.code === 'ENOENT') throw new Error(`Image file not found: ${absPath}`);
    throw new Error(`Failed to access image ${absPath}: ${err?.message || err}`);
  }
  if (stat.isDirectory()) {
    throw new Error(`Path is a directory, not an image file: ${absPath}`);
  }
  if (stat.size === 0) {
    throw new Error(`Image file is empty: ${absPath}`);
  }

  const ext = path.extname(absPath).toLowerCase();
  if (ext === '.svg') {
    throw new Error(`SVG is a text format; use read_file on ${absPath} instead of view_image.`);
  }
  if (stat.size > MAX_RAW_IMAGE_BYTES) {
    const mb = (stat.size / (1024 * 1024)).toFixed(2);
    throw new Error(`Image file too large (${mb} MB; raw safety cap ${(MAX_RAW_IMAGE_BYTES / (1024 * 1024)).toFixed(0)} MB). Downscale or crop before calling view_image.`);
  }

  const rawBuf = await fs.promises.readFile(absPath);
  const detectedMime = sniffImageMime(rawBuf, ext);
  if (!detectedMime) {
    throw new Error(`Unsupported or unrecognized image format for ${path.basename(absPath)}. Supported formats: PNG, JPEG, GIF, WebP, BMP.`);
  }

  let finalBuf = rawBuf;
  let finalMime = detectedMime;
  let finalDims = readImageDimensions(rawBuf, detectedMime);
  let compressedNote = '';

  if (rawBuf.length > MAX_IMAGE_BYTES) {
    const compressor = typeof options?.compressImage === 'function' ? options.compressImage : tryAutoCompressImage;
    const compressed = compressor(rawBuf, detectedMime, AUTO_COMPRESS_TARGET_BYTES);
    if (compressed && Buffer.isBuffer(compressed.buf) && compressed.buf.length > 0 && compressed.buf.length <= MAX_IMAGE_BYTES) {
      finalBuf = compressed.buf;
      finalMime = compressed.mimeType || 'image/jpeg';
      finalDims = compressed.dims || readImageDimensions(finalBuf, finalMime);
      const origMb = (rawBuf.length / (1024 * 1024)).toFixed(2);
      const nextKb = Math.max(1, Math.round(finalBuf.length / 1024));
      compressedNote = ` [auto-compressed from ${origMb} MB ${detectedMime} -> ${nextKb} KB ${finalMime}]`;
    } else {
      const mb = (rawBuf.length / (1024 * 1024)).toFixed(2);
      throw new Error(`Image file too large (${mb} MB; limit ${(MAX_IMAGE_BYTES / (1024 * 1024)).toFixed(1)} MB) and could not be auto-compressed. Downscale or save as JPEG before calling view_image.`);
    }
  }

  const data = finalBuf.toString('base64');
  if (typeof options?.onToolImages === 'function') {
    options.onToolImages([{ data, mimeType: finalMime }]);
  }

  const dimText = finalDims && finalDims.width > 0 && finalDims.height > 0 ? `, ${finalDims.width}x${finalDims.height}` : '';
  const kb = Math.max(1, Math.round(finalBuf.length / 1024));
  return `Image loaded: ${path.basename(absPath)} (${finalMime}${dimText}, ${kb} KB${compressedNote}, path: ${absPath}). The image has been attached for visual inspection.`;
}

module.exports = {
  MAX_IMAGE_BYTES,
  MAX_RAW_IMAGE_BYTES,
  AUTO_COMPRESS_TARGET_BYTES,
  VIEW_IMAGE_TOOL_DEF,
  sniffImageMime,
  readImageDimensions,
  tryAutoCompressImage,
  executeViewImage,
};
