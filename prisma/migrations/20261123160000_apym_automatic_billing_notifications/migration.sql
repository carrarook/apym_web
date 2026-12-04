-- Daily, idempotent producer for APYM billing reminders.
-- The no-argument function exposes only aggregate counts to the runtime role.
-- This producer must bypass FORCE RLS only through a narrowly scoped, no-argument function.
-- The normal runtime role remains NOBYPASSRLS and receives EXECUTE only.
DO $privileged_owner$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles r
    WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'automatic APYM reminder producer requires a privileged migration owner';
  END IF;
END
$privileged_owner$;

CREATE OR REPLACE FUNCTION gymkhana.enqueue_apym_billing_notifications()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_gym record;
  v_today date;
  v_lead_days integer;
  v_overdue_days integer;
  v_actor_user_id text;
  v_actor_auth_user_id uuid;
  v_enqueued integer := 0;
  v_blocked_admin integer := 0;
  v_blocked_member integer := 0;
  v_invalid_timezone integer := 0;
  v_invalid_settings integer := 0;
  v_inserted integer := 0;
BEGIN
  FOR v_gym IN
    SELECT g."id" AS gym_id, t."tenantId" AS tenant_id,
      coalesce(max(s."value") FILTER (WHERE s."key" = 'notifications_timezone:' || g."id"::text), 'Asia/Kolkata') AS time_zone,
      coalesce(max(s."value") FILTER (WHERE s."key" = 'notifications_renewal_days_before:' || g."id"::text), '7') AS renewal_days,
      coalesce(max(s."value") FILTER (WHERE s."key" = 'notifications_renewal_overdue_days:' || g."id"::text), '3') AS overdue_days
    FROM gymkhana."Gym" g
    JOIN gymkhana."ApymGymTenantLink" t
      ON t."gymId" = g."id" AND t."status" = 'ACTIVE' AND t."revokedAt" IS NULL
    LEFT JOIN gymkhana."Setting" s
      ON s."gymId" = g."id"
      AND s."key" IN (
        'notifications_timezone:' || g."id"::text,
        'notifications_renewal_days_before:' || g."id"::text,
        'notifications_renewal_overdue_days:' || g."id"::text
      )
    GROUP BY g."id", t."tenantId"
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = v_gym.time_zone) THEN
      v_invalid_timezone := v_invalid_timezone + 1;
      CONTINUE;
    END IF;

    IF length(v_gym.renewal_days) > 2 OR v_gym.renewal_days !~ '^[0-9]{1,2}$'
      OR length(v_gym.overdue_days) > 2 OR v_gym.overdue_days !~ '^[0-9]{1,2}$' THEN
      v_invalid_settings := v_invalid_settings + 1;
      CONTINUE;
    END IF;
    v_lead_days := v_gym.renewal_days::integer;
    v_overdue_days := v_gym.overdue_days::integer;
    IF v_lead_days > 30 OR v_overdue_days > 14 THEN
      v_invalid_settings := v_invalid_settings + 1;
      CONTINUE;
    END IF;

    SELECT a."userId", a."authUserId"
      INTO v_actor_user_id, v_actor_auth_user_id
    FROM gymkhana."ApymAdminIdentityLink" a
    JOIN gymkhana."User" u ON u."id" = a."userId" AND u."isActive" = true
    WHERE a."gymId" = v_gym.gym_id AND a."tenantId" = v_gym.tenant_id
      AND a."status" = 'ACTIVE' AND a."revokedAt" IS NULL
    ORDER BY a."verifiedAt" DESC, a."id" ASC
    LIMIT 1;
    IF NOT FOUND THEN
      v_blocked_admin := v_blocked_admin + 1;
      CONTINUE;
    END IF;

    v_today := (v_now AT TIME ZONE v_gym.time_zone)::date;
    SELECT count(DISTINCT b."memberId")::integer INTO v_inserted
    FROM gymkhana."Bill" b
    JOIN gymkhana."Member" m ON m."id" = b."memberId" AND m."gymId" = b."gymId"
      AND m."status" = 'ACTIVE' AND m."deletedAt" IS NULL
    WHERE b."gymId" = v_gym.gym_id AND b."deletedAt" IS NULL
      AND b."dueDate" IS NOT NULL AND b."dueAmount" > 0
      AND b."status" IN ('ISSUED', 'PARTIAL', 'OVERDUE')
      AND (
        (b."dueDate" < v_today AND (v_today - b."dueDate") >= greatest(1, v_overdue_days))
        OR (b."dueDate" >= v_today AND b."dueDate" <= v_today + v_lead_days)
      )
      AND NOT EXISTS (
        SELECT 1 FROM gymkhana."ApymMemberIdentityLink" ml
        WHERE ml."gymId" = b."gymId" AND ml."tenantId" = v_gym.tenant_id
          AND ml."memberId" = b."memberId" AND ml."status" = 'ACTIVE' AND ml."revokedAt" IS NULL
      );
    v_blocked_member := v_blocked_member + coalesce(v_inserted, 0);

    WITH active_member_links AS (
      SELECT DISTINCT ON (ml."memberId") ml."gymId", ml."memberId", ml."authUserId"
      FROM gymkhana."ApymMemberIdentityLink" ml
      WHERE ml."gymId" = v_gym.gym_id AND ml."tenantId" = v_gym.tenant_id
        AND ml."status" = 'ACTIVE' AND ml."revokedAt" IS NULL
      ORDER BY ml."memberId", ml."verifiedAt" DESC, ml."id" ASC
    ), eligible AS (
      SELECT b."memberId", ml."authUserId",
        CASE
          WHEN b."dueDate" < v_today
            AND (v_today - b."dueDate") >= greatest(1, v_overdue_days)
            THEN 'bill_overdue'
          WHEN b."dueDate" >= v_today
            AND b."dueDate" <= v_today + v_lead_days
            THEN 'bill_due'
          ELSE NULL
        END AS notification_type
      FROM gymkhana."Bill" b
      JOIN gymkhana."Member" m
        ON m."id" = b."memberId" AND m."gymId" = b."gymId"
        AND m."status" = 'ACTIVE' AND m."deletedAt" IS NULL
      JOIN active_member_links ml
        ON ml."gymId" = b."gymId" AND ml."memberId" = b."memberId"
      WHERE b."gymId" = v_gym.gym_id AND b."deletedAt" IS NULL
        AND b."dueDate" IS NOT NULL AND b."dueAmount" > 0
        AND b."status" IN ('ISSUED', 'PARTIAL', 'OVERDUE')
    ), per_member AS (
      SELECT e."memberId", e."authUserId",
        CASE WHEN bool_or(e.notification_type = 'bill_overdue') THEN 'bill_overdue' ELSE 'bill_due' END AS notification_type
      FROM eligible e
      WHERE e.notification_type IS NOT NULL
      GROUP BY e."memberId", e."authUserId"
    ), event_rows AS (
      SELECT pg_catalog.gen_random_uuid() AS source_event_id, p."memberId", p."authUserId", p.notification_type
      FROM per_member p
    )
    INSERT INTO gymkhana."ApymIntegrationOutbox" (
      "id", "sourceEventId", "tenantId", "gymId", "memberId", "memberAuthUserId",
      "actorUserId", "actorAuthUserId", "eventType", "sourceType", "sourceId",
      "sourceVersion", "scheduledAt", "payload", "availableAt"
    )
    SELECT e.source_event_id::text, e.source_event_id, v_gym.tenant_id, v_gym.gym_id, e."memberId", e."authUserId",
      v_actor_user_id, v_actor_auth_user_id, 'notification.scheduled', 'reminder',
      'billing:' || pg_catalog.md5(e."memberId" || ':' || v_today::text),
      1, v_now,
      pg_catalog.jsonb_build_object(
        'sourceEventId', e.source_event_id,
        'sourceMemberId', e."memberId",
        'category', 'billing',
        'eventType', e.notification_type,
        'scheduledAt', v_now
      ),
      v_now
    FROM event_rows e
    ON CONFLICT ("gymId", "sourceType", "sourceId", "sourceVersion", "eventType") DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    v_enqueued := v_enqueued + v_inserted;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'enqueued', v_enqueued,
    'blockedMissingAdminIdentity', v_blocked_admin,
    'blockedMissingMemberIdentity', v_blocked_member,
    'skippedInvalidTimezone', v_invalid_timezone,
    'skippedInvalidSettings', v_invalid_settings
  );
END;
$function$;

REVOKE ALL ON FUNCTION gymkhana.enqueue_apym_billing_notifications() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION gymkhana.enqueue_apym_billing_notifications() TO gymkhana_runtime;
