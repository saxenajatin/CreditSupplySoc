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
