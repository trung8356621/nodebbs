import fp from 'fastify-plugin';
import { parseAgentBearer } from '../services/agent/crypto.js';
import {
  authenticateAgentToken,
  resolveOwnedMember,
  recordAgentAudit,
} from '../services/agent/agentService.js';

/**
 * Agent Authentication Plugin.
 * Provides `fastify.authenticateAgent` and `fastify.resolveAgentMember`.
 * Does NOT require browser cookies or session JWTs.
 */
async function agentAuthPlugin(fastify) {
  fastify.decorate('authenticateAgent', async function (request, reply) {
    const startMs = Date.now();
    const parsed = parseAgentBearer(
      request.headers.authorization,
      request.headers['x-agent-token'],
    );

    try {
      const { agent, token } = await authenticateAgentToken(parsed);
      request.agent = agent;
      request.agentToken = token;
      request.agentStartMs = startMs;
    } catch (error) {
      const statusCode = error.statusCode || 401;
      const code = error.code || 'AGENT_AUTH_INVALID';
      fastify.log.warn(
        {
          requestId: request.id,
          keyId: parsed?.keyId || null,
          code,
          ip: request.ip,
          path: request.url,
        },
        '[agent-auth] authentication failed',
      );
      await recordAgentAudit({
        agentId: null,
        tokenId: null,
        requestId: request.id,
        action: 'auth.failed',
        method: request.method,
        path: request.url.split('?')[0],
        statusCode,
        errorCode: code,
        errorMessage: error.message,
        ip: request.ip,
        durationMs: Date.now() - startMs,
        metadata: parsed?.keyId ? { keyId: parsed.keyId } : null,
      });
      return reply.code(statusCode).send({
        error: error.message,
        code,
        statusCode,
        requestId: request.id,
      });
    }
  });

  fastify.decorate('resolveAgentMember', async function (request, accountId) {
    const member = await resolveOwnedMember(fastify, request.agent.id, accountId);
    // Attach as request.user so shared domain services (createTopic, createPost, processUpload)
    // execute with the Managed Member's identity and permissions.
    request.user = member;
    return member;
  });
}

export default fp(agentAuthPlugin, {
  name: 'agent-auth',
  dependencies: ['db', 'auth', 'rbac'],
});
