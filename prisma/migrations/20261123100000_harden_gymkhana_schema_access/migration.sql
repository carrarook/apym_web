-- Forward-only security hardening for the internal Gymkhana schema.
-- Existing historical migrations intentionally stay unchanged and continue to
-- run with ?schema=gymkhana. The Prisma migration ledger remains in gymkhana.
CREATE SCHEMA IF NOT EXISTS "gymkhana";
REVOKE ALL ON SCHEMA "gymkhana" FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA "gymkhana" FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA "gymkhana" FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "gymkhana" FROM PUBLIC, anon, authenticated, service_role;
-- Prisma's shadow database applies migration SQL without creating its internal
-- migration ledger first. Keep the ACL hardening effective during migrate
-- deploy while allowing migrate diff --from-migrations to replay the chain.
DO $ledger_acl$
BEGIN
    IF to_regclass('gymkhana._prisma_migrations') IS NOT NULL THEN
        REVOKE ALL ON TABLE "gymkhana"."_prisma_migrations" FROM PUBLIC, anon, authenticated, service_role;
    END IF;
END
$ledger_acl$;

ALTER DEFAULT PRIVILEGES IN SCHEMA "gymkhana" REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA "gymkhana" REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA "gymkhana" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;

-- These three historical trigger functions were created with search_path=public.
-- Their relation references must follow the prescription tables into gymkhana.
ALTER FUNCTION "gymkhana"."prevent_published_workout_prescription_change"()
    SET search_path = pg_catalog, gymkhana;
ALTER FUNCTION "gymkhana"."prevent_published_workout_prescription_delete"()
    SET search_path = pg_catalog, gymkhana;
ALTER FUNCTION "gymkhana"."prevent_published_workout_prescription_child_change"()
    SET search_path = pg_catalog, gymkhana;

-- The application accesses these internal tables through Prisma only. No
-- Supabase Data API policy is granted. The trusted backend owner bypasses RLS.
DO $rls$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT tablename FROM pg_catalog.pg_tables
    WHERE schemaname = 'gymkhana' AND tablename <> '_prisma_migrations'
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'gymkhana', item.tablename);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', 'gymkhana', item.tablename);
  END LOOP;
END
$rls$;
