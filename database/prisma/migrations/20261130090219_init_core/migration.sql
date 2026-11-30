-- Migration: init_core
-- Prisma-generated DDL
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "cssl_enum_user_type" AS ENUM ('STAFF', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "cssl_enum_user_status" AS ENUM ('ACTIVE', 'LOCKED', 'DISABLED');

-- CreateEnum
CREATE TYPE "cssl_enum_record_status" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "cssl_enum_account_nature" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE');

-- CreateEnum
CREATE TYPE "cssl_enum_period_status" AS ENUM ('OPEN', 'CLOSED', 'LOCKED');

-- CreateEnum
CREATE TYPE "cssl_enum_voucher_type" AS ENUM ('JOURNAL', 'RECEIPT', 'PAYMENT', 'CONTRA', 'PURCHASE', 'SALES', 'OPENING', 'REVERSAL');

-- CreateEnum
CREATE TYPE "cssl_enum_dr_cr" AS ENUM ('DR', 'CR');

-- CreateEnum
CREATE TYPE "cssl_enum_approval_request_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "cssl_enum_approval_decision" AS ENUM ('APPROVE', 'REJECT');

-- CreateEnum
CREATE TYPE "cssl_enum_approval_state" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "cssl_enum_txn_status" AS ENUM ('PENDING', 'POSTED', 'REVERSED', 'FAILED');

-- CreateEnum
CREATE TYPE "cssl_enum_payment_mode" AS ENUM ('CASH', 'BANK_TRANSFER', 'CHEQUE', 'UPI', 'INTERNAL_TRANSFER');

-- CreateEnum
CREATE TYPE "cssl_enum_member_status" AS ENUM ('PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'TRANSFERRED', 'CLOSED', 'REJECTED', 'DECEASED');

-- CreateEnum
CREATE TYPE "cssl_enum_member_type" AS ENUM ('REGULAR', 'NOMINAL', 'ASSOCIATE');

-- CreateEnum
CREATE TYPE "cssl_enum_gender" AS ENUM ('MALE', 'FEMALE', 'OTHER');

-- CreateEnum
CREATE TYPE "cssl_enum_address_type" AS ENUM ('PERMANENT', 'CORRESPONDENCE');

-- CreateEnum
CREATE TYPE "cssl_enum_document_type" AS ENUM ('PHOTO', 'SIGNATURE', 'PAN', 'AADHAAR', 'VOTER_ID', 'PASSPORT', 'DRIVING_LICENSE', 'RATION_CARD', 'ADDRESS_PROOF', 'BANK_PASSBOOK', 'OTHER');

-- CreateEnum
CREATE TYPE "cssl_enum_verification_status" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "cssl_enum_share_txn_type" AS ENUM ('ALLOTMENT', 'ADDITIONAL', 'REFUND');

-- CreateEnum
CREATE TYPE "cssl_enum_member_fee_type" AS ENUM ('ADMISSION_FEE', 'MEMBERSHIP_FEE');

-- CreateEnum
CREATE TYPE "cssl_enum_holiday_type" AS ENUM ('PUBLIC', 'SOCIETY', 'WEEKLY_OFF_OVERRIDE');

-- CreateEnum
CREATE TYPE "cssl_enum_language" AS ENUM ('en', 'gu');

-- CreateTable
CREATE TABLE "cssl_societies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(200) NOT NULL,
    "name_gu" VARCHAR(200),
    "short_name" VARCHAR(50),
    "registration_no" VARCHAR(100) NOT NULL,
    "registration_date" DATE NOT NULL,
    "society_type" VARCHAR(100) NOT NULL,
    "registered_address" TEXT NOT NULL,
    "registered_address_gu" TEXT,
    "state" VARCHAR(100) NOT NULL,
    "district" VARCHAR(100) NOT NULL,
    "area_of_operation" TEXT,
    "authorized_activities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "pan" VARCHAR(10),
    "tan" VARCHAR(10),
    "gstin" VARCHAR(15),
    "other_registrations" JSONB NOT NULL DEFAULT '[]',
    "phone" VARCHAR(20),
    "email" VARCHAR(150),
    "website" VARCHAR(200),
    "logo_file_id" UUID,
    "fy_start_month" SMALLINT NOT NULL DEFAULT 4,
    "timezone" VARCHAR(50) NOT NULL DEFAULT 'Asia/Kolkata',
    "currency_code" CHAR(3) NOT NULL DEFAULT 'INR',
    "default_language" "cssl_enum_language" NOT NULL DEFAULT 'en',
    "enabled_languages" "cssl_enum_language"[] DEFAULT ARRAY['en', 'gu']::"cssl_enum_language"[],
    "gujarati_numerals" BOOLEAN NOT NULL DEFAULT false,
    "document_language" VARCHAR(10) NOT NULL DEFAULT 'en',
    "notification_language" "cssl_enum_language" NOT NULL DEFAULT 'en',
    "report_language" VARCHAR(10) NOT NULL DEFAULT 'en',
    "date_format" VARCHAR(20) NOT NULL DEFAULT 'DD/MM/YYYY',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_societies" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_branches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "society_id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "name_gu" VARCHAR(150),
    "address" TEXT,
    "address_gu" TEXT,
    "district" VARCHAR(100),
    "phone" VARCHAR(20),
    "email" VARCHAR(150),
    "is_head_office" BOOLEAN NOT NULL DEFAULT false,
    "opened_date" DATE,
    "weekly_off_days" INTEGER[] DEFAULT ARRAY[0]::INTEGER[],
    "status" "cssl_enum_record_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_branches" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_financial_years" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "society_id" UUID NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" "cssl_enum_period_status" NOT NULL DEFAULT 'OPEN',
    "closed_at" TIMESTAMPTZ(6),
    "closed_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "cssl_pk_financial_years" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_accounting_periods" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "financial_year_id" UUID NOT NULL,
    "period_no" SMALLINT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" "cssl_enum_period_status" NOT NULL DEFAULT 'OPEN',
    "changed_at" TIMESTAMPTZ(6),
    "changed_by" UUID,

    CONSTRAINT "cssl_pk_accounting_periods" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_system_settings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "key" VARCHAR(100) NOT NULL,
    "scope_key" VARCHAR(64) NOT NULL DEFAULT '*',
    "value" JSONB NOT NULL,
    "effective_from" DATE NOT NULL,
    "remarks" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "cssl_pk_system_settings" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_number_series" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "scope_key" VARCHAR(64) NOT NULL DEFAULT '*',
    "template" VARCHAR(100) NOT NULL,
    "reset_yearly" BOOLEAN NOT NULL DEFAULT false,
    "per_branch" BOOLEAN NOT NULL DEFAULT false,
    "start_value" BIGINT NOT NULL DEFAULT 1,
    "description" VARCHAR(200),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_number_series" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_number_counters" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "series_id" UUID NOT NULL,
    "scope_key" VARCHAR(130) NOT NULL,
    "last_value" BIGINT NOT NULL,

    CONSTRAINT "cssl_pk_number_counters" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_holidays" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "scope_key" VARCHAR(64) NOT NULL DEFAULT '*',
    "holiday_date" DATE NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "name_gu" VARCHAR(150),
    "holiday_type" "cssl_enum_holiday_type" NOT NULL DEFAULT 'PUBLIC',
    "is_working" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "cssl_pk_holidays" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_type" "cssl_enum_user_type" NOT NULL,
    "username" VARCHAR(80) NOT NULL,
    "password_hash" TEXT,
    "pin_hash" TEXT,
    "full_name" VARCHAR(150) NOT NULL,
    "full_name_gu" VARCHAR(150),
    "email" VARCHAR(150),
    "mobile" VARCHAR(15),
    "employee_code" VARCHAR(30),
    "member_id" UUID,
    "home_branch_id" UUID,
    "preferred_language" "cssl_enum_language" NOT NULL DEFAULT 'en',
    "status" "cssl_enum_user_status" NOT NULL DEFAULT 'ACTIVE',
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "failed_login_count" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "password_changed_at" TIMESTAMPTZ(6),
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_users" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "name_gu" VARCHAR(100),
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_read_only" BOOLEAN NOT NULL DEFAULT false,
    "status" "cssl_enum_record_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cssl_pk_roles" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_permissions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(100) NOT NULL,
    "module" VARCHAR(50) NOT NULL,
    "action" VARCHAR(50) NOT NULL,
    "is_write" BOOLEAN NOT NULL DEFAULT true,
    "amount_scoped" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "cssl_pk_permissions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_role_permissions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,
    "max_amount" DECIMAL(18,2),
    "approval_level" SMALLINT,

    CONSTRAINT "cssl_pk_role_permissions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_user_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "branch_id" UUID,
    "scope_key" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "cssl_pk_user_roles" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_user_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "client_app" VARCHAR(30) NOT NULL,
    "device_id" VARCHAR(200),
    "device_name" VARCHAR(200),
    "ip_address" VARCHAR(64),
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" VARCHAR(100),

    CONSTRAINT "cssl_pk_user_sessions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_refresh_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "session_id" UUID NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),

    CONSTRAINT "cssl_pk_refresh_tokens" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_login_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "username" VARCHAR(80) NOT NULL,
    "client_app" VARCHAR(30) NOT NULL,
    "success" BOOLEAN NOT NULL,
    "failure_code" VARCHAR(50),
    "ip_address" VARCHAR(64),
    "user_agent" TEXT,
    "device_id" VARCHAR(200),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cssl_pk_login_history" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_otp_challenges" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "mobile" VARCHAR(15) NOT NULL,
    "purpose" VARCHAR(30) NOT NULL,
    "code_hash" VARCHAR(128) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip_address" VARCHAR(64),

    CONSTRAINT "cssl_pk_otp_challenges" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_stored_files" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "storage_key" VARCHAR(400) NOT NULL,
    "purpose" VARCHAR(50) NOT NULL,
    "original_name" VARCHAR(255) NOT NULL,
    "content_type" VARCHAR(100) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "is_sensitive" BOOLEAN NOT NULL DEFAULT true,
    "uploaded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uploaded_by" UUID,

    CONSTRAINT "cssl_pk_stored_files" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_idempotency_keys" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "method" VARCHAR(10) NOT NULL,
    "path" VARCHAR(300) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "response_status" INTEGER,
    "response_body" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "cssl_pk_idempotency_keys" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" UUID,
    "user_type" "cssl_enum_user_type",
    "branch_id" UUID,
    "action" VARCHAR(100) NOT NULL,
    "entity_type" VARCHAR(60),
    "entity_id" VARCHAR(64),
    "before_data" JSONB,
    "after_data" JSONB,
    "success" BOOLEAN NOT NULL DEFAULT true,
    "error_code" VARCHAR(80),
    "ip_address" VARCHAR(64),
    "user_agent" TEXT,
    "device_id" VARCHAR(200),
    "trace_id" VARCHAR(64),

    CONSTRAINT "cssl_pk_audit_logs" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_approvals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "action_code" VARCHAR(80) NOT NULL,
    "entity_type" VARCHAR(60) NOT NULL,
    "entity_id" VARCHAR(64),
    "branch_id" UUID,
    "amount" DECIMAL(18,2),
    "payload" JSONB NOT NULL,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "status" "cssl_enum_approval_request_status" NOT NULL DEFAULT 'PENDING',
    "required_levels" SMALLINT NOT NULL DEFAULT 1,
    "approved_levels" SMALLINT NOT NULL DEFAULT 0,
    "maker_id" UUID NOT NULL,
    "maker_remarks" TEXT,
    "failure_code" VARCHAR(80),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(6),

    CONSTRAINT "cssl_pk_approvals" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_approval_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "approval_id" UUID NOT NULL,
    "level" SMALLINT NOT NULL,
    "checker_id" UUID NOT NULL,
    "decision" "cssl_enum_approval_decision" NOT NULL,
    "remarks" TEXT,
    "decided_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cssl_pk_approval_actions" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_account_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "name_gu" VARCHAR(150),
    "nature" "cssl_enum_account_nature" NOT NULL,
    "parent_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_system" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "cssl_pk_account_groups" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_chart_of_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "name_gu" VARCHAR(150),
    "group_id" UUID NOT NULL,
    "nature" "cssl_enum_account_nature" NOT NULL,
    "is_postable" BOOLEAN NOT NULL DEFAULT true,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_cash" BOOLEAN NOT NULL DEFAULT false,
    "is_bank" BOOLEAN NOT NULL DEFAULT false,
    "allow_manual_posting" BOOLEAN NOT NULL DEFAULT true,
    "status" "cssl_enum_record_status" NOT NULL DEFAULT 'ACTIVE',
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "cssl_pk_chart_of_accounts" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_bank_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "branch_id" UUID NOT NULL,
    "gl_account_id" UUID NOT NULL,
    "bank_name" VARCHAR(150) NOT NULL,
    "bank_branch" VARCHAR(150),
    "account_no" VARCHAR(40) NOT NULL,
    "ifsc" VARCHAR(11),
    "account_type" VARCHAR(30) NOT NULL DEFAULT 'CURRENT',
    "status" "cssl_enum_record_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "cssl_pk_bank_accounts" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_accounting_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_code" VARCHAR(60) NOT NULL,
    "scheme_key" VARCHAR(64) NOT NULL DEFAULT '*',
    "component" VARCHAR(60) NOT NULL,
    "account_id" UUID NOT NULL,
    "effective_from" DATE NOT NULL,
    "status" "cssl_enum_record_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "cssl_pk_accounting_mappings" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_accounting_vouchers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "voucher_no" VARCHAR(60) NOT NULL,
    "voucher_type" "cssl_enum_voucher_type" NOT NULL,
    "branch_id" UUID NOT NULL,
    "financial_year_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "value_date" DATE NOT NULL,
    "posted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "narration" TEXT NOT NULL,
    "event_code" VARCHAR(60) NOT NULL,
    "source_type" VARCHAR(60) NOT NULL,
    "source_id" VARCHAR(64) NOT NULL,
    "source_purpose" VARCHAR(80) NOT NULL,
    "total_amount" DECIMAL(18,2) NOT NULL,
    "reverses_voucher_id" UUID,
    "created_by" UUID NOT NULL,
    "approved_by" UUID,
    "approval_id" UUID,
    "txid" BIGINT NOT NULL DEFAULT txid_current(),

    CONSTRAINT "cssl_pk_accounting_vouchers" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_accounting_voucher_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "voucher_id" UUID NOT NULL,
    "line_no" SMALLINT NOT NULL,
    "account_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "dr_cr" "cssl_enum_dr_cr" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "member_id" UUID,
    "sub_ledger_type" VARCHAR(40),
    "sub_ledger_id" UUID,
    "narration" TEXT,

    CONSTRAINT "cssl_pk_accounting_voucher_lines" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_ledger_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "voucher_id" UUID NOT NULL,
    "voucher_line_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "financial_year_id" UUID NOT NULL,
    "value_date" DATE NOT NULL,
    "debit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "member_id" UUID,
    "sub_ledger_type" VARCHAR(40),
    "sub_ledger_id" UUID,
    "posted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cssl_pk_ledger_entries" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "branch_id" UUID NOT NULL,
    "application_no" VARCHAR(40) NOT NULL,
    "member_no" VARCHAR(40),
    "member_type" "cssl_enum_member_type" NOT NULL DEFAULT 'REGULAR',
    "title" VARCHAR(10),
    "first_name" VARCHAR(80) NOT NULL,
    "middle_name" VARCHAR(80),
    "last_name" VARCHAR(80) NOT NULL,
    "full_name" VARCHAR(250) NOT NULL,
    "full_name_gu" VARCHAR(250),
    "name_search" VARCHAR(250) NOT NULL,
    "relative_name" VARCHAR(150),
    "relative_relation" VARCHAR(30),
    "gender" "cssl_enum_gender" NOT NULL,
    "birth_date" DATE NOT NULL,
    "marital_status" VARCHAR(20),
    "occupation" VARCHAR(100),
    "monthly_income" DECIMAL(18,2),
    "mobile" VARCHAR(15) NOT NULL,
    "alternate_mobile" VARCHAR(15),
    "email" VARCHAR(150),
    "pan" VARCHAR(10),
    "aadhaar_last4" CHAR(4),
    "aadhaar_encrypted" TEXT,
    "aadhaar_consent_at" TIMESTAMPTZ(6),
    "aadhaar_consent_version" VARCHAR(20),
    "photo_file_id" UUID,
    "signature_file_id" UUID,
    "preferred_language" "cssl_enum_language" NOT NULL DEFAULT 'en',
    "status" "cssl_enum_member_status" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "approval_state" "cssl_enum_approval_state" NOT NULL DEFAULT 'SUBMITTED',
    "application_date" DATE NOT NULL,
    "admission_date" DATE,
    "exit_date" DATE,
    "exit_reason" TEXT,
    "status_reason" TEXT,
    "remarks" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "cssl_pk_members" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_member_addresses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "address_type" "cssl_enum_address_type" NOT NULL,
    "line1" VARCHAR(200) NOT NULL,
    "line2" VARCHAR(200),
    "village_city" VARCHAR(100) NOT NULL,
    "taluka" VARCHAR(100),
    "district" VARCHAR(100) NOT NULL,
    "state" VARCHAR(100) NOT NULL,
    "pincode" CHAR(6) NOT NULL,

    CONSTRAINT "cssl_pk_member_addresses" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_member_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "document_type" "cssl_enum_document_type" NOT NULL,
    "document_no_masked" VARCHAR(40),
    "document_no_encrypted" TEXT,
    "issue_date" DATE,
    "expiry_date" DATE,
    "file_id" UUID NOT NULL,
    "verification_status" "cssl_enum_verification_status" NOT NULL DEFAULT 'PENDING',
    "verified_by" UUID,
    "verified_at" TIMESTAMPTZ(6),
    "remarks" TEXT,
    "uploaded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uploaded_by" UUID,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by" UUID,

    CONSTRAINT "cssl_pk_member_documents" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_nominees" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "name_gu" VARCHAR(150),
    "relationship" VARCHAR(40) NOT NULL,
    "birth_date" DATE,
    "share_percent" DECIMAL(5,2) NOT NULL,
    "mobile" VARCHAR(15),
    "address" TEXT,
    "guardian_name" VARCHAR(150),
    "guardian_relation" VARCHAR(40),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by" UUID,

    CONSTRAINT "cssl_pk_nominees" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_share_capital" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "txn_type" "cssl_enum_share_txn_type" NOT NULL,
    "share_count" INTEGER NOT NULL,
    "face_value" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "value_date" DATE NOT NULL,
    "payment_mode" "cssl_enum_payment_mode" NOT NULL,
    "payment_ref" VARCHAR(100),
    "bank_account_id" UUID,
    "certificate_no" VARCHAR(40),
    "txn_status" "cssl_enum_txn_status" NOT NULL DEFAULT 'PENDING',
    "voucher_id" UUID,
    "approval_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "cssl_pk_share_capital" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_member_fees" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "fee_type" "cssl_enum_member_fee_type" NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "value_date" DATE NOT NULL,
    "payment_mode" "cssl_enum_payment_mode" NOT NULL,
    "txn_status" "cssl_enum_txn_status" NOT NULL DEFAULT 'PENDING',
    "voucher_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,

    CONSTRAINT "cssl_pk_member_fees" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cssl_member_status_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "from_status" "cssl_enum_member_status",
    "to_status" "cssl_enum_member_status" NOT NULL,
    "from_branch_id" UUID,
    "to_branch_id" UUID,
    "reason" TEXT,
    "effective_date" DATE NOT NULL,
    "approval_id" UUID,
    "changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changed_by" UUID NOT NULL,

    CONSTRAINT "cssl_pk_member_status_history" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_branches_code" ON "cssl_branches"("code");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_financial_years_code" ON "cssl_financial_years"("code");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_financial_years_start_date" ON "cssl_financial_years"("start_date");

-- CreateIndex
CREATE INDEX "cssl_idx_accounting_periods_dates" ON "cssl_accounting_periods"("start_date", "end_date");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_accounting_periods_fy_period" ON "cssl_accounting_periods"("financial_year_id", "period_no");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_system_settings_key_scope_from" ON "cssl_system_settings"("key", "scope_key", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_number_series_code_scope" ON "cssl_number_series"("code", "scope_key");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_number_counters_series_scope" ON "cssl_number_counters"("series_id", "scope_key");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_holidays_scope_date" ON "cssl_holidays"("scope_key", "holiday_date");

-- CreateIndex
CREATE INDEX "cssl_idx_users_mobile" ON "cssl_users"("mobile");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_users_username" ON "cssl_users"("username");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_roles_code" ON "cssl_roles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_permissions_code" ON "cssl_permissions"("code");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_role_permissions_role_permission" ON "cssl_role_permissions"("role_id", "permission_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_user_roles_user_role_scope" ON "cssl_user_roles"("user_id", "role_id", "scope_key");

-- CreateIndex
CREATE INDEX "cssl_idx_user_sessions_user_id" ON "cssl_user_sessions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_refresh_tokens_token_hash" ON "cssl_refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "cssl_idx_login_history_user_occurred" ON "cssl_login_history"("user_id", "occurred_at");

-- CreateIndex
CREATE INDEX "cssl_idx_otp_challenges_mobile_created" ON "cssl_otp_challenges"("mobile", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_stored_files_storage_key" ON "cssl_stored_files"("storage_key");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_idempotency_keys_user_key" ON "cssl_idempotency_keys"("user_id", "key");

-- CreateIndex
CREATE INDEX "cssl_idx_audit_logs_entity" ON "cssl_audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "cssl_idx_audit_logs_user_occurred" ON "cssl_audit_logs"("user_id", "occurred_at");

-- CreateIndex
CREATE INDEX "cssl_idx_audit_logs_occurred" ON "cssl_audit_logs"("occurred_at");

-- CreateIndex
CREATE INDEX "cssl_idx_approvals_status_branch" ON "cssl_approvals"("status", "branch_id");

-- CreateIndex
CREATE INDEX "cssl_idx_approvals_entity" ON "cssl_approvals"("entity_type", "entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_approval_actions_approval_level" ON "cssl_approval_actions"("approval_id", "level");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_approval_actions_approval_checker" ON "cssl_approval_actions"("approval_id", "checker_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_account_groups_code" ON "cssl_account_groups"("code");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_chart_of_accounts_code" ON "cssl_chart_of_accounts"("code");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_bank_accounts_gl_account_id" ON "cssl_bank_accounts"("gl_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_accounting_mappings_event_scheme_comp_from" ON "cssl_accounting_mappings"("event_code", "scheme_key", "component", "effective_from");

-- CreateIndex
CREATE INDEX "cssl_idx_accounting_vouchers_branch_date" ON "cssl_accounting_vouchers"("branch_id", "value_date");

-- CreateIndex
CREATE INDEX "cssl_idx_accounting_vouchers_value_date" ON "cssl_accounting_vouchers"("value_date");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_accounting_vouchers_voucher_no" ON "cssl_accounting_vouchers"("voucher_no");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_accounting_vouchers_source" ON "cssl_accounting_vouchers"("source_type", "source_id", "source_purpose");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_accounting_vouchers_reverses" ON "cssl_accounting_vouchers"("reverses_voucher_id");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_accounting_voucher_lines_voucher_line" ON "cssl_accounting_voucher_lines"("voucher_id", "line_no");

-- CreateIndex
CREATE INDEX "cssl_idx_ledger_entries_account_value_date" ON "cssl_ledger_entries"("account_id", "value_date");

-- CreateIndex
CREATE INDEX "cssl_idx_ledger_entries_member_value_date" ON "cssl_ledger_entries"("member_id", "value_date");

-- CreateIndex
CREATE INDEX "cssl_idx_ledger_entries_sub_ledger" ON "cssl_ledger_entries"("sub_ledger_type", "sub_ledger_id");

-- CreateIndex
CREATE INDEX "cssl_idx_ledger_entries_branch_value_date" ON "cssl_ledger_entries"("branch_id", "value_date");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_ledger_entries_voucher_line_id" ON "cssl_ledger_entries"("voucher_line_id");

-- CreateIndex
CREATE INDEX "cssl_idx_members_branch_status" ON "cssl_members"("branch_id", "status");

-- CreateIndex
CREATE INDEX "cssl_idx_members_mobile" ON "cssl_members"("mobile");

-- CreateIndex
CREATE INDEX "cssl_idx_members_pan" ON "cssl_members"("pan");

-- CreateIndex
CREATE INDEX "cssl_idx_members_name_birth" ON "cssl_members"("name_search", "birth_date");

-- CreateIndex
CREATE INDEX "cssl_idx_members_aadhaar_birth" ON "cssl_members"("aadhaar_last4", "birth_date");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_members_application_no" ON "cssl_members"("application_no");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_members_member_no" ON "cssl_members"("member_no");

-- CreateIndex
CREATE UNIQUE INDEX "cssl_uq_member_addresses_member_type" ON "cssl_member_addresses"("member_id", "address_type");

-- CreateIndex
CREATE INDEX "cssl_idx_member_documents_member_id" ON "cssl_member_documents"("member_id");

-- CreateIndex
CREATE INDEX "cssl_idx_member_documents_expiry_date" ON "cssl_member_documents"("expiry_date");

-- CreateIndex
CREATE INDEX "cssl_idx_nominees_member_id" ON "cssl_nominees"("member_id");

-- CreateIndex
CREATE INDEX "cssl_idx_share_capital_member_id" ON "cssl_share_capital"("member_id");

-- CreateIndex
CREATE INDEX "cssl_idx_member_fees_member_id" ON "cssl_member_fees"("member_id");

-- CreateIndex
CREATE INDEX "cssl_idx_member_status_history_member_id" ON "cssl_member_status_history"("member_id");

-- AddForeignKey
ALTER TABLE "cssl_branches" ADD CONSTRAINT "cssl_fk_branches_society_id" FOREIGN KEY ("society_id") REFERENCES "cssl_societies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_financial_years" ADD CONSTRAINT "cssl_fk_financial_years_society_id" FOREIGN KEY ("society_id") REFERENCES "cssl_societies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_accounting_periods" ADD CONSTRAINT "cssl_fk_accounting_periods_financial_year_id" FOREIGN KEY ("financial_year_id") REFERENCES "cssl_financial_years"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_number_counters" ADD CONSTRAINT "cssl_fk_number_counters_series_id" FOREIGN KEY ("series_id") REFERENCES "cssl_number_series"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_users" ADD CONSTRAINT "cssl_fk_users_home_branch_id" FOREIGN KEY ("home_branch_id") REFERENCES "cssl_branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_users" ADD CONSTRAINT "cssl_fk_users_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_role_permissions" ADD CONSTRAINT "cssl_fk_role_permissions_role_id" FOREIGN KEY ("role_id") REFERENCES "cssl_roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_role_permissions" ADD CONSTRAINT "cssl_fk_role_permissions_permission_id" FOREIGN KEY ("permission_id") REFERENCES "cssl_permissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_user_roles" ADD CONSTRAINT "cssl_fk_user_roles_user_id" FOREIGN KEY ("user_id") REFERENCES "cssl_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_user_roles" ADD CONSTRAINT "cssl_fk_user_roles_role_id" FOREIGN KEY ("role_id") REFERENCES "cssl_roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_user_roles" ADD CONSTRAINT "cssl_fk_user_roles_branch_id" FOREIGN KEY ("branch_id") REFERENCES "cssl_branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_user_sessions" ADD CONSTRAINT "cssl_fk_user_sessions_user_id" FOREIGN KEY ("user_id") REFERENCES "cssl_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_refresh_tokens" ADD CONSTRAINT "cssl_fk_refresh_tokens_session_id" FOREIGN KEY ("session_id") REFERENCES "cssl_user_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_approval_actions" ADD CONSTRAINT "cssl_fk_approval_actions_approval_id" FOREIGN KEY ("approval_id") REFERENCES "cssl_approvals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_account_groups" ADD CONSTRAINT "cssl_fk_account_groups_parent_id" FOREIGN KEY ("parent_id") REFERENCES "cssl_account_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_chart_of_accounts" ADD CONSTRAINT "cssl_fk_chart_of_accounts_group_id" FOREIGN KEY ("group_id") REFERENCES "cssl_account_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_accounting_voucher_lines" ADD CONSTRAINT "cssl_fk_accounting_voucher_lines_voucher_id" FOREIGN KEY ("voucher_id") REFERENCES "cssl_accounting_vouchers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_members" ADD CONSTRAINT "cssl_fk_members_branch_id" FOREIGN KEY ("branch_id") REFERENCES "cssl_branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_member_addresses" ADD CONSTRAINT "cssl_fk_member_addresses_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_member_documents" ADD CONSTRAINT "cssl_fk_member_documents_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_nominees" ADD CONSTRAINT "cssl_fk_nominees_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_share_capital" ADD CONSTRAINT "cssl_fk_share_capital_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_member_fees" ADD CONSTRAINT "cssl_fk_member_fees_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cssl_member_status_history" ADD CONSTRAINT "cssl_fk_member_status_history_member_id" FOREIGN KEY ("member_id") REFERENCES "cssl_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ═══ database/sql/001_number_series.sql ═══
-- ─────────────────────────────────────────────────────────────────────────────
-- Number generation (member no., account no., receipt no., voucher no.)
-- Counters are advanced atomically with INSERT .. ON CONFLICT so concurrent callers never
-- receive the same number. Call inside the same transaction as the row that uses the number.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION cssl_fn_next_number(p_code text, p_branch_id uuid, p_value_date date)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  s            cssl_number_series%ROWTYPE;
  v_fy_id      uuid;
  v_fy_code    text := '';
  v_branch     text := '';
  v_scope      text;
  v_next       bigint;
  v_out        text;
  v_pad        text[];
BEGIN
  SELECT * INTO s
    FROM cssl_number_series
   WHERE code = p_code
     AND scope_key IN (COALESCE(p_branch_id::text, '*'), '*')
   ORDER BY (scope_key = '*') ASC
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CSSL_NUMBER_SERIES_NOT_FOUND' USING DETAIL = p_code;
  END IF;

  IF p_branch_id IS NOT NULL THEN
    SELECT code INTO v_branch FROM cssl_branches WHERE id = p_branch_id;
  END IF;
  IF s.per_branch AND p_branch_id IS NULL THEN
    RAISE EXCEPTION 'CSSL_NUMBER_SERIES_BRANCH_REQUIRED' USING DETAIL = p_code;
  END IF;

  SELECT id, code INTO v_fy_id, v_fy_code
    FROM cssl_financial_years
   WHERE p_value_date BETWEEN start_date AND end_date;
  IF (s.reset_yearly OR position('{FY}' IN s.template) > 0) AND v_fy_id IS NULL THEN
    RAISE EXCEPTION 'CSSL_FINANCIAL_YEAR_NOT_FOUND' USING DETAIL = p_value_date::text;
  END IF;

  v_scope := (CASE WHEN s.per_branch THEN p_branch_id::text ELSE '*' END)
          || ':' || (CASE WHEN s.reset_yearly THEN v_fy_id::text ELSE '*' END);

  INSERT INTO cssl_number_counters (series_id, scope_key, last_value)
  VALUES (s.id, v_scope, s.start_value)
  ON CONFLICT (series_id, scope_key)
  DO UPDATE SET last_value = cssl_number_counters.last_value + 1
  RETURNING last_value INTO v_next;

  v_out := s.template;
  v_out := replace(v_out, '{BRANCH}', COALESCE(v_branch, ''));
  v_out := replace(v_out, '{FY}', COALESCE(v_fy_code, ''));
  v_out := replace(v_out, '{YYYY}', to_char(p_value_date, 'YYYY'));
  v_out := replace(v_out, '{YY}', to_char(p_value_date, 'YY'));
  v_out := replace(v_out, '{MM}', to_char(p_value_date, 'MM'));
  v_pad := regexp_match(v_out, '\{SEQ:(\d+)\}');
  IF v_pad IS NOT NULL THEN
    v_out := regexp_replace(
      v_out, '\{SEQ:\d+\}',
      CASE WHEN length(v_next::text) >= v_pad[1]::int THEN v_next::text
           ELSE lpad(v_next::text, v_pad[1]::int, '0') END);
  ELSE
    v_out := replace(v_out, '{SEQ}', v_next::text);
  END IF;
  RETURN v_out;
END;
$$;

-- ═══ database/sql/002_accounting_kernel.sql ═══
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

-- ═══ database/sql/003_governance.sql ═══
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

-- ═══ database/sql/999_lockdown.sql ═══
-- ─────────────────────────────────────────────────────────────────────────────
-- Supabase lockdown (rules §2). Only the NestJS API (table owner) may access cssl_ objects.
--  * RLS enabled with no policies on every cssl_ table (owner bypasses RLS; anon/authenticated get nothing)
--  * table and routine privileges revoked from anon / authenticated / PUBLIC
-- Re-run at the end of every migration: `SELECT cssl_sp_lockdown();`
-- Safe on plain PostgreSQL where the Supabase roles do not exist.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION cssl_sp_lockdown()
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  r       record;
  v_role  text;
  v_roles text[] := ARRAY['anon', 'authenticated'];
BEGIN
  FOR r IN SELECT tablename FROM pg_tables
            WHERE schemaname = current_schema()
              AND (tablename LIKE 'cssl\_%' OR tablename = '_prisma_migrations') LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.tablename);
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', r.tablename);
    FOREACH v_role IN ARRAY v_roles LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
        EXECUTE format('REVOKE ALL ON TABLE %I FROM %I', r.tablename, v_role);
      END IF;
    END LOOP;
  END LOOP;

  FOR r IN SELECT viewname FROM pg_views
            WHERE schemaname = current_schema() AND viewname LIKE 'cssl\_%' LOOP
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', r.viewname);
    FOREACH v_role IN ARRAY v_roles LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
        EXECUTE format('REVOKE ALL ON TABLE %I FROM %I', r.viewname, v_role);
      END IF;
    END LOOP;
  END LOOP;

  FOR r IN SELECT p.oid::regprocedure AS sig
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = current_schema() AND p.proname LIKE 'cssl\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.sig);
    FOREACH v_role IN ARRAY v_roles LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', r.sig, v_role);
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

SELECT cssl_sp_lockdown();
