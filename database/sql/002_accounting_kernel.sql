-- ─────────────────────────────────────────────────────────────────────────────
-- Double-entry accounting kernel. Rules: docs/DEVELOPMENT_RULES.md §5.
--  * cssl_sp_post_voucher   — the ONLY way to create vouchers, lines and ledger entries
--  * cssl_sp_reverse_voucher — mirror voucher linked to the original (original is never changed)
--  * triggers                — balance check (deferred), immutability, period lock, same-transaction lines
-- Errors are raised with a stable message code (CSSL_*) that the API translates.
-- ─────────────────────────────────────────────────────────────────────────────

-- Check constraints (Prisma does not manage CHECK constraints, so they are declared here).
ALTER TABLE cssl_accounting_voucher_lines
  ADD CONSTRAINT cssl_ck_voucher_lines_amount_positive CHECK (amount > 0);
ALTER TABLE cssl_ledger_entries
  ADD CONSTRAINT cssl_ck_ledger_entries_one_side
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0));
ALTER TABLE cssl_accounting_vouchers
  ADD CONSTRAINT cssl_ck_vouchers_total_positive CHECK (total_amount > 0);
ALTER TABLE cssl_financial_years
  ADD CONSTRAINT cssl_ck_financial_years_dates CHECK (end_date > start_date);
ALTER TABLE cssl_accounting_periods
  ADD CONSTRAINT cssl_ck_accounting_periods_dates CHECK (end_date >= start_date);

-- ── Resolve the open financial year + period for a value date ────────────────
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
  IF v_period.status <> 'OPEN' THEN
    RAISE EXCEPTION 'CSSL_PERIOD_CLOSED' USING DETAIL = p_value_date::text;
  END IF;

  o_financial_year_id := v_fy.id;
  o_period_id := v_period.id;
  RETURN NEXT;
END;
$$;

-- ── Post a balanced voucher ───────────────────────────────────────────────────
-- Payload (jsonb):
-- { voucherType, branchId, valueDate, narration, eventCode, sourceType, sourceId, sourcePurpose,
--   createdBy, approvedBy?, approvalId?, reversesVoucherId?, manual?,
--   lines: [{ accountId, drCr: 'DR'|'CR', amount: '100.00', memberId?, subLedgerType?, subLedgerId?, narration? }] }
CREATE OR REPLACE FUNCTION cssl_sp_post_voucher(p jsonb)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  v_id          uuid := gen_random_uuid();
  v_branch      uuid;
  v_date        date;
  v_fy          uuid;
  v_period      uuid;
  v_dr          numeric(18, 2) := 0;
  v_cr          numeric(18, 2) := 0;
  v_line        jsonb;
  v_no          int := 0;
  v_amount      numeric;
  v_acc         record;
  v_line_id     uuid;
  v_voucher_no  text;
  v_manual      boolean := COALESCE((p ->> 'manual')::boolean, false);
BEGIN
  v_branch := (p ->> 'branchId')::uuid;
  v_date   := (p ->> 'valueDate')::date;

  IF v_branch IS NULL OR v_date IS NULL
     OR COALESCE(p ->> 'sourceType', '') = '' OR COALESCE(p ->> 'sourceId', '') = ''
     OR COALESCE(p ->> 'sourcePurpose', '') = '' OR COALESCE(p ->> 'eventCode', '') = ''
     OR COALESCE(p ->> 'createdBy', '') = '' OR COALESCE(p ->> 'narration', '') = '' THEN
    RAISE EXCEPTION 'CSSL_VOUCHER_INVALID_PAYLOAD';
  END IF;

  IF jsonb_typeof(p -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'lines') < 2 THEN
    RAISE EXCEPTION 'CSSL_VOUCHER_MIN_TWO_LINES';
  END IF;

  IF EXISTS (SELECT 1 FROM cssl_accounting_vouchers
              WHERE source_type = p ->> 'sourceType'
                AND source_id = p ->> 'sourceId'
                AND source_purpose = p ->> 'sourcePurpose') THEN
    RAISE EXCEPTION 'CSSL_DUPLICATE_POSTING'
      USING DETAIL = concat_ws('/', p ->> 'sourceType', p ->> 'sourceId', p ->> 'sourcePurpose');
  END IF;

  FOR v_line IN SELECT value FROM jsonb_array_elements(p -> 'lines') LOOP
    v_amount := (v_line ->> 'amount')::numeric;
    IF v_amount IS NULL OR v_amount <= 0 OR v_amount <> round(v_amount, 2) THEN
      RAISE EXCEPTION 'CSSL_VOUCHER_INVALID_AMOUNT';
    END IF;
    IF v_line ->> 'drCr' = 'DR' THEN
      v_dr := v_dr + v_amount;
    ELSIF v_line ->> 'drCr' = 'CR' THEN
      v_cr := v_cr + v_amount;
    ELSE
      RAISE EXCEPTION 'CSSL_VOUCHER_INVALID_SIDE';
    END IF;
  END LOOP;

  IF v_dr <> v_cr THEN
    RAISE EXCEPTION 'CSSL_UNBALANCED_VOUCHER' USING DETAIL = format('debit=%s credit=%s', v_dr, v_cr);
  END IF;

  SELECT o_financial_year_id, o_period_id INTO v_fy, v_period FROM cssl_fn_open_period(v_date);

  v_voucher_no := cssl_fn_next_number('VOUCHER', v_branch, v_date);

  INSERT INTO cssl_accounting_vouchers (
    id, voucher_no, voucher_type, branch_id, financial_year_id, period_id, value_date, narration,
    event_code, source_type, source_id, source_purpose, total_amount, reverses_voucher_id,
    created_by, approved_by, approval_id)
  VALUES (
    v_id, v_voucher_no, COALESCE(p ->> 'voucherType', 'JOURNAL')::cssl_enum_voucher_type, v_branch, v_fy,
    v_period, v_date, p ->> 'narration', p ->> 'eventCode', p ->> 'sourceType', p ->> 'sourceId',
    p ->> 'sourcePurpose', v_dr, (p ->> 'reversesVoucherId')::uuid, (p ->> 'createdBy')::uuid,
    (p ->> 'approvedBy')::uuid, (p ->> 'approvalId')::uuid);

  FOR v_line IN SELECT value FROM jsonb_array_elements(p -> 'lines') LOOP
    v_no := v_no + 1;
    SELECT id, is_postable, status, allow_manual_posting INTO v_acc
      FROM cssl_chart_of_accounts WHERE id = (v_line ->> 'accountId')::uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CSSL_ACCOUNT_NOT_FOUND' USING DETAIL = v_line ->> 'accountId';
    END IF;
    IF NOT v_acc.is_postable OR v_acc.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'CSSL_ACCOUNT_NOT_POSTABLE' USING DETAIL = v_line ->> 'accountId';
    END IF;
    IF v_manual AND NOT v_acc.allow_manual_posting THEN
      RAISE EXCEPTION 'CSSL_ACCOUNT_MANUAL_POSTING_BLOCKED' USING DETAIL = v_line ->> 'accountId';
    END IF;

    v_line_id := gen_random_uuid();
    v_amount  := (v_line ->> 'amount')::numeric;

    INSERT INTO cssl_accounting_voucher_lines (
      id, voucher_id, line_no, account_id, branch_id, dr_cr, amount, member_id, sub_ledger_type,
      sub_ledger_id, narration)
    VALUES (
      v_line_id, v_id, v_no, v_acc.id, v_branch, (v_line ->> 'drCr')::cssl_enum_dr_cr, v_amount,
      (v_line ->> 'memberId')::uuid, v_line ->> 'subLedgerType', (v_line ->> 'subLedgerId')::uuid,
      v_line ->> 'narration');

    INSERT INTO cssl_ledger_entries (
      voucher_id, voucher_line_id, account_id, branch_id, financial_year_id, value_date, debit, credit,
      member_id, sub_ledger_type, sub_ledger_id)
    VALUES (
      v_id, v_line_id, v_acc.id, v_branch, v_fy, v_date,
      CASE WHEN v_line ->> 'drCr' = 'DR' THEN v_amount ELSE 0 END,
      CASE WHEN v_line ->> 'drCr' = 'CR' THEN v_amount ELSE 0 END,
      (v_line ->> 'memberId')::uuid, v_line ->> 'subLedgerType', (v_line ->> 'subLedgerId')::uuid);
  END LOOP;

  RETURN v_id;
END;
$$;

-- ── Reverse a voucher (mirror entries; original untouched) ───────────────────
CREATE OR REPLACE FUNCTION cssl_sp_reverse_voucher(
  p_voucher_id uuid, p_value_date date, p_reason text, p_user_id uuid, p_approval_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  v_orig  cssl_accounting_vouchers%ROWTYPE;
  v_lines jsonb;
BEGIN
  IF COALESCE(trim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'CSSL_REVERSAL_REASON_REQUIRED';
  END IF;

  SELECT * INTO v_orig FROM cssl_accounting_vouchers WHERE id = p_voucher_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CSSL_VOUCHER_NOT_FOUND' USING DETAIL = p_voucher_id::text;
  END IF;
  IF v_orig.voucher_type = 'REVERSAL' THEN
    RAISE EXCEPTION 'CSSL_CANNOT_REVERSE_REVERSAL';
  END IF;
  IF EXISTS (SELECT 1 FROM cssl_accounting_vouchers WHERE reverses_voucher_id = p_voucher_id) THEN
    RAISE EXCEPTION 'CSSL_ALREADY_REVERSED';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
           'accountId', account_id,
           'drCr', CASE WHEN dr_cr = 'DR' THEN 'CR' ELSE 'DR' END,
           'amount', amount::text,
           'memberId', member_id,
           'subLedgerType', sub_ledger_type,
           'subLedgerId', sub_ledger_id,
           'narration', narration) ORDER BY line_no)
    INTO v_lines
    FROM cssl_accounting_voucher_lines
   WHERE voucher_id = p_voucher_id;

  RETURN cssl_sp_post_voucher(jsonb_build_object(
    'voucherType', 'REVERSAL',
    'branchId', v_orig.branch_id,
    'valueDate', COALESCE(p_value_date, v_orig.value_date),
    'narration', format('Reversal of %s: %s', v_orig.voucher_no, p_reason),
    'eventCode', v_orig.event_code,
    'sourceType', 'VOUCHER',
    'sourceId', v_orig.id::text,
    'sourcePurpose', 'REVERSAL',
    'createdBy', p_user_id,
    'approvalId', p_approval_id,
    'reversesVoucherId', v_orig.id,
    'lines', v_lines));
END;
$$;

-- ── Balance of a ledger account (debit − credit), optionally per branch, as of a date ──
CREATE OR REPLACE FUNCTION cssl_fn_account_balance(p_account_id uuid, p_branch_id uuid, p_as_of date)
RETURNS numeric
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(SUM(debit - credit), 0)::numeric(18, 2)
    FROM cssl_ledger_entries
   WHERE account_id = p_account_id
     AND (p_branch_id IS NULL OR branch_id = p_branch_id)
     AND value_date <= p_as_of;
$$;

-- ── Resolve a ledger account from the accounting mapping ─────────────────────
CREATE OR REPLACE FUNCTION cssl_fn_resolve_mapping(
  p_event_code text, p_scheme_key text, p_component text, p_value_date date)
RETURNS uuid
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_account uuid;
BEGIN
  SELECT account_id INTO v_account
    FROM cssl_accounting_mappings
   WHERE event_code = p_event_code
     AND component = p_component
     AND scheme_key IN (COALESCE(p_scheme_key, '*'), '*')
     AND status = 'ACTIVE'
     AND effective_from <= p_value_date
   ORDER BY (scheme_key = '*') ASC, effective_from DESC
   LIMIT 1;
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'CSSL_ACCOUNTING_MAPPING_MISSING'
      USING DETAIL = concat_ws('/', p_event_code, COALESCE(p_scheme_key, '*'), p_component);
  END IF;
  RETURN v_account;
END;
$$;

-- ── Trigger: posted ledger rows are immutable ────────────────────────────────
CREATE OR REPLACE FUNCTION cssl_tf_block_update_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'CSSL_IMMUTABLE_RECORD' USING DETAIL = TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER cssl_trg_accounting_vouchers_immutable
  BEFORE UPDATE OR DELETE ON cssl_accounting_vouchers
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_accounting_vouchers_no_truncate
  BEFORE TRUNCATE ON cssl_accounting_vouchers
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

CREATE TRIGGER cssl_trg_accounting_voucher_lines_immutable
  BEFORE UPDATE OR DELETE ON cssl_accounting_voucher_lines
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_accounting_voucher_lines_no_truncate
  BEFORE TRUNCATE ON cssl_accounting_voucher_lines
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

CREATE TRIGGER cssl_trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON cssl_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_ledger_entries_no_truncate
  BEFORE TRUNCATE ON cssl_ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

-- ── Trigger: lines / ledger entries can only be added in the voucher's own transaction ──
CREATE OR REPLACE FUNCTION cssl_tf_same_txn_as_voucher()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_txid bigint;
BEGIN
  SELECT txid INTO v_txid FROM cssl_accounting_vouchers WHERE id = NEW.voucher_id;
  IF v_txid IS DISTINCT FROM txid_current() THEN
    RAISE EXCEPTION 'CSSL_IMMUTABLE_RECORD' USING DETAIL = TG_TABLE_NAME || ' added to an already posted voucher';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cssl_trg_accounting_voucher_lines_same_txn
  BEFORE INSERT ON cssl_accounting_voucher_lines
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_same_txn_as_voucher();
CREATE TRIGGER cssl_trg_ledger_entries_same_txn
  BEFORE INSERT ON cssl_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_same_txn_as_voucher();

-- ── Trigger: voucher must fall in an open period (protects direct inserts too) ──
CREATE OR REPLACE FUNCTION cssl_tf_voucher_period_open()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_fy uuid;
  v_period uuid;
BEGIN
  SELECT o_financial_year_id, o_period_id INTO v_fy, v_period FROM cssl_fn_open_period(NEW.value_date);
  IF NEW.financial_year_id <> v_fy OR NEW.period_id <> v_period THEN
    RAISE EXCEPTION 'CSSL_PERIOD_MISMATCH';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cssl_trg_accounting_vouchers_period_open
  BEFORE INSERT ON cssl_accounting_vouchers
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_voucher_period_open();

-- ── Deferred trigger: at commit every voucher has ≥2 lines, balances, and matches the ledger ──
CREATE OR REPLACE FUNCTION cssl_tf_voucher_balanced()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_count  int;
  v_dr     numeric;
  v_cr     numeric;
  v_led_dr numeric;
  v_led_cr numeric;
BEGIN
  SELECT count(*),
         COALESCE(SUM(amount) FILTER (WHERE dr_cr = 'DR'), 0),
         COALESCE(SUM(amount) FILTER (WHERE dr_cr = 'CR'), 0)
    INTO v_count, v_dr, v_cr
    FROM cssl_accounting_voucher_lines WHERE voucher_id = NEW.id;
  SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0) INTO v_led_dr, v_led_cr
    FROM cssl_ledger_entries WHERE voucher_id = NEW.id;

  IF v_count < 2 OR v_dr <> v_cr OR v_dr <> NEW.total_amount
     OR v_led_dr <> v_dr OR v_led_cr <> v_cr THEN
    RAISE EXCEPTION 'CSSL_UNBALANCED_VOUCHER'
      USING DETAIL = format('voucher=%s lines=%s dr=%s cr=%s', NEW.voucher_no, v_count, v_dr, v_cr);
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER cssl_trg_accounting_vouchers_balanced
  AFTER INSERT ON cssl_accounting_vouchers
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_voucher_balanced();

-- ── Health-check view: must always return zero rows ──────────────────────────
CREATE OR REPLACE VIEW cssl_vw_unbalanced_vouchers AS
SELECT v.id, v.voucher_no, v.value_date,
       COALESCE(SUM(l.debit), 0) AS total_debit,
       COALESCE(SUM(l.credit), 0) AS total_credit
  FROM cssl_accounting_vouchers v
  LEFT JOIN cssl_ledger_entries l ON l.voucher_id = v.id
 GROUP BY v.id, v.voucher_no, v.value_date
HAVING COALESCE(SUM(l.debit), 0) <> COALESCE(SUM(l.credit), 0)
    OR COALESCE(SUM(l.debit), 0) <> v.total_amount;
