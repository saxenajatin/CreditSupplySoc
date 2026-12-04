-- Migration: agent_mobile
-- Prisma-generated DDL
-- AlterTable
ALTER TABLE "cssl_agent_collections" ADD COLUMN     "device_recorded_at" TIMESTAMPTZ(6),
ADD COLUMN     "signature" TEXT;

-- ═══ database/sql/010_agent_mobile.sql ═══
-- Phase 14: agent mobile app. Signature captured on the device and the device's recording time.

-- Signature: SVG path data with move/line commands only, so it can be drawn inline without any markup risk.
ALTER TABLE cssl_agent_collections
  ADD CONSTRAINT cssl_ck_agent_collections_signature
  CHECK (signature IS NULL OR (length(signature) <= 20000 AND signature ~ '^[ML0-9 .]+$'));

-- The device time is never after the server received the collection (small clock skew allowed).
ALTER TABLE cssl_agent_collections
  ADD CONSTRAINT cssl_ck_agent_collections_device_time
  CHECK (device_recorded_at IS NULL OR device_recorded_at <= created_at + interval '10 minutes');

-- Re-apply Supabase lockdown to new objects
SELECT cssl_sp_lockdown();
