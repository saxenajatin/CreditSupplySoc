-- Migration: rd_accounts
-- Prisma-generated DDL
-- CreateEnum
CREATE TYPE "cssl_enum_rd_frequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "cssl_enum_rd_account_status" AS ENUM ('PENDING_APPROVAL', 'ACTIVE', 'MATURED', 'CLOSED', 'REJECTED');

-- CreateEnum
CREATE TYPE "cssl_enum_rd_closure_type" AS ENUM ('MATURITY', 'PREMATURE');

-- CreateEnum
CREATE TYPE "cssl_enum_rd_installment_status" AS ENUM ('PAID', 'PARTIAL', 'DUE', 'OVERDUE', 'UPCOMING');

-- CreateEnum
CREATE TYPE "cssl_enum_rd_txn_type" AS ENUM ('COLLECTION', 'INTEREST', 'CLOSURE');

-- CreateTable
CREATE TABLE "cssl_rd_schemes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "name_gu" VARCHAR(150),
    "description" TEXT,
    "frequency" "cssl_enum_rd_frequency" NOT NULL,
    "status" "cssl_enum_record_status" NOT NULL DEFAULT 'ACTIVE',
    "terms" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_rd_schemes" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_rd_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_no" VARCHAR(40),
    "member_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "scheme_id" UUID NOT NULL,
    "terms" JSONB NOT NULL,
    "frequency" "cssl_enum_rd_frequency" NOT NULL,
    "installment_amount" DECIMAL(18,2) NOT NULL,
    "installment_count" INTEGER NOT NULL,
    "opened_date" DATE NOT NULL,
    "first_due_date" DATE,
    "maturity_date" DATE,
    "projected_maturity" DECIMAL(18,2),
    "status" "cssl_enum_rd_account_status" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "approval_state" "cssl_enum_approval_state" NOT NULL DEFAULT 'SUBMITTED',
    "agent_user_id" UUID,
    "balance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "total_deposited" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "late_fee_collected" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "paid_installments" INTEGER NOT NULL DEFAULT 0,
    "overdue_installments" INTEGER NOT NULL DEFAULT 0,
    "missed_count" INTEGER NOT NULL DEFAULT 0,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "status_as_of_date" DATE,
    "last_txn_date" DATE,
    "closure_type" "cssl_enum_rd_closure_type",
    "closed_date" DATE,
    "status_reason" TEXT,
    "renewed_from_id" UUID,
    "remarks" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_rd_accounts" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_rd_installments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "installment_no" INTEGER NOT NULL,
    "scheduled_date" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "paid_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "paid_date" DATE,
    "status" "cssl_enum_rd_installment_status" NOT NULL DEFAULT 'UPCOMING',

    CONSTRAINT "cssl_pk_rd_installments" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_rd_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "txn_type" "cssl_enum_rd_txn_type" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "late_fee" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "penalty" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "cash_amount" DECIMAL(18,2) NOT NULL,
    "balance_after" DECIMAL(18,2) NOT NULL,
    "value_date" DATE NOT NULL,
    "payment_mode" "cssl_enum_payment_mode",
    "payment_ref" VARCHAR(100),
    "bank_account_id" UUID,
    "remarks" TEXT,
    "txn_status" "cssl_enum_txn_status" NOT NULL DEFAULT 'POSTED',
    "voucher_id" UUID NOT NULL,
    "approval_id" UUID,
    "posted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "cssl_pk_rd_transactions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_rd_status_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "as_of_date" DATE NOT NULL,
    "branch_id" UUID,
    "status" "cssl_enum_job_run_status" NOT NULL DEFAULT 'QUEUED',
    "accounts_checked" INTEGER NOT NULL DEFAULT 0,
    "accounts_matured" INTEGER NOT NULL DEFAULT 0,
    "accounts_defaulted" INTEGER NOT NULL DEFAULT 0,
    "accounts_failed" INTEGER NOT NULL DEFAULT 0,
    "errors" JSONB NOT NULL DEFAULT '[]',
    "requested_by" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "cssl_pk_rd_status_runs" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_rd_schemes_code" ON "cssl_rd_schemes"("code");

-- CreateIndex
CREATE INDEX "cssl_idx_rd_accounts_member_id" ON "cssl_rd_accounts"("member_id");

-- CreateIndex
CREATE INDEX "cssl_idx_rd_accounts_branch_status" ON "cssl_rd_accounts"("branch_id", "status");

-- CreateIndex
CREATE INDEX "cssl_idx_rd_accounts_scheme_id" ON "cssl_rd_accounts"("scheme_id");

-- CreateIndex
CREATE INDEX "cssl_idx_rd_accounts_agent_user_id" ON "cssl_rd_accounts"("agent_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_rd_accounts_account_no" ON "cssl_rd_accounts"("account_no");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_rd_accounts_renewed_from_id" ON "cssl_rd_accounts"("renewed_from_id");

-- CreateIndex
CREATE INDEX "cssl_idx_rd_installments_due_status" ON "cssl_rd_installments"("due_date", "status");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_rd_installments_account_no" ON "cssl_rd_installments"("account_id", "installment_no");

-- CreateIndex
CREATE INDEX "cssl_idx_rd_transactions_account_value_date" ON "cssl_rd_transactions"("account_id", "value_date");

-- CreateIndex
CREATE INDEX "cssl_idx_rd_transactions_voucher_id" ON "cssl_rd_transactions"("voucher_id");

-- CreateIndex
CREATE INDEX "cssl_idx_rd_status_runs_as_of" ON "cssl_rd_status_runs"("as_of_date");

-- AddForeignKey
ALTER TABLE "cssl_rd_accounts" ADD CONSTRAINT "cssl_fk_rd_accounts_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_rd_accounts" ADD CONSTRAINT "cssl_fk_rd_accounts_scheme_id" FOREIGN KEY ("scheme_id") REFERENCES "cssl_rd_schemes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_rd_accounts" ADD CONSTRAINT "cssl_fk_rd_accounts_agent_user_id" FOREIGN KEY ("agent_user_id") REFERENCES "cssl_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_rd_accounts" ADD CONSTRAINT "cssl_fk_rd_accounts_renewed_from_id" FOREIGN KEY ("renewed_from_id") REFERENCES "cssl_rd_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_rd_installments" ADD CONSTRAINT "cssl_fk_rd_installments_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_rd_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_rd_transactions" ADD CONSTRAINT "cssl_fk_rd_transactions_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_rd_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══ database/sql/005_rd.sql ═══
-- ─────────────────────────────────────────────────────────────────────────────
-- Recurring deposits (rules Phase 5): domain checks, a fixed installment schedule, append-only
-- transactions and the ledger reconciliation view for the account balance summary (rules §5.9).
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE cssl_rd_accounts
  ADD CONSTRAINT cssl_ck_rd_accounts_amounts
  CHECK (balance >= 0 AND total_deposited >= 0 AND late_fee_collected >= 0
     AND installment_amount > 0 AND installment_count > 0
     AND paid_installments >= 0 AND overdue_installments >= 0 AND missed_count >= 0);
ALTER TABLE cssl_rd_accounts
  ADD CONSTRAINT cssl_ck_rd_accounts_number
  CHECK (status IN ('PENDING_APPROVAL', 'REJECTED')
     OR (account_no IS NOT NULL AND first_due_date IS NOT NULL AND maturity_date IS NOT NULL));
ALTER TABLE cssl_rd_accounts
  ADD CONSTRAINT cssl_ck_rd_accounts_closed
  CHECK ((status = 'CLOSED') = (closure_type IS NOT NULL)
     AND (status <> 'CLOSED' OR (balance = 0 AND closed_date IS NOT NULL)));
ALTER TABLE cssl_rd_accounts
  ADD CONSTRAINT cssl_ck_rd_accounts_renewal CHECK (renewed_from_id IS NULL OR renewed_from_id <> id);

ALTER TABLE cssl_rd_installments
  ADD CONSTRAINT cssl_ck_rd_installments_amounts
  CHECK (installment_no > 0 AND amount > 0 AND paid_amount >= 0 AND paid_amount <= amount
     AND (paid_date IS NOT NULL) = (paid_amount = amount));

-- The schedule is generated once by the financial engine; only the paid amount, paid date and status move.
CREATE TRIGGER cssl_trg_rd_installments_fixed_schedule
  BEFORE UPDATE OF account_id, installment_no, scheduled_date, due_date, amount ON cssl_rd_installments
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_rd_installments_no_delete
  BEFORE DELETE ON cssl_rd_installments
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_rd_installments_no_truncate
  BEFORE TRUNCATE ON cssl_rd_installments
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

ALTER TABLE cssl_rd_transactions
  ADD CONSTRAINT cssl_ck_rd_transactions_amounts
  CHECK (amount > 0 AND late_fee >= 0 AND penalty >= 0 AND cash_amount >= 0 AND balance_after >= 0);
ALTER TABLE cssl_rd_transactions
  ADD CONSTRAINT cssl_ck_rd_transactions_cash
  CHECK (CASE txn_type
           WHEN 'COLLECTION' THEN penalty = 0 AND cash_amount = amount + late_fee
           WHEN 'INTEREST' THEN late_fee = 0 AND penalty = 0 AND cash_amount = 0
           ELSE cash_amount = amount - late_fee - penalty
         END);

-- RD transactions are posted records: corrections are new entries, never edits.
CREATE TRIGGER cssl_trg_rd_transactions_immutable
  BEFORE UPDATE OR DELETE ON cssl_rd_transactions
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_rd_transactions_no_truncate
  BEFORE TRUNCATE ON cssl_rd_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

ALTER TABLE cssl_rd_status_runs
  ADD CONSTRAINT cssl_ck_rd_status_runs_counts
  CHECK (accounts_checked >= 0 AND accounts_matured >= 0 AND accounts_defaulted >= 0 AND accounts_failed >= 0);

-- Accounts whose balance summary disagrees with the ledger (sub-ledger RD = account id).
-- Must always be empty; checked by tests and by the nightly reconciliation.
CREATE OR REPLACE VIEW cssl_vw_rd_balance_mismatches AS
SELECT a.id AS account_id,
       a.account_no,
       a.balance AS summary_balance,
       COALESCE(l.ledger_balance, 0) AS ledger_balance
  FROM cssl_rd_accounts a
  LEFT JOIN (
        SELECT sub_ledger_id, SUM(credit - debit) AS ledger_balance
          FROM cssl_ledger_entries
         WHERE sub_ledger_type = 'RD'
         GROUP BY sub_ledger_id
       ) l ON l.sub_ledger_id = a.id
 WHERE a.balance <> COALESCE(l.ledger_balance, 0);

-- Re-apply Supabase lockdown to new objects
SELECT cssl_sp_lockdown();
