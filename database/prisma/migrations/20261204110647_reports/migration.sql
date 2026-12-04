-- Migration: reports
-- Prisma-generated DDL
-- CreateTable
CREATE TABLE "cssl_report_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "name_gu" VARCHAR(150),
    "description" TEXT,
    "basis" VARCHAR(10) NOT NULL,
    "lines" JSONB NOT NULL,
    "status" "cssl_enum_record_status" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_report_templates" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_report_templates_code" ON "cssl_report_templates"("code");

-- ═══ database/sql/012_reports.sql ═══
-- Phase 17: reports. Configurable report templates (subject to review by the society's auditor and legal advisor).

ALTER TABLE cssl_report_templates
  ADD CONSTRAINT cssl_ck_report_templates_basis CHECK (basis IN ('BALANCE', 'MOVEMENT')),
  ADD CONSTRAINT cssl_ck_report_templates_lines CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) > 0),
  ADD CONSTRAINT cssl_ck_report_templates_version CHECK (version >= 1);

-- A template is retired (INACTIVE), never deleted: printed reports must stay traceable to the layout that made them.
CREATE TRIGGER cssl_trg_report_templates_no_delete
  BEFORE DELETE ON cssl_report_templates
  FOR EACH ROW EXECUTE FUNCTION cssl_tf_block_update_delete();

-- Re-apply Supabase lockdown to new objects
SELECT cssl_sp_lockdown();
