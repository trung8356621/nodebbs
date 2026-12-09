import fp from 'fastify-plugin';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import env from '../config/env.js';
import { isOriginAllowed, parseAllowedOrigins } from '../utils/http-helpers.js';
import { resolveTrustedCorsOriginConfig } from '../utils/trusted-cors-origins.js';
import { createAgentMcpServer } from '../mcp/agentMcpServer.js';

/**
 * Remote MCP Server Plugin for NodeBBS Agent API.
 * Endpoint: POST /mcp/agent (Streamable HTTP, stateless per-request transport).
 * Reuses Agent API Token (`pbn_agent_...`) and all Agent business logic.
 */
async function mcpAgentPlugin(fastify) {
  const trustedCorsConfig = resolveTrustedCorsOriginConfig(process.env, { isDev: env.isDev });
  const allowedPatterns =
    trustedCorsConfig && trustedCorsConfig !== 'false'
      ? parseAllowedOrigins(trustedCorsConfig)
      : [];

  function isMcpOriginAllowed(origin) {
    if (!origin) return true; // Non-browser MCP clients omit Origin
    if (trustedCorsConfig === 'false') return false;
    if (allowedPatterns.length && isOriginAllowed(origin, allowedPatterns)) return true;
    if (env.isDev) {
      try {
        const u = new URL(origin);
        if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  async function verifyMcpOrigin(request, reply) {
    const origin = request.headers.origin;
    if (!isMcpOriginAllowed(origin)) {
      return reply.code(403).send({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Origin not allowed for MCP endpoint' },
        id: null,
      });
    }
  }

  fastify.post(
    '/mcp/agent',
    {
      preHandler: [verifyMcpOrigin, fastify.authenticateAgent],
      schema: {
        tags: ['agent'],
        description: 'Remote MCP Server endpoint (Streamable HTTP JSON-RPC)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const mcpServer = createAgentMcpServer(fastify, {
        agent: request.agent,
        token: request.agentToken,
        requestId: request.id,
        ip: request.ip,
      });

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      reply.hijack();
      reply.raw.setHeader('X-Request-Id', request.id);

      reply.raw.on('close', () => {
        transport.close().catch(() => {});
        mcpServer.close().catch(() => {});
      });

      await mcpServer.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    },
  );

  // Stateless Streamable HTTP does not keep persistent GET SSE streams or DELETE sessions
  const methodNotAllowed = async (request, reply) => {
    return reply.code(405).send({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Method not allowed. Use POST /mcp/agent for Streamable HTTP MCP requests.',
      },
      id: null,
    });
  };

  fastify.get('/mcp/agent', { preHandler: [verifyMcpOrigin, fastify.authenticateAgent] }, methodNotAllowed);
  fastify.delete('/mcp/agent', { preHandler: [verifyMcpOrigin, fastify.authenticateAgent] }, methodNotAllowed);
}

export default fp(mcpAgentPlugin, {
  name: 'mcp-agent',
  dependencies: ['db', 'auth', 'rbac', 'agent-auth'],
});
