-- APYM-12/14 canonical assessments, S2S identity projection, typed notification outbox.
-- Local forward-only migration. Never apply this file remotely without separate approval.

ALTER TYPE gymkhana."ApymIdentityLinkAction" ADD VALUE IF NOT EXISTS 'TRAINER_LINKED';
ALTER TYPE gymkhana."ApymIdentityLinkAction" ADD VALUE IF NOT EXISTS 'TRAINER_REVOKED';
ALTER TYPE gymkhana."ReminderType" ADD VALUE IF NOT EXISTS 'WORKOUT_REMINDER';

ALTER TABLE gymkhana."ApymAdminIdentityLink" ADD COLUMN "version" integer NOT NULL DEFAULT 1;
ALTER TABLE gymkhana."ApymMemberIdentityLink" ADD COLUMN "version" integer NOT NULL DEFAULT 1;
ALTER TABLE gymkhana."ApymTrainerIdentityLink" ADD COLUMN "version" integer NOT NULL DEFAULT 1;
ALTER TABLE gymkhana."ApymIdentityLinkAudit" ADD COLUMN "trainerUserId" text;
ALTER TABLE gymkhana."ApymIdentityLinkAudit"
  ADD CONSTRAINT "ApymIdentityLinkAudit_trainerUserId_fkey"
  FOREIGN KEY ("trainerUserId") REFERENCES gymkhana."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "ApymIdentityLinkAudit_trainerUserId_createdAt_idx"
  ON gymkhana."ApymIdentityLinkAudit"("trainerUserId", "createdAt");

CREATE TYPE gymkhana."PhysicalAssessmentMetric" AS ENUM (
  'height', 'body_weight', 'body_fat_percentage', 'chest_circumference',
  'waist_circumference', 'hip_circumference', 'arm_circumference', 'thigh_circumference'
);

CREATE TABLE gymkhana."MemberPhysicalAssessment" (
  "id" text NOT NULL,
  "gymId" uuid NOT NULL,
  "memberId" text NOT NULL,
  "trainerUserId" text NOT NULL,
  "sourceEventId" uuid NOT NULL,
  "version" integer NOT NULL,
  "assessedAt" timestamp(3) NOT NULL,
  "notes" varchar(500),
  "requestHash" char(64) NOT NULL,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MemberPhysicalAssessment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MemberPhysicalAssessment_version_check" CHECK ("version" > 0)
);
CREATE UNIQUE INDEX "MemberPhysicalAssessment_sourceEventId_key" ON gymkhana."MemberPhysicalAssessment"("sourceEventId");
CREATE UNIQUE INDEX "MemberPhysicalAssessment_gymId_id_key" ON gymkhana."MemberPhysicalAssessment"("gymId", "id");
CREATE UNIQUE INDEX "MemberPhysicalAssessment_gymId_memberId_version_key" ON gymkhana."MemberPhysicalAssessment"("gymId", "memberId", "version");
CREATE INDEX "MemberPhysicalAssessment_gymId_memberId_assessedAt_idx" ON gymkhana."MemberPhysicalAssessment"("gymId", "memberId", "assessedAt");
CREATE INDEX "MemberPhysicalAssessment_gymId_trainerUserId_assessedAt_idx" ON gymkhana."MemberPhysicalAssessment"("gymId", "trainerUserId", "assessedAt");
ALTER TABLE gymkhana."MemberPhysicalAssessment"
  ADD CONSTRAINT "MemberPhysicalAssessment_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES gymkhana."Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "MemberPhysicalAssessment_gymId_memberId_fkey" FOREIGN KEY ("gymId", "memberId") REFERENCES gymkhana."Member"("gymId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "MemberPhysicalAssessment_trainerUserId_fkey" FOREIGN KEY ("trainerUserId") REFERENCES gymkhana."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE gymkhana."MemberPhysicalAssessmentMeasurement" (
  "id" text NOT NULL,
  "gymId" uuid NOT NULL,
  "assessmentId" text NOT NULL,
  "metric" gymkhana."PhysicalAssessmentMetric" NOT NULL,
  "value" decimal(8,2) NOT NULL,
  "unit" varchar(16) NOT NULL,
  CONSTRAINT "MemberPhysicalAssessmentMeasurement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MemberPhysicalAssessmentMeasurement_metric_value_check" CHECK (
    ("metric" = 'height' AND "unit" = 'cm' AND "value" BETWEEN 50 AND 250) OR
    ("metric" = 'body_weight' AND "unit" = 'kg' AND "value" BETWEEN 10 AND 400) OR
    ("metric" = 'body_fat_percentage' AND "unit" = 'percent' AND "value" BETWEEN 1 AND 80) OR
    ("metric" IN ('chest_circumference','waist_circumference','hip_circumference','arm_circumference','thigh_circumference') AND "unit" = 'cm' AND "value" BETWEEN 5 AND 200)
  )
);
CREATE UNIQUE INDEX "MemberPhysicalAssessmentMeasurement_assessmentId_metric_key" ON gymkhana."MemberPhysicalAssessmentMeasurement"("assessmentId", "metric");
CREATE INDEX "MemberPhysicalAssessmentMeasurement_gymId_metric_idx" ON gymkhana."MemberPhysicalAssessmentMeasurement"("gymId", "metric");
ALTER TABLE gymkhana."MemberPhysicalAssessmentMeasurement"
  ADD CONSTRAINT "MemberPhysicalAssessmentMeasurement_gymId_assessmentId_fkey"
  FOREIGN KEY ("gymId", "assessmentId") REFERENCES gymkhana."MemberPhysicalAssessment"("gymId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE gymkhana."ApymIntegrationOutbox" (
  "id" text NOT NULL,
  "sourceEventId" uuid NOT NULL,
  "tenantId" uuid NOT NULL,
  "gymId" uuid NOT NULL,
  "memberId" text NOT NULL,
  "memberAuthUserId" uuid NOT NULL,
  "actorUserId" text,
  "actorAuthUserId" uuid,
  "eventType" varchar(80) NOT NULL,
  "sourceType" varchar(40) NOT NULL,
  "sourceId" varchar(128) NOT NULL,
  "sourceVersion" integer NOT NULL,
  "scheduledAt" timestamp(3),
  "payload" jsonb NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "availableAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedUntil" timestamp(3),
  "deadLetteredAt" timestamp(3),
  "deliveredAt" timestamp(3),
  "lastErrorCode" varchar(100),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApymIntegrationOutbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApymIntegrationOutbox_version_check" CHECK ("sourceVersion" > 0),
  CONSTRAINT "ApymIntegrationOutbox_attempts_check" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX "ApymIntegrationOutbox_sourceEventId_key" ON gymkhana."ApymIntegrationOutbox"("sourceEventId");
CREATE UNIQUE INDEX "ApymIntegrationOutbox_source_version_type_key" ON gymkhana."ApymIntegrationOutbox"("gymId", "sourceType", "sourceId", "sourceVersion", "eventType");
CREATE INDEX "ApymIntegrationOutbox_dispatch_idx" ON gymkhana."ApymIntegrationOutbox"("deliveredAt", "availableAt", "createdAt");
CREATE INDEX "ApymIntegrationOutbox_tenant_event_idx" ON gymkhana."ApymIntegrationOutbox"("tenantId", "gymId", "eventType", "deliveredAt");
CREATE INDEX "ApymIntegrationOutbox_member_created_idx" ON gymkhana."ApymIntegrationOutbox"("gymId", "memberId", "createdAt");
ALTER TABLE gymkhana."ApymIntegrationOutbox"
  ADD CONSTRAINT "ApymIntegrationOutbox_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES gymkhana."Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ApymIntegrationOutbox_tenantId_gymId_fkey" FOREIGN KEY ("tenantId", "gymId") REFERENCES gymkhana."ApymGymTenantLink"("tenantId", "gymId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE gymkhana."MemberPhysicalAssessment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE gymkhana."MemberPhysicalAssessment" FORCE ROW LEVEL SECURITY;
ALTER TABLE gymkhana."MemberPhysicalAssessmentMeasurement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE gymkhana."MemberPhysicalAssessmentMeasurement" FORCE ROW LEVEL SECURITY;
ALTER TABLE gymkhana."ApymIntegrationOutbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE gymkhana."ApymIntegrationOutbox" FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON gymkhana."MemberPhysicalAssessment" TO gymkhana_runtime;
GRANT SELECT, INSERT ON gymkhana."MemberPhysicalAssessmentMeasurement" TO gymkhana_runtime;
GRANT SELECT, INSERT, UPDATE ON gymkhana."ApymIntegrationOutbox" TO gymkhana_runtime;

CREATE POLICY apym_physical_assessment_read ON gymkhana."MemberPhysicalAssessment"
  FOR SELECT TO gymkhana_runtime USING (
    "gymId" = gymkhana.rls_current_gym_id() AND (
      gymkhana.rls_context_kind() = 'account_admin' OR (
        gymkhana.rls_context_kind() = 'tenant' AND "trainerUserId" = gymkhana.rls_current_user_id()
        AND EXISTS (SELECT 1 FROM gymkhana."TrainerClient" tc
          JOIN gymkhana."GymStaffAssignment" sa ON sa."gymId" = tc."gymId" AND sa."userId" = tc."trainerId"
          JOIN gymkhana."User" u ON u."id" = tc."trainerId"
          WHERE tc."gymId" = "MemberPhysicalAssessment"."gymId"
            AND tc."trainerId" = gymkhana.rls_current_user_id()
            AND tc."memberId" = "MemberPhysicalAssessment"."memberId"
            AND tc."isActive" = true AND tc."startDate" <= CURRENT_TIMESTAMP AND tc."endDate" > CURRENT_TIMESTAMP
            AND sa."role" = 'TRAINER' AND sa."isActive" = true AND u."isActive" = true
        )
      )
    )
  );
CREATE POLICY apym_physical_assessment_insert ON gymkhana."MemberPhysicalAssessment"
  FOR INSERT TO gymkhana_runtime WITH CHECK (
    "gymId" = gymkhana.rls_current_gym_id()
    AND gymkhana.rls_context_kind() = 'tenant'
    AND "trainerUserId" = gymkhana.rls_current_user_id()
    AND EXISTS (SELECT 1 FROM gymkhana."Member" m WHERE m."gymId" = "MemberPhysicalAssessment"."gymId" AND m."id" = "MemberPhysicalAssessment"."memberId" AND m."status" = 'ACTIVE' AND m."deletedAt" IS NULL)
    AND EXISTS (SELECT 1 FROM gymkhana."TrainerClient" tc
      JOIN gymkhana."GymStaffAssignment" sa ON sa."gymId" = tc."gymId" AND sa."userId" = tc."trainerId"
      JOIN gymkhana."User" u ON u."id" = tc."trainerId"
      WHERE tc."gymId" = "MemberPhysicalAssessment"."gymId"
        AND tc."trainerId" = gymkhana.rls_current_user_id()
        AND tc."memberId" = "MemberPhysicalAssessment"."memberId"
        AND tc."isActive" = true AND tc."startDate" <= CURRENT_TIMESTAMP AND tc."endDate" > CURRENT_TIMESTAMP
        AND sa."role" = 'TRAINER' AND sa."isActive" = true AND u."isActive" = true
    )
  );

CREATE POLICY apym_physical_measurement_read ON gymkhana."MemberPhysicalAssessmentMeasurement"
  FOR SELECT TO gymkhana_runtime USING (
    "gymId" = gymkhana.rls_current_gym_id() AND EXISTS (
      SELECT 1 FROM gymkhana."MemberPhysicalAssessment" a
      WHERE a."gymId" = "MemberPhysicalAssessmentMeasurement"."gymId"
        AND a."id" = "MemberPhysicalAssessmentMeasurement"."assessmentId"
    )
  );
CREATE POLICY apym_physical_measurement_insert ON gymkhana."MemberPhysicalAssessmentMeasurement"
  FOR INSERT TO gymkhana_runtime WITH CHECK (
    "gymId" = gymkhana.rls_current_gym_id() AND EXISTS (
      SELECT 1 FROM gymkhana."MemberPhysicalAssessment" a
      WHERE a."gymId" = "MemberPhysicalAssessmentMeasurement"."gymId"
        AND a."id" = "MemberPhysicalAssessmentMeasurement"."assessmentId"
        AND a."trainerUserId" = gymkhana.rls_current_user_id()
    )
  );

CREATE POLICY apym_integration_outbox_tenant_read ON gymkhana."ApymIntegrationOutbox"
  FOR SELECT TO gymkhana_runtime USING ("gymId" = gymkhana.rls_current_gym_id());
CREATE POLICY apym_integration_outbox_tenant_insert ON gymkhana."ApymIntegrationOutbox"
  FOR INSERT TO gymkhana_runtime WITH CHECK ("gymId" = gymkhana.rls_current_gym_id());
CREATE POLICY apym_integration_outbox_dispatch_read ON gymkhana."ApymIntegrationOutbox"
  FOR SELECT TO gymkhana_runtime USING (gymkhana.rls_context_kind() = 'outbox_dispatch');
CREATE POLICY apym_integration_outbox_dispatch_update ON gymkhana."ApymIntegrationOutbox"
  FOR UPDATE TO gymkhana_runtime USING (gymkhana.rls_context_kind() = 'outbox_dispatch')
  WITH CHECK (gymkhana.rls_context_kind() = 'outbox_dispatch');

CREATE OR REPLACE FUNCTION gymkhana.prevent_physical_assessment_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'physical_assessments_are_immutable';
END;
$$;
REVOKE ALL ON FUNCTION gymkhana.prevent_physical_assessment_mutation() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER member_physical_assessment_immutable
  BEFORE UPDATE OR DELETE ON gymkhana."MemberPhysicalAssessment"
  FOR EACH ROW EXECUTE FUNCTION gymkhana.prevent_physical_assessment_mutation();
CREATE TRIGGER member_physical_measurement_immutable
  BEFORE UPDATE OR DELETE ON gymkhana."MemberPhysicalAssessmentMeasurement"
  FOR EACH ROW EXECUTE FUNCTION gymkhana.prevent_physical_assessment_mutation();
