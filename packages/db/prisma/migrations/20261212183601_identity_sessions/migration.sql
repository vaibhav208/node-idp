-- AlterTable
ALTER TABLE "identity"."users" ALTER COLUMN "role" SET DEFAULT 'viewer';

-- CreateTable
CREATE TABLE "identity"."sessions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "token_hash" BYTEA NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "identity"."sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "identity"."sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "identity"."sessions"("expires_at");

-- AddForeignKey
ALTER TABLE "identity"."sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "identity"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ======================================================================
-- Hand-written: constraints Prisma's diff ignores (keep schema.prisma comments in sync).
-- ======================================================================
ALTER TABLE "identity"."sessions"
  ADD CONSTRAINT "sessions_token_hash_check" CHECK (octet_length("token_hash") = 32),
  ADD CONSTRAINT "sessions_expires_at_check" CHECK ("expires_at" > "created_at");
