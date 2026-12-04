-- CreateEnum
CREATE TYPE "bridge_mode" AS ENUM ('dry_run', 'live');

-- CreateEnum
CREATE TYPE "run_status" AS ENUM ('running', 'succeeded', 'failed');

-- CreateEnum
CREATE TYPE "order_status" AS ENUM ('dry_run', 'confirmed', 'needs_attention', 'not_confirmed', 'changed_after_confirm', 'deleted_after_confirm', 'ignored');

-- CreateEnum
CREATE TYPE "role" AS ENUM ('admin', 'viewer');

-- CreateTable
CREATE TABLE "bridge_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "mode" "bridge_mode" NOT NULL DEFAULT 'dry_run',
    "go_live_date" DATE NOT NULL,
    "vendor_name" TEXT NOT NULL DEFAULT 'Kogler Industries',
    "odoo_partner_id" INTEGER,
    "odoo_partner_name" TEXT,
    "updated_by" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "bridge_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bridge_runs" (
    "id" BIGSERIAL NOT NULL,
    "trigger" TEXT NOT NULL,
    "mode" "bridge_mode" NOT NULL,
    "status" "run_status" NOT NULL DEFAULT 'running',
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "pos_seen" INTEGER NOT NULL DEFAULT 0,
    "orders_created" INTEGER NOT NULL DEFAULT 0,
    "needs_attention" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "error" TEXT,

    CONSTRAINT "bridge_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bridge_orders" (
    "po_qbo_id" TEXT NOT NULL,
    "doc_number" TEXT NOT NULL,
    "po_date" DATE NOT NULL,
    "expected_date" DATE,
    "status" "order_status" NOT NULL,
    "po_hash" TEXT NOT NULL,
    "odoo_order_id" INTEGER,
    "odoo_order_name" TEXT,
    "issues" JSONB NOT NULL DEFAULT '[]',
    "notes" JSONB NOT NULL DEFAULT '[]',
    "lines" JSONB NOT NULL DEFAULT '[]',
    "po_total" DECIMAL(14,2),
    "odoo_total" DECIMAL(14,2),
    "handled_by" TEXT,
    "handled_at" TIMESTAMPTZ(3),
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "bridge_orders_pkey" PRIMARY KEY ("po_qbo_id")
);

-- CreateTable
CREATE TABLE "allowed_users" (
    "email" TEXT NOT NULL,
    "role" "role" NOT NULL DEFAULT 'viewer',
    "added_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "allowed_users_pkey" PRIMARY KEY ("email")
);

-- CreateTable
CREATE TABLE "qbo_connection" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "realm_id" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "company_name" TEXT,
    "access_token_enc" TEXT NOT NULL,
    "refresh_token_enc" TEXT NOT NULL,
    "access_token_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "refresh_token_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "last_refreshed_at" TIMESTAMPTZ(3),
    "last_refresh_error" TEXT,
    "connected_by" TEXT NOT NULL,
    "connected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "qbo_connection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "detail" JSONB,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bridge_runs_started_at_idx" ON "bridge_runs"("started_at");

-- CreateIndex
CREATE INDEX "bridge_orders_status_idx" ON "bridge_orders"("status");

-- CreateIndex
CREATE INDEX "bridge_orders_po_date_idx" ON "bridge_orders"("po_date");

-- CreateIndex
CREATE INDEX "audit_log_at_idx" ON "audit_log"("at");

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "email_verified" TIMESTAMPTZ(3),
    "image" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "user_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_account_id" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("provider","provider_account_id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "session_token" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "expires" TIMESTAMPTZ(3) NOT NULL
);

-- CreateTable
CREATE TABLE "verification_tokens" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "verification_tokens_pkey" PRIMARY KEY ("identifier","token")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "accounts_user_id_idx" ON "accounts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_session_token_key" ON "sessions"("session_token");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written SQL that Prisma's schema language can't express.
-- ---------------------------------------------------------------------------

-- Emails on the allow-list are stored lowercase so lookups are exact.
ALTER TABLE "allowed_users"
  ADD CONSTRAINT "allowed_users_email_lowercase" CHECK ("email" = lower("email"));

-- There is exactly one QuickBooks connection row and one settings row.
ALTER TABLE "qbo_connection"
  ADD CONSTRAINT "qbo_connection_singleton" CHECK ("id" = 1);
ALTER TABLE "bridge_settings"
  ADD CONSTRAINT "bridge_settings_singleton" CHECK ("id" = 1);

-- At most one bridge run at a time: a second insert with status 'running' fails.
CREATE UNIQUE INDEX "bridge_runs_one_running" ON "bridge_runs" ((true)) WHERE "status" = 'running';
