-- Local preparation only. Do not apply to a shared database without separate approval.
CREATE TABLE "ApymTrainerIdentityLink" (
    "id" TEXT NOT NULL,
    "gymId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "trainerUserId" TEXT NOT NULL,
    "authUserId" UUID NOT NULL,
    "status" "ApymLinkStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "revokedById" TEXT,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ApymTrainerIdentityLink_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ApymWorkoutDelegationSyncCursor" (
    "tenantId" UUID NOT NULL,
    "gymId" UUID NOT NULL,
    "nextVersion" BIGINT NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ApymWorkoutDelegationSyncCursor_pkey" PRIMARY KEY ("tenantId", "gymId"),
    CONSTRAINT "ApymWorkoutDelegationSyncCursor_nextVersion_check" CHECK ("nextVersion" > 0)
);

CREATE TABLE "ApymWorkoutDelegationSyncBatch" (
    "id" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "gymId" UUID NOT NULL,
    "version" BIGINT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    CONSTRAINT "ApymWorkoutDelegationSyncBatch_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ApymWorkoutDelegationSyncBatch_version_check" CHECK ("version" > 0),
    CONSTRAINT "ApymWorkoutDelegationSyncBatch_payloadHash_check" CHECK (octet_length("payloadHash") = 32),
    CONSTRAINT "ApymWorkoutDelegationSyncBatch_idempotencyKey_check" CHECK (length(btrim("idempotencyKey")) BETWEEN 1 AND 255)
);

CREATE TABLE "ApymWorkoutDelegationSyncItem" (
    "id" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "gymId" UUID NOT NULL,
    "batchVersion" BIGINT NOT NULL,
    "sourceDelegationId" TEXT NOT NULL,
    "sourceVersion" BIGINT NOT NULL,
    "trainerAuthUserId" UUID NOT NULL,
    "studentAuthUserId" UUID NOT NULL,
    "scopes" JSONB NOT NULL,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ApymWorkoutDelegationSyncItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ApymWorkoutDelegationSyncItem_versions_check" CHECK ("batchVersion" > 0 AND "sourceVersion" > 0),
    CONSTRAINT "ApymWorkoutDelegationSyncItem_identity_check" CHECK ("trainerAuthUserId" <> "studentAuthUserId"),
    CONSTRAINT "ApymWorkoutDelegationSyncItem_expiry_check" CHECK ("expiresAt" > "validFrom"),
    CONSTRAINT "ApymWorkoutDelegationSyncItem_scopes_check" CHECK (
        jsonb_typeof("scopes") = 'array'
        AND jsonb_array_length("scopes") > 0
        AND "scopes" <@ '["workouts:publish", "workouts:policy:approve", "workouts:policy:revoke", "sessions:operations:review"]'::jsonb
    )
);

CREATE UNIQUE INDEX "ApymTrainerIdentityLink_tenantId_trainerUserId_key"
    ON "ApymTrainerIdentityLink"("tenantId", "trainerUserId");
CREATE UNIQUE INDEX "ApymTrainerIdentityLink_tenantId_authUserId_key"
    ON "ApymTrainerIdentityLink"("tenantId", "authUserId");
CREATE INDEX "ApymTrainerIdentityLink_gymId_status_idx"
    ON "ApymTrainerIdentityLink"("gymId", "status");
CREATE UNIQUE INDEX "ApymWorkoutDelegationSyncBatch_tenantId_gymId_version_key"
    ON "ApymWorkoutDelegationSyncBatch"("tenantId", "gymId", "version");
CREATE UNIQUE INDEX "ApymWorkoutDelegationSyncBatch_tenantId_idempotencyKey_key"
    ON "ApymWorkoutDelegationSyncBatch"("tenantId", "idempotencyKey");
CREATE INDEX "ApymWorkoutDelegationSyncBatch_deliveredAt_createdAt_idx"
    ON "ApymWorkoutDelegationSyncBatch"("deliveredAt", "createdAt");
CREATE UNIQUE INDEX "ApymWorkoutDelegationSyncItem_tenantId_sourceDelegationId_sourceVersion_key"
    ON "ApymWorkoutDelegationSyncItem"("tenantId", "sourceDelegationId", "sourceVersion");
CREATE INDEX "ApymWorkoutDelegationSyncItem_tenantId_batchVersion_idx"
    ON "ApymWorkoutDelegationSyncItem"("tenantId", "batchVersion");

ALTER TABLE "ApymTrainerIdentityLink"
    ADD CONSTRAINT "ApymTrainerIdentityLink_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "ApymTrainerIdentityLink_tenantId_gymId_fkey" FOREIGN KEY ("tenantId", "gymId") REFERENCES "ApymGymTenantLink"("tenantId", "gymId") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "ApymTrainerIdentityLink_trainerUserId_fkey" FOREIGN KEY ("trainerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "ApymTrainerIdentityLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "ApymTrainerIdentityLink_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ApymWorkoutDelegationSyncCursor"
    ADD CONSTRAINT "ApymWorkoutDelegationSyncCursor_tenantId_gymId_fkey" FOREIGN KEY ("tenantId", "gymId") REFERENCES "ApymGymTenantLink"("tenantId", "gymId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ApymWorkoutDelegationSyncBatch"
    ADD CONSTRAINT "ApymWorkoutDelegationSyncBatch_tenantId_gymId_fkey" FOREIGN KEY ("tenantId", "gymId") REFERENCES "ApymGymTenantLink"("tenantId", "gymId") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "ApymWorkoutDelegationSyncBatch_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "ApymWorkoutDelegationSyncBatch_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ApymWorkoutDelegationSyncItem"
    ADD CONSTRAINT "ApymWorkoutDelegationSyncItem_batch_fkey" FOREIGN KEY ("tenantId", "gymId", "batchVersion") REFERENCES "ApymWorkoutDelegationSyncBatch"("tenantId", "gymId", "version") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "preventApymWorkoutDelegationSyncItemMutation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'APYM workout delegation sync items are immutable';
END;
$$;

CREATE TRIGGER "ApymWorkoutDelegationSyncItem_immutable"
    BEFORE UPDATE OR DELETE ON "ApymWorkoutDelegationSyncItem"
    FOR EACH ROW EXECUTE FUNCTION "preventApymWorkoutDelegationSyncItemMutation"();

CREATE FUNCTION "preventApymWorkoutDelegationSyncBatchMutation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."gymId" IS DISTINCT FROM OLD."gymId"
       OR NEW."version" IS DISTINCT FROM OLD."version"
       OR NEW."actorUserId" IS DISTINCT FROM OLD."actorUserId"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."payloadHash" IS DISTINCT FROM OLD."payloadHash"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR (OLD."deliveredAt" IS NOT NULL AND NEW."deliveredAt" IS DISTINCT FROM OLD."deliveredAt") THEN
        RAISE EXCEPTION 'APYM workout delegation batch payload is immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ApymWorkoutDelegationSyncBatch_payload_immutable"
    BEFORE UPDATE ON "ApymWorkoutDelegationSyncBatch"
    FOR EACH ROW EXECUTE FUNCTION "preventApymWorkoutDelegationSyncBatchMutation"();
