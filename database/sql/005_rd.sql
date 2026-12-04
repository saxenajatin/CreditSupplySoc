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
