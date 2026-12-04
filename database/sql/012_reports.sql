-- Phase 17: reports. Configurable report templates (subject to review by the society's auditor and legal advisor).

ALTER TABLE cssl_report_templates
  ADD CONSTRAINT cssl_ck_report_templates_basis CHECK (basis IN ('BALANCE', 'MOVEMENT')),
  ADD CONSTRAINT cssl_ck_report_templates_lines CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) > 0),
  ADD CONSTRAINT cssl_ck_report_templates_version CHECK (version >= 1);

-- A template is retired (INACTIVE), never deleted: printed reports must stay traceable to the layout that made them.
CREATE TRIGGER cssl_trg_report_templates_no_delete
  BEFORE DELETE ON cssl_report_templates
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();
