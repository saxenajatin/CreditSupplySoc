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
