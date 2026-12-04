-- Migration: accounting_books
-- Prisma-generated DDL
-- CreateEnum
CREATE TYPE "cssl_enum_cash_flow_category" AS ENUM ('OPERATING', 'INVESTING', 'FINANCING');

-- CreateEnum
CREATE TYPE "cssl_enum_day_close_status" AS ENUM ('CLOSED', 'REOPENED');

-- CreateEnum
CREATE TYPE "cssl_enum_bank_statement_line_status" AS ENUM ('UNMATCHED', 'MATCHED', 'IGNORED');

-- CreateEnum
CREATE TYPE "cssl_enum_fy_closing_status" AS ENUM ('IN_PROGRESS', 'COMPLETED');

-- AlterTable
ALTER TABLE "cssl_account_groups" ADD COLUMN     "cash_flow_category" "cssl_enum_cash_flow_category" NOT NULL DEFAULT 'OPERATING';

-- CreateTable
CREATE TABLE "cssl_manual_vouchers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "request_no" VARCHAR(60) NOT NULL,
    "voucher_type" "cssl_enum_voucher_type" NOT NULL,
    "branch_id" UUID NOT NULL,
    "value_date" DATE NOT NULL,
    "narration" TEXT NOT NULL,
    "lines" JSONB NOT NULL,
    "total_amount" DECIMAL(18,2) NOT NULL,
    "approval_status" "cssl_enum_approval_state" NOT NULL DEFAULT 'SUBMITTED',
    "transaction_status" "cssl_enum_txn_status" NOT NULL DEFAULT 'PENDING',
    "approval_id" UUID,
    "voucher_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(6),

    CONSTRAINT "cssl_pk_manual_vouchers" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_branch_day_closes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "branch_id" UUID NOT NULL,
    "business_date" DATE NOT NULL,
    "status" "cssl_enum_day_close_status" NOT NULL DEFAULT 'CLOSED',
    "opening_cash" DECIMAL(18,2) NOT NULL,
    "cash_receipts" DECIMAL(18,2) NOT NULL,
    "cash_payments" DECIMAL(18,2) NOT NULL,
    "book_cash" DECIMAL(18,2) NOT NULL,
    "physical_cash" DECIMAL(18,2) NOT NULL,
    "voucher_count" INTEGER NOT NULL,
    "remarks" TEXT,
    "closed_by" UUID NOT NULL,
    "closed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopened_by" UUID,
    "reopened_at" TIMESTAMPTZ(6),
    "reopen_reason" TEXT,

    CONSTRAINT "cssl_pk_branch_day_closes" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_bank_statement_imports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "bank_account_id" UUID NOT NULL,
    "file_name" VARCHAR(200) NOT NULL,
    "line_count" INTEGER NOT NULL,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cssl_pk_bank_statement_imports" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_bank_statement_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "import_id" UUID NOT NULL,
    "bank_account_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "txn_date" DATE NOT NULL,
    "description" VARCHAR(300) NOT NULL,
    "reference" VARCHAR(100),
    "debit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "balance" DECIMAL(18,2),
    "row_hash" VARCHAR(64) NOT NULL,
    "status" "cssl_enum_bank_statement_line_status" NOT NULL DEFAULT 'UNMATCHED',
    "ledger_entry_id" UUID,
    "matched_by" UUID,
    "matched_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cssl_pk_bank_statement_lines" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_fy_closings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "financial_year_id" UUID NOT NULL,
    "next_year_id" UUID NOT NULL,
    "status" "cssl_enum_fy_closing_status" NOT NULL DEFAULT 'IN_PROGRESS',
    "surplus_account_id" UUID NOT NULL,
    "net_surplus" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "voucher_count" INTEGER NOT NULL DEFAULT 0,
    "approval_id" UUID,
    "closed_by" UUID NOT NULL,
    "txid" BIGINT NOT NULL DEFAULT txid_current(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "cssl_pk_fy_closings" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_fy_opening_balances" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "financial_year_id" UUID NOT NULL,
    "from_year_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "balance" DECIMAL(18,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cssl_pk_fy_opening_balances" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cssl_idx_manual_vouchers_branch_date" ON "cssl_manual_vouchers"("branch_id", "value_date");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_manual_vouchers_request_no" ON "cssl_manual_vouchers"("request_no");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_manual_vouchers_voucher_id" ON "cssl_manual_vouchers"("voucher_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_branch_day_closes_branch_date" ON "cssl_branch_day_closes"("branch_id", "business_date");

-- CreateIndex
CREATE INDEX "cssl_idx_bank_statement_imports_bank_account" ON "cssl_bank_statement_imports"("bank_account_id");

-- CreateIndex
CREATE INDEX "cssl_idx_bank_statement_lines_bank_date" ON "cssl_bank_statement_lines"("bank_account_id", "txn_date");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_bank_statement_lines_bank_hash" ON "cssl_bank_statement_lines"("bank_account_id", "row_hash");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_bank_statement_lines_ledger_entry_id" ON "cssl_bank_statement_lines"("ledger_entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_fy_closings_financial_year_id" ON "cssl_fy_closings"("financial_year_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_fy_opening_balances_fy_account_branch" ON "cssl_fy_opening_balances"("financial_year_id", "account_id", "branch_id");

-- AddForeignKey
ALTER TABLE "cssl_bank_statement_lines" ADD CONSTRAINT "cssl_fk_bank_statement_lines_import_id" FOREIGN KEY ("import_id") REFERENCES "cssl_bank_statement_imports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══ database/sql/009_accounting_books.sql ═══
-- ─────────────────────────────────────────────────────────────────────────────
-- Accounting books and closing (Phase 11). Rules: docs/DEVELOPMENT_RULES.md §5, §6.
--  * Branch day-close: a closed (branch, business date) rejects every new voucher (trigger).
--  * Year-end closing: cssl_sp_close_financial_year transfers income and expenditure to the surplus account,
--    snapshots the balances carried forward, locks the year's periods and closes the year.
--    The IN_PROGRESS closing row created in the same transaction is the recorded override that lets the
--    closing vouchers post into the year's closed periods.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE cssl_manual_vouchers
  ADD CONSTRAINT cssl_ck_manual_vouchers_total_positive CHECK (total_amount > 0);
ALTER TABLE cssl_bank_statement_lines
  ADD CONSTRAINT cssl_ck_bank_statement_lines_one_side
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0));
ALTER TABLE cssl_bank_statement_lines
  ADD CONSTRAINT cssl_ck_bank_statement_lines_match
  CHECK ((status = 'MATCHED') = (ledger_entry_id IS NOT NULL));
ALTER TABLE cssl_branch_day_closes
  ADD CONSTRAINT cssl_ck_branch_day_closes_cash
  CHECK (book_cash = opening_cash + cash_receipts - cash_payments);

-- Cash-flow sections for the chart-of-accounts template (configurable afterwards).
UPDATE cssl_account_groups SET cash_flow_category = 'FINANCING' WHERE nature = 'EQUITY';
UPDATE cssl_account_groups SET cash_flow_category = 'INVESTING' WHERE code IN ('AS_FIXED', 'AS_INVEST');

-- Carried-forward balances and completed closings are never changed.
CREATE TRIGGER cssl_trg_fy_opening_balances_immutable
  BEFORE UPDATE OR DELETE ON cssl_fy_opening_balances
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_fy_closings_no_delete
  BEFORE DELETE ON cssl_fy_closings
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();

-- ── True while the current transaction is performing an approved year-end closing ──
CREATE OR REPLACE FUNCTION cssl_fn_closing_in_progress(p_financial_year_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM cssl_fy_closings
     WHERE status = 'IN_PROGRESS'
       AND txid = txid_current()
       AND (p_financial_year_id IS NULL OR financial_year_id = p_financial_year_id));
$$;

-- ── Resolve the open financial year + period for a value date (replaces 002 version) ──
CREATE OR REPLACE FUNCTION cssl_fn_open_period(p_value_date date)
RETURNS TABLE (o_financial_year_id uuid, o_period_id uuid)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_fy     record;
  v_period record;
BEGIN
  SELECT id, status INTO v_fy
    FROM cssl_financial_years
   WHERE p_value_date BETWEEN start_date AND end_date;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CSSL_FINANCIAL_YEAR_NOT_FOUND' USING DETAIL = p_value_date::text;
  END IF;
  IF v_fy.status <> 'OPEN' THEN
    RAISE EXCEPTION 'CSSL_FINANCIAL_YEAR_CLOSED' USING DETAIL = p_value_date::text;
  END IF;

  SELECT id, status INTO v_period
    FROM cssl_accounting_periods
   WHERE financial_year_id = v_fy.id
     AND p_value_date BETWEEN start_date AND end_date;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CSSL_PERIOD_NOT_FOUND' USING DETAIL = p_value_date::text;
  END IF;
  -- Closed / locked periods accept postings only from the approved closing of their own year.
  IF v_period.status <> 'OPEN' AND NOT cssl_fn_closing_in_progress(v_fy.id) THEN
    RAISE EXCEPTION 'CSSL_PERIOD_CLOSED' USING DETAIL = p_value_date::text;
  END IF;

  o_financial_year_id := v_fy.id;
  o_period_id := v_period.id;
  RETURN NEXT;
END;
$$;

-- ── Trigger: no voucher for a branch day that has been closed ─────────────────
-- The shared advisory lock pairs with the exclusive lock taken by the day-close itself, so a voucher being
-- posted while the day is closed either commits before the close counts the cash or is rejected after it.
CREATE OR REPLACE FUNCTION cssl_tf_voucher_day_open()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('cssl_day_close'), hashtext(NEW.branch_id::text || NEW.value_date::text));
  IF EXISTS (SELECT 1 FROM cssl_branch_day_closes
              WHERE branch_id = NEW.branch_id AND business_date = NEW.value_date AND status = 'CLOSED')
     AND NOT cssl_fn_closing_in_progress(NULL) THEN
    RAISE EXCEPTION 'CSSL_BRANCH_DAY_CLOSED' USING DETAIL = NEW.value_date::text;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cssl_trg_accounting_vouchers_day_open
  BEFORE INSERT ON cssl_accounting_vouchers
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_voucher_day_open();

-- Exclusive counterpart, called by the day-close in its own transaction before it reads the cash balance.
CREATE OR REPLACE FUNCTION cssl_sp_lock_branch_day(p_branch_id uuid, p_date date)
RETURNS void
LANGUAGE sql
AS $$
  SELECT pg_advisory_xact_lock(hashtext('cssl_day_close'), hashtext(p_branch_id::text || p_date::text));
$$;

-- ── Year-end closing ──────────────────────────────────────────────────────────
-- Per branch, one JOURNAL voucher dated the last day of the year moves every income and expenditure balance
-- to the surplus / deficit account. Balance-sheet balances carry forward (ledger balances are cumulative) and are
-- snapshotted into cssl_fy_opening_balances for the next year. Returns a summary.
CREATE OR REPLACE FUNCTION cssl_sp_close_financial_year(
  p_financial_year_id uuid, p_next_year_id uuid, p_surplus_account_id uuid, p_user_id uuid, p_approval_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_fy       cssl_financial_years%ROWTYPE;
  v_next     cssl_financial_years%ROWTYPE;
  v_closing  uuid;
  v_branch   uuid;
  v_lines    jsonb;
  v_net      numeric(18, 2);
  v_surplus  numeric(18, 2) := 0;
  v_count    int := 0;
  v_carried  int := 0;
  v_vouchers jsonb := '[]'::jsonb;
  v_voucher  uuid;
BEGIN
  SELECT * INTO v_fy FROM cssl_financial_years WHERE id = p_financial_year_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CSSL_FINANCIAL_YEAR_NOT_FOUND';
  END IF;
  IF v_fy.status <> 'OPEN' THEN
    RAISE EXCEPTION 'CSSL_FINANCIAL_YEAR_CLOSED';
  END IF;
  IF EXISTS (SELECT 1 FROM cssl_financial_years WHERE start_date < v_fy.start_date AND status = 'OPEN') THEN
    RAISE EXCEPTION 'CSSL_FY_PREVIOUS_OPEN';
  END IF;
  IF EXISTS (SELECT 1 FROM cssl_accounting_periods WHERE financial_year_id = v_fy.id AND status = 'OPEN') THEN
    RAISE EXCEPTION 'CSSL_FY_PERIODS_OPEN';
  END IF;
  SELECT * INTO v_next FROM cssl_financial_years WHERE id = p_next_year_id;
  IF NOT FOUND OR v_next.start_date <> v_fy.end_date + 1 THEN
    RAISE EXCEPTION 'CSSL_FY_NEXT_MISSING';
  END IF;

  INSERT INTO cssl_fy_closings (financial_year_id, next_year_id, surplus_account_id, approval_id, closed_by)
  VALUES (v_fy.id, v_next.id, p_surplus_account_id, p_approval_id, p_user_id)
  RETURNING id INTO v_closing;

  FOR v_branch IN
    SELECT DISTINCT le.branch_id
      FROM cssl_ledger_entries le
      JOIN cssl_chart_of_accounts a ON a.id = le.account_id
     WHERE le.value_date BETWEEN v_fy.start_date AND v_fy.end_date
       AND a.nature IN ('INCOME', 'EXPENSE')
     ORDER BY le.branch_id
  LOOP
    SELECT jsonb_agg(jsonb_build_object(
             'accountId', t.account_id,
             'drCr', CASE WHEN t.bal > 0 THEN 'CR' ELSE 'DR' END,
             'amount', abs(t.bal)::text) ORDER BY t.code),
           COALESCE(SUM(t.bal), 0)
      INTO v_lines, v_net
      FROM (SELECT le.account_id, a.code, SUM(le.debit - le.credit) AS bal
              FROM cssl_ledger_entries le
              JOIN cssl_chart_of_accounts a ON a.id = le.account_id
             WHERE le.branch_id = v_branch
               AND le.value_date BETWEEN v_fy.start_date AND v_fy.end_date
               AND a.nature IN ('INCOME', 'EXPENSE')
             GROUP BY le.account_id, a.code
            HAVING SUM(le.debit - le.credit) <> 0) t;
    CONTINUE WHEN v_lines IS NULL;

    -- v_net = debit − credit of the branch's income and expenditure: negative means a surplus.
    IF v_net <> 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'accountId', p_surplus_account_id,
        'drCr', CASE WHEN v_net < 0 THEN 'CR' ELSE 'DR' END,
        'amount', abs(v_net)::text));
    END IF;

    v_voucher := cssl_sp_post_voucher(jsonb_build_object(
      'voucherType', 'JOURNAL',
      'branchId', v_branch,
      'valueDate', v_fy.end_date,
      'narration', format('Year-end closing of income and expenditure, FY %s', v_fy.code),
      'eventCode', 'FY_CLOSING',
      'sourceType', 'FY_CLOSING',
      'sourceId', v_fy.id::text,
      'sourcePurpose', 'CLOSE:' || v_branch::text,
      'createdBy', p_user_id,
      'approvedBy', p_user_id,
      'approvalId', p_approval_id,
      'lines', v_lines));
    v_vouchers := v_vouchers || jsonb_build_array(v_voucher);
    v_surplus := v_surplus - v_net;
    v_count := v_count + 1;
  END LOOP;

  -- Balances carried forward (income and expenditure are now zero for the year, so only balance-sheet
  -- accounts remain).
  INSERT INTO cssl_fy_opening_balances (financial_year_id, from_year_id, account_id, branch_id, balance)
  SELECT v_next.id, v_fy.id, le.account_id, le.branch_id, SUM(le.debit - le.credit)
    FROM cssl_ledger_entries le
   WHERE le.value_date <= v_fy.end_date
   GROUP BY le.account_id, le.branch_id
  HAVING SUM(le.debit - le.credit) <> 0;
  GET DIAGNOSTICS v_carried = ROW_COUNT;

  UPDATE cssl_accounting_periods
     SET status = 'LOCKED', changed_at = now(), changed_by = p_user_id
   WHERE financial_year_id = v_fy.id;
  UPDATE cssl_financial_years
     SET status = 'CLOSED', closed_at = now(), closed_by = p_user_id
   WHERE id = v_fy.id;
  UPDATE cssl_fy_closings
     SET status = 'COMPLETED', net_surplus = v_surplus, voucher_count = v_count, completed_at = now()
   WHERE id = v_closing;

  RETURN jsonb_build_object(
    'closingId', v_closing,
    'netSurplus', v_surplus::text,
    'voucherCount', v_count,
    'voucherIds', v_vouchers,
    'carriedForward', v_carried);
END;
$$;

-- ── Health-check view: carried-forward balances must equal the ledger (must return zero rows) ──
CREATE OR REPLACE VIEW cssl_vw_fy_opening_balance_mismatches AS
WITH closed AS (
  SELECT c.next_year_id, c.financial_year_id, fy.end_date
    FROM cssl_fy_closings c
    JOIN cssl_financial_years fy ON fy.id = c.financial_year_id
   WHERE c.status = 'COMPLETED'
), ledger AS (
  SELECT cl.next_year_id, le.account_id, le.branch_id, SUM(le.debit - le.credit) AS balance
    FROM closed cl
    JOIN cssl_ledger_entries le ON le.value_date <= cl.end_date
   GROUP BY cl.next_year_id, le.account_id, le.branch_id
  HAVING SUM(le.debit - le.credit) <> 0
)
SELECT COALESCE(ob.financial_year_id, l.next_year_id) AS financial_year_id,
       COALESCE(ob.account_id, l.account_id) AS account_id,
       COALESCE(ob.branch_id, l.branch_id) AS branch_id,
       ob.balance AS carried_forward,
       l.balance AS ledger_balance
  FROM cssl_fy_opening_balances ob
  FULL JOIN ledger l
    ON l.next_year_id = ob.financial_year_id AND l.account_id = ob.account_id AND l.branch_id = ob.branch_id
 WHERE ob.balance IS DISTINCT FROM l.balance;

-- Re-apply Supabase lockdown to new objects
SELECT cssl_sp_lockdown();
