-- ─────────────────────────────────────────────────────────────────────────────
-- Agents, collections, settlement and commission (rules Phases 9 admin, 13 commission): domain checks, collection
-- rows whose money facts never change, append-only history, and the ledger reconciliation of agent clearing.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE cssl_agents
  ADD CONSTRAINT cssl_ck_agents_cash_limit CHECK (cash_limit IS NULL OR cash_limit >= 0);

ALTER TABLE cssl_commission_plans
  ADD CONSTRAINT cssl_ck_commission_plans_rounding
  CHECK (rounding_mode IN ('HALF_UP', 'HALF_EVEN', 'HALF_DOWN', 'UP', 'DOWN', 'CEIL', 'FLOOR')
     AND rounding_unit IN ('0.01', '0.05', '0.10', '0.50', '1'));

-- A current allocation has no end date; an ended one has one (and its end is not before its start).
ALTER TABLE cssl_agent_allocations
  ADD CONSTRAINT cssl_ck_agent_allocations_period
  CHECK ((active_slot IS NULL OR active_slot = 1)
     AND ((active_slot = 1) = (to_date IS NULL))
     AND (to_date IS NULL OR to_date >= from_date));
CREATE TRIGGER cssl_trg_agent_allocations_no_delete
  BEFORE DELETE ON cssl_agent_allocations
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();

ALTER TABLE cssl_agent_targets
  ADD CONSTRAINT cssl_ck_agent_targets_values
  CHECK (collection_target >= 0 AND account_target >= 0 AND period_end >= period_start);

ALTER TABLE cssl_agent_attendance
  ADD CONSTRAINT cssl_ck_agent_attendance_times
  CHECK (check_out_at IS NULL OR (check_in_at IS NOT NULL AND check_out_at >= check_in_at));

-- Collections. Cash posts immediately (to agent clearing); digital waits for verification by another user and then
-- posts to the society's bank account. A posted row carries its receipt, voucher and source transaction.
ALTER TABLE cssl_agent_collections
  ADD CONSTRAINT cssl_ck_agent_collections_amounts
  CHECK (amount > 0 AND late_fee >= 0 AND (late_fee = 0 OR account_type = 'RD')
     AND payment_mode IN ('CASH', 'UPI', 'BANK_TRANSFER')
     AND (payment_mode = 'CASH' OR payment_ref IS NOT NULL));
ALTER TABLE cssl_agent_collections
  ADD CONSTRAINT cssl_ck_agent_collections_status
  CHECK ((status = 'POSTED') = (voucher_id IS NOT NULL AND source_txn_id IS NOT NULL AND receipt_no IS NOT NULL
                                AND verify_token IS NOT NULL AND posted_at IS NOT NULL)
     AND (status <> 'PENDING_VERIFICATION' OR payment_mode <> 'CASH')
     AND (status <> 'REJECTED' OR (rejection_reason IS NOT NULL AND verified_by IS NOT NULL))
     AND (payment_mode = 'CASH' OR status = 'PENDING_VERIFICATION'
          OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND (status = 'REJECTED' OR bank_account_id IS NOT NULL)))
     AND (verified_by IS NULL OR verified_by <> created_by)
     AND (settlement_id IS NULL OR (payment_mode = 'CASH' AND status = 'POSTED'))
     AND (commission_id IS NULL OR status = 'POSTED'));

-- The money facts of a collection never change; only its status moves forward (pending → posted / rejected) and it
-- can be linked to (or released from) a settlement or commission.
CREATE OR REPLACE FUNCTION cssl_tf_agent_collection_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.client_txn_id <> OLD.client_txn_id OR NEW.agent_id <> OLD.agent_id OR NEW.branch_id <> OLD.branch_id
     OR NEW.member_id <> OLD.member_id OR NEW.account_type <> OLD.account_type OR NEW.account_id <> OLD.account_id
     OR NEW.amount <> OLD.amount OR NEW.late_fee <> OLD.late_fee OR NEW.payment_mode <> OLD.payment_mode
     OR NEW.payment_ref IS DISTINCT FROM OLD.payment_ref OR NEW.value_date <> OLD.value_date
     OR NEW.collected_at <> OLD.collected_at OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'CSSL_IMMUTABLE_RECORD' USING DETAIL = TG_TABLE_NAME;
  END IF;
  IF OLD.status <> 'PENDING_VERIFICATION' AND (
       NEW.status <> OLD.status OR NEW.receipt_no IS DISTINCT FROM OLD.receipt_no
       OR NEW.verify_token IS DISTINCT FROM OLD.verify_token OR NEW.source_txn_id IS DISTINCT FROM OLD.source_txn_id
       OR NEW.voucher_id IS DISTINCT FROM OLD.voucher_id OR NEW.posted_at IS DISTINCT FROM OLD.posted_at
       OR NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id OR NEW.verified_by IS DISTINCT FROM OLD.verified_by
       OR NEW.verified_at IS DISTINCT FROM OLD.verified_at OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason) THEN
    RAISE EXCEPTION 'CSSL_IMMUTABLE_RECORD' USING DETAIL = TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER cssl_trg_agent_collections_guard
  BEFORE UPDATE ON cssl_agent_collections
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_agent_collection_guard();
CREATE TRIGGER cssl_trg_agent_collections_no_delete
  BEFORE DELETE ON cssl_agent_collections
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_agent_collections_no_truncate
  BEFORE TRUNCATE ON cssl_agent_collections
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

-- Settlement: expected = received + shortage - excess, never both a shortage and an excess.
ALTER TABLE cssl_agent_settlements
  ADD CONSTRAINT cssl_ck_agent_settlements_amounts
  CHECK (expected_amount > 0 AND received_amount >= 0 AND shortage >= 0 AND excess >= 0 AND collection_count > 0
     AND (shortage = 0 OR excess = 0)
     AND expected_amount = received_amount + shortage - excess);
ALTER TABLE cssl_agent_settlements
  ADD CONSTRAINT cssl_ck_agent_settlements_status
  CHECK ((pending_slot IS NULL OR pending_slot = 1)
     AND ((status = 'PENDING_APPROVAL') = (pending_slot = 1))
     AND ((status = 'SETTLED') = (voucher_id IS NOT NULL))
     AND (status = 'PENDING_APPROVAL' OR decided_at IS NOT NULL));
CREATE TRIGGER cssl_trg_agent_settlements_no_delete
  BEFORE DELETE ON cssl_agent_settlements
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();

ALTER TABLE cssl_agent_commissions
  ADD CONSTRAINT cssl_ck_agent_commissions_amounts
  CHECK (total_collection >= 0 AND transaction_count > 0 AND commission > 0 AND period_end >= period_start
     AND paid_amount >= 0 AND shortage_recovered >= 0
     AND (active_slot IS NULL OR active_slot = 1)
     AND ((status = 'REJECTED') = (active_slot IS NULL))
     AND ((status IN ('APPROVED', 'PAID')) = (accrual_voucher_id IS NOT NULL))
     AND ((status = 'PAID') = (payment_voucher_id IS NOT NULL AND paid_date IS NOT NULL))
     AND (status <> 'PAID' OR paid_amount + shortage_recovered = commission));
CREATE TRIGGER cssl_trg_agent_commissions_no_delete
  BEFORE DELETE ON cssl_agent_commissions
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();

-- Agent clearing per agent: the ledger balance (sub-ledger AGENT_CLR = agent id; an asset, debit - credit) must equal
-- the posted cash collections not yet cleared by a settled settlement. Must always be empty.
CREATE OR REPLACE VIEW cssl_vw_agent_clearing_mismatches AS
SELECT g.id AS agent_id,
       g.agent_code,
       COALESCE(c.unsettled, 0) AS unsettled_collections,
       COALESCE(l.ledger_balance, 0) AS ledger_clearing
  FROM cssl_agents g
  LEFT JOIN (
        SELECT c.agent_id, SUM(c.amount + c.late_fee) AS unsettled
          FROM cssl_agent_collections c
          LEFT JOIN cssl_agent_settlements s ON s.id = c.settlement_id
         WHERE c.status = 'POSTED' AND c.payment_mode = 'CASH' AND (s.id IS NULL OR s.status <> 'SETTLED')
         GROUP BY c.agent_id
       ) c ON c.agent_id = g.id
  LEFT JOIN (
        SELECT sub_ledger_id, SUM(debit - credit) AS ledger_balance
          FROM cssl_ledger_entries
         WHERE sub_ledger_type = 'AGENT_CLR'
         GROUP BY sub_ledger_id
       ) l ON l.sub_ledger_id = g.id
 WHERE COALESCE(c.unsettled, 0) <> COALESCE(l.ledger_balance, 0);

-- Commission payable per agent: approved (accrued, unpaid) commissions vs the ledger (sub-ledger AGENT_COM; a liability).
CREATE OR REPLACE VIEW cssl_vw_agent_commission_mismatches AS
SELECT g.id AS agent_id,
       g.agent_code,
       COALESCE(c.payable, 0) AS summary_payable,
       COALESCE(l.ledger_balance, 0) AS ledger_payable
  FROM cssl_agents g
  LEFT JOIN (
        SELECT agent_id, SUM(commission) AS payable FROM cssl_agent_commissions WHERE status = 'APPROVED' GROUP BY agent_id
       ) c ON c.agent_id = g.id
  LEFT JOIN (
        SELECT sub_ledger_id, SUM(credit - debit) AS ledger_balance
          FROM cssl_ledger_entries
         WHERE sub_ledger_type = 'AGENT_COM'
         GROUP BY sub_ledger_id
       ) l ON l.sub_ledger_id = g.id
 WHERE COALESCE(c.payable, 0) <> COALESCE(l.ledger_balance, 0);
