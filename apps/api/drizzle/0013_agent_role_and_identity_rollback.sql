-- Rollback for 0013_agent_role_and_identity.sql
-- Preserves users table rows (only drops AI columns if desired).

DROP TABLE IF EXISTS "agent_audit_logs";
DROP TABLE IF EXISTS "agent_idempotency_keys";
DROP TABLE IF EXISTS "agent_tokens";
DROP TABLE IF EXISTS "agents";

DROP INDEX IF EXISTS "users_managed_by_agent_idx";
ALTER TABLE "users" DROP COLUMN IF EXISTS "ai_profile";
ALTER TABLE "users" DROP COLUMN IF EXISTS "managed_by_agent_id";
ALTER TABLE "users" DROP COLUMN IF EXISTS "is_ai";
