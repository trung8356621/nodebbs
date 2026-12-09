import { eq, and, desc, sql, count, inArray } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import db from '../../db/index.js';
import {
  agents,
  agentTokens,
  agentIdempotencyKeys,
  agentAuditLogs,
  users,
} from '../../db/schema.js';
import { topics, posts } from '../../modules/forum/db/schema.js';
import {
  generateAgentToken,
  hashSecret,
  constantTimeEqual,
  hashPayload,
} from './crypto.js';
import { normalizeUsername } from '../../utils/normalization.js';
import { validateUsername, parseReservedUsernames } from '../../utils/validateUsername.js';

export function makeAgentError(message, statusCode, code, details = undefined) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  if (details !== undefined) err.details = details;
  return err;
}

/**
 * Authenticate an Agent token (keyId + full token).
 * Returns { agent, token } or throws structured 401/403 error.
 */
export async function authenticateAgentToken(parsed) {
  if (!parsed) {
    throw makeAgentError('Missing or invalid Agent API token', 401, 'AGENT_AUTH_INVALID');
  }

  const [tokenRow] = await db
    .select()
    .from(agentTokens)
    .where(eq(agentTokens.keyId, parsed.keyId))
    .limit(1);

  if (!tokenRow) {
    throw makeAgentError('Invalid Agent API token', 401, 'AGENT_AUTH_INVALID');
  }

  if (tokenRow.status !== 'active') {
    throw makeAgentError('Agent API token has been revoked', 401, 'AGENT_TOKEN_REVOKED');
  }

  if (tokenRow.expiresAt && new Date(tokenRow.expiresAt) <= new Date()) {
    throw makeAgentError('Agent API token has expired', 401, 'AGENT_TOKEN_EXPIRED');
  }

  const candidateHash = hashSecret(parsed.token);
  if (!constantTimeEqual(candidateHash, tokenRow.secretHash)) {
    throw makeAgentError('Invalid Agent API token', 401, 'AGENT_AUTH_INVALID');
  }

  const [agentRow] = await db
    .select()
    .from(agents)
    .where(eq(agents.id, tokenRow.agentId))
    .limit(1);

  if (!agentRow) {
    throw makeAgentError('Agent identity not found', 401, 'AGENT_NOT_FOUND');
  }

  if (agentRow.status !== 'active') {
    throw makeAgentError('Agent is disabled', 403, 'AGENT_DISABLED');
  }

  const now = new Date();
  await Promise.all([
    db.update(agentTokens).set({ lastUsedAt: now }).where(eq(agentTokens.id, tokenRow.id)),
    db.update(agents).set({ lastUsedAt: now }).where(eq(agents.id, agentRow.id)),
  ]);

  return { agent: agentRow, token: tokenRow };
}

/**
 * Resolve a Managed Member by ID and strictly verify ownership by `agentId`.
 * Rejects non-AI users, admin users, or members owned by another Agent.
 */
export async function resolveOwnedMember(fastify, agentId, accountId) {
  const id = Number(accountId);
  if (!Number.isInteger(id) || id <= 0) {
    throw makeAgentError('Invalid account_id', 422, 'INVALID_ACCOUNT_ID');
  }

  const [member] = await db
    .select()
    .from(users)
    .where(eq(users.id, id))
    .limit(1);

  if (!member || member.isDeleted) {
    throw makeAgentError('Managed member not found', 404, 'ACCOUNT_NOT_FOUND');
  }

  if (!member.isAi || member.managedByAgentId !== agentId) {
    throw makeAgentError(
      'Forbidden: account does not belong to this Agent',
      403,
      'ACCOUNT_OWNERSHIP_FORBIDDEN',
    );
  }

  if (member.role === 'admin') {
    throw makeAgentError(
      'Forbidden: Agent cannot act as an Admin account',
      403,
      'ACCOUNT_ADMIN_FORBIDDEN',
    );
  }

  const banStatus = await fastify.checkUserBanStatus(member);
  if (banStatus.isBanned) {
    throw makeAgentError(
      fastify.getBanMessage(banStatus),
      403,
      'ACCOUNT_BANNED',
    );
  }

  const enriched = await fastify.permission.enrichUser(member);
  delete enriched.passwordHash;
  if (enriched.isAdmin) {
    throw makeAgentError(
      'Forbidden: Agent cannot act as an Admin account',
      403,
      'ACCOUNT_ADMIN_FORBIDDEN',
    );
  }

  return enriched;
}

/**
 * Create a new Managed Member owned by `agent`.
 * Uses existing `users` table + default `user` RBAC role.
 */
export async function createManagedMember(fastify, agent, input) {
  if (agent.maxAccounts !== null && agent.maxAccounts !== undefined) {
    const [{ total }] = await db
      .select({ total: count() })
      .from(users)
      .where(and(eq(users.managedByAgentId, agent.id), eq(users.isDeleted, false)));
    if (Number(total) >= agent.maxAccounts) {
      throw makeAgentError(
        `Agent reached maximum managed accounts limit (${agent.maxAccounts})`,
        403,
        'MAX_ACCOUNTS_REACHED',
      );
    }
  }

  const normalizedUsername = normalizeUsername(input.username);
  const reservedUsernamesRaw = await fastify.settings.get('reserved_usernames', null);
  const usernameValidation = validateUsername(normalizedUsername, {
    reservedUsernames: parseReservedUsernames(reservedUsernamesRaw),
  });

  if (!usernameValidation.valid) {
    throw makeAgentError(usernameValidation.error, 422, 'INVALID_USERNAME');
  }

  const [existingUsername] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, normalizedUsername))
    .limit(1);

  if (existingUsername) {
    throw makeAgentError('Username is already taken', 409, 'USERNAME_CONFLICT');
  }

  // Managed AI members do not require manual email verification or UI login,
  // but we assign a random unguessable password hash so the column remains valid.
  const randomPassword = randomBytes(32).toString('hex');
  const passwordHash = await fastify.hashPassword(randomPassword);

  const aiProfile = buildAiProfile(input);

  const [newUser] = await db
    .insert(users)
    .values({
      username: normalizedUsername,
      email: null,
      passwordHash,
      name: input.name?.trim() || normalizedUsername,
      bio: input.bio?.trim() || null,
      avatar: input.avatar?.trim() || null,
      role: 'user',
      isEmailVerified: true,
      isAi: true,
      managedByAgentId: agent.id,
      aiProfile,
    })
    .returning();

  await fastify.permission.assignDefaultRoleToUser(newUser.id);
  const enriched = await fastify.permission.enrichUser(newUser);
  delete enriched.passwordHash;
  return formatManagedMember(enriched);
}

export async function updateManagedMember(fastify, agentId, accountId, input) {
  const member = await resolveOwnedMember(fastify, agentId, accountId);

  const updates = {};
  if (input.name !== undefined) updates.name = String(input.name).trim();
  if (input.bio !== undefined) updates.bio = input.bio === null ? null : String(input.bio).trim();
  if (input.avatar !== undefined) updates.avatar = input.avatar === null ? null : String(input.avatar).trim();

  const nextProfile = buildAiProfile(input, member.aiProfile || {});
  if (nextProfile !== undefined) {
    updates.aiProfile = nextProfile;
  }

  if (Object.keys(updates).length === 0) {
    return formatManagedMember(member);
  }

  const [updated] = await db
    .update(users)
    .set(updates)
    .where(and(eq(users.id, member.id), eq(users.managedByAgentId, agentId)))
    .returning();

  await fastify.clearUserCache(member.id);
  const enriched = await fastify.permission.enrichUser(updated);
  delete enriched.passwordHash;
  return formatManagedMember(enriched);
}

export async function listManagedMembers(agentId, { page = 1, limit = 20 } = {}) {
  const offset = (page - 1) * limit;
  const whereClause = and(
    eq(users.managedByAgentId, agentId),
    eq(users.isAi, true),
    eq(users.isDeleted, false),
  );

  const [rows, [{ total }]] = await Promise.all([
    db
      .select()
      .from(users)
      .where(whereClause)
      .orderBy(desc(users.createdAt))
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(users).where(whereClause),
  ]);

  const countsMap = await getMemberContentCounts(rows.map((r) => r.id));
  const items = rows.map((row) => {
    delete row.passwordHash;
    return formatManagedMember(row, countsMap.get(row.id));
  });

  return {
    items,
    page,
    limit,
    total: Number(total),
  };
}

export async function getManagedMember(fastify, agentId, accountId) {
  const member = await resolveOwnedMember(fastify, agentId, accountId);
  const countsMap = await getMemberContentCounts([member.id]);
  return formatManagedMember(member, countsMap.get(member.id));
}

async function getMemberContentCounts(userIds) {
  const map = new Map();
  if (!userIds || userIds.length === 0) return map;

  const [topicCounts, postCounts] = await Promise.all([
    db
      .select({ userId: topics.userId, count: count() })
      .from(topics)
      .where(and(inArray(topics.userId, userIds), eq(topics.isDeleted, false)))
      .groupBy(topics.userId),
    db
      .select({ userId: posts.userId, count: count() })
      .from(posts)
      .where(and(inArray(posts.userId, userIds), eq(posts.isDeleted, false)))
      .groupBy(posts.userId),
  ]);

  for (const row of topicCounts) {
    map.set(row.userId, { topicCount: Number(row.count), postCount: 0 });
  }
  for (const row of postCounts) {
    const cur = map.get(row.userId) || { topicCount: 0, postCount: 0 };
    cur.postCount = Number(row.count);
    map.set(row.userId, cur);
  }
  return map;
}

function buildAiProfile(input, existing = undefined) {
  const interests = input.interests ?? input.ai_profile?.interests ?? input.aiProfile?.interests;
  const persona = input.persona ?? input.ai_profile?.persona ?? input.aiProfile?.persona;
  const extra = input.ai_profile ?? input.aiProfile;

  if (interests === undefined && persona === undefined && extra === undefined) {
    return existing;
  }

  return {
    ...(existing && typeof existing === 'object' ? existing : {}),
    ...(extra && typeof extra === 'object' ? extra : {}),
    ...(interests !== undefined ? { interests } : {}),
    ...(persona !== undefined ? { persona } : {}),
  };
}

export function formatManagedMember(user, counts = { topicCount: 0, postCount: 0 }) {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    bio: user.bio,
    avatar: user.avatar,
    role: user.role,
    isAi: Boolean(user.isAi),
    isBanned: Boolean(user.isBanned),
    managedByAgentId: user.managedByAgentId,
    aiProfile: user.aiProfile || null,
    topicCount: counts?.topicCount ?? 0,
    postCount: counts?.postCount ?? 0,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

// ============ Idempotency ============

export async function checkIdempotency(agentId, method, path, key, payload) {
  if (!key) return null;
  const payloadHash = hashPayload(payload);

  const [existing] = await db
    .select()
    .from(agentIdempotencyKeys)
    .where(
      and(
        eq(agentIdempotencyKeys.agentId, agentId),
        eq(agentIdempotencyKeys.method, method),
        eq(agentIdempotencyKeys.path, path),
        eq(agentIdempotencyKeys.idempotencyKey, key),
      ),
    )
    .limit(1);

  if (!existing) return { hit: false, payloadHash };

  if (existing.payloadHash !== payloadHash) {
    throw makeAgentError(
      'Idempotency-Key reused with different request payload',
      409,
      'IDEMPOTENCY_CONFLICT',
    );
  }

  return {
    hit: true,
    statusCode: existing.statusCode,
    responseBody: existing.responseBody,
  };
}

export async function saveIdempotency(agentId, method, path, key, payloadHash, statusCode, responseBody) {
  if (!key) return;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db
    .insert(agentIdempotencyKeys)
    .values({
      agentId,
      idempotencyKey: key,
      method,
      path,
      payloadHash,
      statusCode,
      responseBody,
      expiresAt,
    })
    .onConflictDoNothing();
}

// ============ Audit Log ============

export async function recordAgentAudit(entry) {
  try {
    await db.insert(agentAuditLogs).values({
      agentId: entry.agentId ?? null,
      tokenId: entry.tokenId ?? null,
      accountId: entry.accountId ?? null,
      requestId: String(entry.requestId || 'unknown'),
      action: entry.action,
      method: entry.method,
      path: entry.path,
      statusCode: entry.statusCode,
      errorCode: entry.errorCode ?? null,
      errorMessage: entry.errorMessage ?? null,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      ip: entry.ip ?? null,
      durationMs: entry.durationMs ?? null,
      metadata: entry.metadata ?? null,
    });
  } catch {
    // Never fail the main request if audit logging encounters an error
  }
}

export async function listAgentActivity(agentId, { page = 1, limit = 30, action, accountId } = {}) {
  const offset = (page - 1) * limit;
  const conditions = [eq(agentAuditLogs.agentId, agentId)];
  if (action) conditions.push(eq(agentAuditLogs.action, action));
  if (accountId) conditions.push(eq(agentAuditLogs.accountId, Number(accountId)));

  const whereClause = and(...conditions);
  const [items, [{ total }]] = await Promise.all([
    db
      .select()
      .from(agentAuditLogs)
      .where(whereClause)
      .orderBy(desc(agentAuditLogs.createdAt))
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(agentAuditLogs).where(whereClause),
  ]);

  return {
    items,
    page,
    limit,
    total: Number(total),
  };
}

// ============ Admin Operations ============

export async function listAgents() {
  const agentRows = await db.select().from(agents).orderBy(desc(agents.createdAt));
  if (agentRows.length === 0) return [];

  const agentIds = agentRows.map((a) => a.id);
  const [memberCounts, activeTokenCounts] = await Promise.all([
    db
      .select({ agentId: users.managedByAgentId, count: count() })
      .from(users)
      .where(and(inArray(users.managedByAgentId, agentIds), eq(users.isDeleted, false)))
      .groupBy(users.managedByAgentId),
    db
      .select({ agentId: agentTokens.agentId, count: count() })
      .from(agentTokens)
      .where(and(inArray(agentTokens.agentId, agentIds), eq(agentTokens.status, 'active')))
      .groupBy(agentTokens.agentId),
  ]);

  const memberMap = new Map(memberCounts.map((r) => [r.agentId, Number(r.count)]));
  const tokenMap = new Map(activeTokenCounts.map((r) => [r.agentId, Number(r.count)]));

  return agentRows.map((a) => ({
    ...a,
    managedMemberCount: memberMap.get(a.id) ?? 0,
    activeTokenCount: tokenMap.get(a.id) ?? 0,
  }));
}

export async function getAgentDetail(agentId) {
  const [agent] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent) {
    throw makeAgentError('Agent not found', 404, 'AGENT_NOT_FOUND');
  }

  const [tokens, members, activity] = await Promise.all([
    db
      .select({
        id: agentTokens.id,
        agentId: agentTokens.agentId,
        label: agentTokens.label,
        keyId: agentTokens.keyId,
        status: agentTokens.status,
        expiresAt: agentTokens.expiresAt,
        revokedAt: agentTokens.revokedAt,
        lastUsedAt: agentTokens.lastUsedAt,
        createdAt: agentTokens.createdAt,
      })
      .from(agentTokens)
      .where(eq(agentTokens.agentId, agentId))
      .orderBy(desc(agentTokens.createdAt)),
    listManagedMembers(agentId, { page: 1, limit: 100 }),
    listAgentActivity(agentId, { page: 1, limit: 50 }),
  ]);

  return {
    agent,
    tokens,
    accounts: members.items,
    activity: activity.items,
  };
}

export async function createAgent({ name, description, rateLimitMax = 120, maxAccounts = null, createdByUserId, issueInitialToken = true, tokenLabel = 'default', expiresAt = null }) {
  const [agent] = await db
    .insert(agents)
    .values({
      name: String(name).trim(),
      description: description ? String(description).trim() : null,
      status: 'active',
      rateLimitMax: Number(rateLimitMax) || 120,
      maxAccounts: maxAccounts !== null && maxAccounts !== undefined ? Number(maxAccounts) : null,
      createdByUserId,
    })
    .returning();

  let issuedToken = null;
  if (issueInitialToken) {
    issuedToken = await issueAgentToken(agent.id, {
      label: tokenLabel,
      expiresAt,
      createdByUserId,
    });
  }

  return { agent, token: issuedToken };
}

export async function updateAgent(agentId, updates) {
  const [existing] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!existing) {
    throw makeAgentError('Agent not found', 404, 'AGENT_NOT_FOUND');
  }

  const values = {};
  if (updates.name !== undefined) values.name = String(updates.name).trim();
  if (updates.description !== undefined) values.description = updates.description === null ? null : String(updates.description).trim();
  if (updates.rateLimitMax !== undefined) values.rateLimitMax = Number(updates.rateLimitMax);
  if (updates.maxAccounts !== undefined) values.maxAccounts = updates.maxAccounts === null ? null : Number(updates.maxAccounts);
  if (updates.status !== undefined) {
    values.status = updates.status;
    values.disabledAt = updates.status === 'disabled' ? new Date() : null;
  }

  const [updated] = await db
    .update(agents)
    .set(values)
    .where(eq(agents.id, agentId))
    .returning();

  return updated;
}

export async function issueAgentToken(agentId, { label = 'default', expiresAt = null, createdByUserId = null } = {}) {
  const [agent] = await db.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent) {
    throw makeAgentError('Agent not found', 404, 'AGENT_NOT_FOUND');
  }

  const generated = generateAgentToken();
  const [row] = await db
    .insert(agentTokens)
    .values({
      agentId,
      label: label ? String(label).trim() : 'default',
      keyId: generated.keyId,
      secretHash: generated.secretHash,
      status: 'active',
      expiresAt: expiresAt ? new Date(expiresAt) : null,
      createdByUserId,
    })
    .returning({
      id: agentTokens.id,
      agentId: agentTokens.agentId,
      label: agentTokens.label,
      keyId: agentTokens.keyId,
      status: agentTokens.status,
      expiresAt: agentTokens.expiresAt,
      createdAt: agentTokens.createdAt,
    });

  return {
    ...row,
    plaintextToken: generated.token,
  };
}

export async function rotateAgentToken(agentId, tokenId, { label, expiresAt = null, createdByUserId = null } = {}) {
  const [existing] = await db
    .select()
    .from(agentTokens)
    .where(and(eq(agentTokens.id, tokenId), eq(agentTokens.agentId, agentId)))
    .limit(1);

  if (!existing) {
    throw makeAgentError('Token not found', 404, 'TOKEN_NOT_FOUND');
  }

  await db
    .update(agentTokens)
    .set({ status: 'revoked', revokedAt: new Date() })
    .where(eq(agentTokens.id, tokenId));

  return issueAgentToken(agentId, {
    label: label ?? existing.label ?? 'rotated',
    expiresAt: expiresAt !== undefined ? expiresAt : existing.expiresAt,
    createdByUserId,
  });
}

export async function revokeAgentToken(agentId, tokenId) {
  const [updated] = await db
    .update(agentTokens)
    .set({ status: 'revoked', revokedAt: new Date() })
    .where(and(eq(agentTokens.id, tokenId), eq(agentTokens.agentId, agentId)))
    .returning({
      id: agentTokens.id,
      agentId: agentTokens.agentId,
      label: agentTokens.label,
      keyId: agentTokens.keyId,
      status: agentTokens.status,
      revokedAt: agentTokens.revokedAt,
    });

  if (!updated) {
    throw makeAgentError('Token not found', 404, 'TOKEN_NOT_FOUND');
  }

  return updated;
}

export async function setManagedMemberStatus(fastify, agentId, accountId, { isBanned, bannedReason = null }) {
  const [member] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, Number(accountId)), eq(users.managedByAgentId, agentId)))
    .limit(1);

  if (!member) {
    throw makeAgentError('Managed member not found', 404, 'ACCOUNT_NOT_FOUND');
  }

  const [updated] = await db
    .update(users)
    .set({
      isBanned: Boolean(isBanned),
      bannedReason: isBanned ? (bannedReason || 'Disabled by administrator') : null,
      bannedUntil: null,
    })
    .where(eq(users.id, member.id))
    .returning();

  await fastify.clearUserCache(member.id);
  delete updated.passwordHash;
  return formatManagedMember(updated);
}
