-- AI Agent Role, Agent Identity, API Tokens, Managed Members, Idempotency & Audit Log
-- Idempotent migration (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS), safe to re-run.

-- 1. Users table additions for Managed Members
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_ai" boolean DEFAULT false NOT NULL;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "managed_by_agent_id" integer;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "ai_profile" jsonb;
CREATE INDEX IF NOT EXISTS "users_managed_by_agent_idx" ON "users" USING btree ("managed_by_agent_id");

-- 2. Agent Identities
CREATE TABLE IF NOT EXISTS "agents" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "name" varchar(120) NOT NULL,
  "description" text,
  "status" varchar(20) DEFAULT 'active' NOT NULL,
  "rate_limit_max" integer DEFAULT 120 NOT NULL,
  "max_accounts" integer,
  "created_by_user_id" integer,
  "last_used_at" timestamp with time zone,
  "disabled_at" timestamp with time zone,
  CONSTRAINT "agents_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action
);
CREATE INDEX IF NOT EXISTS "agents_status_idx" ON "agents" USING btree ("status");
CREATE INDEX IF NOT EXISTS "agents_created_by_idx" ON "agents" USING btree ("created_by_user_id");

-- 3. Agent API Tokens (hashed secrets only; separated from Agent Identity for rotation/revocation)
CREATE TABLE IF NOT EXISTS "agent_tokens" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "agent_id" integer NOT NULL,
  "label" varchar(120),
  "key_id" varchar(32) NOT NULL,
  "secret_hash" text NOT NULL,
  "status" varchar(20) DEFAULT 'active' NOT NULL,
  "expires_at" timestamp with time zone,
  "revoked_at" timestamp with time zone,
  "last_used_at" timestamp with time zone,
  "created_by_user_id" integer,
  CONSTRAINT "agent_tokens_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action,
  CONSTRAINT "agent_tokens_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action
);
CREATE UNIQUE INDEX IF NOT EXISTS "agent_tokens_key_id_uidx" ON "agent_tokens" USING btree ("key_id");
CREATE INDEX IF NOT EXISTS "agent_tokens_agent_id_idx" ON "agent_tokens" USING btree ("agent_id");
CREATE INDEX IF NOT EXISTS "agent_tokens_status_idx" ON "agent_tokens" USING btree ("status");

-- 4. Agent Idempotency Keys
CREATE TABLE IF NOT EXISTS "agent_idempotency_keys" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "agent_id" integer NOT NULL,
  "idempotency_key" varchar(191) NOT NULL,
  "method" varchar(16) NOT NULL,
  "path" varchar(255) NOT NULL,
  "payload_hash" varchar(64) NOT NULL,
  "status_code" integer NOT NULL,
  "response_body" jsonb NOT NULL,
  "expires_at" timestamp with time zone,
  CONSTRAINT "agent_idempotency_keys_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action
);
CREATE UNIQUE INDEX IF NOT EXISTS "agent_idempotency_unique_idx" ON "agent_idempotency_keys" USING btree ("agent_id", "method", "path", "idempotency_key");
CREATE INDEX IF NOT EXISTS "agent_idempotency_expires_idx" ON "agent_idempotency_keys" USING btree ("expires_at");

-- 5. Agent Audit Logs
CREATE TABLE IF NOT EXISTS "agent_audit_logs" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "agent_id" integer,
  "token_id" integer,
  "account_id" integer,
  "request_id" varchar(64) NOT NULL,
  "action" varchar(64) NOT NULL,
  "method" varchar(16) NOT NULL,
  "path" varchar(255) NOT NULL,
  "status_code" integer NOT NULL,
  "error_code" varchar(64),
  "error_message" text,
  "target_type" varchar(32),
  "target_id" integer,
  "ip" varchar(45),
  "duration_ms" integer,
  "metadata" jsonb,
  CONSTRAINT "agent_audit_logs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action,
  CONSTRAINT "agent_audit_logs_token_id_agent_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."agent_tokens"("id") ON DELETE set null ON UPDATE no action,
  CONSTRAINT "agent_audit_logs_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action
);
CREATE INDEX IF NOT EXISTS "agent_audit_agent_created_idx" ON "agent_audit_logs" USING btree ("agent_id", "created_at");
CREATE INDEX IF NOT EXISTS "agent_audit_account_idx" ON "agent_audit_logs" USING btree ("account_id");
CREATE INDEX IF NOT EXISTS "agent_audit_action_idx" ON "agent_audit_logs" USING btree ("action");
CREATE INDEX IF NOT EXISTS "agent_audit_request_id_idx" ON "agent_audit_logs" USING btree ("request_id");
