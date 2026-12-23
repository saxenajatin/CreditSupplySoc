-- Migration: counter_receipts
-- Prisma-generated DDL
-- CreateTable
CREATE TABLE "cssl_counter_receipts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "receipt_no" VARCHAR(40) NOT NULL,
    "verify_token" VARCHAR(64) NOT NULL,
    "branch_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "value_date" DATE NOT NULL,
    "payment_mode" "cssl_enum_payment_mode" NOT NULL,
    "payment_ref" VARCHAR(100),
    "bank_account_id" UUID,
    "total_amount" DECIMAL(18,2) NOT NULL,
    "line_count" INTEGER NOT NULL,
    "remarks" TEXT,
    "posted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "cssl_pk_counter_receipts" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_counter_receipt_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "receipt_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "account_type" "cssl_enum_agent_account_type" NOT NULL,
    "account_id" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "late_fee" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "source_txn_id" UUID NOT NULL,
    "voucher_id" UUID NOT NULL,

    CONSTRAINT "cssl_pk_counter_receipt_lines" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cssl_idx_counter_receipts_member_value_date" ON "cssl_counter_receipts"("member_id", "value_date");

-- CreateIndex
CREATE INDEX "cssl_idx_counter_receipts_branch_value_date" ON "cssl_counter_receipts"("branch_id", "value_date");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_counter_receipts_receipt_no" ON "cssl_counter_receipts"("receipt_no");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_counter_receipts_verify_token" ON "cssl_counter_receipts"("verify_token");

-- CreateIndex
CREATE INDEX "cssl_idx_counter_receipt_lines_account" ON "cssl_counter_receipt_lines"("account_type", "account_id");

-- CreateIndex
CREATE INDEX "cssl_idx_counter_receipt_lines_voucher_id" ON "cssl_counter_receipt_lines"("voucher_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_counter_receipt_lines_receipt_line" ON "cssl_counter_receipt_lines"("receipt_id", "line_no");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_counter_receipt_lines_receipt_account" ON "cssl_counter_receipt_lines"("receipt_id", "account_type", "account_id");

-- AddForeignKey
ALTER TABLE "cssl_counter_receipts" ADD CONSTRAINT "cssl_fk_counter_receipts_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_counter_receipt_lines" ADD CONSTRAINT "cssl_fk_counter_receipt_lines_receipt_id" FOREIGN KEY ("receipt_id") REFERENCES "cssl_counter_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══ database/sql/013_counter.sql ═══
-- Counter (branch) collections: a member pays at the branch and is handed one receipt for every account paid.
-- Each line posts through the account's own service (RD collection, savings deposit, loan repayment), so the
-- vouchers, schedules and balances are exactly those of a single counter posting. No agent is involved.

ALTER TABLE cssl_counter_receipts
  ADD CONSTRAINT cssl_ck_counter_receipts_amounts
  CHECK (total_amount > 0 AND line_count > 0
     AND payment_mode IN ('CASH', 'BANK_TRANSFER', 'CHEQUE', 'UPI')
     AND (payment_mode = 'CASH') = (bank_account_id IS NULL)
     AND (payment_mode = 'CASH' OR payment_ref IS NOT NULL));

ALTER TABLE cssl_counter_receipt_lines
  ADD CONSTRAINT cssl_ck_counter_receipt_lines_amounts
  CHECK (line_no > 0 AND amount > 0 AND late_fee >= 0 AND (late_fee = 0 OR account_type = 'RD'));

-- A receipt's total and line count equal its lines, checked at commit (lines are inserted after the receipt).
CREATE OR REPLACE FUNCTION cssl_tf_counter_receipt_totals()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  rid uuid;
  r_total numeric;
  r_count int;
  l_total numeric;
  l_count int;
BEGIN
  -- NEW has receipt_id only on lines; IF (unlike CASE) evaluates just the branch taken.
  IF TG_TABLE_NAME = 'cssl_counter_receipts' THEN
    rid := NEW.id;
  ELSE
    rid := NEW.receipt_id;
  END IF;
  SELECT total_amount, line_count INTO r_total, r_count FROM cssl_counter_receipts WHERE id = rid;
  SELECT COALESCE(SUM(amount + late_fee), 0), COUNT(*) INTO l_total, l_count FROM cssl_counter_receipt_lines WHERE receipt_id = rid;
  IF r_total IS DISTINCT FROM l_total OR r_count IS DISTINCT FROM l_count THEN
    RAISE EXCEPTION 'CSSL_COUNTER_RECEIPT_UNBALANCED' USING DETAIL = rid::text;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER cssl_trg_counter_receipts_totals
  AFTER INSERT ON cssl_counter_receipts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_counter_receipt_totals();
CREATE CONSTRAINT TRIGGER cssl_trg_counter_receipt_lines_totals
  AFTER INSERT ON cssl_counter_receipt_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_counter_receipt_totals();

-- Append-only: a posted receipt and its lines never change and are never deleted.
CREATE TRIGGER cssl_trg_counter_receipts_immutable
  BEFORE UPDATE OR DELETE ON cssl_counter_receipts
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_counter_receipts_no_truncate
  BEFORE TRUNCATE ON cssl_counter_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_counter_receipt_lines_immutable
  BEFORE UPDATE OR DELETE ON cssl_counter_receipt_lines
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_counter_receipt_lines_no_truncate
  BEFORE TRUNCATE ON cssl_counter_receipt_lines
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

-- Re-apply Supabase lockdown to new objects
SELECT cssl_sp_lockdown();
