-- Migration: loan_accounts
-- Prisma-generated DDL
-- CreateEnum
CREATE TYPE "cssl_enum_loan_category" AS ENUM ('PERSONAL', 'SECURED', 'GOLD');

-- CreateEnum
CREATE TYPE "cssl_enum_loan_status" AS ENUM ('APPLIED', 'RECOMMENDED', 'SANCTIONED', 'ACTIVE', 'CLOSED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "cssl_enum_loan_closure_type" AS ENUM ('REPAID', 'FORECLOSED');

-- CreateEnum
CREATE TYPE "cssl_enum_loan_txn_type" AS ENUM ('DISBURSEMENT', 'REPAYMENT', 'PART_PAYMENT', 'ADVANCE_ADJUSTMENT', 'FORECLOSURE');

-- CreateEnum
CREATE TYPE "cssl_enum_loan_document_type" AS ENUM ('APPLICATION_FORM', 'IDENTITY_PROOF', 'ADDRESS_PROOF', 'INCOME_PROOF', 'BANK_STATEMENT', 'PROPERTY_PAPERS', 'VALUATION_REPORT', 'GUARANTOR_CONSENT', 'SIGNED_SANCTION_LETTER', 'SIGNED_AGREEMENT', 'OTHER');

-- CreateEnum
CREATE TYPE "cssl_enum_loan_security_type" AS ENUM ('GOLD', 'PROPERTY', 'VEHICLE', 'MACHINERY', 'OTHER');

-- CreateEnum
CREATE TYPE "cssl_enum_loan_risk_grade" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "cssl_enum_loan_link_status" AS ENUM ('ACTIVE', 'RELEASED', 'REMOVED');

-- CreateEnum
CREATE TYPE "cssl_enum_loan_charge_type" AS ENUM ('CHEQUE_BOUNCE', 'NOTICE', 'LEGAL', 'OTHER');

-- CreateTable
CREATE TABLE "cssl_loan_products" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "name_gu" VARCHAR(150),
    "description" TEXT,
    "category" "cssl_enum_loan_category" NOT NULL,
    "status" "cssl_enum_record_status" NOT NULL DEFAULT 'ACTIVE',
    "terms" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_loan_products" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_no" VARCHAR(40) NOT NULL,
    "account_no" VARCHAR(40),
    "member_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "category" "cssl_enum_loan_category" NOT NULL,
    "terms" JSONB NOT NULL,
    "status" "cssl_enum_loan_status" NOT NULL DEFAULT 'APPLIED',
    "application_date" DATE NOT NULL,
    "requested_amount" DECIMAL(18,2) NOT NULL,
    "requested_installments" INTEGER NOT NULL,
    "purpose" TEXT NOT NULL,
    "monthly_income" DECIMAL(18,2),
    "other_monthly_obligations" DECIMAL(18,2),
    "risk_grade" "cssl_enum_loan_risk_grade",
    "assessment_remarks" TEXT,
    "assessed_by" UUID,
    "assessed_at" TIMESTAMPTZ(6),
    "loan_amount" DECIMAL(18,2),
    "interest_rate" DECIMAL(9,4),
    "installment_count" INTEGER,
    "recommended_by" UUID,
    "recommended_at" TIMESTAMPTZ(6),
    "sanction_date" DATE,
    "sanction_approval_id" UUID,
    "agreement_date" DATE,
    "agreement_no" VARCHAR(50),
    "disbursement_date" DATE,
    "first_due_date" DATE,
    "maturity_date" DATE,
    "installment_amount" DECIMAL(18,2),
    "scheduled_interest" DECIMAL(18,2),
    "processing_fee" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "fee_tax" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "net_disbursed" DECIMAL(18,2),
    "schedule_revision" INTEGER NOT NULL DEFAULT 0,
    "principal_outstanding" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "interest_received" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "penal_received" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "charges_received" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "advance_balance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "dpd" INTEGER NOT NULL DEFAULT 0,
    "overdue_principal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "overdue_interest" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "penal_due" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "charges_due" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "asset_class" VARCHAR(30),
    "position_as_of" DATE,
    "last_txn_date" DATE,
    "closure_type" "cssl_enum_loan_closure_type",
    "closed_date" DATE,
    "status_reason" TEXT,
    "remarks" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_loan_accounts" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_installments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "installment_no" INTEGER NOT NULL,
    "due_date" DATE NOT NULL,
    "opening" DECIMAL(18,2) NOT NULL,
    "principal" DECIMAL(18,2) NOT NULL,
    "interest" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "closing" DECIMAL(18,2) NOT NULL,
    "principal_paid" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "interest_paid" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "settled_date" DATE,

    CONSTRAINT "cssl_pk_loan_installments" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "txn_type" "cssl_enum_loan_txn_type" NOT NULL,
    "value_date" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "principal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "interest" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "penal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "charges" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "advance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "prepaid_principal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "fee" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "foreclosure_charge" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "fee_tax" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "replay_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "principal_after" DECIMAL(18,2) NOT NULL,
    "installment_id" UUID,
    "part_payment_mode" VARCHAR(20),
    "payment_mode" "cssl_enum_payment_mode",
    "payment_ref" VARCHAR(100),
    "bank_account_id" UUID,
    "remarks" TEXT,
    "txn_status" "cssl_enum_txn_status" NOT NULL DEFAULT 'POSTED',
    "voucher_id" UUID NOT NULL,
    "approval_id" UUID,
    "posted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "cssl_pk_loan_transactions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_guarantors" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "guarantor_member_id" UUID NOT NULL,
    "consent_date" DATE,
    "status" "cssl_enum_loan_link_status" NOT NULL DEFAULT 'ACTIVE',
    "released_date" DATE,
    "remarks" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_loan_guarantors" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_collaterals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "security_type" "cssl_enum_loan_security_type" NOT NULL,
    "description" TEXT NOT NULL,
    "reference_no" VARCHAR(100),
    "value" DECIMAL(18,2) NOT NULL,
    "valuation_date" DATE NOT NULL,
    "valuer_name" VARCHAR(150),
    "gross_weight_grams" DECIMAL(12,3),
    "net_weight_grams" DECIMAL(12,3),
    "purity_karat" INTEGER,
    "file_id" UUID,
    "status" "cssl_enum_loan_link_status" NOT NULL DEFAULT 'ACTIVE',
    "released_date" DATE,
    "remarks" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_loan_collaterals" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "document_type" "cssl_enum_loan_document_type" NOT NULL,
    "file_id" UUID NOT NULL,
    "status" "cssl_enum_verification_status" NOT NULL DEFAULT 'PENDING',
    "remarks" TEXT,
    "uploaded_by" UUID NOT NULL,
    "uploaded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verified_by" UUID,
    "verified_at" TIMESTAMPTZ(6),
    "verification_remarks" TEXT,

    CONSTRAINT "cssl_pk_loan_documents" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_charges" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "charge_type" "cssl_enum_loan_charge_type" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "charge_date" DATE NOT NULL,
    "remarks" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "cssl_pk_loan_charges" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_schedule_revisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "reason" VARCHAR(30) NOT NULL,
    "mode" VARCHAR(20),
    "effective_date" DATE NOT NULL,
    "txn_id" UUID,
    "outstanding_before" DECIMAL(18,2) NOT NULL,
    "outstanding_after" DECIMAL(18,2) NOT NULL,
    "new_installment_amount" DECIMAL(18,2) NOT NULL,
    "remaining_installments" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "cssl_pk_loan_schedule_revisions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_overdue_snapshots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "as_of_date" DATE NOT NULL,
    "run_id" UUID,
    "dpd" INTEGER NOT NULL,
    "principal_outstanding" DECIMAL(18,2) NOT NULL,
    "overdue_principal" DECIMAL(18,2) NOT NULL,
    "overdue_interest" DECIMAL(18,2) NOT NULL,
    "penal_due" DECIMAL(18,2) NOT NULL,
    "charges_due" DECIMAL(18,2) NOT NULL,
    "advance_balance" DECIMAL(18,2) NOT NULL,
    "asset_class" VARCHAR(30) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cssl_pk_loan_overdue_snapshots" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_classification_changes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "account_id" UUID NOT NULL,
    "as_of_date" DATE NOT NULL,
    "from_class" VARCHAR(30),
    "to_class" VARCHAR(30) NOT NULL,
    "dpd" INTEGER NOT NULL,
    "run_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cssl_pk_loan_classification_changes" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_loan_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "as_of_date" DATE NOT NULL,
    "branch_id" UUID,
    "status" "cssl_enum_job_run_status" NOT NULL DEFAULT 'QUEUED',
    "accounts_checked" INTEGER NOT NULL DEFAULT 0,
    "adjustments_posted" INTEGER NOT NULL DEFAULT 0,
    "classification_changes" INTEGER NOT NULL DEFAULT 0,
    "accounts_closed" INTEGER NOT NULL DEFAULT 0,
    "accounts_failed" INTEGER NOT NULL DEFAULT 0,
    "total_overdue" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "errors" JSONB NOT NULL DEFAULT '[]',
    "requested_by" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "cssl_pk_loan_runs" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_loan_products_code" ON "cssl_loan_products"("code");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_accounts_member_id" ON "cssl_loan_accounts"("member_id");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_accounts_branch_status" ON "cssl_loan_accounts"("branch_id", "status");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_accounts_product_id" ON "cssl_loan_accounts"("product_id");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_accounts_status_class" ON "cssl_loan_accounts"("status", "asset_class");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_loan_accounts_application_no" ON "cssl_loan_accounts"("application_no");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_loan_accounts_account_no" ON "cssl_loan_accounts"("account_no");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_installments_due_date" ON "cssl_loan_installments"("due_date");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_loan_installments_account_rev_no" ON "cssl_loan_installments"("account_id", "revision", "installment_no");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_transactions_account_value_date" ON "cssl_loan_transactions"("account_id", "value_date");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_transactions_voucher_id" ON "cssl_loan_transactions"("voucher_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_loan_transactions_installment_id" ON "cssl_loan_transactions"("installment_id");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_guarantors_member_status" ON "cssl_loan_guarantors"("guarantor_member_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_loan_guarantors_account_member" ON "cssl_loan_guarantors"("account_id", "guarantor_member_id");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_collaterals_account_id" ON "cssl_loan_collaterals"("account_id");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_collaterals_status_type" ON "cssl_loan_collaterals"("status", "security_type");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_documents_account_id" ON "cssl_loan_documents"("account_id");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_charges_account_date" ON "cssl_loan_charges"("account_id", "charge_date");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_loan_schedule_revisions_account_rev" ON "cssl_loan_schedule_revisions"("account_id", "revision");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_overdue_snapshots_date_class" ON "cssl_loan_overdue_snapshots"("as_of_date", "asset_class");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_loan_overdue_snapshots_account_date" ON "cssl_loan_overdue_snapshots"("account_id", "as_of_date");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_classification_changes_account_date" ON "cssl_loan_classification_changes"("account_id", "as_of_date");

-- CreateIndex
CREATE INDEX "cssl_idx_loan_runs_as_of" ON "cssl_loan_runs"("as_of_date");

-- AddForeignKey
ALTER TABLE "cssl_loan_accounts" ADD CONSTRAINT "cssl_fk_loan_accounts_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_accounts" ADD CONSTRAINT "cssl_fk_loan_accounts_product_id" FOREIGN KEY ("product_id") REFERENCES "cssl_loan_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_installments" ADD CONSTRAINT "cssl_fk_loan_installments_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_loan_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_transactions" ADD CONSTRAINT "cssl_fk_loan_transactions_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_loan_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_guarantors" ADD CONSTRAINT "cssl_fk_loan_guarantors_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_loan_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_guarantors" ADD CONSTRAINT "cssl_fk_loan_guarantors_member_id" FOREIGN KEY ("guarantor_member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_collaterals" ADD CONSTRAINT "cssl_fk_loan_collaterals_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_loan_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_documents" ADD CONSTRAINT "cssl_fk_loan_documents_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_loan_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_charges" ADD CONSTRAINT "cssl_fk_loan_charges_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_loan_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_schedule_revisions" ADD CONSTRAINT "cssl_fk_loan_schedule_revisions_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_loan_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_overdue_snapshots" ADD CONSTRAINT "cssl_fk_loan_overdue_snapshots_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_loan_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_loan_classification_changes" ADD CONSTRAINT "cssl_fk_loan_classification_changes_account_id" FOREIGN KEY ("account_id") REFERENCES "cssl_loan_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══ database/sql/007_loans.sql ═══
-- ─────────────────────────────────────────────────────────────────────────────
-- Loans (rules Phase 8): domain checks, an engine-generated schedule whose amounts never change, append-only
-- transactions and charges, document maker-checker, and the ledger reconciliation views for the principal and
-- advance summaries (rules §5.9).
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE cssl_loan_accounts
  ADD CONSTRAINT cssl_ck_loan_accounts_amounts
  CHECK (requested_amount > 0 AND requested_installments > 0
     AND (loan_amount IS NULL OR loan_amount > 0) AND (interest_rate IS NULL OR interest_rate >= 0)
     AND (installment_count IS NULL OR installment_count > 0)
     AND (monthly_income IS NULL OR monthly_income >= 0) AND (other_monthly_obligations IS NULL OR other_monthly_obligations >= 0)
     AND processing_fee >= 0 AND fee_tax >= 0 AND (net_disbursed IS NULL OR net_disbursed >= 0)
     AND schedule_revision >= 0 AND principal_outstanding >= 0 AND interest_received >= 0 AND penal_received >= 0
     AND charges_received >= 0 AND advance_balance >= 0 AND dpd >= 0 AND overdue_principal >= 0 AND overdue_interest >= 0
     AND penal_due >= 0 AND charges_due >= 0);
-- Recommended and later stages carry the terms going for sanction.
ALTER TABLE cssl_loan_accounts
  ADD CONSTRAINT cssl_ck_loan_accounts_terms
  CHECK (status IN ('APPLIED', 'REJECTED', 'CANCELLED')
      OR (loan_amount IS NOT NULL AND interest_rate IS NOT NULL AND installment_count IS NOT NULL AND risk_grade IS NOT NULL));
-- A disbursed loan has an account number, a schedule and disbursement figures.
ALTER TABLE cssl_loan_accounts
  ADD CONSTRAINT cssl_ck_loan_accounts_disbursed
  CHECK ((status IN ('ACTIVE', 'CLOSED')) = (account_no IS NOT NULL)
     AND (status NOT IN ('ACTIVE', 'CLOSED')
          OR (disbursement_date IS NOT NULL AND sanction_date IS NOT NULL AND agreement_date IS NOT NULL
              AND schedule_revision >= 1 AND net_disbursed IS NOT NULL AND first_due_date > disbursement_date)));
ALTER TABLE cssl_loan_accounts
  ADD CONSTRAINT cssl_ck_loan_accounts_closed
  CHECK ((status = 'CLOSED') = (closure_type IS NOT NULL)
     AND (status <> 'CLOSED' OR (principal_outstanding = 0 AND advance_balance = 0 AND closed_date IS NOT NULL)));

ALTER TABLE cssl_loan_installments
  ADD CONSTRAINT cssl_ck_loan_installments_amounts
  CHECK (revision >= 1 AND installment_no > 0 AND opening > 0 AND principal >= 0 AND interest >= 0
     AND amount = principal + interest AND closing = opening - principal AND closing >= 0
     AND principal_paid >= 0 AND principal_paid <= principal AND interest_paid >= 0 AND interest_paid <= interest
     AND ((settled_date IS NOT NULL) = (principal_paid = principal AND interest_paid = interest)));

-- The schedule is generated by the financial engine; only what has been paid against a row moves.
-- A part payment writes a new revision instead of changing rows.
CREATE TRIGGER cssl_trg_loan_installments_fixed_schedule
  BEFORE UPDATE OF account_id, revision, installment_no, due_date, opening, principal, interest, amount, closing
  ON cssl_loan_installments
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_loan_installments_no_delete
  BEFORE DELETE ON cssl_loan_installments
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_loan_installments_no_truncate
  BEFORE TRUNCATE ON cssl_loan_installments
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

ALTER TABLE cssl_loan_transactions
  ADD CONSTRAINT cssl_ck_loan_transactions_amounts
  CHECK (amount >= 0 AND principal >= 0 AND interest >= 0 AND penal >= 0 AND charges >= 0 AND prepaid_principal >= 0
     AND fee >= 0 AND foreclosure_charge >= 0 AND fee_tax >= 0 AND replay_amount >= 0 AND principal_after >= 0
     AND ((installment_id IS NOT NULL) = (txn_type = 'ADVANCE_ADJUSTMENT'))
     AND ((part_payment_mode IS NOT NULL) = (txn_type = 'PART_PAYMENT')));
ALTER TABLE cssl_loan_transactions
  ADD CONSTRAINT cssl_ck_loan_transactions_shape
  CHECK (CASE txn_type
           WHEN 'DISBURSEMENT' THEN principal > 0 AND amount = principal - fee - fee_tax
                                AND interest = 0 AND penal = 0 AND charges = 0 AND advance = 0 AND prepaid_principal = 0
                                AND foreclosure_charge = 0 AND replay_amount = 0
           WHEN 'REPAYMENT' THEN amount > 0 AND advance >= 0 AND amount = principal + interest + penal + charges + advance
                             AND prepaid_principal = 0 AND fee = 0 AND foreclosure_charge = 0 AND fee_tax = 0
                             AND replay_amount = amount
           WHEN 'PART_PAYMENT' THEN prepaid_principal > 0 AND advance = 0
                                AND amount = principal + interest + penal + charges + prepaid_principal
                                AND fee = 0 AND foreclosure_charge = 0 AND fee_tax = 0
                                AND replay_amount = amount - prepaid_principal
           WHEN 'ADVANCE_ADJUSTMENT' THEN amount = 0 AND advance < 0 AND principal + interest = -advance
                                      AND penal = 0 AND charges = 0 AND prepaid_principal = 0 AND fee = 0
                                      AND foreclosure_charge = 0 AND fee_tax = 0 AND replay_amount = 0
           ELSE advance <= 0 AND prepaid_principal = 0 AND fee = 0 AND replay_amount = 0
                AND amount - advance = principal + interest + penal + charges + foreclosure_charge + fee_tax
         END);

-- Loan transactions are posted records: corrections are new entries, never edits.
CREATE TRIGGER cssl_trg_loan_transactions_immutable
  BEFORE UPDATE OR DELETE ON cssl_loan_transactions
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_loan_transactions_no_truncate
  BEFORE TRUNCATE ON cssl_loan_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

ALTER TABLE cssl_loan_charges
  ADD CONSTRAINT cssl_ck_loan_charges_amount CHECK (amount > 0);
CREATE TRIGGER cssl_trg_loan_charges_immutable
  BEFORE UPDATE OR DELETE ON cssl_loan_charges
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_loan_charges_no_truncate
  BEFORE TRUNCATE ON cssl_loan_charges
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

-- Maker-checker on documents: the verifier is never the uploader.
ALTER TABLE cssl_loan_documents
  ADD CONSTRAINT cssl_ck_loan_documents_checker
  CHECK ((status = 'PENDING') = (verified_by IS NULL) AND (verified_by IS NULL OR verified_by <> uploaded_by));

ALTER TABLE cssl_loan_guarantors
  ADD CONSTRAINT cssl_ck_loan_guarantors_released
  CHECK ((status = 'RELEASED') = (released_date IS NOT NULL));

ALTER TABLE cssl_loan_collaterals
  ADD CONSTRAINT cssl_ck_loan_collaterals_values
  CHECK (value > 0 AND (gross_weight_grams IS NULL OR gross_weight_grams > 0)
     AND (net_weight_grams IS NULL OR (net_weight_grams > 0 AND (gross_weight_grams IS NULL OR net_weight_grams <= gross_weight_grams)))
     AND (purity_karat IS NULL OR purity_karat BETWEEN 1 AND 24)
     AND (security_type <> 'GOLD' OR (net_weight_grams IS NOT NULL AND purity_karat IS NOT NULL))
     AND ((status = 'RELEASED') = (released_date IS NOT NULL)));

ALTER TABLE cssl_loan_schedule_revisions
  ADD CONSTRAINT cssl_ck_loan_schedule_revisions_values
  CHECK (revision >= 2 AND outstanding_before > outstanding_after AND outstanding_after > 0
     AND new_installment_amount > 0 AND remaining_installments > 0);

ALTER TABLE cssl_loan_overdue_snapshots
  ADD CONSTRAINT cssl_ck_loan_overdue_snapshots_values
  CHECK (dpd >= 0 AND principal_outstanding >= 0 AND overdue_principal >= 0 AND overdue_interest >= 0
     AND penal_due >= 0 AND charges_due >= 0 AND advance_balance >= 0);

ALTER TABLE cssl_loan_runs
  ADD CONSTRAINT cssl_ck_loan_runs_counts
  CHECK (accounts_checked >= 0 AND adjustments_posted >= 0 AND classification_changes >= 0 AND accounts_closed >= 0
     AND accounts_failed >= 0 AND total_overdue >= 0);

-- Loans whose principal summary disagrees with the ledger (sub-ledger LOAN = loan id; an asset, so debit - credit).
-- Must always be empty; checked by tests and by the nightly reconciliation.
CREATE OR REPLACE VIEW cssl_vw_loan_balance_mismatches AS
SELECT a.id AS account_id,
       a.account_no,
       a.principal_outstanding AS summary_outstanding,
       COALESCE(l.ledger_balance, 0) AS ledger_outstanding
  FROM cssl_loan_accounts a
  LEFT JOIN (
        SELECT sub_ledger_id, SUM(debit - credit) AS ledger_balance
          FROM cssl_ledger_entries
         WHERE sub_ledger_type = 'LOAN'
         GROUP BY sub_ledger_id
       ) l ON l.sub_ledger_id = a.id
 WHERE a.principal_outstanding <> COALESCE(l.ledger_balance, 0);

-- Repayment advance held that disagrees with the ledger (sub-ledger LOAN_ADV = loan id; a liability, credit - debit).
CREATE OR REPLACE VIEW cssl_vw_loan_advance_mismatches AS
SELECT a.id AS account_id,
       a.account_no,
       a.advance_balance AS summary_advance,
       COALESCE(l.ledger_balance, 0) AS ledger_advance
  FROM cssl_loan_accounts a
  LEFT JOIN (
        SELECT sub_ledger_id, SUM(credit - debit) AS ledger_balance
          FROM cssl_ledger_entries
         WHERE sub_ledger_type = 'LOAN_ADV'
         GROUP BY sub_ledger_id
       ) l ON l.sub_ledger_id = a.id
 WHERE a.advance_balance <> COALESCE(l.ledger_balance, 0);

-- Re-apply Supabase lockdown to new objects
SELECT cssl_sp_lockdown();
