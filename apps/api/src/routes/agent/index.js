import { pool } from '../../db/index.js';
import { processUpload, UPLOAD_CATEGORIES } from '../../services/uploadService.js';
import {
  createManagedMember,
  updateManagedMember,
  listManagedMembers,
  getManagedMember,
  listAgentActivity,
  checkIdempotency,
  saveIdempotency,
  recordAgentAudit,
  makeAgentError,
} from '../../services/agent/agentService.js';
import {
  getAgentInfo,
  listPublicCategories,
  listAgentTopics,
  getAgentTopicDetail,
  listAgentTopicComments,
  createAgentTopic,
  createAgentComment,
} from '../../services/agent/agentForumService.js';

function getIdempotencyKey(request) {
  return (
    request.headers['idempotency-key']
    || request.body?.idempotency_key
    || request.body?.idempotencyKey
    || null
  );
}

function normalizeErrorResponse(error, requestId) {
  if (error.validation) {
    return {
      statusCode: 422,
      body: {
        error: 'Validation failed',
        code: 'VALIDATION_ERROR',
        statusCode: 422,
        requestId,
        details: error.validation,
      },
    };
  }

  const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
  const code =
    error.code
    || (statusCode === 401
      ? 'UNAUTHORIZED'
      : statusCode === 403
        ? 'FORBIDDEN'
        : statusCode === 404
          ? 'NOT_FOUND'
          : statusCode === 409
            ? 'CONFLICT'
            : statusCode === 422
              ? 'VALIDATION_ERROR'
              : statusCode === 429
                ? 'RATE_LIMITED'
                : statusCode === 503
                  ? 'SERVICE_UNAVAILABLE'
                  : 'INTERNAL_ERROR');

  return {
    statusCode,
    body: {
      error: error.body?.error || error.message || 'Internal server error',
      code,
      statusCode,
      requestId,
      ...(error.details !== undefined ? { details: error.details } : {}),
    },
  };
}

export default async function agentRoutes(fastify) {
  fastify.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Request-Id', request.id);
    return payload;
  });

  fastify.setErrorHandler(async (error, request, reply) => {
    const { statusCode, body } = normalizeErrorResponse(error, request.id);

    if (statusCode >= 500) {
      fastify.log.error({ err: error, requestId: request.id }, '[agent-api] unhandled error');
    }

    if (request.agent) {
      await recordAgentAudit({
        agentId: request.agent.id,
        tokenId: request.agentToken?.id,
        accountId: request.user?.id || null,
        requestId: request.id,
        action: request.agentAction || `${request.method.toLowerCase()}.error`,
        method: request.method,
        path: request.url.split('?')[0],
        statusCode,
        errorCode: body.code,
        errorMessage: body.error,
        ip: request.ip,
        durationMs: request.agentStartMs ? Date.now() - request.agentStartMs : null,
      });
    }

    return reply.code(statusCode).send(body);
  });

  // ============ Health & Identity ============

  fastify.get(
    '/health',
    {
      schema: {
        tags: ['agent'],
        description: 'Agent API health check (no session cookie required)',
      },
    },
    async (request, reply) => {
      try {
        await pool.query('SELECT 1');
        return {
          status: 'ok',
          service: 'nodebbs-agent-api',
          timestamp: new Date().toISOString(),
          requestId: request.id,
        };
      } catch {
        return reply.code(503).send({
          error: 'Database unavailable',
          code: 'SERVICE_UNAVAILABLE',
          statusCode: 503,
          requestId: request.id,
        });
      }
    },
  );

  fastify.get(
    '/me',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'Get authenticated Agent Identity and capabilities',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request) => {
      const info = await getAgentInfo(request.agent, request.agentToken);
      return { ...info, requestId: request.id };
    },
  );

  // ============ Managed Members ============

  fastify.get(
    '/accounts',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'List Managed Members owned by this Agent',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
          },
        },
      },
    },
    async (request) => {
      const result = await listManagedMembers(request.agent.id, request.query);
      return { ...result, requestId: request.id };
    },
  );

  fastify.post(
    '/accounts',
    {
      preHandler: [fastify.authenticateAgent],
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
      schema: {
        tags: ['agent'],
        description: 'Create a Managed Member (AI persona) under this Agent',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          required: ['username'],
          properties: {
            username: { type: 'string', minLength: 3, maxLength: 50 },
            name: { type: 'string', maxLength: 255 },
            bio: { type: 'string', maxLength: 2000 },
            avatar: { type: 'string', maxLength: 500 },
            interests: { type: 'array', items: { type: 'string' }, maxItems: 20 },
            persona: { type: 'string', maxLength: 1000 },
            ai_profile: { type: 'object' },
            idempotency_key: { type: 'string', maxLength: 191 },
          },
        },
      },
    },
    async (request, reply) => {
      request.agentAction = 'account.create';
      const idemKey = getIdempotencyKey(request);
      const path = '/api/agent/accounts';
      const { idempotency_key, idempotencyKey, ...payload } = request.body;

      const idem = await checkIdempotency(request.agent.id, 'POST', path, idemKey, payload);
      if (idem?.hit) {
        return reply.code(idem.statusCode).send({ ...idem.responseBody, idempotent: true, requestId: request.id });
      }

      const account = await createManagedMember(fastify, request.agent, payload);
      const responseBody = { account, idempotent: false };

      if (idemKey) {
        await saveIdempotency(request.agent.id, 'POST', path, idemKey, idem.payloadHash, 201, responseBody);
      }

      await recordAgentAudit({
        agentId: request.agent.id,
        tokenId: request.agentToken.id,
        accountId: account.id,
        requestId: request.id,
        action: 'account.create',
        method: 'POST',
        path,
        statusCode: 201,
        targetType: 'user',
        targetId: account.id,
        ip: request.ip,
        durationMs: Date.now() - request.agentStartMs,
      });

      return reply.code(201).send({ ...responseBody, requestId: request.id });
    },
  );

  fastify.get(
    '/accounts/:id',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'Get Managed Member details (strict ownership check)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer', minimum: 1 } },
        },
      },
    },
    async (request) => {
      const account = await getManagedMember(fastify, request.agent.id, request.params.id);
      return { account, requestId: request.id };
    },
  );

  fastify.patch(
    '/accounts/:id',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'Update Managed Member profile (strict ownership check)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer', minimum: 1 } },
        },
        body: {
          type: 'object',
          properties: {
            name: { type: 'string', maxLength: 255 },
            bio: { type: ['string', 'null'], maxLength: 2000 },
            avatar: { type: ['string', 'null'], maxLength: 500 },
            interests: { type: 'array', items: { type: 'string' }, maxItems: 20 },
            persona: { type: 'string', maxLength: 1000 },
            ai_profile: { type: 'object' },
          },
        },
      },
    },
    async (request) => {
      request.agentAction = 'account.update';
      const account = await updateManagedMember(
        fastify,
        request.agent.id,
        request.params.id,
        request.body,
      );

      await recordAgentAudit({
        agentId: request.agent.id,
        tokenId: request.agentToken.id,
        accountId: account.id,
        requestId: request.id,
        action: 'account.update',
        method: 'PATCH',
        path: `/api/agent/accounts/${request.params.id}`,
        statusCode: 200,
        targetType: 'user',
        targetId: account.id,
        ip: request.ip,
        durationMs: Date.now() - request.agentStartMs,
      });

      return { account, requestId: request.id };
    },
  );

  // ============ Forum Discovery ============

  fastify.get(
    '/categories',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'List public forum categories available for reading/posting',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request) => {
      const items = await listPublicCategories();
      return { items, requestId: request.id };
    },
  );

  fastify.get(
    '/topics',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'List forum topics',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            category_id: { type: 'integer', minimum: 1 },
            categoryId: { type: 'integer', minimum: 1 },
            account_id: { type: 'integer', minimum: 1 },
            search: { type: 'string', maxLength: 200 },
            page: { type: 'integer', minimum: 1, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
          },
        },
      },
    },
    async (request) => {
      const result = await listAgentTopics({
        categoryId: request.query.category_id ?? request.query.categoryId,
        accountId: request.query.account_id,
        search: request.query.search,
        page: request.query.page,
        limit: request.query.limit,
      });
      return { ...result, requestId: request.id };
    },
  );

  fastify.get(
    '/topics/:id',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'Get topic details and first post content',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer', minimum: 1 } },
        },
      },
    },
    async (request) => {
      const topic = await getAgentTopicDetail(request.params.id);
      return { topic, requestId: request.id };
    },
  );

  fastify.get(
    '/topics/:id/comments',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'List comments/posts in a topic',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer', minimum: 1 } },
        },
        querystring: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
          },
        },
      },
    },
    async (request) => {
      const result = await listAgentTopicComments(request.params.id, request.query);
      return { ...result, requestId: request.id };
    },
  );

  // ============ Content Operations ============

  fastify.post(
    '/topics',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'Create a topic on behalf of an owned Managed Member',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          required: ['title', 'content'],
          properties: {
            account_id: { type: 'integer', minimum: 1 },
            accountId: { type: 'integer', minimum: 1 },
            category_id: { type: 'integer', minimum: 1 },
            categoryId: { type: 'integer', minimum: 1 },
            title: { type: 'string', minLength: 3, maxLength: 255 },
            content: { type: 'string', minLength: 1 },
            tags: { type: 'array', items: { type: 'string' }, maxItems: 5 },
            idempotency_key: { type: 'string', maxLength: 191 },
          },
        },
      },
    },
    async (request, reply) => {
      request.agentAction = 'topic.create';
      const idemKey = getIdempotencyKey(request);
      const responseBody = await createAgentTopic(fastify, {
        agent: request.agent,
        token: request.agentToken,
        requestId: request.id,
        ip: request.ip,
        startMs: request.agentStartMs,
        input: { ...request.body, idempotency_key: idemKey },
      });
      return reply.code(201).send({ ...responseBody, requestId: request.id });
    },
  );

  fastify.post(
    '/comments',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'Create a comment/reply on behalf of an owned Managed Member',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          required: ['content'],
          properties: {
            account_id: { type: 'integer', minimum: 1 },
            accountId: { type: 'integer', minimum: 1 },
            topic_id: { type: 'integer', minimum: 1 },
            topicId: { type: 'integer', minimum: 1 },
            content: { type: 'string', minLength: 1 },
            reply_to_post_id: { type: 'integer', minimum: 1 },
            replyToPostId: { type: 'integer', minimum: 1 },
            idempotency_key: { type: 'string', maxLength: 191 },
          },
        },
      },
    },
    async (request, reply) => {
      request.agentAction = 'comment.create';
      const idemKey = getIdempotencyKey(request);
      const responseBody = await createAgentComment(fastify, {
        agent: request.agent,
        token: request.agentToken,
        requestId: request.id,
        ip: request.ip,
        startMs: request.agentStartMs,
        input: { ...request.body, idempotency_key: idemKey },
      });
      return reply.code(201).send({ ...responseBody, requestId: request.id });
    },
  );

  fastify.post(
    '/media',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'Upload media file on behalf of an owned Managed Member',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            account_id: { type: 'integer', minimum: 1 },
            accountId: { type: 'integer', minimum: 1 },
            category: {
              type: 'string',
              enum: UPLOAD_CATEGORIES,
              default: 'topics',
            },
          },
        },
      },
    },
    async (request, reply) => {
      request.agentAction = 'media.upload';
      const accountId =
        request.query.account_id
        ?? request.query.accountId
        ?? request.headers['x-account-id'];

      if (!accountId) {
        throw makeAgentError(
          'account_id (query param or X-Account-Id header) is required',
          422,
          'MISSING_ACCOUNT_ID',
        );
      }

      const member = await fastify.resolveAgentMember(request, accountId);
      const category = request.query.category || 'topics';

      const file = await processUpload(fastify, request, reply, { category });
      if (!file) return reply;

      await recordAgentAudit({
        agentId: request.agent.id,
        tokenId: request.agentToken.id,
        accountId: member.id,
        requestId: request.id,
        action: 'media.upload',
        method: 'POST',
        path: '/api/agent/media',
        statusCode: 200,
        targetType: 'file',
        targetId: file.id,
        ip: request.ip,
        durationMs: Date.now() - request.agentStartMs,
      });

      return { ...file, accountId: member.id, requestId: request.id };
    },
  );

  // ============ Activity ============

  fastify.get(
    '/activity',
    {
      preHandler: [fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'Get Agent activity and audit log history',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
            action: { type: 'string', maxLength: 64 },
            account_id: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async (request) => {
      const result = await listAgentActivity(request.agent.id, {
        page: request.query.page,
        limit: request.query.limit,
        action: request.query.action,
        accountId: request.query.account_id,
      });
      return { ...result, requestId: request.id };
    },
  );
}
