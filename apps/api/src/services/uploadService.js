/**
 * Shared file upload service used by:
 * - POST /api/upload (interactive JWT users)
 * - POST /api/agent/media (Agent REST API on behalf of Managed Member)
 * - MCP tool `upload_media` (Agent MCP Server on behalf of Managed Member)
 */
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { dirname } from '../utils/index.js';
import { MAX_UPLOAD_SIZE_DEFAULT_KB, EXT_MIME_MAP, defaultExtensionsFor } from '../constants/upload.js';
import { files } from '../db/schema.js';
import { rejectActiveUpload } from './policy/upload.js';

export const UPLOAD_CATEGORIES = [
  'assets',
  'avatars',
  'badges',
  'topics',
  'items',
  'frames',
  'emojis',
  'attachments',
];

function makeError(message, statusCode, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  err.body = { error: message, code };
  return err;
}

async function checkUploadConstraints(fastify, request, category, originalFilename, mimetype) {
  if (!UPLOAD_CATEGORIES.includes(category)) {
    throw makeError(`不支持的上传分类: ${category}`, 422, 'INVALID_UPLOAD_CATEGORY');
  }

  let conditions = {};
  try {
    const result = await fastify.permission.check(request, `upload.${category}`);
    conditions = result.conditions || {};
  } catch (error) {
    throw makeError(error.message || '没有上传权限', 403, error.code || 'UPLOAD_FORBIDDEN');
  }

  const maxFileSizeKB = conditions.maxFileSize || MAX_UPLOAD_SIZE_DEFAULT_KB;
  const rawAllowedTypes = conditions.allowedFileTypes;
  const allowedExts = rawAllowedTypes?.includes('*')
    ? null
    : (rawAllowedTypes || defaultExtensionsFor(category));

  const ext = path.extname(originalFilename || '').toLowerCase().replace('.', '');
  if (!ext) {
    throw makeError('文件必须包含扩展名', 400, 'MISSING_EXTENSION');
  }
  if (allowedExts && !allowedExts.includes(ext)) {
    throw makeError(`不支持的文件类型，允许：${allowedExts.join(', ')}`, 400, 'UNSUPPORTED_FILE_TYPE');
  }

  const expectedMimes = EXT_MIME_MAP[ext];
  if (expectedMimes && !expectedMimes.includes(mimetype)) {
    fastify.log.warn(`文件上传伪装尝试：ext=${ext}, mimetype=${mimetype}, user=${request.user.id}`);
    throw makeError('文件内容与后缀不匹配，请上传正确的文件', 400, 'MIME_MISMATCH');
  }

  return { ext, maxFileSizeKB };
}

async function finalizeTempFileUpload(fastify, { userId, tmpPath, filename, storageKey, originalName, mimetype, category, byteCount }) {
  const { name: activeSlug, config: activeConfig } = await fastify.storage.getActiveProviderInfo();
  const processableImage = mimetype.startsWith('image/')
    && !['image/svg+xml', 'image/gif'].includes(mimetype);
  if (processableImage) {
    try {
      if (activeConfig.stripExif !== false) {
        const processedPath = tmpPath + '.processed';
        await sharp(tmpPath).rotate().toFile(processedPath);
        await fs.promises.rename(processedPath, tmpPath);
        const stat = await fs.promises.stat(tmpPath);
        byteCount = stat.size;
      }
    } catch (error) {
      fastify.log.warn({ err: error }, 'EXIF strip failed, keeping original');
      try { await fs.promises.unlink(tmpPath + '.processed'); } catch {}
    }
  }

  let width = null;
  let height = null;
  if (mimetype.startsWith('image/') && !['image/svg+xml'].includes(mimetype)) {
    try {
      const imageMetadata = await sharp(tmpPath).metadata();
      width = imageMetadata.width || null;
      height = imageMetadata.height || null;
    } catch (error) {
      fastify.log.warn({ err: error }, 'Failed to extract image metadata');
    }
  }

  let storageResult;
  try {
    storageResult = await fastify.storage.uploadFromFile(tmpPath, storageKey, {
      mimetype,
      size: byteCount,
      providerSlug: activeSlug,
    });
  } catch (error) {
    fastify.log.error(error, 'Storage upload error');
    throw makeError('文件上传失败', 500, 'STORAGE_UPLOAD_FAILED');
  } finally {
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      // ignore
    }
  }

  const url = storageResult.url;
  const provider = storageResult.provider;
  const [file] = await fastify.db.insert(files).values({
    userId,
    filename,
    originalName,
    url,
    category,
    mimetype,
    size: byteCount,
    width,
    height,
    provider,
  }).returning();

  return {
    id: file.id,
    url,
    filename,
    originalName,
    mimetype,
    category,
    size: byteCount,
    width,
    height,
  };
}

/**
 * Process and store an uploaded multipart file on behalf of `request.user`.
 */
export async function processUpload(fastify, request, reply, options = {}) {
  const category = options.category || request.query?.category || 'assets';
  const data = options.fileData || await request.file();
  if (!data) {
    throw makeError('请选择要上传的文件', 400, 'MISSING_FILE');
  }

  if (await rejectActiveUpload(fastify, request, reply, data.filename, data.mimetype, category)) {
    data.file.resume();
    return null;
  }

  let ext, maxFileSizeKB;
  try {
    ({ ext, maxFileSizeKB } = await checkUploadConstraints(fastify, request, category, data.filename, data.mimetype));
  } catch (err) {
    data.file.resume();
    throw err;
  }

  const filename = `${randomUUID()}.${ext}`;
  const storageKey = `${category}/${filename}`;

  const __dirname = dirname(import.meta.url);
  const tmpDir = path.join(process.env.UPLOAD_ROOT || path.resolve(__dirname, '../../../uploads'), '.tmp');
  await fs.promises.mkdir(tmpDir, { recursive: true });
  const tmpPath = path.join(tmpDir, filename);

  let byteCount = 0;
  const maxSizeBytes = maxFileSizeKB * 1024;
  const writeStream = fs.createWriteStream(tmpPath);

  try {
    const monitor = new Transform({
      transform(chunk, encoding, callback) {
        byteCount += chunk.length;
        if (byteCount > maxSizeBytes) {
          const err = new Error('FILE_TOO_LARGE');
          err.code = 'FILE_TOO_LARGE';
          return callback(err);
        }
        callback(null, chunk);
      },
    });

    await pipeline(data.file, monitor, writeStream);
  } catch (error) {
    try { await fs.promises.unlink(tmpPath); } catch {}

    if (error.code === 'FILE_TOO_LARGE') {
      const readableLimit = maxFileSizeKB >= 1024 ? (maxFileSizeKB / 1024).toFixed(1) + 'MB' : maxFileSizeKB + 'KB';
      throw makeError(`文件大小超过限制，当前等级最大允许 ${readableLimit}`, 400, 'FILE_TOO_LARGE');
    }
    if (error.code === 'FST_PART_FILE_SIZE_EXCEEDED' || error.code === 'FST_REQ_FILE_TOO_LARGE') {
      throw makeError('文件大小超过服务器全局限制', 400, 'FILE_TOO_LARGE');
    }

    fastify.log.error(error, 'File upload error');
    throw makeError('文件上传失败', 500, 'UPLOAD_FAILED');
  }

  return finalizeTempFileUpload(fastify, {
    userId: request.user.id,
    tmpPath,
    filename,
    storageKey,
    originalName: data.filename,
    mimetype: data.mimetype,
    category,
    byteCount,
  });
}

/**
 * Process and store an in-memory Buffer upload (used by MCP `upload_media`).
 */
export async function processBufferUpload(fastify, user, { buffer, filename: originalName, mimetype, category = 'topics' }) {
  const request = { user, headers: {} };
  const { ext, maxFileSizeKB } = await checkUploadConstraints(fastify, request, category, originalName, mimetype);

  const maxSizeBytes = maxFileSizeKB * 1024;
  if (buffer.length > maxSizeBytes) {
    const readableLimit = maxFileSizeKB >= 1024 ? (maxFileSizeKB / 1024).toFixed(1) + 'MB' : maxFileSizeKB + 'KB';
    throw makeError(`文件大小超过限制，当前等级最大允许 ${readableLimit}`, 400, 'FILE_TOO_LARGE');
  }

  const filename = `${randomUUID()}.${ext}`;
  const storageKey = `${category}/${filename}`;

  const __dirname = dirname(import.meta.url);
  const tmpDir = path.join(process.env.UPLOAD_ROOT || path.resolve(__dirname, '../../../uploads'), '.tmp');
  await fs.promises.mkdir(tmpDir, { recursive: true });
  const tmpPath = path.join(tmpDir, filename);
  await fs.promises.writeFile(tmpPath, buffer);

  return finalizeTempFileUpload(fastify, {
    userId: user.id,
    tmpPath,
    filename,
    storageKey,
    originalName,
    mimetype,
    category,
    byteCount: buffer.length,
  });
}
