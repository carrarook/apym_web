-- Keep the security-definer owner narrowly capable of reading the two tables
-- required by the boolean-only guard. Application runtime receives neither
-- table SELECT privilege nor BYPASSRLS.
GRANT SELECT ON gymkhana."User", gymkhana."AccountMembership" TO postgres;

CREATE OR REPLACE FUNCTION gymkhana.apym_user_identity_is_shared(p_user_id text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, gymkhana
AS $function$
DECLARE
  scoped_account_id uuid;
  locked_user_id text;
BEGIN
  IF pg_catalog.current_setting('apym.context_kind', true) IS DISTINCT FROM 'account_admin'
     OR p_user_id IS NULL THEN
    RETURN true;
  END IF;

  BEGIN
    scoped_account_id := NULLIF(pg_catalog.current_setting('apym.account_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN true;
  END;

  IF scoped_account_id IS NULL THEN
    RETURN true;
  END IF;

  -- Require a live membership in the caller's account and lock the global
  -- identity. FK key-share locks serialize concurrent membership inserts.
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
