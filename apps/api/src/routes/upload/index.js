import { processUpload, UPLOAD_CATEGORIES } from '../../services/uploadService.js';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { dirname } from '../../utils/index.js';
import { MAX_UPLOAD_SIZE_DEFAULT_KB, EXT_MIME_MAP, defaultExtensionsFor } from '../../constants/upload.js';
import { files } from '../../db/schema.js';


export default async function uploadRoutes(fastify) {
  fastify.post('/', {
    preHandler: [fastify.authenticate],
    schema: {
      tags: ['upload'],
      description: '上传文件',
      security: [{ bearerAuth: [] }],
      querystring: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: UPLOAD_CATEGORIES,
            default: 'assets'
          }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            url: { type: 'string' },
            filename: { type: 'string' },
            originalName: { type: 'string' },
            mimetype: { type: 'string' },
            category: { type: 'string' },
            size: { type: 'number' },
            width: { type: ['integer', 'null'] },
            height: { type: ['integer', 'null'] }
          }
        }
      }
    }
  }, async (request, reply) => {
    try {
      const result = await processUpload(fastify, request, reply);
      if (!result) return reply;
      return result;
    } catch (error) {
      if (error.statusCode) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  // ============= 预签名上传：获取直传 URL =============
  fastify.post('/presign', {
    preHandler: [fastify.authenticate],
    schema: {
      tags: ['upload'],
      description: '获取预签名上传 URL（客户端直传）',
      security: [{ bearerAuth: [] }],
      body: {
        type: 'object',
        required: ['filename', 'mimetype', 'size'],
        properties: {
          filename: { type: 'string' },
          mimetype: { type: 'string' },
          size: { type: 'number' },
          category: {
            type: 'string',
            enum: UPLOAD_CATEGORIES,
            default: 'assets'
          }
        }
      }
    }
  }, async (request, reply) => {
    const { filename: originalName, mimetype, size } = request.body;
    const category = request.body.category || 'assets';

    // 1. 鉴权 + RBAC 权限检查
    let conditions = {};
    try {
      const result = await fastify.permission.check(request, `upload.${category}`);
      conditions = result.conditions || {};
    } catch (error) {
      return reply.code(403).send({ error: error.message });
    }

    // 2. 验证文件大小
    const maxFileSizeKB = conditions.maxFileSize || MAX_UPLOAD_SIZE_DEFAULT_KB;
    const maxSizeBytes = maxFileSizeKB * 1024;
    if (size > maxSizeBytes) {
      const readableLimit = maxFileSizeKB >= 1024 ? (maxFileSizeKB / 1024).toFixed(1) + 'MB' : maxFileSizeKB + 'KB';
      return reply.code(400).send({ error: `文件大小超过限制，当前等级最大允许 ${readableLimit}` });
    }

    // 3. 验证文件后缀
    const ext = path.extname(originalName).toLowerCase().replace('.', '');
    if (!ext) {
      return reply.code(400).send({ error: '文件必须包含扩展名' });
    }
    const rawAllowedTypes = conditions.allowedFileTypes;
    const allowedExts = rawAllowedTypes?.includes('*')
      ? null
      : (rawAllowedTypes || defaultExtensionsFor(category));
    if (allowedExts && !allowedExts.includes(ext)) {
      return reply.code(400).send({ error: `不支持的文件类型，允许：${allowedExts.join(', ')}` });
    }

    // 4. 验证 MIME 类型一致性
    if(await rejectActiveUpload(fastify,request,reply,originalName,mimetype,category)) return reply;
    const expectedMimes = EXT_MIME_MAP[ext];
    if (expectedMimes && !expectedMimes.includes(mimetype)) {
      return reply.code(400).send({ error: '文件内容与后缀不匹配' });
    }

    // 5. 生成文件名和 key
    const newFilename = `${randomUUID()}.${ext}`;
    const storageKey = `${category}/${newFilename}`;

    // 6. 调用 presign（usePresignedUpload 检查已内置于 presign 方法）
    try {
      const presignResult = await fastify.storage.presign(storageKey, { mimetype });
      if (!presignResult.supported) {
        return { mode: 'server' };
      }
      return {
        mode: 'presigned',
        uploadUrl: presignResult.url,
        headers: presignResult.headers,
        key: storageKey,
        filename: newFilename,
        provider: presignResult.provider,
      };
    } catch (error) {
      fastify.log.error(error, 'Presign error');
      return { mode: 'server' };
    }
  });

  // ============= 预签名上传：确认上传完成 =============
  fastify.post('/confirm', {
    preHandler: [fastify.authenticate],
    schema: {
      tags: ['upload'],
      description: '确认客户端直传完成',
      security: [{ bearerAuth: [] }],
      body: {
        type: 'object',
        required: ['key', 'filename', 'originalName', 'mimetype', 'size', 'category', 'provider'],
        properties: {
          key: { type: 'string' },
          filename: { type: 'string' },
          originalName: { type: 'string' },
          mimetype: { type: 'string' },
          size: { type: 'number' },
          category: {
            type: 'string',
            enum: UPLOAD_CATEGORIES
          },
          provider: { type: 'string' },
          width: { type: ['integer', 'null'] },
          height: { type: ['integer', 'null'] },
        }
      }
    }
  }, async (request, reply) => {
    const { key, filename, originalName, mimetype, size, category, provider, width, height } = request.body;

    // 1. 校验 key 格式（防路径遍历），并确认与 category/filename 自洽——
    //    否则可以拿 assets 的直传槽位登记出一条 category='attachments' 的记录，
    //    后续按 `${category}/${filename}` 定位对象时全部错位
    if (!/^[a-z]+\/[a-f0-9-]+\.\w+$/.test(key)) {
      return reply.code(400).send({ error: '无效的文件 key' });
    }
    if (key !== `${category}/${filename}`) {
      return reply.code(400).send({ error: 'key 与 category/filename 不一致' });
    }

    // 1b. 该分类的上传权限。conditions（大小/类型/频率）已在 presign 阶段评估过，
    //     这里只确认权限本身仍在，避免重复计入频率限制
    const allowed = await fastify.permission.hasAnyPermission(request.user.id, [`upload.${category}`]);
    if (!allowed) {
      return reply.code(403).send({ error: `没有上传 ${category} 的权限` });
    }

    if(await rejectActiveUpload(fastify,request,reply,filename,mimetype,category)) return reply;
    // 2. 验证文件确实已上传到存储
    try {
      const exists = await fastify.storage.exists(key, provider);
      if (!exists) {
        return reply.code(400).send({ error: '文件未找到，请重新上传' });
      }
    } catch (error) {
      fastify.log.error(error, 'Confirm exists check error');
      return reply.code(500).send({ error: '验证文件失败' });
    }

    // 3. 获取文件 URL
    const url = await fastify.storage.getUrlAsync(key, provider);

    // 4. 写入数据库
    const [file] = await fastify.db.insert(files).values({
      userId: request.user.id,
      filename,
      originalName,
      url,
      category,
      mimetype,
      size,
      width: width || null,
      height: height || null,
      provider,
    }).returning();

    return {
      id: file.id,
      url,
      filename,
      originalName,
      mimetype,
      category,
      size,
      width: width || null,
      height: height || null,
    };
  });
}
