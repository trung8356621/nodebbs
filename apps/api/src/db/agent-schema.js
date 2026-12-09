import {
  pgTable,
  varchar,
  text,
  timestamp,
  integer,
  jsonb,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { $defaults } from './columns.js';
import { users } from './schema.js';

/**
 * AI Agent Identities (Single-Agent, Multi-Persona).
 * An Agent Identity owns Managed Members (users with isAi=true, managedByAgentId=agents.id)
 * and authenticates via one or more Agent API Tokens (agent_tokens).
 */
export const agents = pgTable(
  'agents',
  {
    ...$defaults,
    name: varchar('name', { length: 120 }).notNull(),
    description: text('description'),
    /** active | disabled */
    status: varchar('status', { length: 20 }).notNull().default('active'),
    /** Per-minute API rate limit for this agent. */
    rateLimitMax: integer('rate_limit_max').notNull().default(120),
    /** Optional cap on managed members (null = unlimited). */
    maxAccounts: integer('max_accounts'),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    disabledAt: timestamp('disabled_at', { withTimezone: true }),
  },
  (t) => [
    index('agents_status_idx').on(t.status),
    index('agents_created_by_idx').on(t.createdByUserId),
  ],
);

/**
 * Agent API Tokens.
 * Plaintext token format: pbn_agent_<keyId>.<secret>
 * Only SHA-256 hash is stored; plaintext is returned once on create/rotate.
 */
export const agentTokens = pgTable(
  'agent_tokens',
  {
    ...$defaults,
    agentId: integer('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    label: varchar('label', { length: 120 }),
    keyId: varchar('key_id', { length: 32 }).notNull(),
    secretHash: text('secret_hash').notNull(),
    /** active | revoked */
    status: varchar('status', { length: 20 }).notNull().default('active'),
    /** Null = non-expiring token (recommended for long-running agents). */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    uniqueIndex('agent_tokens_key_id_uidx').on(t.keyId),
    index('agent_tokens_agent_id_idx').on(t.agentId),
    index('agent_tokens_status_idx').on(t.status),
  ],
);

/**
 * Idempotency ledger for Agent write operations.
 * Same (agentId, method, path, idempotencyKey) + same payloadHash -> cached response.
 * Same key + different payloadHash -> 409 Conflict.
 */
export const agentIdempotencyKeys = pgTable(
  'agent_idempotency_keys',
  {
    ...$defaults,
    agentId: integer('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    idempotencyKey: varchar('idempotency_key', { length: 191 }).notNull(),
    method: varchar('method', { length: 16 }).notNull(),
    path: varchar('path', { length: 255 }).notNull(),
    payloadHash: varchar('payload_hash', { length: 64 }).notNull(),
    statusCode: integer('status_code').notNull(),
    responseBody: jsonb('response_body').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('agent_idempotency_unique_idx').on(
      t.agentId,
      t.method,
      t.path,
      t.idempotencyKey,
    ),
    index('agent_idempotency_expires_idx').on(t.expiresAt),
  ],
);

/**
 * Structured audit log for Agent API activity and authentication failures.
 * Never stores plaintext tokens.
 */
export const agentAuditLogs = pgTable(
  'agent_audit_logs',
  {
    ...$defaults,
    agentId: integer('agent_id').references(() => agents.id, {
      onDelete: 'set null',
    }),
    tokenId: integer('token_id').references(() => agentTokens.id, {
      onDelete: 'set null',
    }),
    accountId: integer('account_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    requestId: varchar('request_id', { length: 64 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    method: varchar('method', { length: 16 }).notNull(),
    path: varchar('path', { length: 255 }).notNull(),
    statusCode: integer('status_code').notNull(),
    errorCode: varchar('error_code', { length: 64 }),
    errorMessage: text('error_message'),
    targetType: varchar('target_type', { length: 32 }),
    targetId: integer('target_id'),
    ip: varchar('ip', { length: 45 }),
    durationMs: integer('duration_ms'),
    metadata: jsonb('metadata'),
  },
  (t) => [
    index('agent_audit_agent_created_idx').on(t.agentId, t.createdAt),
    index('agent_audit_account_idx').on(t.accountId),
    index('agent_audit_action_idx').on(t.action),
    index('agent_audit_request_id_idx').on(t.requestId),
  ],
);
