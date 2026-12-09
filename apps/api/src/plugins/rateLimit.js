import fp from 'fastify-plugin';
import rateLimit from '@fastify/rate-limit';
import crypto from 'node:crypto';
import { parseAgentBearer } from '../services/agent/crypto.js';

/**
 * Public read-only shell endpoints hit heavily by Next.js SSR (generateMetadata +
 * root layout) from a shared localhost IP. Skipping only these GETs keeps auth /
 * payment / mutation endpoints under the normal limiter.
 */
const SSR_SHELL_ALLOWLIST = new Set([
  'GET /api',
  'GET /api/',
  'GET /api/settings',
]);

/** Header carrying the shared SSR→API secret (must match web SSR_INTERNAL_SECRET). */
const SSR_SECRET_HEADER = 'x-nodebbs-ssr';

function isSsrShellAllowlisted(request) {
  const method = String(request.method || 'GET').toUpperCase();
  if (method !== 'GET') return false;
  // onRequest runs before route match; use raw URL path (strip query).
  const path = String(request.url || '').split('?')[0];
  return SSR_SHELL_ALLOWLIST.has(`${method} ${path}`);
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verified Next.js SSR hop (server-to-server secret), not a client-spoofable IP/UA.
 * Secret is never shipped to browsers; apps/web proxy.js strips this header on
 * /api rewrites so browser-forged values cannot enter the SSR bucket.
 * Wrong/missing secret → normal guest/user/agent IP keys (no RBAC change; auth unchanged).
 */
function isVerifiedSsrRequest(request) {
  const expected = process.env.SSR_INTERNAL_SECRET || '';
  if (!expected) return false;
  const provided = request.headers[SSR_SECRET_HEADER];
  if (provided == null || provided === '') return false;
  return timingSafeEqualString(String(provided), expected);
}

async function rateLimitPlugin(fastify, opts) {
  // 先尝试可选认证，以便限速器可以识别用户或 Agent Token
  fastify.addHook('onRequest', async (request, reply) => {
    const agentCred = parseAgentBearer(
      request.headers.authorization,
      request.headers['x-agent-token'],
    );
    if (agentCred) {
      request.agentKeyId = agentCred.keyId;
      request.user = null;
      return;
    }
    try {
      await request.jwtVerify();
    } catch (error) {
      // 忽略错误，用户未登录
      request.user = null;
    }
  });

  // 注册 @fastify/rate-limit 插件
  await fastify.register(rateLimit, {
    global: true,
    allowList: async (request) => {
      try {
        const enabled = await fastify.settings.get('rate_limit_enabled', true);
        if (!enabled) {
          return true;
        }

        // Scoped bypass: SSR site shell only (not login/payment/mutations).
        if (isSsrShellAllowlisted(request)) {
          return true;
        }

        if (!request.user?.id || !fastify.permission?.hasRole) return false;
        return await fastify.permission.hasRole(request.user.id, 'admin');
      } catch {
        // 数据库未初始化时使用默认行为：应用限速
        return false;
      }
    },
    max: async (request, key) => {
      try {
        // Verified SSR read traffic: separate, higher ceiling so HTML crawls
        // do not exhaust the guest IP bucket (still rate-limited, not unlimited).
        if (typeof key === 'string' && key.startsWith('ssr:')) {
          const ssrMax = parseInt(process.env.SSR_RATE_LIMIT_MAX || '3000', 10);
          return Number.isFinite(ssrMax) && ssrMax > 0 ? ssrMax : 3000;
        }

        // 获取基础限制
        const maxRequests = await fastify.settings.get('rate_limit_max_requests', 100);

        // 如果是已登录用户，应用倍数
        if (request.user?.id) {
          const multiplier = await fastify.settings.get('rate_limit_auth_multiplier', 2);
          return Math.floor(maxRequests * multiplier);
        }

        return maxRequests;
      } catch {
        return 100;
      }
    },
    timeWindow: async (request, key) => {
      try {
        const windowMs = await fastify.settings.get('rate_limit_window_ms', 60000);
        return windowMs;
      } catch {
        return 60000;
      }
    },
    keyGenerator: (request) => {
      // Verified SSR first — do not share guest IP:127.0.0.1 quota with HTML crawls.
      if (isVerifiedSsrRequest(request)) {
        return 'ssr:internal';
      }
      // 使用 Agent keyId、用户 ID 或 IP 作为限速键
      if (request.agentKeyId) return `agent:${request.agentKeyId}`;
      return request.user?.id ? `user:${request.user.id}` : `ip:${request.ip}`;
    },
    errorResponseBuilder: (request, context) => {
      return {
        error: '请求过于频繁，请稍后再试',
        statusCode: 429,
        resetTime: new Date(Date.now() + context.ttl).toISOString(),
      };
    },
    addHeadersOnExceeding: {
      'x-ratelimit-limit': true,
      'x-ratelimit-remaining': true,
      'x-ratelimit-reset': true,
    },
    addHeaders: {
      'x-ratelimit-limit': true,
      'x-ratelimit-remaining': true,
      'x-ratelimit-reset': true,
      'retry-after': true,
    },
  });
}

export default fp(rateLimitPlugin, {
  name: 'rate-limit',
  dependencies: ['settings', 'auth'],
});
