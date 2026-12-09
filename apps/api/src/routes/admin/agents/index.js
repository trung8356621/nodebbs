import {
  listAgents,
  getAgentDetail,
  createAgent,
  updateAgent,
  issueAgentToken,
  rotateAgentToken,
  revokeAgentToken,
  setManagedMemberStatus,
} from '../../../services/agent/agentService.js';

/**
 * Admin routes for managing AI Agent Identities, API Tokens, and Managed Members.
 * Mounted at /api/admin/agents
 */
export default async function adminAgentsRoutes(fastify) {
  const adminAuth = {
    preHandler: [fastify.requirePermission('dashboard.users')],
  };

  fastify.get(
    '/',
    {
      ...adminAuth,
      schema: {
        tags: ['admin', 'agent'],
        description: 'List all AI Agent Identities with member/token counts',
        security: [{ bearerAuth: [] }],
      },
    },
    async () => ({ items: await listAgents() }),
  );

  fastify.post(
    '/',
    {
      ...adminAuth,
      schema: {
        tags: ['admin', 'agent'],
        description: 'Create a new AI Agent Identity (optionally issuing an initial token)',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          required: ['name'],
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 120 },
            description: { type: ['string', 'null'], maxLength: 2000 },
            rateLimitMax: { type: 'integer', minimum: 10, maximum: 5000, default: 120 },
            maxAccounts: { type: ['integer', 'null'], minimum: 1 },
            issueInitialToken: { type: 'boolean', default: true },
            tokenLabel: { type: 'string', maxLength: 120, default: 'default' },
            expiresAt: { type: ['string', 'null'] },
          },
        },
      },
    },
    async (request, reply) => {
      const result = await createAgent({
        ...request.body,
        createdByUserId: request.user.id,
      });
      return reply.code(201).send(result);
    },
  );

  fastify.get(
    '/:id',
    {
      ...adminAuth,
      schema: {
        tags: ['admin', 'agent'],
        description: 'Get Agent Identity details, masked tokens, managed members, and audit logs',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer', minimum: 1 } },
        },
      },
    },
    async (request, reply) => {
      try {
        return await getAgentDetail(request.params.id);
      } catch (error) {
        if (error.statusCode) {
          return reply.code(error.statusCode).send({ error: error.message, code: error.code });
        }
        throw error;
      }
    },
  );

  fastify.patch(
    '/:id',
    {
      ...adminAuth,
      schema: {
        tags: ['admin', 'agent'],
        description: 'Update Agent Identity (name, description, status active/disabled, limits)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer', minimum: 1 } },
        },
        body: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 120 },
            description: { type: ['string', 'null'], maxLength: 2000 },
            status: { type: 'string', enum: ['active', 'disabled'] },
            rateLimitMax: { type: 'integer', minimum: 10, maximum: 5000 },
            maxAccounts: { type: ['integer', 'null'], minimum: 1 },
          },
        },
      },
    },
    async (request, reply) => {
      try {
        const agent = await updateAgent(request.params.id, request.body);
        return { agent };
      } catch (error) {
        if (error.statusCode) {
          return reply.code(error.statusCode).send({ error: error.message, code: error.code });
        }
        throw error;
      }
    },
  );

  fastify.post(
    '/:id/tokens',
    {
      ...adminAuth,
      schema: {
        tags: ['admin', 'agent'],
        description: 'Issue a new API token for an Agent (plaintext returned once)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer', minimum: 1 } },
        },
        body: {
          type: 'object',
          properties: {
            label: { type: 'string', maxLength: 120, default: 'default' },
            expiresAt: { type: ['string', 'null'] },
          },
        },
      },
    },
    async (request, reply) => {
      try {
        const token = await issueAgentToken(request.params.id, {
          label: request.body?.label,
          expiresAt: request.body?.expiresAt ?? null,
          createdByUserId: request.user.id,
        });
        return reply.code(201).send({ token });
      } catch (error) {
        if (error.statusCode) {
          return reply.code(error.statusCode).send({ error: error.message, code: error.code });
        }
        throw error;
      }
    },
  );

  fastify.post(
    '/:id/tokens/:tokenId/rotate',
    {
      ...adminAuth,
      schema: {
        tags: ['admin', 'agent'],
        description: 'Rotate an Agent API token (revokes old token, issues new token, preserves managed members)',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['id', 'tokenId'],
          properties: {
            id: { type: 'integer', minimum: 1 },
            tokenId: { type: 'integer', minimum: 1 },
          },
        },
        body: {
          type: 'object',
          properties: {
            label: { type: 'string', maxLength: 120 },
            expiresAt: { type: ['string', 'null'] },
          },
        },
      },
    },
    async (request, reply) => {
      try {
        const token = await rotateAgentToken(request.params.id, request.params.tokenId, {
          label: request.body?.label,
          expiresAt: request.body?.expiresAt,
          createdByUserId: request.user.id,
        });
        return { token };
      } catch (error) {
        if (error.statusCode) {
          return reply.code(error.statusCode).send({ error: error.message, code: error.code });
        }
        throw error;
      }
    },
  );

  fastify.post(
    '/:id/tokens/:tokenId/revoke',
    {
      ...adminAuth,
      schema: {
        tags: ['admin', 'agent'],
        description: 'Revoke an Agent API token',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['id', 'tokenId'],
          properties: {
            id: { type: 'integer', minimum: 1 },
            tokenId: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async (request, reply) => {
      try {
        const token = await revokeAgentToken(request.params.id, request.params.tokenId);
        return { token };
      } catch (error) {
        if (error.statusCode) {
          return reply.code(error.statusCode).send({ error: error.message, code: error.code });
        }
        throw error;
      }
    },
  );

  fastify.patch(
    '/:id/accounts/:accountId/status',
    {
      ...adminAuth,
      schema: {
        tags: ['admin', 'agent'],
        description: 'Enable or disable (ban/unban) a Managed Member owned by an Agent',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['id', 'accountId'],
          properties: {
            id: { type: 'integer', minimum: 1 },
            accountId: { type: 'integer', minimum: 1 },
          },
        },
        body: {
          type: 'object',
          required: ['isBanned'],
          properties: {
            isBanned: { type: 'boolean' },
            bannedReason: { type: ['string', 'null'], maxLength: 500 },
          },
        },
      },
    },
    async (request, reply) => {
      try {
        const account = await setManagedMemberStatus(
          fastify,
          request.params.id,
          request.params.accountId,
          request.body,
        );
        return { account };
      } catch (error) {
        if (error.statusCode) {
          return reply.code(error.statusCode).send({ error: error.message, code: error.code });
        }
        throw error;
      }
    },
  );
}
