-- ─────────────────────────────────────────────────────────────────────────────
-- Governance: append-only audit trail, maker-checker enforcement, domain CHECK constraints.
-- ─────────────────────────────────────────────────────────────────────────────

-- Audit logs and approval decisions are append-only.
CREATE TRIGGER cssl_trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON cssl_audit_logs
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
CREATE TRIGGER cssl_trg_audit_logs_no_truncate
  BEFORE TRUNCATE ON cssl_audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION cssl_tf_block_update_delete();

CREATE TRIGGER cssl_trg_approval_actions_immutable
  BEFORE UPDATE OR DELETE ON cssl_approval_actions
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();

-- A checker can never decide a request they made (rules §8).
CREATE OR REPLACE FUNCTION cssl_tf_checker_not_maker()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_maker uuid;
  v_status text;
BEGIN
  SELECT maker_id, status INTO v_maker, v_status FROM cssl_approvals WHERE id = NEW.approval_id FOR UPDATE;
  IF v_maker = NEW.checker_id THEN
    RAISE EXCEPTION 'CSSL_MAKER_CANNOT_CHECK';
  END IF;
  IF v_status <> 'PENDING' THEN
    RAISE EXCEPTION 'CSSL_APPROVAL_NOT_PENDING';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cssl_trg_approval_actions_checker_not_maker
  BEFORE INSERT ON cssl_approval_actions
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_checker_not_maker();

ALTER TABLE cssl_approvals
  ADD CONSTRAINT cssl_ck_approvals_levels CHECK (required_levels >= 1 AND approved_levels BETWEEN 0 AND required_levels);
ALTER TABLE cssl_approvals
  ADD CONSTRAINT cssl_ck_approvals_amount CHECK (amount IS NULL OR amount >= 0);

-- Domain checks
ALTER TABLE cssl_role_permissions
  ADD CONSTRAINT cssl_ck_role_permissions_amount CHECK (max_amount IS NULL OR max_amount >= 0);
ALTER TABLE cssl_role_permissions
  ADD CONSTRAINT cssl_ck_role_permissions_level CHECK (approval_level IS NULL OR approval_level BETWEEN 1 AND 9);
ALTER TABLE cssl_number_counters
  ADD CONSTRAINT cssl_ck_number_counters_value CHECK (last_value >= 0);
ALTER TABLE cssl_societies
  ADD CONSTRAINT cssl_ck_societies_fy_month CHECK (fy_start_month BETWEEN 1 AND 12);
ALTER TABLE cssl_societies
  ADD CONSTRAINT cssl_ck_societies_pan CHECK (pan IS NULL OR pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$');
ALTER TABLE cssl_societies
  ADD CONSTRAINT cssl_ck_societies_doc_language CHECK (document_language IN ('en', 'gu', 'en+gu'));
ALTER TABLE cssl_societies
  ADD CONSTRAINT cssl_ck_societies_report_language CHECK (report_language IN ('en', 'gu', 'en+gu'));

ALTER TABLE cssl_members
  ADD CONSTRAINT cssl_ck_members_pan CHECK (pan IS NULL OR pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$');
ALTER TABLE cssl_members
  ADD CONSTRAINT cssl_ck_members_aadhaar_last4 CHECK (aadhaar_last4 IS NULL OR aadhaar_last4 ~ '^[0-9]{4}$');
ALTER TABLE cssl_members
  ADD CONSTRAINT cssl_ck_members_aadhaar_consent
  CHECK (aadhaar_last4 IS NULL OR aadhaar_consent_at IS NOT NULL);
ALTER TABLE cssl_members
  ADD CONSTRAINT cssl_ck_members_mobile CHECK (mobile ~ '^[6-9][0-9]{9}$');
ALTER TABLE cssl_members
  ADD CONSTRAINT cssl_ck_members_active_has_number CHECK (status = 'PENDING_APPROVAL' OR status = 'REJECTED' OR member_no IS NOT NULL);
ALTER TABLE cssl_member_addresses
  ADD CONSTRAINT cssl_ck_member_addresses_pincode CHECK (pincode ~ '^[1-9][0-9]{5}$');
ALTER TABLE cssl_nominees
  ADD CONSTRAINT cssl_ck_nominees_share CHECK (share_percent > 0 AND share_percent <= 100);
ALTER TABLE cssl_share_capital
  ADD CONSTRAINT cssl_ck_share_capital_values
  CHECK (share_count > 0 AND face_value > 0 AND amount = share_count * face_value);
ALTER TABLE cssl_member_fees
  ADD CONSTRAINT cssl_ck_member_fees_amount CHECK (amount > 0);
