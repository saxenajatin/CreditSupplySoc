-- Migration: savings_accounts
-- Prisma-generated DDL
-- CreateEnum
CREATE TYPE "cssl_enum_savings_account_status" AS ENUM ('PENDING_APPROVAL', 'ACTIVE', 'FROZEN', 'CLOSED', 'REJECTED');

-- CreateEnum
CREATE TYPE "cssl_enum_savings_freeze_type" AS ENUM ('DEBIT', 'TOTAL');

-- CreateEnum
CREATE TYPE "cssl_enum_savings_txn_type" AS ENUM ('DEPOSIT', 'WITHDRAWAL', 'INTEREST', 'CLOSURE');

-- CreateEnum
CREATE TYPE "cssl_enum_job_run_status" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "cssl_savings_schemes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "name_gu" VARCHAR(150),
    "description" TEXT,
    "status" "cssl_enum_record_status" NOT NULL DEFAULT 'ACTIVE',
    "terms" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_savings_schemes" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_savings_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_no" VARCHAR(40),
    "member_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "scheme_id" UUID NOT NULL,
    "terms" JSONB NOT NULL,
    "status" "cssl_enum_savings_account_status" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "approval_state" "cssl_enum_approval_state" NOT NULL DEFAULT 'SUBMITTED',
    "freeze_type" "cssl_enum_savings_freeze_type",
    "status_reason" TEXT,
    "opened_date" DATE NOT NULL,
    "closed_date" DATE,
    "balance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "interest_credited_to_date" DATE,
    "last_txn_date" DATE,
    "remarks" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_savings_accounts" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_savings_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "txn_type" "cssl_enum_savings_txn_type" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "balance_after" DECIMAL(18,2) NOT NULL,
    "value_date" DATE NOT NULL,
    "payment_mode" "cssl_enum_payment_mode",
    "payment_ref" VARCHAR(100),
    "bank_account_id" UUID,
    "interest_from_date" DATE,
    "interest_to_date" DATE,
    "interest_run_id" UUID,
    "remarks" TEXT,
    "txn_status" "cssl_enum_txn_status" NOT NULL DEFAULT 'POSTED',
    "voucher_id" UUID NOT NULL,
    "approval_id" UUID,
    "posted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "cssl_pk_savings_transactions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_savings_interest_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "period_end_date" DATE NOT NULL,
    "scheme_id" UUID,
    "branch_id" UUID,
    "status" "cssl_enum_job_run_status" NOT NULL DEFAULT 'QUEUED',
    "accounts_checked" INTEGER NOT NULL DEFAULT 0,
    "accounts_credited" INTEGER NOT NULL DEFAULT 0,
    "accounts_skipped" INTEGER NOT NULL DEFAULT 0,
    "accounts_failed" INTEGER NOT NULL DEFAULT 0,
    "total_interest" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "errors" JSONB NOT NULL DEFAULT '[]',
    "requested_by" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "cssl_pk_savings_interest_runs" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_savings_schemes_code" ON "cssl_savings_schemes"("code");

-- CreateIndex
CREATE INDEX "cssl_idx_savings_accounts_member_id" ON "cssl_savings_accounts"("member_id");

-- CreateIndex
CREATE INDEX "cssl_idx_savings_accounts_branch_status" ON "cssl_savings_accounts"("branch_id", "status");

-- CreateIndex
CREATE INDEX "cssl_idx_savings_accounts_scheme_id" ON "cssl_savings_accounts"("scheme_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_savings_accounts_account_no" ON "cssl_savings_accounts"("account_no");

-- CreateIndex
CREATE INDEX "cssl_idx_savings_transactions_account_value_date" ON "cssl_savings_transactions"("account_id", "value_date");

-- CreateIndex
CREATE INDEX "cssl_idx_savings_transactions_voucher_id" ON "cssl_savings_transactions"("voucher_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_savings_transactions_account_interest_to" ON "cssl_savings_transactions"("account_id", "interest_to_date");

-- CreateIndex
CREATE INDEX "cssl_idx_savings_interest_runs_period_end" ON "cssl_savings_interest_runs"("period_end_date");

-- AddForeignKey
ALTER TABLE "cssl_savings_accounts" ADD CONSTRAINT "cssl_fk_savings_accounts_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_savings_accounts" ADD CONSTRAINT "cssl_fk_savings_accounts_scheme_id" FOREIGN KEY ("scheme_id") REFERENCES "cssl_savings_schemes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_savings_transactions" ADD CONSTRAINT "cssl_fk_savings_transactions_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_savings_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══ database/sql/004_savings.sql ═══
-- ─────────────────────────────────────────────────────────────────────────────
-- Savings accounts (rules Phase 7): domain checks, append-only transactions and the
-- ledger reconciliation view for the account balance summary (rules §5.9).
-- ─────────────────────────────────────────────────────────────────────────────

-- An account can never be overdrawn, even if application checks were bypassed. Together with the
-- row lock taken before every withdrawal this is what makes concurrent withdrawals safe.
ALTER TABLE cssl_savings_accounts
  ADD CONSTRAINT cssl_ck_savings_accounts_balance CHECK (balance >= 0);
ALTER TABLE cssl_savings_accounts
  ADD CONSTRAINT cssl_ck_savings_accounts_number
  CHECK (status IN ('PENDING_APPROVAL', 'REJECTED') OR account_no IS NOT NULL);
ALTER TABLE cssl_savings_accounts
  ADD CONSTRAINT cssl_ck_savings_accounts_closed
  CHECK (status <> 'CLOSED' OR (balance = 0 AND closed_date IS NOT NULL));
ALTER TABLE cssl_savings_accounts
  ADD CONSTRAINT cssl_ck_savings_accounts_freeze
  CHECK ((status = 'FROZEN') = (freeze_type IS NOT NULL));

ALTER TABLE cssl_savings_transactions
  ADD CONSTRAINT cssl_ck_savings_transactions_amount CHECK (amount > 0 AND balance_after >= 0);
ALTER TABLE cssl_savings_transactions
  ADD CONSTRAINT cssl_ck_savings_transactions_interest_period
  CHECK ((txn_type = 'INTEREST') = (interest_to_date IS NOT NULL)
     AND (interest_to_date IS NULL OR (interest_from_date IS NOT NULL AND interest_from_date <= interest_to_date)));

-- Savings transactions are posted records: corrections are new entries, never edits.
CREATE TRIGGER cssl_trg_savings_transactions_immutable
  BEFORE UPDATE OR DELETE ON cssl_savings_transactions
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_savings_transactions_no_truncate
  BEFORE TRUNCATE ON cssl_savings_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

ALTER TABLE cssl_savings_interest_runs
  ADD CONSTRAINT cssl_ck_savings_interest_runs_counts
  CHECK (accounts_checked >= 0 AND accounts_credited >= 0 AND accounts_skipped >= 0 AND accounts_failed >= 0
     AND total_interest >= 0);

-- Accounts whose balance summary disagrees with the ledger (sub-ledger SAVINGS = account id).
-- Must always be empty; checked by tests and by the nightly reconciliation.
CREATE OR REPLACE VIEW cssl_vw_savings_balance_mismatches AS
SELECT a.id AS account_id,
       a.account_no,
       a.balance AS summary_balance,
       COALESCE(l.ledger_balance, 0) AS ledger_balance
  FROM cssl_savings_accounts a
  LEFT JOIN (
        SELECT sub_ledger_id, SUM(credit - debit) AS ledger_balance
          FROM cssl_ledger_entries
         WHERE sub_ledger_type = 'SAVINGS'
         GROUP BY sub_ledger_id
       ) l ON l.sub_ledger_id = a.id
 WHERE a.balance <> COALESCE(l.ledger_balance, 0);

-- Re-apply Supabase lockdown to new objects
SELECT cssl_sp_lockdown();
