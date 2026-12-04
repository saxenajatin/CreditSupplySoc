-- Migration: fd_accounts
-- Prisma-generated DDL
-- CreateEnum
CREATE TYPE "cssl_enum_fd_interest_type" AS ENUM ('CUMULATIVE', 'NON_CUMULATIVE');

-- CreateEnum
CREATE TYPE "cssl_enum_fd_payout_frequency" AS ENUM ('MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'AT_MATURITY');

-- CreateEnum
CREATE TYPE "cssl_enum_fd_account_status" AS ENUM ('PENDING_APPROVAL', 'ACTIVE', 'MATURED', 'CLOSED', 'REJECTED');

-- CreateEnum
CREATE TYPE "cssl_enum_fd_closure_type" AS ENUM ('MATURITY', 'PREMATURE');

-- CreateEnum
CREATE TYPE "cssl_enum_fd_payout_status" AS ENUM ('SCHEDULED', 'POSTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "cssl_enum_fd_txn_type" AS ENUM ('DEPOSIT', 'INTEREST', 'INTEREST_PAYMENT', 'CLOSURE');

-- CreateEnum
CREATE TYPE "cssl_enum_fd_renewal_mode" AS ENUM ('PRINCIPAL_ONLY', 'PRINCIPAL_PLUS_INTEREST');

-- CreateEnum
CREATE TYPE "cssl_enum_tds_form_type" AS ENUM ('FORM_15G', 'FORM_15H');

-- CreateTable
CREATE TABLE "cssl_fd_schemes" (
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

    CONSTRAINT "cssl_pk_fd_schemes" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_fd_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_no" VARCHAR(40),
    "member_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "scheme_id" UUID NOT NULL,
    "terms" JSONB NOT NULL,
    "interest_type" "cssl_enum_fd_interest_type" NOT NULL,
    "payout_frequency" "cssl_enum_fd_payout_frequency",
    "principal" DECIMAL(18,2) NOT NULL,
    "interest_rate" DECIMAL(9,4) NOT NULL,
    "opened_date" DATE NOT NULL,
    "tenure_months" INTEGER NOT NULL,
    "tenure_days" INTEGER NOT NULL,
    "maturity_date" DATE NOT NULL,
    "total_interest" DECIMAL(18,2) NOT NULL,
    "maturity_amount" DECIMAL(18,2) NOT NULL,
    "status" "cssl_enum_fd_account_status" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "approval_state" "cssl_enum_approval_state" NOT NULL DEFAULT 'SUBMITTED',
    "balance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "interest_payable" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "interest_posted" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "tds_deducted" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "interest_paid" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "last_txn_date" DATE,
    "closure_type" "cssl_enum_fd_closure_type",
    "closed_date" DATE,
    "status_reason" TEXT,
    "renewed_from_id" UUID,
    "renewal_mode" "cssl_enum_fd_renewal_mode",
    "remarks" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_fd_accounts" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_fd_payouts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "payout_no" INTEGER NOT NULL,
    "payout_date" DATE NOT NULL,
    "interest" DECIMAL(18,2) NOT NULL,
    "status" "cssl_enum_fd_payout_status" NOT NULL DEFAULT 'SCHEDULED',
    "txn_id" UUID,

    CONSTRAINT "cssl_pk_fd_payouts" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_fd_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "txn_type" "cssl_enum_fd_txn_type" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "tds_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "recovery_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "payable_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "transfer_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "cash_amount" DECIMAL(18,2) NOT NULL,
    "balance_after" DECIMAL(18,2) NOT NULL,
    "payable_after" DECIMAL(18,2) NOT NULL,
    "credit_to" VARCHAR(10),
    "financial_year_id" UUID,
    "payout_id" UUID,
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

    CONSTRAINT "cssl_pk_fd_transactions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_tds_declarations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "financial_year_id" UUID NOT NULL,
    "form_type" "cssl_enum_tds_form_type" NOT NULL,
    "declaration_date" DATE NOT NULL,
    "reference_no" VARCHAR(50),
    "remarks" TEXT,
    "status" "cssl_enum_record_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_tds_declarations" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_fd_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "as_of_date" DATE NOT NULL,
    "branch_id" UUID,
    "status" "cssl_enum_job_run_status" NOT NULL DEFAULT 'QUEUED',
    "accounts_checked" INTEGER NOT NULL DEFAULT 0,
    "payouts_posted" INTEGER NOT NULL DEFAULT 0,
    "accounts_matured" INTEGER NOT NULL DEFAULT 0,
    "accounts_failed" INTEGER NOT NULL DEFAULT 0,
    "total_interest" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "total_tds" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "errors" JSONB NOT NULL DEFAULT '[]',
    "requested_by" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "cssl_pk_fd_runs" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_fd_schemes_code" ON "cssl_fd_schemes"("code");

-- CreateIndex
CREATE INDEX "cssl_idx_fd_accounts_member_id" ON "cssl_fd_accounts"("member_id");

-- CreateIndex
CREATE INDEX "cssl_idx_fd_accounts_branch_status" ON "cssl_fd_accounts"("branch_id", "status");

-- CreateIndex
CREATE INDEX "cssl_idx_fd_accounts_scheme_id" ON "cssl_fd_accounts"("scheme_id");

-- CreateIndex
CREATE INDEX "cssl_idx_fd_accounts_maturity_status" ON "cssl_fd_accounts"("maturity_date", "status");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_fd_accounts_account_no" ON "cssl_fd_accounts"("account_no");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_fd_accounts_renewed_from_id" ON "cssl_fd_accounts"("renewed_from_id");

-- CreateIndex
CREATE INDEX "cssl_idx_fd_payouts_date_status" ON "cssl_fd_payouts"("payout_date", "status");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_fd_payouts_account_no" ON "cssl_fd_payouts"("account_id", "payout_no");

-- CreateIndex
CREATE INDEX "cssl_idx_fd_transactions_account_value_date" ON "cssl_fd_transactions"("account_id", "value_date");

-- CreateIndex
CREATE INDEX "cssl_idx_fd_transactions_member_fy" ON "cssl_fd_transactions"("member_id", "financial_year_id");

-- CreateIndex
CREATE INDEX "cssl_idx_fd_transactions_voucher_id" ON "cssl_fd_transactions"("voucher_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_fd_transactions_payout_id" ON "cssl_fd_transactions"("payout_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_tds_declarations_member_fy" ON "cssl_tds_declarations"("member_id", "financial_year_id");

-- CreateIndex
CREATE INDEX "cssl_idx_fd_runs_as_of" ON "cssl_fd_runs"("as_of_date");

-- AddForeignKey
ALTER TABLE "cssl_fd_accounts" ADD CONSTRAINT "cssl_fk_fd_accounts_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_fd_accounts" ADD CONSTRAINT "cssl_fk_fd_accounts_scheme_id" FOREIGN KEY ("scheme_id") REFERENCES "cssl_fd_schemes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_fd_accounts" ADD CONSTRAINT "cssl_fk_fd_accounts_renewed_from_id" FOREIGN KEY ("renewed_from_id") REFERENCES "cssl_fd_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_fd_payouts" ADD CONSTRAINT "cssl_fk_fd_payouts_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_fd_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_fd_transactions" ADD CONSTRAINT "cssl_fk_fd_transactions_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_fd_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_tds_declarations" ADD CONSTRAINT "cssl_fk_tds_declarations_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_tds_declarations" ADD CONSTRAINT "cssl_fk_tds_declarations_financial_year_id" FOREIGN KEY ("financial_year_id") REFERENCES "cssl_financial_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══ database/sql/006_fd.sql ═══
-- ─────────────────────────────────────────────────────────────────────────────
-- Fixed deposits (rules Phase 6): domain checks, a fixed payout schedule, append-only transactions and the
-- ledger reconciliation views for the deposit and interest-payable summaries (rules §5.9).
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE cssl_fd_accounts
  ADD CONSTRAINT cssl_ck_fd_accounts_amounts
  CHECK (principal > 0 AND interest_rate >= 0 AND tenure_months >= 0 AND tenure_days >= 0
     AND tenure_months + tenure_days > 0 AND maturity_date > opened_date
     AND total_interest >= 0 AND maturity_amount > 0
     AND balance >= 0 AND interest_payable >= 0 AND interest_posted >= 0 AND tds_deducted >= 0 AND interest_paid >= 0
     AND tds_deducted <= interest_posted);
ALTER TABLE cssl_fd_accounts
  ADD CONSTRAINT cssl_ck_fd_accounts_payout_frequency
  CHECK ((interest_type = 'CUMULATIVE') = (payout_frequency IS NULL));
ALTER TABLE cssl_fd_accounts
  ADD CONSTRAINT cssl_ck_fd_accounts_number
  CHECK (status IN ('PENDING_APPROVAL', 'REJECTED') OR account_no IS NOT NULL);
ALTER TABLE cssl_fd_accounts
  ADD CONSTRAINT cssl_ck_fd_accounts_closed
  CHECK ((status = 'CLOSED') = (closure_type IS NOT NULL)
     AND (status <> 'CLOSED' OR (balance = 0 AND interest_payable = 0 AND closed_date IS NOT NULL)));
ALTER TABLE cssl_fd_accounts
  ADD CONSTRAINT cssl_ck_fd_accounts_renewal
  CHECK ((renewed_from_id IS NULL) = (renewal_mode IS NULL) AND (renewed_from_id IS NULL OR renewed_from_id <> id));

ALTER TABLE cssl_fd_payouts
  ADD CONSTRAINT cssl_ck_fd_payouts_amounts
  -- A posted payout carries its transaction (a zero payout posts nothing).
  CHECK (payout_no > 0 AND interest >= 0 AND (txn_id IS NULL OR status = 'POSTED')
     AND (status <> 'POSTED' OR txn_id IS NOT NULL OR interest = 0));

-- The payout schedule is generated once by the financial engine; only the status (and its transaction) moves.
CREATE TRIGGER cssl_trg_fd_payouts_fixed_schedule
  BEFORE UPDATE OF account_id, payout_no, payout_date, interest ON cssl_fd_payouts
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_fd_payouts_no_delete
  BEFORE DELETE ON cssl_fd_payouts
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_fd_payouts_no_truncate
  BEFORE TRUNCATE ON cssl_fd_payouts
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

ALTER TABLE cssl_fd_transactions
  ADD CONSTRAINT cssl_ck_fd_transactions_amounts
  CHECK (amount > 0 AND tds_amount >= 0 AND recovery_amount >= 0 AND payable_amount >= 0 AND transfer_amount >= 0
     AND cash_amount >= 0 AND balance_after >= 0 AND payable_after >= 0);
ALTER TABLE cssl_fd_transactions
  ADD CONSTRAINT cssl_ck_fd_transactions_shape
  CHECK (CASE txn_type
           WHEN 'DEPOSIT' THEN tds_amount = 0 AND recovery_amount = 0 AND payable_amount = 0
                           AND cash_amount + transfer_amount = amount AND credit_to IS NULL
           WHEN 'INTEREST' THEN tds_amount <= amount AND recovery_amount = 0 AND payable_amount = 0 AND transfer_amount = 0
                            AND cash_amount = 0 AND credit_to IN ('DEPOSIT', 'PAYABLE') AND financial_year_id IS NOT NULL
           WHEN 'INTEREST_PAYMENT' THEN tds_amount = 0 AND recovery_amount = 0 AND payable_amount = 0 AND transfer_amount = 0
                                    AND cash_amount = amount AND credit_to IS NULL
           ELSE tds_amount = 0 AND credit_to IS NULL
                AND cash_amount = amount + payable_amount - recovery_amount - transfer_amount
         END);

-- FD transactions are posted records: corrections are new entries, never edits.
CREATE TRIGGER cssl_trg_fd_transactions_immutable
  BEFORE UPDATE OR DELETE ON cssl_fd_transactions
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_fd_transactions_no_truncate
  BEFORE TRUNCATE ON cssl_fd_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

ALTER TABLE cssl_fd_runs
  ADD CONSTRAINT cssl_ck_fd_runs_counts
  CHECK (accounts_checked >= 0 AND payouts_posted >= 0 AND accounts_matured >= 0 AND accounts_failed >= 0
     AND total_interest >= 0 AND total_tds >= 0);

-- Deposits whose balance summary disagrees with the ledger (sub-ledger FD = account id).
-- Must always be empty; checked by tests and by the nightly reconciliation.
CREATE OR REPLACE VIEW cssl_vw_fd_balance_mismatches AS
SELECT a.id AS account_id,
       a.account_no,
       a.balance AS summary_balance,
       COALESCE(l.ledger_balance, 0) AS ledger_balance
  FROM cssl_fd_accounts a
  LEFT JOIN (
        SELECT sub_ledger_id, SUM(credit - debit) AS ledger_balance
          FROM cssl_ledger_entries
         WHERE sub_ledger_type = 'FD'
         GROUP BY sub_ledger_id
       ) l ON l.sub_ledger_id = a.id
 WHERE a.balance <> COALESCE(l.ledger_balance, 0);

-- Interest payable summaries that disagree with the ledger (sub-ledger FD_INT = account id).
CREATE OR REPLACE VIEW cssl_vw_fd_payable_mismatches AS
SELECT a.id AS account_id,
       a.account_no,
       a.interest_payable AS summary_payable,
       COALESCE(l.ledger_balance, 0) AS ledger_payable
  FROM cssl_fd_accounts a
  LEFT JOIN (
        SELECT sub_ledger_id, SUM(credit - debit) AS ledger_balance
          FROM cssl_ledger_entries
         WHERE sub_ledger_type = 'FD_INT'
         GROUP BY sub_ledger_id
       ) l ON l.sub_ledger_id = a.id
 WHERE a.interest_payable <> COALESCE(l.ledger_balance, 0);

-- Re-apply Supabase lockdown to new objects
SELECT cssl_sp_lockdown();
