-- Migration: customer_app
-- Prisma-generated DDL
-- CreateEnum
CREATE TYPE "cssl_enum_service_request_type" AS ENUM ('SUPPORT', 'COMPLAINT', 'ACCOUNT_CLOSURE', 'STATEMENT_COPY');

-- CreateEnum
CREATE TYPE "cssl_enum_service_request_status" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "cssl_service_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "request_no" VARCHAR(40) NOT NULL,
    "member_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "request_type" "cssl_enum_service_request_type" NOT NULL,
    "account_type" VARCHAR(10),
    "account_id" UUID,
    "account_no" VARCHAR(40),
    "from_date" DATE,
    "to_date" DATE,
    "subject" VARCHAR(150) NOT NULL,
    "description" TEXT NOT NULL,
    "status" "cssl_enum_service_request_status" NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(6),
    "closed_by" UUID,

    CONSTRAINT "cssl_pk_service_requests" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_service_request_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "request_id" UUID NOT NULL,
    "author_type" "cssl_enum_user_type" NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT,
    "status_to" "cssl_enum_service_request_status",
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cssl_pk_service_request_messages" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cssl_idx_service_requests_member_created" ON "cssl_service_requests"("member_id", "created_at");

-- CreateIndex
CREATE INDEX "cssl_idx_service_requests_branch_status" ON "cssl_service_requests"("branch_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_service_requests_request_no" ON "cssl_service_requests"("request_no");

-- CreateIndex
CREATE INDEX "cssl_idx_service_request_messages_request_created" ON "cssl_service_request_messages"("request_id", "created_at");

-- AddForeignKey
ALTER TABLE "cssl_service_requests" ADD CONSTRAINT "cssl_fk_service_requests_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_service_requests" ADD CONSTRAINT "cssl_fk_service_requests_branch_id" FOREIGN KEY ("branch_id") REFERENCES "cssl_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_service_request_messages" ADD CONSTRAINT "cssl_fk_service_request_messages_request_id" FOREIGN KEY ("request_id") REFERENCES "cssl_service_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══ database/sql/011_customer_app.sql ═══
-- Phase 15: customer mobile app. Service requests raised by members; no money moves through them.

-- An account request names one of the member's accounts; other requests name none. Closed requests carry who/when.
ALTER TABLE cssl_service_requests
  ADD CONSTRAINT cssl_ck_service_requests_account
  CHECK (
    (request_type IN ('ACCOUNT_CLOSURE', 'STATEMENT_COPY')) = (account_type IS NOT NULL AND account_id IS NOT NULL)
    AND (account_type IS NULL OR account_type IN ('SAVINGS', 'RD', 'FD', 'LOAN'))
    AND (request_type <> 'ACCOUNT_CLOSURE' OR account_type IN ('SAVINGS', 'RD', 'FD'))
  );

ALTER TABLE cssl_service_requests
  ADD CONSTRAINT cssl_ck_service_requests_period
  CHECK ((request_type = 'STATEMENT_COPY' OR (from_date IS NULL AND to_date IS NULL))
         AND (from_date IS NULL OR to_date IS NULL OR from_date <= to_date));

ALTER TABLE cssl_service_requests
  ADD CONSTRAINT cssl_ck_service_requests_closed
  CHECK ((status IN ('RESOLVED', 'REJECTED', 'CANCELLED')) = (closed_at IS NOT NULL AND closed_by IS NOT NULL));

-- A closed request stays closed, and its facts (who asked for what) never change.
CREATE OR REPLACE FUNCTION cssl_tf_service_request_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('RESOLVED', 'REJECTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'CSSL_SERVICE_REQUEST_NOT_OPEN' USING DETAIL = OLD.request_no;
  END IF;
  IF NEW.request_no IS DISTINCT FROM OLD.request_no OR NEW.member_id IS DISTINCT FROM OLD.member_id
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.request_type IS DISTINCT FROM OLD.request_type
     OR NEW.account_type IS DISTINCT FROM OLD.account_type OR NEW.account_id IS DISTINCT FROM OLD.account_id
     OR NEW.from_date IS DISTINCT FROM OLD.from_date OR NEW.to_date IS DISTINCT FROM OLD.to_date
     OR NEW.subject IS DISTINCT FROM OLD.subject OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'CSSL_IMMUTABLE_RECORD' USING DETAIL = TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cssl_trg_service_requests_guard
  BEFORE UPDATE ON cssl_service_requests
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_service_request_guard();
CREATE TRIGGER cssl_trg_service_requests_no_delete
  BEFORE DELETE ON cssl_service_requests
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();

-- The conversation is append-only; a message has text, a status change, or both.
ALTER TABLE cssl_service_request_messages
  ADD CONSTRAINT cssl_ck_service_request_messages_content
  CHECK ((body IS NOT NULL AND length(btrim(body)) > 0) OR status_to IS NOT NULL);

CREATE TRIGGER cssl_trg_service_request_messages_immutable
  BEFORE UPDATE OR DELETE ON cssl_service_request_messages
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_service_request_messages_no_truncate
  BEFORE TRUNCATE ON cssl_service_request_messages
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

-- Re-apply Supabase lockdown to new objects
SELECT cssl_sp_lockdown();
