-- Global User fields must not be changed from one account when the identity is
-- also associated with another account. The helper exposes only a boolean and
-- locks the identity row until the caller's transaction completes.
--
-- This migration must be executed by the privileged migration connection. The
-- application runtime remains NOBYPASSRLS and receives EXECUTE on this narrow
-- function only.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles r
    WHERE r.rolname = current_user
      AND (r.rolsuper OR r.rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'shared identity guard requires a privileged migration role';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION gymkhana.apym_user_identity_is_shared(p_user_id text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, gymkhana
AS $function$
DECLARE
  scoped_account_id uuid := gymkhana.rls_current_account_id();
  locked_user_id text;
BEGIN
  IF gymkhana.rls_context_kind() <> 'account_admin'
     OR scoped_account_id IS NULL
     OR p_user_id IS NULL THEN
    RETURN true;
  END IF;

  -- Require a live membership in the caller's account and lock the global
  -- identity. Inserts into AccountMembership must take a FK key-share lock,
  -- which serializes a concurrent new association with this profile update.
  SELECT u."id"
    INTO locked_user_id
    FROM gymkhana."User" u
    JOIN gymkhana."AccountMembership" own_membership
      ON own_membership."userId" = u."id"
     AND own_membership."accountId" = scoped_account_id
     AND own_membership."isActive" = true
   WHERE u."id" = p_user_id
     AND u."accountId" = scoped_account_id
     AND u."isActive" = true
   FOR UPDATE OF u;

  -- Missing/inactive/unscoped users fail closed. The route separately returns
  -- 404 based on its ordinary RLS-scoped membership check.
  IF locked_user_id IS NULL THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM gymkhana."AccountMembership" other_membership
     WHERE other_membership."userId" = p_user_id
       AND other_membership."accountId" <> scoped_account_id
  );
END
$function$;

REVOKE ALL ON FUNCTION gymkhana.apym_user_identity_is_shared(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gymkhana.apym_user_identity_is_shared(text) TO gymkhana_runtime;
