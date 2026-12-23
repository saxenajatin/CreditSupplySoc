-- Migration: truncate_guards
-- Prisma-generated DDL
-- This is an empty migration.

-- ═══ database/sql/014_truncate_guards.sql ═══
-- ─────────────────────────────────────────────────────────────────────────────
-- TRUNCATE guards for tables whose rows are never deleted.
-- A row-level DELETE trigger does not fire on TRUNCATE, so each of these tables also gets a statement-level guard,
-- as the vouchers, ledger, audit log and transaction tables already have (QA 2026-12-15, BUG-API-07).
-- ─────────────────────────────────────────────────────────────────────────────

-- Maker-checker decisions (append-only).
CREATE TRIGGER cssl_trg_approval_actions_no_truncate
  BEFORE TRUNCATE ON cssl_approval_actions
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

-- Agent allocation history, cash settlements and commissions.
CREATE TRIGGER cssl_trg_agent_allocations_no_truncate
  BEFORE TRUNCATE ON cssl_agent_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_agent_settlements_no_truncate
  BEFORE TRUNCATE ON cssl_agent_settlements
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_agent_commissions_no_truncate
  BEFORE TRUNCATE ON cssl_agent_commissions
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

-- Year-end: carried-forward balances and completed closings.
CREATE TRIGGER cssl_trg_fy_opening_balances_no_truncate
  BEFORE TRUNCATE ON cssl_fy_opening_balances
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_fy_closings_no_truncate
  BEFORE TRUNCATE ON cssl_fy_closings
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

-- Customer service requests and report templates are retired or closed, never deleted.
CREATE TRIGGER cssl_trg_service_requests_no_truncate
  BEFORE TRUNCATE ON cssl_service_requests
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_report_templates_no_truncate
  BEFORE TRUNCATE ON cssl_report_templates
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

-- Re-apply Supabase lockdown to new objects
SELECT cssl_sp_lockdown();
