-- Tenant-aware policies for the internal Gymkhana schema.
-- Local forward-only migration. It does not relax FORCE ROW LEVEL SECURITY.

CREATE OR REPLACE FUNCTION gymkhana.rls_current_gym_id()
RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(pg_catalog.current_setting('apym.gym_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION gymkhana.rls_current_account_id()
RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(pg_catalog.current_setting('apym.account_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION gymkhana.rls_current_user_id()
RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(pg_catalog.current_setting('apym.user_id', true), '')
$$;

CREATE OR REPLACE FUNCTION gymkhana.rls_context_kind()
RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(pg_catalog.current_setting('apym.context_kind', true), '')
$$;

CREATE OR REPLACE FUNCTION gymkhana.rls_context_token_hash()
RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(pg_catalog.current_setting('apym.context_token_hash', true), '')
$$;

REVOKE ALL ON FUNCTION gymkhana.rls_current_gym_id() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION gymkhana.rls_current_account_id() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION gymkhana.rls_current_user_id() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION gymkhana.rls_context_kind() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION gymkhana.rls_context_token_hash() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION gymkhana.rls_current_gym_id() TO gymkhana_runtime;
GRANT EXECUTE ON FUNCTION gymkhana.rls_current_account_id() TO gymkhana_runtime;
GRANT EXECUTE ON FUNCTION gymkhana.rls_current_user_id() TO gymkhana_runtime;
GRANT EXECUTE ON FUNCTION gymkhana.rls_context_kind() TO gymkhana_runtime;
GRANT EXECUTE ON FUNCTION gymkhana.rls_context_token_hash() TO gymkhana_runtime;

-- All 65 NOT NULL gymId tables get tenant equality plus same-tenant checks for
-- every FK to another directly tenant-keyed table. This prevents a row from
-- Gym A from being linked to a visible identifier belonging to Gym B.
DO $direct_tenant_policies$
DECLARE
  item record;
  relation_predicate text;
  tenant_predicate text;
BEGIN
  FOR item IN
    SELECT c.oid, c.relname
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'gymkhana' AND c.relkind IN ('r','p')
      AND c.relname <> '_prisma_migrations'
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = c.oid AND a.attname = 'gymId'
          AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
      )
  LOOP
    SELECT pg_catalog.string_agg(
      CASE WHEN joins.null_predicate IS NULL THEN
        pg_catalog.format(
          'EXISTS (SELECT 1 FROM gymkhana.%I AS related_%s WHERE %s AND related_%s."gymId" = gymkhana.rls_current_gym_id())',
          parent.relname, fk.oid, joins.join_predicate, fk.oid)
      ELSE
        pg_catalog.format(
          '(%s OR EXISTS (SELECT 1 FROM gymkhana.%I AS related_%s WHERE %s AND related_%s."gymId" = gymkhana.rls_current_gym_id()))',
          joins.null_predicate, parent.relname, fk.oid, joins.join_predicate, fk.oid)
      END,
      ' AND '
      ORDER BY fk.oid
    )
    INTO relation_predicate
    FROM pg_catalog.pg_constraint fk
    JOIN pg_catalog.pg_class child ON child.oid = fk.conrelid
    JOIN pg_catalog.pg_namespace child_ns ON child_ns.oid = child.relnamespace
    JOIN pg_catalog.pg_class parent ON parent.oid = fk.confrelid
    JOIN pg_catalog.pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
    JOIN LATERAL (
      SELECT pg_catalog.string_agg(
        pg_catalog.format('related_%s.%I = %I.%I', fk.oid, parent_col.attname, item.relname, child_col.attname),
        ' AND ' ORDER BY child_key.ordinality
      ) AS join_predicate,
      pg_catalog.string_agg(
        pg_catalog.format('%I.%I IS NULL', item.relname, child_col.attname),
        ' OR ' ORDER BY child_key.ordinality
      ) FILTER (WHERE NOT child_col.attnotnull) AS null_predicate
      FROM pg_catalog.unnest(fk.conkey) WITH ORDINALITY AS child_key(attnum, ordinality)
      JOIN pg_catalog.unnest(fk.confkey) WITH ORDINALITY AS parent_key(attnum, ordinality)
        ON parent_key.ordinality = child_key.ordinality
      JOIN pg_catalog.pg_attribute child_col ON child_col.attrelid = child.oid AND child_col.attnum = child_key.attnum
      JOIN pg_catalog.pg_attribute parent_col ON parent_col.attrelid = parent.oid AND parent_col.attnum = parent_key.attnum
    ) joins ON true
    WHERE fk.contype = 'f'
      AND child.oid = item.oid
      AND child_ns.nspname = 'gymkhana'
      AND parent_ns.nspname = 'gymkhana'
      AND parent.oid <> child.oid
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = parent.oid AND a.attname = 'gymId'
          AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
      );

    tenant_predicate := pg_catalog.format('%I."gymId" = gymkhana.rls_current_gym_id()', item.relname);
    IF item.relname = 'GymStaffAssignment' THEN
      tenant_predicate := tenant_predicate || ' AND "GymStaffAssignment"."accountId" = gymkhana.rls_current_account_id()';
    END IF;
    IF relation_predicate IS NOT NULL THEN
      tenant_predicate := tenant_predicate || ' AND ' || relation_predicate;
    END IF;

    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS apym_tenant_scope ON gymkhana.%I', item.relname);
    EXECUTE pg_catalog.format(
      'CREATE POLICY apym_tenant_scope ON gymkhana.%I FOR ALL TO gymkhana_runtime USING (%s) WITH CHECK (%s)',
      item.relname, tenant_predicate, tenant_predicate
    );
  END LOOP;
END
$direct_tenant_policies$;

-- Root gym data is visible only for the already-authorized gym/account pair.
DROP POLICY IF EXISTS apym_tenant_scope ON gymkhana."Gym";
CREATE POLICY apym_tenant_scope ON gymkhana."Gym"
  FOR SELECT TO gymkhana_runtime
  USING (
    ("id" = gymkhana.rls_current_gym_id() AND "accountId" = gymkhana.rls_current_account_id())
    OR (gymkhana.rls_current_user_id() IS NOT NULL AND EXISTS (
      SELECT 1 FROM gymkhana."AccountMembership" am
      JOIN gymkhana."User" u ON u."id" = am."userId"
      WHERE am."accountId" = "Gym"."accountId"
        AND am."userId" = gymkhana.rls_current_user_id()
        AND am."isActive" = true AND u."isActive" = true
    ))
    OR (gymkhana.rls_context_kind() = 'account_provisioning'
      AND "id" = gymkhana.rls_current_gym_id()
      AND "accountId" = gymkhana.rls_current_account_id())
  );
CREATE POLICY apym_gym_admin_write ON gymkhana."Gym"
  FOR UPDATE TO gymkhana_runtime
  USING ("id" = gymkhana.rls_current_gym_id() AND "accountId" = gymkhana.rls_current_account_id()
    AND gymkhana.rls_context_kind() IN ('account_admin','account_provisioning'))
  WITH CHECK ("id" = gymkhana.rls_current_gym_id() AND "accountId" = gymkhana.rls_current_account_id());
CREATE POLICY apym_gym_provision_insert ON gymkhana."Gym"
  FOR INSERT TO gymkhana_runtime
  WITH CHECK ("id" = gymkhana.rls_current_gym_id()
    AND "accountId" = gymkhana.rls_current_account_id()
    AND gymkhana.rls_context_kind() = 'account_provisioning');

-- Account bootstrap is performed only after NextAuth identity verification.
CREATE POLICY apym_account_select ON gymkhana."Account"
  FOR SELECT TO gymkhana_runtime
  USING (
    "id" = gymkhana.rls_current_account_id()
    OR (gymkhana.rls_current_user_id() IS NOT NULL AND EXISTS (
      SELECT 1 FROM gymkhana."AccountMembership" am
      JOIN gymkhana."User" u ON u."id" = am."userId"
      WHERE am."accountId" = "Account"."id"
        AND am."userId" = gymkhana.rls_current_user_id()
        AND am."isActive" = true AND u."isActive" = true
    ))
  );
CREATE POLICY apym_account_insert ON gymkhana."Account"
  FOR INSERT TO gymkhana_runtime
  WITH CHECK (gymkhana.rls_context_kind() = 'account_provisioning' AND "id" = gymkhana.rls_current_account_id());
CREATE POLICY apym_account_update ON gymkhana."Account"
  FOR UPDATE TO gymkhana_runtime
  USING ("id" = gymkhana.rls_current_account_id() AND gymkhana.rls_context_kind() = 'account_admin')
  WITH CHECK ("id" = gymkhana.rls_current_account_id());

CREATE POLICY apym_account_membership_self_select ON gymkhana."AccountMembership"
  FOR SELECT TO gymkhana_runtime
  USING ("userId" = gymkhana.rls_current_user_id());
CREATE POLICY apym_account_membership_admin_select ON gymkhana."AccountMembership"
  FOR SELECT TO gymkhana_runtime
  USING ("accountId" = gymkhana.rls_current_account_id() AND gymkhana.rls_context_kind() = 'account_admin');
CREATE POLICY apym_account_membership_admin_insert ON gymkhana."AccountMembership"
  FOR INSERT TO gymkhana_runtime
  WITH CHECK ("accountId" = gymkhana.rls_current_account_id()
    AND gymkhana.rls_context_kind() IN ('account_admin','account_provisioning'));
CREATE POLICY apym_account_membership_admin_update ON gymkhana."AccountMembership"
  FOR UPDATE TO gymkhana_runtime
  USING ("accountId" = gymkhana.rls_current_account_id() AND gymkhana.rls_context_kind() = 'account_admin')
  WITH CHECK ("accountId" = gymkhana.rls_current_account_id());
CREATE POLICY apym_account_membership_admin_delete ON gymkhana."AccountMembership"
  FOR DELETE TO gymkhana_runtime
  USING ("accountId" = gymkhana.rls_current_account_id() AND gymkhana.rls_context_kind() = 'account_admin');

CREATE POLICY apym_user_select ON gymkhana."User"
  FOR SELECT TO gymkhana_runtime
  USING ("id" = gymkhana.rls_current_user_id()
    OR ("accountId" = gymkhana.rls_current_account_id() AND gymkhana.rls_context_kind() = 'account_admin')
    OR (gymkhana.rls_context_kind() = 'identity_login'
      AND ("email" = pg_catalog.current_setting('apym.login_identifier', true)
        OR "contactNumber" = pg_catalog.current_setting('apym.login_identifier', true)))
    OR (gymkhana.rls_context_kind() = 'account_provisioning'
      AND "accountId" = gymkhana.rls_current_account_id())
    OR (gymkhana.rls_context_kind() = 'password_reset'
      AND "id" = gymkhana.rls_current_user_id()));
CREATE POLICY apym_user_insert ON gymkhana."User"
  FOR INSERT TO gymkhana_runtime
  WITH CHECK (gymkhana.rls_context_kind() IN ('account_admin','account_provisioning')
    AND ("accountId" IS NULL OR "accountId" = gymkhana.rls_current_account_id()));
CREATE POLICY apym_user_update ON gymkhana."User"
  FOR UPDATE TO gymkhana_runtime
  USING ("id" = gymkhana.rls_current_user_id()
    OR ("accountId" = gymkhana.rls_current_account_id() AND gymkhana.rls_context_kind() = 'account_admin')
    OR (gymkhana.rls_context_kind() = 'password_reset' AND "id" = gymkhana.rls_current_user_id()))
  WITH CHECK (("id" = gymkhana.rls_current_user_id() AND "accountId" = gymkhana.rls_current_account_id())
    OR ("accountId" = gymkhana.rls_current_account_id() AND gymkhana.rls_context_kind() = 'account_admin')
    OR (gymkhana.rls_context_kind() = 'password_reset' AND "id" = gymkhana.rls_current_user_id()));
CREATE POLICY apym_user_delete ON gymkhana."User"
  FOR DELETE TO gymkhana_runtime
  USING ("accountId" = gymkhana.rls_current_account_id() AND gymkhana.rls_context_kind() = 'account_admin');

DROP POLICY IF EXISTS apym_user_auth_provider_select ON gymkhana."UserAuthProvider";
DROP POLICY IF EXISTS apym_user_auth_provider_write ON gymkhana."UserAuthProvider";
CREATE POLICY apym_user_auth_provider_select ON gymkhana."UserAuthProvider"
  FOR SELECT TO gymkhana_runtime
  USING ("userId" = gymkhana.rls_current_user_id()
    OR (gymkhana.rls_context_kind() = 'identity_login'
      AND "providerUserId" = pg_catalog.current_setting('apym.login_identifier', true))
    OR (gymkhana.rls_context_kind() = 'account_provisioning'
      AND "userId" = gymkhana.rls_current_user_id()));
CREATE POLICY apym_user_auth_provider_write ON gymkhana."UserAuthProvider"
  FOR ALL TO gymkhana_runtime
  USING ("userId" = gymkhana.rls_current_user_id()
    OR (gymkhana.rls_context_kind() IN ('account_provisioning','account_admin')
      AND EXISTS (SELECT 1 FROM gymkhana."User" u
        WHERE u."id" = "UserAuthProvider"."userId"
          AND u."accountId" = gymkhana.rls_current_account_id())))
  WITH CHECK ("userId" = gymkhana.rls_current_user_id()
    OR (gymkhana.rls_context_kind() IN ('account_provisioning','account_admin')
      AND EXISTS (SELECT 1 FROM gymkhana."User" u
        WHERE u."id" = "UserAuthProvider"."userId"
          AND u."accountId" = gymkhana.rls_current_account_id())));

CREATE POLICY apym_password_reset_scope ON gymkhana."PasswordResetToken"
  FOR ALL TO gymkhana_runtime
  USING (gymkhana.rls_context_kind() = 'password_reset'
    AND ("userId" = gymkhana.rls_current_user_id()
      OR "tokenHash" = gymkhana.rls_context_token_hash()))
  WITH CHECK (gymkhana.rls_context_kind() = 'password_reset'
    AND ("userId" = gymkhana.rls_current_user_id()
      OR "tokenHash" = gymkhana.rls_context_token_hash()));

CREATE POLICY apym_job_execution_scope ON gymkhana."JobExecution"
  FOR ALL TO gymkhana_runtime
  USING (gymkhana.rls_context_kind() = 'job_execution')
  WITH CHECK (gymkhana.rls_context_kind() = 'job_execution');

CREATE POLICY apym_reminder_template_read ON gymkhana."ReminderTemplate"
  FOR SELECT TO gymkhana_runtime
  USING (gymkhana.rls_current_gym_id() IS NOT NULL);
CREATE POLICY apym_reminder_template_write ON gymkhana."ReminderTemplate"
  FOR ALL TO gymkhana_runtime
  USING (gymkhana.rls_context_kind() = 'catalog_admin')
  WITH CHECK (gymkhana.rls_context_kind() = 'catalog_admin');
CREATE POLICY apym_receipt_template_read ON gymkhana."ReceiptTemplate"
  FOR SELECT TO gymkhana_runtime
  USING (gymkhana.rls_current_gym_id() IS NOT NULL);
CREATE POLICY apym_receipt_template_write ON gymkhana."ReceiptTemplate"
  FOR ALL TO gymkhana_runtime
  USING (gymkhana.rls_context_kind() = 'catalog_admin')
  WITH CHECK (gymkhana.rls_context_kind() = 'catalog_admin');

-- Indirect tables inherit the owning gym through explicit parent relations.
CREATE POLICY apym_workout_exercise_scope ON gymkhana."WorkoutExercise"
  FOR ALL TO gymkhana_runtime
  USING (EXISTS (SELECT 1 FROM gymkhana."Workout" w
    WHERE w."id" = "WorkoutExercise"."workoutId" AND w."gymId" = gymkhana.rls_current_gym_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM gymkhana."Workout" w
    WHERE w."id" = "WorkoutExercise"."workoutId" AND w."gymId" = gymkhana.rls_current_gym_id()));
CREATE POLICY apym_prescription_version_scope ON gymkhana."WorkoutPrescriptionVersion"
  FOR ALL TO gymkhana_runtime
  USING (EXISTS (SELECT 1 FROM gymkhana."WorkoutPrescription" p
    WHERE p."id" = "WorkoutPrescriptionVersion"."prescriptionId" AND p."gymId" = gymkhana.rls_current_gym_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM gymkhana."WorkoutPrescription" p
    WHERE p."id" = "WorkoutPrescriptionVersion"."prescriptionId" AND p."gymId" = gymkhana.rls_current_gym_id()));
CREATE POLICY apym_prescription_exercise_scope ON gymkhana."WorkoutPrescriptionExercise"
  FOR ALL TO gymkhana_runtime
  USING (EXISTS (SELECT 1 FROM gymkhana."WorkoutPrescriptionVersion" v
    JOIN gymkhana."WorkoutPrescription" p ON p."id" = v."prescriptionId"
    WHERE v."id" = "WorkoutPrescriptionExercise"."versionId" AND p."gymId" = gymkhana.rls_current_gym_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM gymkhana."WorkoutPrescriptionVersion" v
    JOIN gymkhana."WorkoutPrescription" p ON p."id" = v."prescriptionId"
    WHERE v."id" = "WorkoutPrescriptionExercise"."versionId" AND p."gymId" = gymkhana.rls_current_gym_id()));
CREATE POLICY apym_prescription_set_scope ON gymkhana."WorkoutPrescriptionSet"
  FOR ALL TO gymkhana_runtime
  USING (EXISTS (SELECT 1 FROM gymkhana."WorkoutPrescriptionExercise" e
    JOIN gymkhana."WorkoutPrescriptionVersion" v ON v."id" = e."versionId"
    JOIN gymkhana."WorkoutPrescription" p ON p."id" = v."prescriptionId"
    WHERE e."id" = "WorkoutPrescriptionSet"."exerciseId" AND p."gymId" = gymkhana.rls_current_gym_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM gymkhana."WorkoutPrescriptionExercise" e
    JOIN gymkhana."WorkoutPrescriptionVersion" v ON v."id" = e."versionId"
    JOIN gymkhana."WorkoutPrescription" p ON p."id" = v."prescriptionId"
    WHERE e."id" = "WorkoutPrescriptionSet"."exerciseId" AND p."gymId" = gymkhana.rls_current_gym_id()));
CREATE POLICY apym_supplement_invoice_line_scope ON gymkhana."SupplementGstInvoiceLine"
  FOR ALL TO gymkhana_runtime
  USING (EXISTS (SELECT 1 FROM gymkhana."SupplementGstInvoice" i
    WHERE i."id" = "SupplementGstInvoiceLine"."invoiceId" AND i."gymId" = gymkhana.rls_current_gym_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM gymkhana."SupplementGstInvoice" i
    WHERE i."id" = "SupplementGstInvoiceLine"."invoiceId" AND i."gymId" = gymkhana.rls_current_gym_id()));

-- Nullable gymId means tenant records are visible only when explicitly scoped.
CREATE POLICY apym_audit_log_tenant_scope ON gymkhana."AuditLog"
  FOR ALL TO gymkhana_runtime
  USING ("gymId" = gymkhana.rls_current_gym_id()
    OR ("gymId" IS NULL AND gymkhana.rls_context_kind() = 'system_audit'))
  WITH CHECK ("gymId" = gymkhana.rls_current_gym_id()
    OR ("gymId" IS NULL AND gymkhana.rls_context_kind() = 'system_audit'));
CREATE POLICY apym_message_log_tenant_scope ON gymkhana."MessageLog"
  FOR ALL TO gymkhana_runtime
  USING ("gymId" = gymkhana.rls_current_gym_id()
    OR ("gymId" IS NULL AND gymkhana.rls_context_kind() = 'message_dispatch'))
  WITH CHECK ("gymId" = gymkhana.rls_current_gym_id()
    OR ("gymId" IS NULL AND gymkhana.rls_context_kind() = 'message_dispatch'));
CREATE POLICY apym_error_log_tenant_scope ON gymkhana."ErrorLog"
  FOR ALL TO gymkhana_runtime
  USING ("gymId" = gymkhana.rls_current_gym_id()
    OR ("gymId" IS NULL AND gymkhana.rls_context_kind() = 'system_error_log'))
  WITH CHECK ("gymId" = gymkhana.rls_current_gym_id()
    OR ("gymId" IS NULL AND gymkhana.rls_context_kind() = 'system_error_log'));
CREATE POLICY apym_outbox_event_tenant_select ON gymkhana."OutboxEvent"
  FOR SELECT TO gymkhana_runtime
  USING ("gymId" = gymkhana.rls_current_gym_id());
CREATE POLICY apym_outbox_event_tenant_insert ON gymkhana."OutboxEvent"
  FOR INSERT TO gymkhana_runtime
  WITH CHECK ("gymId" = gymkhana.rls_current_gym_id());
CREATE POLICY apym_outbox_event_tenant_update ON gymkhana."OutboxEvent"
  FOR UPDATE TO gymkhana_runtime
  USING ("gymId" = gymkhana.rls_current_gym_id())
  WITH CHECK ("gymId" = gymkhana.rls_current_gym_id());
CREATE POLICY apym_outbox_event_tenant_delete ON gymkhana."OutboxEvent"
  FOR DELETE TO gymkhana_runtime
  USING ("gymId" = gymkhana.rls_current_gym_id());
-- The dispatcher is an explicit server-side system operation. It can inspect and
-- mark outbox rows across tenants, but cannot create/delete rows under that context.
CREATE POLICY apym_outbox_event_dispatch_select ON gymkhana."OutboxEvent"
  FOR SELECT TO gymkhana_runtime
  USING (gymkhana.rls_context_kind() = 'outbox_dispatch');
CREATE POLICY apym_outbox_event_dispatch_update ON gymkhana."OutboxEvent"
  FOR UPDATE TO gymkhana_runtime
  USING (gymkhana.rls_context_kind() = 'outbox_dispatch')
  WITH CHECK (gymkhana.rls_context_kind() = 'outbox_dispatch');

CREATE POLICY apym_oauth_client_select ON gymkhana."OAuthClient"
  FOR SELECT TO gymkhana_runtime
  USING (("gymId" = gymkhana.rls_current_gym_id())
    OR ("gymId" IS NULL AND "accountId" = gymkhana.rls_current_account_id()
      AND gymkhana.rls_context_kind() IN ('account_admin','oauth_token')));
CREATE POLICY apym_oauth_client_write ON gymkhana."OAuthClient"
  FOR ALL TO gymkhana_runtime
  USING (("gymId" = gymkhana.rls_current_gym_id() AND gymkhana.rls_context_kind() = 'oauth_client_admin')
    OR ("gymId" IS NULL AND "accountId" = gymkhana.rls_current_account_id() AND gymkhana.rls_context_kind() = 'account_admin'))
  WITH CHECK (("gymId" = gymkhana.rls_current_gym_id() AND gymkhana.rls_context_kind() = 'oauth_client_admin')
    OR ("gymId" IS NULL AND "accountId" = gymkhana.rls_current_account_id() AND gymkhana.rls_context_kind() = 'account_admin'));
CREATE POLICY apym_oauth_access_token_select ON gymkhana."OAuthAccessToken"
  FOR SELECT TO gymkhana_runtime
  USING (("gymId" = gymkhana.rls_current_gym_id())
    OR ("gymId" IS NULL AND gymkhana.rls_context_kind() = 'oauth_token'
      AND "tokenHash" = gymkhana.rls_context_token_hash()
      AND EXISTS (SELECT 1 FROM gymkhana."OAuthClient" c WHERE c."clientId" = "OAuthAccessToken"."clientId"
        AND c."accountId" = gymkhana.rls_current_account_id())));
CREATE POLICY apym_oauth_access_token_write ON gymkhana."OAuthAccessToken"
  FOR ALL TO gymkhana_runtime
  USING (("gymId" = gymkhana.rls_current_gym_id() AND gymkhana.rls_context_kind() = 'oauth_client_admin')
    OR ("gymId" IS NULL AND gymkhana.rls_context_kind() = 'account_admin'
      AND EXISTS (SELECT 1 FROM gymkhana."OAuthClient" c WHERE c."clientId" = "OAuthAccessToken"."clientId"
        AND c."accountId" = gymkhana.rls_current_account_id())))
  WITH CHECK (("gymId" = gymkhana.rls_current_gym_id() AND gymkhana.rls_context_kind() = 'oauth_client_admin')
    OR ("gymId" IS NULL AND gymkhana.rls_context_kind() = 'account_admin'
      AND EXISTS (SELECT 1 FROM gymkhana."OAuthClient" c WHERE c."clientId" = "OAuthAccessToken"."clientId"
        AND c."accountId" = gymkhana.rls_current_account_id())));
