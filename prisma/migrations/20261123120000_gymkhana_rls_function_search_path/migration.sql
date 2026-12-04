-- Keep trigger logic valid after moving Gymkhana tables into the gymkhana schema.
-- Functions remain SECURITY INVOKER (the PostgreSQL default) and use qualified names.
CREATE OR REPLACE FUNCTION gymkhana.prevent_published_workout_prescription_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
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
        SELECT count(*) FROM gymkhana."WorkoutPrescriptionExercise" WHERE "versionId" = NEW."id"
    ) = 0 THEN
        RAISE EXCEPTION 'published workout prescriptions require exercises' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" = 'PUBLISHED' AND EXISTS (
        SELECT 1 FROM gymkhana."WorkoutPrescriptionExercise" e
        WHERE e."versionId" = NEW."id"
          AND (e."apymExerciseId" IS NULL OR e."estimatedMinutesPerSet" IS NULL
            OR NOT EXISTS (SELECT 1 FROM gymkhana."WorkoutPrescriptionSet" s WHERE s."exerciseId" = e."id"))
    ) THEN
        RAISE EXCEPTION 'published workout exercises require a catalog link, estimate and set' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION gymkhana.prevent_published_workout_prescription_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    IF OLD."status" = 'PUBLISHED' THEN
        RAISE EXCEPTION 'published workout prescription versions cannot be deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION gymkhana.prevent_published_workout_prescription_child_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
    old_version text;
    new_version text;
BEGIN
    IF TG_TABLE_NAME = 'WorkoutPrescriptionExercise' THEN
        IF TG_OP <> 'INSERT' THEN old_version := OLD."versionId"; END IF;
        IF TG_OP <> 'DELETE' THEN new_version := NEW."versionId"; END IF;
    ELSE
        IF TG_OP <> 'INSERT' THEN
            SELECT "versionId" INTO old_version
            FROM gymkhana."WorkoutPrescriptionExercise" WHERE "id" = OLD."exerciseId";
        END IF;
        IF TG_OP <> 'DELETE' THEN
            SELECT "versionId" INTO new_version
            FROM gymkhana."WorkoutPrescriptionExercise" WHERE "id" = NEW."exerciseId";
        END IF;
    END IF;
    IF EXISTS (
        SELECT 1 FROM gymkhana."WorkoutPrescriptionVersion"
        WHERE "id" IN (old_version, new_version) AND "status" = 'PUBLISHED'
    ) THEN
        RAISE EXCEPTION 'published workout prescription contents are immutable' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
