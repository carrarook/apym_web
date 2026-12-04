-- Serialize global profile edits with AccountMembership mutations for the same
-- identity. This avoids a race without granting UPDATE on User to the
-- security-definer owner or disabling FORCE RLS.
CREATE OR REPLACE FUNCTION gymkhana.apym_lock_account_membership_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, gymkhana
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW."userId", 4815162342));
    RETURN NEW;
  END IF;

  IF OLD."userId" <= NEW."userId" THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(OLD."userId", 4815162342));
    IF OLD."userId" <> NEW."userId" THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW."userId", 4815162342));
    END IF;
  ELSE
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW."userId", 4815162342));
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(OLD."userId", 4815162342));
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION gymkhana.apym_lock_account_membership_identity() FROM PUBLIC;
CREATE TRIGGER apym_account_membership_identity_lock
BEFORE INSERT OR UPDATE OF "userId", "accountId" ON gymkhana."AccountMembership"
FOR EACH ROW EXECUTE FUNCTION gymkhana.apym_lock_account_membership_identity();

CREATE OR REPLACE FUNCTION gymkhana.apym_user_identity_is_shared(p_user_id text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, gymkhana
AS $function$
DECLARE
  scoped_account_id uuid;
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

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id, 4815162342));

  IF NOT EXISTS (
    SELECT 1
      FROM gymkhana."User" u
      JOIN gymkhana."AccountMembership" own_membership
        ON own_membership."userId" = u."id"
       AND own_membership."accountId" = scoped_account_id
       AND own_membership."isActive" = true
     WHERE u."id" = p_user_id
       AND u."accountId" = scoped_account_id
       AND u."isActive" = true
  ) THEN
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
