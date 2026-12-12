-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "apps";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "audit";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "events";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "identity";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "inventory";

-- CreateTable
CREATE TABLE "identity"."users" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "github_id" BIGINT NOT NULL,
    "github_login" TEXT NOT NULL,
    "name" TEXT,
    "role" TEXT NOT NULL DEFAULT 'developer',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory"."aws_accounts" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "account_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "aws_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory"."servers" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "aws_account_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "placement" TEXT NOT NULL,
    "instance_type" TEXT NOT NULL,
    "instance_id" TEXT,
    "private_ip" INET,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "servers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory"."catalog_options" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "kind" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "catalog_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apps"."applications" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "display_name" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apps"."repositories" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "application_id" UUID NOT NULL,
    "github_owner" TEXT NOT NULL,
    "github_owner_id" BIGINT NOT NULL,
    "github_repo" TEXT NOT NULL,
    "github_repo_id" BIGINT NOT NULL,
    "default_branch" TEXT NOT NULL DEFAULT 'main',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "repositories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apps"."environments" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "application_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "server_id" UUID NOT NULL,
    "port" INTEGER NOT NULL,
    "deploy_path" TEXT NOT NULL,
    "memory_mb" INTEGER NOT NULL,
    "domain" TEXT,
    "deploy_role_arn" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "environments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apps"."spec_revisions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "environment_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "spec" JSONB NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spec_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit"."events" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "subject_type" TEXT,
    "subject_id" UUID,
    "correlation_id" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "events"."outbox" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(6),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,

    CONSTRAINT "outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_github_id_key" ON "identity"."users"("github_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_github_login_key" ON "identity"."users"("github_login");

-- CreateIndex
CREATE UNIQUE INDEX "aws_accounts_account_id_key" ON "inventory"."aws_accounts"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "servers_instance_id_key" ON "inventory"."servers"("instance_id");

-- CreateIndex
CREATE UNIQUE INDEX "servers_aws_account_id_name_key" ON "inventory"."servers"("aws_account_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "catalog_options_kind_value_key" ON "inventory"."catalog_options"("kind", "value");

-- CreateIndex
CREATE UNIQUE INDEX "applications_name_key" ON "apps"."applications"("name");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_application_id_key" ON "apps"."repositories"("application_id");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_github_repo_id_key" ON "apps"."repositories"("github_repo_id");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_github_owner_github_repo_key" ON "apps"."repositories"("github_owner", "github_repo");

-- CreateIndex
CREATE UNIQUE INDEX "environments_domain_key" ON "apps"."environments"("domain");

-- CreateIndex
CREATE UNIQUE INDEX "environments_application_id_name_key" ON "apps"."environments"("application_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "environments_server_id_port_key" ON "apps"."environments"("server_id", "port");

-- CreateIndex
CREATE UNIQUE INDEX "environments_server_id_deploy_path_key" ON "apps"."environments"("server_id", "deploy_path");

-- CreateIndex
CREATE UNIQUE INDEX "spec_revisions_environment_id_revision_key" ON "apps"."spec_revisions"("environment_id", "revision");

-- CreateIndex
CREATE INDEX "events_subject_type_subject_id_idx" ON "audit"."events"("subject_type", "subject_id");

-- CreateIndex
CREATE INDEX "events_occurred_at_idx" ON "audit"."events"("occurred_at");

-- CreateIndex
CREATE INDEX "outbox_published_at_occurred_at_idx" ON "events"."outbox"("published_at", "occurred_at");

-- AddForeignKey
ALTER TABLE "inventory"."servers" ADD CONSTRAINT "servers_aws_account_id_fkey" FOREIGN KEY ("aws_account_id") REFERENCES "inventory"."aws_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apps"."repositories" ADD CONSTRAINT "repositories_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "apps"."applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apps"."environments" ADD CONSTRAINT "environments_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "apps"."applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apps"."spec_revisions" ADD CONSTRAINT "spec_revisions_environment_id_fkey" FOREIGN KEY ("environment_id") REFERENCES "apps"."environments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ======================================================================
-- Hand-written below this line. schema.prisma can't express CHECK
-- constraints or triggers, and Prisma's diff ignores them, so they live
-- only in migration SQL. Keep the comments in schema.prisma in sync.
-- ======================================================================

-- identity
ALTER TABLE "identity"."users"
  ADD CONSTRAINT "users_role_check" CHECK ("role" IN ('admin', 'developer', 'viewer')),
  ADD CONSTRAINT "users_github_id_check" CHECK ("github_id" > 0);

-- inventory
ALTER TABLE "inventory"."aws_accounts"
  ADD CONSTRAINT "aws_accounts_account_id_check" CHECK ("account_id" ~ '^[0-9]{12}$'),
  ADD CONSTRAINT "aws_accounts_region_check" CHECK ("region" ~ '^[a-z]{2}(-[a-z]+)+-[0-9]$');

ALTER TABLE "inventory"."servers"
  ADD CONSTRAINT "servers_name_check" CHECK ("name" ~ '^[a-z0-9-]{3,40}$'),
  ADD CONSTRAINT "servers_placement_check" CHECK ("placement" IN ('private_alb', 'public_ip')),
  ADD CONSTRAINT "servers_status_check"
    CHECK ("status" IN ('pending', 'provisioning', 'ready', 'failed', 'deleting', 'deleted')),
  ADD CONSTRAINT "servers_instance_id_check" CHECK ("instance_id" ~ '^i-[0-9a-f]{8,17}$');

ALTER TABLE "inventory"."catalog_options"
  ADD CONSTRAINT "catalog_options_kind_check" CHECK ("kind" ~ '^[a-z][a-z0-9_]{1,39}$');

-- apps
ALTER TABLE "apps"."applications"
  ADD CONSTRAINT "applications_name_check" CHECK ("name" ~ '^[a-z][a-z0-9-]{2,39}$');

ALTER TABLE "apps"."repositories"
  ADD CONSTRAINT "repositories_github_ids_check" CHECK ("github_owner_id" > 0 AND "github_repo_id" > 0);

ALTER TABLE "apps"."environments"
  ADD CONSTRAINT "environments_name_check" CHECK ("name" ~ '^[a-z][a-z0-9-]{1,19}$'),
  ADD CONSTRAINT "environments_port_check" CHECK ("port" BETWEEN 1024 AND 65535),
  ADD CONSTRAINT "environments_memory_mb_check" CHECK ("memory_mb" > 0),
  ADD CONSTRAINT "environments_deploy_path_check" CHECK ("deploy_path" ~ '^/var/www/idp/[a-z0-9-]{3,40}$'),
  ADD CONSTRAINT "environments_domain_check" CHECK ("domain" ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$');

ALTER TABLE "apps"."spec_revisions"
  ADD CONSTRAINT "spec_revisions_revision_check" CHECK ("revision" > 0);

-- audit
ALTER TABLE "audit"."events"
  ADD CONSTRAINT "events_actor_type_check" CHECK ("actor_type" IN ('user', 'system', 'github')),
  ADD CONSTRAINT "events_action_check" CHECK ("action" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$');

-- audit.events is append-only: reject UPDATE, DELETE and TRUNCATE for everyone.
CREATE FUNCTION "audit"."reject_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit.events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "events_append_only"
  BEFORE UPDATE OR DELETE ON "audit"."events"
  FOR EACH ROW EXECUTE FUNCTION "audit"."reject_change"();

CREATE TRIGGER "events_no_truncate"
  BEFORE TRUNCATE ON "audit"."events"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit"."reject_change"();

-- events
ALTER TABLE "events"."outbox"
  ADD CONSTRAINT "outbox_attempts_check" CHECK ("attempts" >= 0);
