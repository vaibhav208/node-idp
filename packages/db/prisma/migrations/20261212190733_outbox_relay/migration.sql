-- DropIndex
DROP INDEX "events"."outbox_published_at_occurred_at_idx";

-- AlterTable
ALTER TABLE "events"."outbox" ADD COLUMN     "actor_id" UUID,
ADD COLUMN     "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "correlation_id" TEXT;

-- CreateIndex
CREATE INDEX "outbox_published_at_available_at_idx" ON "events"."outbox"("published_at", "available_at");

-- ======================================================================
-- Hand-written: constraints Prisma's diff ignores (keep schema.prisma comments in sync).
-- ======================================================================
ALTER TABLE "events"."outbox"
  ADD CONSTRAINT "outbox_event_type_check" CHECK ("event_type" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$');
