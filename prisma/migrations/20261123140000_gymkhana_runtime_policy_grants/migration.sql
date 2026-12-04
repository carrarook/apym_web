-- Give the trusted Gymkhana runtime only the SQL privileges represented by
-- explicit RLS policies. FORCE RLS remains enabled on every business table.
-- The runtime role must be provisioned separately before the earlier RLS migration.
DO $runtime_policy_grants$
DECLARE
  item record;
  privilege_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'gymkhana_runtime') THEN
    RAISE EXCEPTION 'gymkhana_runtime must be provisioned before runtime grants';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'gymkhana_runtime' AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'gymkhana_runtime must not be SUPERUSER or BYPASSRLS';
  END IF;

  EXECUTE 'GRANT USAGE ON SCHEMA gymkhana TO gymkhana_runtime';

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'gymkhana'
      AND c.relkind IN ('r', 'p')
      AND c.relname <> '_prisma_migrations'
      AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity)
  ) THEN
    RAISE EXCEPTION 'Gymkhana runtime grants require ENABLE and FORCE RLS on every business table';
  END IF;

  FOR item IN
    SELECT DISTINCT c.relname, p.polcmd
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'gymkhana'
      AND c.relkind IN ('r', 'p')
      AND c.relname <> '_prisma_migrations'
      AND (
        (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'gymkhana_runtime') = ANY (p.polroles)
        OR 0::oid = ANY (p.polroles)
      )
  LOOP
    privilege_name := CASE item.polcmd
      WHEN 'r' THEN 'SELECT'
      WHEN 'a' THEN 'INSERT'
      WHEN 'w' THEN 'UPDATE'
      WHEN 'd' THEN 'DELETE'
      WHEN '*' THEN 'SELECT, INSERT, UPDATE, DELETE'
      ELSE NULL
    END;

    IF privilege_name IS NULL THEN
      RAISE EXCEPTION 'Unsupported RLS policy command % for gymkhana.%', item.polcmd, item.relname;
    END IF;

    EXECUTE pg_catalog.format(
      'GRANT %s ON TABLE gymkhana.%I TO gymkhana_runtime',
      privilege_name,
      item.relname
    );
  END LOOP;
END
$runtime_policy_grants$;
