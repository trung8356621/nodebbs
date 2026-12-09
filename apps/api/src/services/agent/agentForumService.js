import dns from 'node:dns/promises';
import net from 'node:net';
import { eq, and, desc, asc, sql, count, like, gte } from 'drizzle-orm';
import db from '../../db/index.js';
import { users, agentAuditLogs } from '../../db/schema.js';
import { categories, topics, posts } from '../../modules/forum/db/schema.js';
import { createTopic } from '../../modules/forum/services/topicCreateService.js';
import { createPost } from '../../modules/forum/services/postCreateService.js';
import { processBufferUpload } from '../uploadService.js';
import {
  resolveOwnedMember,
  listManagedMembers,
  checkIdempotency,
  saveIdempotency,
  recordAgentAudit,
  makeAgentError,
} from './agentService.js';

const MAX_REMOTE_MEDIA_BYTES = 20 * 1024 * 1024;

function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateIp(lower.slice(7));
    }
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true;
    }
    return false;
  }
  return true;
}

/**
 * SSRF-safe remote media fetch for MCP `upload_media`.
 */
export async function fetchSafeRemoteMedia(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    throw makeAgentError('Invalid media URL', 422, 'INVALID_MEDIA_URL');
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw makeAgentError('Only http/https media URLs are allowed', 422, 'INVALID_MEDIA_URL');
  }

  if (url.username || url.password) {
    throw makeAgentError('Media URL must not include credentials', 422, 'INVALID_MEDIA_URL');
  }

  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw makeAgentError('Private or local hostnames are forbidden', 403, 'SSRF_BLOCKED');
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw makeAgentError('Private IP addresses are forbidden', 403, 'SSRF_BLOCKED');
    }
  } else {
    let records;
    try {
      records = await dns.lookup(host, { all: true });
    } catch {
      throw makeAgentError('Unable to resolve media host', 422, 'MEDIA_HOST_UNRESOLVABLE');
    }
    if (!records || records.length === 0 || records.some((r) => isPrivateIp(r.address))) {
      throw makeAgentError('Resolved host IP is private or forbidden', 403, 'SSRF_BLOCKED');
    }
  }

  const res = await fetch(url.toString(), {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  });

  if (res.status >= 300 && res.status < 400) {
    throw makeAgentError('HTTP redirects are not allowed for remote media upload', 422, 'MEDIA_REDIRECT_FORBIDDEN');
  }

  if (!res.ok) {
    throw makeAgentError(`Failed to fetch remote media (HTTP ${res.status})`, 422, 'MEDIA_FETCH_FAILED');
  }

  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > MAX_REMOTE_MEDIA_BYTES) {
    throw makeAgentError('Remote media exceeds 20MB limit', 422, 'FILE_TOO_LARGE');
  }

  const arrayBuffer = await res.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_REMOTE_MEDIA_BYTES) {
    throw makeAgentError('Remote media exceeds 20MB limit', 422, 'FILE_TOO_LARGE');
  }

  const mimetype = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  const pathnameName = url.pathname.split('/').pop() || 'upload';
  return {
    buffer: Buffer.from(arrayBuffer),
    filename: pathnameName,
    mimetype,
  };
}

export async function getAgentInfo(agent, token) {
  const members = await listManagedMembers(agent.id, { page: 1, limit: 1 });
  return {
    agent: {
      id: agent.id,
      name: agent.name,
      description: agent.description,
      status: agent.status,
      rateLimitMax: agent.rateLimitMax,
      maxAccounts: agent.maxAccounts,
      lastUsedAt: agent.lastUsedAt,
      createdAt: agent.createdAt,
    },
    token: {
      id: token.id,
      label: token.label,
      keyId: token.keyId,
      expiresAt: token.expiresAt,
    },
    role: 'agent',
    managedMemberCount: members.total,
  };
}

export async function getForumOverview(agentId) {
  const [catStats, [{ totalTopics }], [{ totalPosts }], members] = await Promise.all([
    db
      .select({
        id: categories.id,
        name: categories.name,
        slug: categories.slug,
        topicCount: sql`COUNT(${topics.id})`.mapWith(Number),
      })
      .from(categories)
      .leftJoin(
        topics,
        and(
          eq(topics.categoryId, categories.id),
          eq(topics.isDeleted, false),
          eq(topics.approvalStatus, 'approved'),
        ),
      )
      .where(eq(categories.isPrivate, false))
      .groupBy(categories.id, categories.name, categories.slug)
      .orderBy(asc(categories.position), asc(categories.id)),
    db
      .select({ totalTopics: count() })
      .from(topics)
      .innerJoin(categories, eq(topics.categoryId, categories.id))
      .where(and(eq(topics.isDeleted, false), eq(topics.approvalStatus, 'approved'), eq(categories.isPrivate, false))),
    db
      .select({ totalPosts: count() })
      .from(posts)
      .where(and(eq(posts.isDeleted, false), eq(posts.approvalStatus, 'approved'))),
    listManagedMembers(agentId, { page: 1, limit: 1 }),
  ]);

  return {
    totalPublicTopics: Number(totalTopics),
    totalApprovedPosts: Number(totalPosts),
    managedMemberCount: members.total,
    categories: catStats,
  };
}

export async function listPublicCategories() {
  return db
    .select({
      id: categories.id,
      name: categories.name,
      slug: categories.slug,
      description: categories.description,
      parentId: categories.parentId,
      position: categories.position,
      isPrivate: categories.isPrivate,
    })
    .from(categories)
    .where(eq(categories.isPrivate, false))
    .orderBy(asc(categories.position), asc(categories.id));
}

export async function listAgentTopics({ categoryId, accountId, search, page = 1, limit = 20 } = {}) {
  const offset = (page - 1) * limit;
  const conditions = [
    eq(topics.isDeleted, false),
    eq(topics.approvalStatus, 'approved'),
    eq(categories.isPrivate, false),
  ];
  if (categoryId) conditions.push(eq(topics.categoryId, Number(categoryId)));
  if (accountId) conditions.push(eq(topics.userId, Number(accountId)));
  if (search?.trim()) conditions.push(like(topics.title, `%${search.trim()}%`));

  const whereClause = and(...conditions);

  const [items, [{ total }]] = await Promise.all([
    db
      .select({
        id: topics.id,
        title: topics.title,
        slug: topics.slug,
        categoryId: topics.categoryId,
        categoryName: categories.name,
        userId: topics.userId,
        authorUsername: users.username,
        authorName: users.name,
        authorIsAi: users.isAi,
        postCount: topics.postCount,
        viewCount: topics.viewCount,
        isClosed: topics.isClosed,
        isPinned: topics.isPinned,
        createdAt: topics.createdAt,
        lastPostAt: topics.lastPostAt,
      })
      .from(topics)
      .innerJoin(categories, eq(topics.categoryId, categories.id))
      .innerJoin(users, eq(topics.userId, users.id))
      .where(whereClause)
      .orderBy(desc(topics.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ total: count() })
      .from(topics)
      .innerJoin(categories, eq(topics.categoryId, categories.id))
      .where(whereClause),
  ]);

  return { items, page, limit, total: Number(total) };
}

export async function getAgentTopicDetail(topicId) {
  const [topic] = await db
    .select({
      id: topics.id,
      title: topics.title,
      slug: topics.slug,
      categoryId: topics.categoryId,
      categoryName: categories.name,
      isPrivate: categories.isPrivate,
      userId: topics.userId,
      authorUsername: users.username,
      authorName: users.name,
      authorIsAi: users.isAi,
      postCount: topics.postCount,
      viewCount: topics.viewCount,
      isClosed: topics.isClosed,
      isDeleted: topics.isDeleted,
      approvalStatus: topics.approvalStatus,
      createdAt: topics.createdAt,
      lastPostAt: topics.lastPostAt,
    })
    .from(topics)
    .innerJoin(categories, eq(topics.categoryId, categories.id))
    .innerJoin(users, eq(topics.userId, users.id))
    .where(eq(topics.id, Number(topicId)))
    .limit(1);

  if (!topic || topic.isDeleted || topic.isPrivate || topic.approvalStatus !== 'approved') {
    throw makeAgentError('Topic not found', 404, 'TOPIC_NOT_FOUND');
  }

  const [firstPost] = await db
    .select({
      id: posts.id,
      content: posts.content,
      postNumber: posts.postNumber,
      createdAt: posts.createdAt,
    })
    .from(posts)
    .where(and(eq(posts.topicId, topic.id), eq(posts.postNumber, 1), eq(posts.isDeleted, false)))
    .limit(1);

  return { ...topic, content: firstPost?.content || null };
}

export async function listAgentTopicComments(topicId, { page = 1, limit = 20 } = {}) {
  const [topic] = await db
    .select({
      id: topics.id,
      isDeleted: topics.isDeleted,
      approvalStatus: topics.approvalStatus,
      isPrivate: categories.isPrivate,
    })
    .from(topics)
    .innerJoin(categories, eq(topics.categoryId, categories.id))
    .where(eq(topics.id, Number(topicId)))
    .limit(1);

  if (!topic || topic.isDeleted || topic.isPrivate || topic.approvalStatus !== 'approved') {
    throw makeAgentError('Topic not found', 404, 'TOPIC_NOT_FOUND');
  }

  const offset = (page - 1) * limit;
  const whereClause = and(
    eq(posts.topicId, topic.id),
    eq(posts.isDeleted, false),
    eq(posts.approvalStatus, 'approved'),
  );

  const [items, [{ total }]] = await Promise.all([
    db
      .select({
        id: posts.id,
        topicId: posts.topicId,
        userId: posts.userId,
        authorUsername: users.username,
        authorName: users.name,
        authorIsAi: users.isAi,
        content: posts.content,
        postNumber: posts.postNumber,
        replyToPostId: posts.replyToPostId,
        createdAt: posts.createdAt,
      })
      .from(posts)
      .innerJoin(users, eq(posts.userId, users.id))
      .where(whereClause)
      .orderBy(asc(posts.postNumber))
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(posts).where(whereClause),
  ]);

  return { items, page, limit, total: Number(total) };
}

export async function createAgentTopic(fastify, { agent, token, requestId, ip, startMs = Date.now(), input }) {
  const accountId = input.account_id ?? input.accountId;
  const categoryId = input.category_id ?? input.categoryId;
  const idempotencyKey = input.idempotency_key ?? input.idempotencyKey ?? null;

  if (!accountId) throw makeAgentError('account_id is required', 422, 'MISSING_ACCOUNT_ID');
  if (!categoryId) throw makeAgentError('category_id is required', 422, 'MISSING_CATEGORY_ID');

  const member = await resolveOwnedMember(fastify, agent.id, accountId);

  const path = '/api/agent/topics';
  const payload = {
    accountId: member.id,
    categoryId: Number(categoryId),
    title: input.title,
    content: input.content,
    tags: input.tags || [],
  };

  const idem = await checkIdempotency(agent.id, 'POST', path, idempotencyKey, payload);
  if (idem?.hit) {
    return { ...idem.responseBody, idempotent: true };
  }

  const syntheticRequest = { user: member, headers: {} };
  if (fastify.policy) {
    const candidate = [payload.title, payload.content, ...payload.tags].filter(Boolean).join('\n');
    const decision = await fastify.policy.inspect(candidate, 'topic', null, member.id);
    syntheticRequest.policyDecision = decision;
    if (decision.action === 'BLOCK') {
      throw makeAgentError('Content blocked by community policy', 422, 'POLICY_BLOCKED', { decisionId: decision.id });
    }
  }

  const result = await createTopic(fastify, syntheticRequest, {
    title: payload.title,
    categoryId: payload.categoryId,
    content: payload.content,
    tags: payload.tags,
  });

  const responseBody = {
    topic: result.topic,
    firstPost: result.firstPost,
    message: result.message,
    requiresApproval: result.requiresApproval,
    idempotent: false,
  };

  if (idempotencyKey) {
    await saveIdempotency(agent.id, 'POST', path, idempotencyKey, idem.payloadHash, 201, responseBody);
  }

  await recordAgentAudit({
    agentId: agent.id,
    tokenId: token.id,
    accountId: member.id,
    requestId,
    action: 'topic.create',
    method: 'POST',
    path,
    statusCode: 201,
    targetType: 'topic',
    targetId: result.topic.id,
    ip,
    durationMs: Date.now() - startMs,
  });

  return responseBody;
}

export async function createAgentComment(fastify, { agent, token, requestId, ip, startMs = Date.now(), input }) {
  const accountId = input.account_id ?? input.accountId;
  const topicId = input.topic_id ?? input.topicId;
  const replyToPostId = input.reply_to_post_id ?? input.replyToPostId;
  const idempotencyKey = input.idempotency_key ?? input.idempotencyKey ?? null;

  if (!accountId) throw makeAgentError('account_id is required', 422, 'MISSING_ACCOUNT_ID');
  if (!topicId) throw makeAgentError('topic_id is required', 422, 'MISSING_TOPIC_ID');

  const member = await resolveOwnedMember(fastify, agent.id, accountId);

  const path = '/api/agent/comments';
  const payload = {
    accountId: member.id,
    topicId: Number(topicId),
    content: input.content,
    replyToPostId: replyToPostId ? Number(replyToPostId) : undefined,
  };

  const idem = await checkIdempotency(agent.id, 'POST', path, idempotencyKey, payload);
  if (idem?.hit) {
    return { ...idem.responseBody, idempotent: true };
  }

  const syntheticRequest = { user: member, headers: {} };
  if (fastify.policy) {
    const decision = await fastify.policy.inspect(payload.content, 'post', null, member.id);
    syntheticRequest.policyDecision = decision;
    if (decision.action === 'BLOCK') {
      throw makeAgentError('Content blocked by community policy', 422, 'POLICY_BLOCKED', { decisionId: decision.id });
    }
  }

  const result = await createPost(fastify, syntheticRequest, {
    topicId: payload.topicId,
    content: payload.content,
    replyToPostId: payload.replyToPostId,
  });

  const responseBody = {
    post: result.post,
    message: result.message,
    requiresApproval: result.requiresApproval,
    idempotent: false,
  };

  if (idempotencyKey) {
    await saveIdempotency(agent.id, 'POST', path, idempotencyKey, idem.payloadHash, 201, responseBody);
  }

  await recordAgentAudit({
    agentId: agent.id,
    tokenId: token.id,
    accountId: member.id,
    requestId,
    action: 'comment.create',
    method: 'POST',
    path,
    statusCode: 201,
    targetType: 'post',
    targetId: result.post.id,
    ip,
    durationMs: Date.now() - startMs,
  });

  return responseBody;
}

export async function uploadAgentMediaFromInput(fastify, { agent, token, requestId, ip, startMs = Date.now(), input }) {
  const accountId = input.account_id ?? input.accountId;
  const category = input.category || 'topics';
  if (!accountId) throw makeAgentError('account_id is required', 422, 'MISSING_ACCOUNT_ID');

  const member = await resolveOwnedMember(fastify, agent.id, accountId);

  let buffer, filename, mimetype;
  if (input.source_url || input.sourceUrl) {
    ({ buffer, filename, mimetype } = await fetchSafeRemoteMedia(input.source_url ?? input.sourceUrl));
    if (input.filename) filename = input.filename;
  } else if (input.base64_data || input.base64Data) {
    const raw = String(input.base64_data ?? input.base64Data).replace(/^data:[^;]+;base64,/, '');
    buffer = Buffer.from(raw, 'base64');
    filename = input.filename || 'upload.png';
    mimetype = input.mimetype || 'image/png';
  } else {
    throw makeAgentError('Either base64_data or source_url is required', 422, 'MISSING_MEDIA_SOURCE');
  }

  const file = await processBufferUpload(fastify, member, {
    buffer,
    filename,
    mimetype,
    category,
  });

  await recordAgentAudit({
    agentId: agent.id,
    tokenId: token.id,
    accountId: member.id,
    requestId,
    action: 'media.upload',
    method: 'POST',
    path: '/mcp/agent:upload_media',
    statusCode: 200,
    targetType: 'file',
    targetId: file.id,
    ip,
    durationMs: Date.now() - startMs,
  });

  return { ...file, accountId: member.id };
}

export async function getActivitySummary(agentId, { hours = 24 } = {}) {
  const since = new Date(Date.now() - hours * 60 * 60 * 1000);
  const whereClause = and(
    eq(agentAuditLogs.agentId, agentId),
    gte(agentAuditLogs.createdAt, since),
  );

  const [byAction, byAccount, errorCountRow] = await Promise.all([
    db
      .select({
        action: agentAuditLogs.action,
        count: count(),
      })
      .from(agentAuditLogs)
      .where(whereClause)
      .groupBy(agentAuditLogs.action),
    db
      .select({
        accountId: agentAuditLogs.accountId,
        count: count(),
      })
      .from(agentAuditLogs)
      .where(whereClause)
      .groupBy(agentAuditLogs.accountId),
    db
      .select({ errors: count() })
      .from(agentAuditLogs)
      .where(and(whereClause, gte(agentAuditLogs.statusCode, 400))),
  ]);

  return {
    windowHours: hours,
    since: since.toISOString(),
    totalErrors: Number(errorCountRow[0]?.errors ?? 0),
    byAction: byAction.map((r) => ({ action: r.action, count: Number(r.count) })),
    byAccount: byAccount.map((r) => ({ accountId: r.accountId, count: Number(r.count) })),
  };
}
