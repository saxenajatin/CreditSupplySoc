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
