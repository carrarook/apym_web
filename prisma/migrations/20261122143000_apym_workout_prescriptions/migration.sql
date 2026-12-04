-- Local preparation only. Do not apply to any shared Gymkhana database without approval.
CREATE TYPE "WorkoutPrescriptionVersionStatus" AS ENUM ('DRAFT', 'PUBLISHED');

CREATE TABLE "WorkoutPrescription" (
    "id" TEXT NOT NULL,
    "apymPlanId" UUID NOT NULL DEFAULT gen_random_uuid(),
    "gymId" UUID NOT NULL,
    "memberId" TEXT NOT NULL,
    "trainerUserId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WorkoutPrescription_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WorkoutPrescriptionVersion" (
    "id" TEXT NOT NULL,
    "prescriptionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "WorkoutPrescriptionVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "apymPrescriptionVersionId" UUID,
    "publishedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkoutPrescriptionVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WorkoutPrescriptionVersion_version_check" CHECK ("version" > 0),
    CONSTRAINT "WorkoutPrescriptionVersion_publication_fields_check"
        CHECK (("status" = 'PUBLISHED') = ("publishedAt" IS NOT NULL AND "apymPrescriptionVersionId" IS NOT NULL))
);

CREATE TABLE "WorkoutPrescriptionExercise" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "apymExerciseId" UUID,
    "exerciseName" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "estimatedMinutesPerSet" DECIMAL(5,2),
    "restTime" INTEGER,
    "notes" TEXT,
    CONSTRAINT "WorkoutPrescriptionExercise_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WorkoutPrescriptionExercise_position_check" CHECK ("position" >= 0),
    CONSTRAINT "WorkoutPrescriptionExercise_estimate_check" CHECK ("estimatedMinutesPerSet" IS NULL OR "estimatedMinutesPerSet" > 0),
    CONSTRAINT "WorkoutPrescriptionExercise_rest_check" CHECK ("restTime" IS NULL OR "restTime" BETWEEN 0 AND 3600)
);

CREATE TABLE "WorkoutPrescriptionSet" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "exerciseId" TEXT NOT NULL,
    "setIndex" INTEGER NOT NULL,
    "repetitions" INTEGER NOT NULL,
    CONSTRAINT "WorkoutPrescriptionSet_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WorkoutPrescriptionSet_index_check" CHECK ("setIndex" >= 0),
    CONSTRAINT "WorkoutPrescriptionSet_repetitions_check" CHECK ("repetitions" BETWEEN 1 AND 100)
);

CREATE UNIQUE INDEX "WorkoutPrescription_apymPlanId_key" ON "WorkoutPrescription"("apymPlanId");
CREATE INDEX "WorkoutPrescription_gymId_memberId_updatedAt_idx" ON "WorkoutPrescription"("gymId", "memberId", "updatedAt");
CREATE INDEX "WorkoutPrescription_gymId_trainerUserId_idx" ON "WorkoutPrescription"("gymId", "trainerUserId");
CREATE UNIQUE INDEX "WorkoutPrescriptionVersion_apymPrescriptionVersionId_key" ON "WorkoutPrescriptionVersion"("apymPrescriptionVersionId");
CREATE UNIQUE INDEX "WorkoutPrescriptionVersion_prescriptionId_version_key" ON "WorkoutPrescriptionVersion"("prescriptionId", "version");
CREATE INDEX "WorkoutPrescriptionVersion_prescriptionId_status_version_idx" ON "WorkoutPrescriptionVersion"("prescriptionId", "status", "version");
CREATE UNIQUE INDEX "WorkoutPrescriptionExercise_versionId_position_key" ON "WorkoutPrescriptionExercise"("versionId", "position");
CREATE INDEX "WorkoutPrescriptionExercise_versionId_idx" ON "WorkoutPrescriptionExercise"("versionId");
CREATE UNIQUE INDEX "WorkoutPrescriptionSet_exerciseId_setIndex_key" ON "WorkoutPrescriptionSet"("exerciseId", "setIndex");
CREATE INDEX "WorkoutPrescriptionSet_exerciseId_idx" ON "WorkoutPrescriptionSet"("exerciseId");
CREATE UNIQUE INDEX "WorkoutPrescription_one_draft_per_prescription_idx"
    ON "WorkoutPrescriptionVersion"("prescriptionId") WHERE "status" = 'DRAFT';

ALTER TABLE "WorkoutPrescription" ADD CONSTRAINT "WorkoutPrescription_gymId_fkey"
    FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WorkoutPrescription" ADD CONSTRAINT "WorkoutPrescription_gymId_memberId_fkey"
    FOREIGN KEY ("gymId", "memberId") REFERENCES "Member"("gymId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WorkoutPrescription" ADD CONSTRAINT "WorkoutPrescription_trainerUserId_fkey"
    FOREIGN KEY ("trainerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WorkoutPrescription" ADD CONSTRAINT "WorkoutPrescription_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WorkoutPrescriptionVersion" ADD CONSTRAINT "WorkoutPrescriptionVersion_prescriptionId_fkey"
    FOREIGN KEY ("prescriptionId") REFERENCES "WorkoutPrescription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WorkoutPrescriptionVersion" ADD CONSTRAINT "WorkoutPrescriptionVersion_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WorkoutPrescriptionExercise" ADD CONSTRAINT "WorkoutPrescriptionExercise_versionId_fkey"
    FOREIGN KEY ("versionId") REFERENCES "WorkoutPrescriptionVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WorkoutPrescriptionSet" ADD CONSTRAINT "WorkoutPrescriptionSet_exerciseId_fkey"
    FOREIGN KEY ("exerciseId") REFERENCES "WorkoutPrescriptionExercise"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION prevent_published_workout_prescription_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF OLD."status" = 'PUBLISHED' AND (
        NEW."id" IS DISTINCT FROM OLD."id" OR
        NEW."prescriptionId" IS DISTINCT FROM OLD."prescriptionId" OR
        NEW."version" IS DISTINCT FROM OLD."version" OR
        NEW."createdById" IS DISTINCT FROM OLD."createdById" OR
        NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR
        NEW."apymPrescriptionVersionId" IS DISTINCT FROM OLD."apymPrescriptionVersionId" OR
        NEW."publishedAt" IS DISTINCT FROM OLD."publishedAt" OR
        NEW."status" IS DISTINCT FROM OLD."status"
    ) THEN
        RAISE EXCEPTION 'published workout prescription versions are immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" = 'PUBLISHED' THEN RETURN NULL; END IF;
    IF NEW."status" = 'PUBLISHED' AND (
        SELECT count(*) FROM "WorkoutPrescriptionExercise" WHERE "versionId" = NEW."id"
    ) = 0 THEN
        RAISE EXCEPTION 'published workout prescriptions require exercises' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" = 'PUBLISHED' AND EXISTS (
        SELECT 1 FROM "WorkoutPrescriptionExercise" e
        WHERE e."versionId" = NEW."id"
          AND (e."apymExerciseId" IS NULL OR e."estimatedMinutesPerSet" IS NULL
            OR NOT EXISTS (SELECT 1 FROM "WorkoutPrescriptionSet" s WHERE s."exerciseId" = e."id"))
    ) THEN
        RAISE EXCEPTION 'published workout exercises require a catalog link, estimate and set' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "WorkoutPrescriptionVersion_immutable_after_publish"
    BEFORE UPDATE ON "WorkoutPrescriptionVersion"
    FOR EACH ROW EXECUTE FUNCTION prevent_published_workout_prescription_change();

CREATE FUNCTION prevent_published_workout_prescription_delete()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF OLD."status" = 'PUBLISHED' THEN
        RAISE EXCEPTION 'published workout prescription versions cannot be deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
END;
$$;
CREATE TRIGGER "WorkoutPrescriptionVersion_no_delete_after_publish"
    BEFORE DELETE ON "WorkoutPrescriptionVersion"
    FOR EACH ROW EXECUTE FUNCTION prevent_published_workout_prescription_delete();

CREATE FUNCTION prevent_published_workout_prescription_child_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
    old_version TEXT;
    new_version TEXT;
BEGIN
    IF TG_TABLE_NAME = 'WorkoutPrescriptionExercise' THEN
        IF TG_OP <> 'INSERT' THEN old_version := OLD."versionId"; END IF;
        IF TG_OP <> 'DELETE' THEN new_version := NEW."versionId"; END IF;
    ELSE
        IF TG_OP <> 'INSERT' THEN
            SELECT "versionId" INTO old_version FROM "WorkoutPrescriptionExercise" WHERE "id" = OLD."exerciseId";
        END IF;
        IF TG_OP <> 'DELETE' THEN
            SELECT "versionId" INTO new_version FROM "WorkoutPrescriptionExercise" WHERE "id" = NEW."exerciseId";
        END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM "WorkoutPrescriptionVersion" WHERE "id" IN (old_version, new_version) AND "status"='PUBLISHED') THEN
        RAISE EXCEPTION 'published workout prescription contents are immutable' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "WorkoutPrescriptionExercise_immutable_after_publish"
    BEFORE INSERT OR UPDATE OR DELETE ON "WorkoutPrescriptionExercise"
    FOR EACH ROW EXECUTE FUNCTION prevent_published_workout_prescription_child_change();
CREATE TRIGGER "WorkoutPrescriptionSet_immutable_after_publish"
    BEFORE INSERT OR UPDATE OR DELETE ON "WorkoutPrescriptionSet"
    FOR EACH ROW EXECUTE FUNCTION prevent_published_workout_prescription_child_change();
