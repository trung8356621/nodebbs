CREATE TABLE "public"."forum_ingest_integrations" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "name" varchar(120) NOT NULL,
  "key_id" varchar(32) NOT NULL,
  "secret_hash" text NOT NULL,
  "author_user_id" integer NOT NULL,
  "forum_id" varchar(64),
  "status" varchar(20) DEFAULT 'active' NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_by_user_id" integer,
  "last_used_at" timestamp with time zone,
  CONSTRAINT "forum_ingest_integrations_author_user_id_users_id_fk"
    FOREIGN KEY ("author_user_id") REFERENCES "public"."users" ("id") ON DELETE RESTRICT,
  CONSTRAINT "forum_ingest_integrations_created_by_user_id_users_id_fk"
    FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users" ("id") ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "forum_ingest_integrations_key_id_uidx" ON "public"."forum_ingest_integrations" ("key_id");
--> statement-breakpoint
CREATE INDEX "forum_ingest_integrations_author_idx" ON "public"."forum_ingest_integrations" ("author_user_id");
--> statement-breakpoint
CREATE INDEX "forum_ingest_integrations_status_idx" ON "public"."forum_ingest_integrations" ("status");
--> statement-breakpoint
-- Keep the external ref as a replay record; topic_id intentionally has no FK, matching the runtime schema.
CREATE TABLE "public"."forum_ingest_topic_refs" (
  "id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "integration_id" integer NOT NULL,
  "external_ref" varchar(191) NOT NULL,
  "payload_hash" varchar(64) NOT NULL,
  "topic_id" integer NOT NULL,
  "approval_status" varchar(20) NOT NULL,
  "requires_approval" integer DEFAULT 0 NOT NULL,
  "canonical_url" text NOT NULL,
  CONSTRAINT "forum_ingest_topic_refs_integration_id_fk"
    FOREIGN KEY ("integration_id") REFERENCES "public"."forum_ingest_integrations" ("id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX "forum_ingest_topic_refs_integration_ref_uidx" ON "public"."forum_ingest_topic_refs" ("integration_id", "external_ref");
--> statement-breakpoint
CREATE INDEX "forum_ingest_topic_refs_topic_idx" ON "public"."forum_ingest_topic_refs" ("topic_id");
