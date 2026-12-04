-- CreateEnum
CREATE TYPE "ApymLinkStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "ApymPaymentEffect" AS ENUM ('SETTLED', 'REFUNDED', 'DISPUTED');

-- CreateEnum
CREATE TYPE "ApymPaymentEventDisposition" AS ENUM ('APPLIED', 'STALE');

-- CreateEnum
CREATE TYPE "ApymIdentityLinkAction" AS ENUM ('TENANT_LINKED', 'TENANT_REVOKED', 'MEMBER_LINKED', 'MEMBER_REVOKED', 'ADMIN_LINKED', 'ADMIN_REVOKED');

-- CreateEnum
CREATE TYPE "ApymFeePolicySyncStatus" AS ENUM ('REQUESTED', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "GymGatewayFeeDisposition" AS ENUM ('ABSORBED', 'PASSED_TO_CUSTOMER');

-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE 'PIX';

-- AlterEnum
ALTER TYPE "PaymentStatus" ADD VALUE 'DISPUTED';

-- AlterEnum
ALTER TYPE "PaymentSource" ADD VALUE 'APYM';

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "apymFeeAmount" DECIMAL(10,2),
ADD COLUMN     "apymOutcomeVersion" BIGINT,
ADD COLUMN     "apymPaymentAttemptId" UUID,
ADD COLUMN     "apymWorkloadIssuer" TEXT,
ADD COLUMN     "apymWorkloadSubject" TEXT,
ADD COLUMN     "currencyCode" VARCHAR(3),
ADD COLUMN     "customerChargeAmount" DECIMAL(10,2),
ADD COLUMN     "gatewayFeeAmount" DECIMAL(10,2),
ALTER COLUMN "receivedById" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ApymGymTenantLink" (
    "id" TEXT NOT NULL,
    "gymId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "status" "ApymLinkStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "revokedById" TEXT,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApymGymTenantLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApymMemberIdentityLink" (
    "id" TEXT NOT NULL,
    "gymId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "memberId" TEXT NOT NULL,
    "authUserId" UUID NOT NULL,
    "status" "ApymLinkStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "revokedById" TEXT,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApymMemberIdentityLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApymAdminIdentityLink" (
    "id" TEXT NOT NULL,
    "gymId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "authUserId" UUID NOT NULL,
    "status" "ApymLinkStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "revokedById" TEXT,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApymAdminIdentityLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApymPaymentSyncAttempt" (
    "id" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "gymId" UUID NOT NULL,
    "paymentAttemptId" UUID NOT NULL,
    "latestOutcomeVersion" BIGINT NOT NULL DEFAULT 0,
    "latestEffect" "ApymPaymentEffect",
    "paymentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApymPaymentSyncAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApymPaymentSyncEvent" (
    "id" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "gymId" UUID NOT NULL,
    "paymentAttemptId" UUID NOT NULL,
    "outcomeVersion" BIGINT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "disposition" "ApymPaymentEventDisposition" NOT NULL,
    "effect" "ApymPaymentEffect" NOT NULL,
    "providerMethod" "PaymentMethod" NOT NULL,
    "providerPaymentId" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "baseAmount" DECIMAL(10,2) NOT NULL,
    "customerChargeAmount" DECIMAL(10,2) NOT NULL,
    "gatewayFeeAmount" DECIMAL(10,2) NOT NULL,
    "apymFeeAmount" DECIMAL(10,2) NOT NULL,
    "currencyCode" VARCHAR(3) NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "workloadIssuer" TEXT NOT NULL,
    "workloadSubject" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "jwtId" TEXT NOT NULL,
    "paymentId" TEXT,
    "invoiceTransactionId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApymPaymentSyncEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApymSyncJwtReplay" (
    "id" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "jwtId" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "gymId" UUID NOT NULL,
    "subject" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApymSyncJwtReplay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApymIdentityLinkAudit" (
    "id" TEXT NOT NULL,
    "gymId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "memberId" TEXT,
    "authUserId" UUID,
    "adminUserId" TEXT,
    "action" "ApymIdentityLinkAction" NOT NULL,
    "actorUserId" TEXT,
    "workload" TEXT,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApymIdentityLinkAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApymFeePolicySyncAudit" (
    "id" TEXT NOT NULL,
    "gymId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "adminUserId" TEXT NOT NULL,
    "authUserId" UUID NOT NULL,
    "adminIdentityLinkId" TEXT,
    "method" "PaymentMethod" NOT NULL,
    "disposition" "GymGatewayFeeDisposition" NOT NULL,
    "rate" DECIMAL(7,6) NOT NULL,
    "fixedFee" DECIMAL(10,2) NOT NULL,
    "currencyCode" VARCHAR(3) NOT NULL DEFAULT 'BRL',
    "idempotencyKey" TEXT NOT NULL,
    "requestFingerprint" TEXT NOT NULL,
    "workloadIssuer" TEXT NOT NULL,
    "workloadSubject" TEXT NOT NULL,
    "jwtId" TEXT NOT NULL,
    "status" "ApymFeePolicySyncStatus" NOT NULL,
    "policyVersion" INTEGER,
    "remotePolicyId" TEXT,
    "responseStatus" INTEGER,
    "responsePayload" JSONB,
    "errorCode" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ApymFeePolicySyncAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GymPaymentGatewayFeePolicy" (
    "id" TEXT NOT NULL,
    "gymId" UUID NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "version" INTEGER NOT NULL,
    "disposition" "GymGatewayFeeDisposition" NOT NULL,
    "rate" DECIMAL(7,6) NOT NULL,
    "fixedFee" DECIMAL(10,2) NOT NULL,
    "currencyCode" VARCHAR(3) NOT NULL DEFAULT 'BRL',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GymPaymentGatewayFeePolicy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ApymGymTenantLink_gymId_key" ON "ApymGymTenantLink"("gymId");

-- CreateIndex
CREATE UNIQUE INDEX "ApymGymTenantLink_tenantId_key" ON "ApymGymTenantLink"("tenantId");

-- CreateIndex
CREATE INDEX "ApymGymTenantLink_status_tenantId_idx" ON "ApymGymTenantLink"("status", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ApymGymTenantLink_tenantId_gymId_key" ON "ApymGymTenantLink"("tenantId", "gymId");

-- CreateIndex
CREATE INDEX "ApymMemberIdentityLink_gymId_memberId_status_idx" ON "ApymMemberIdentityLink"("gymId", "memberId", "status");

-- CreateIndex
CREATE INDEX "ApymMemberIdentityLink_gymId_authUserId_status_idx" ON "ApymMemberIdentityLink"("gymId", "authUserId", "status");

-- CreateIndex
CREATE INDEX "ApymMemberIdentityLink_tenantId_status_idx" ON "ApymMemberIdentityLink"("tenantId", "status");

-- CreateIndex
CREATE INDEX "ApymAdminIdentityLink_gymId_userId_status_idx" ON "ApymAdminIdentityLink"("gymId", "userId", "status");

-- CreateIndex
CREATE INDEX "ApymAdminIdentityLink_gymId_authUserId_status_idx" ON "ApymAdminIdentityLink"("gymId", "authUserId", "status");

-- CreateIndex
CREATE INDEX "ApymAdminIdentityLink_tenantId_status_idx" ON "ApymAdminIdentityLink"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ApymPaymentSyncAttempt_paymentId_key" ON "ApymPaymentSyncAttempt"("paymentId");

-- CreateIndex
CREATE INDEX "ApymPaymentSyncAttempt_gymId_updatedAt_idx" ON "ApymPaymentSyncAttempt"("gymId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApymPaymentSyncAttempt_tenantId_paymentAttemptId_key" ON "ApymPaymentSyncAttempt"("tenantId", "paymentAttemptId");

-- CreateIndex
CREATE UNIQUE INDEX "ApymPaymentSyncAttempt_tenantId_gymId_paymentAttemptId_key" ON "ApymPaymentSyncAttempt"("tenantId", "gymId", "paymentAttemptId");

-- CreateIndex
CREATE INDEX "ApymPaymentSyncEvent_gymId_billId_receivedAt_idx" ON "ApymPaymentSyncEvent"("gymId", "billId", "receivedAt");

-- CreateIndex
CREATE INDEX "ApymPaymentSyncEvent_jwtId_idx" ON "ApymPaymentSyncEvent"("jwtId");

-- CreateIndex
CREATE UNIQUE INDEX "ApymPaymentSyncEvent_tenantId_idempotencyKey_key" ON "ApymPaymentSyncEvent"("tenantId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ApymPaymentSyncEvent_tenantId_paymentAttemptId_outcomeVersi_key" ON "ApymPaymentSyncEvent"("tenantId", "paymentAttemptId", "outcomeVersion");

-- CreateIndex
CREATE INDEX "ApymSyncJwtReplay_expiresAt_idx" ON "ApymSyncJwtReplay"("expiresAt");

-- CreateIndex
CREATE INDEX "ApymSyncJwtReplay_tenantId_idempotencyKey_idx" ON "ApymSyncJwtReplay"("tenantId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ApymSyncJwtReplay_issuer_jwtId_key" ON "ApymSyncJwtReplay"("issuer", "jwtId");

-- CreateIndex
CREATE INDEX "ApymIdentityLinkAudit_gymId_createdAt_idx" ON "ApymIdentityLinkAudit"("gymId", "createdAt");

-- CreateIndex
CREATE INDEX "ApymIdentityLinkAudit_tenantId_createdAt_idx" ON "ApymIdentityLinkAudit"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "ApymIdentityLinkAudit_memberId_createdAt_idx" ON "ApymIdentityLinkAudit"("memberId", "createdAt");

-- CreateIndex
CREATE INDEX "ApymFeePolicySyncAudit_tenantId_requestedAt_idx" ON "ApymFeePolicySyncAudit"("tenantId", "requestedAt");

-- CreateIndex
CREATE INDEX "ApymFeePolicySyncAudit_gymId_adminUserId_requestedAt_idx" ON "ApymFeePolicySyncAudit"("gymId", "adminUserId", "requestedAt");

-- CreateIndex
CREATE INDEX "ApymFeePolicySyncAudit_status_requestedAt_idx" ON "ApymFeePolicySyncAudit"("status", "requestedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApymFeePolicySyncAudit_gymId_idempotencyKey_key" ON "ApymFeePolicySyncAudit"("gymId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "GymPaymentGatewayFeePolicy_gymId_method_active_idx" ON "GymPaymentGatewayFeePolicy"("gymId", "method", "active");

-- CreateIndex
CREATE UNIQUE INDEX "GymPaymentGatewayFeePolicy_gymId_method_version_key" ON "GymPaymentGatewayFeePolicy"("gymId", "method", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Member_gymId_id_key" ON "Member"("gymId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_gymId_apymPaymentAttemptId_key" ON "Payment"("gymId", "apymPaymentAttemptId");

-- AddForeignKey
ALTER TABLE "ApymGymTenantLink" ADD CONSTRAINT "ApymGymTenantLink_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymGymTenantLink" ADD CONSTRAINT "ApymGymTenantLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymGymTenantLink" ADD CONSTRAINT "ApymGymTenantLink_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymMemberIdentityLink" ADD CONSTRAINT "ApymMemberIdentityLink_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymMemberIdentityLink" ADD CONSTRAINT "ApymMemberIdentityLink_gymId_memberId_fkey" FOREIGN KEY ("gymId", "memberId") REFERENCES "Member"("gymId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymMemberIdentityLink" ADD CONSTRAINT "ApymMemberIdentityLink_tenantId_gymId_fkey" FOREIGN KEY ("tenantId", "gymId") REFERENCES "ApymGymTenantLink"("tenantId", "gymId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymMemberIdentityLink" ADD CONSTRAINT "ApymMemberIdentityLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymMemberIdentityLink" ADD CONSTRAINT "ApymMemberIdentityLink_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymAdminIdentityLink" ADD CONSTRAINT "ApymAdminIdentityLink_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymAdminIdentityLink" ADD CONSTRAINT "ApymAdminIdentityLink_tenantId_gymId_fkey" FOREIGN KEY ("tenantId", "gymId") REFERENCES "ApymGymTenantLink"("tenantId", "gymId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymAdminIdentityLink" ADD CONSTRAINT "ApymAdminIdentityLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymAdminIdentityLink" ADD CONSTRAINT "ApymAdminIdentityLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymAdminIdentityLink" ADD CONSTRAINT "ApymAdminIdentityLink_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymPaymentSyncAttempt" ADD CONSTRAINT "ApymPaymentSyncAttempt_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymPaymentSyncAttempt" ADD CONSTRAINT "ApymPaymentSyncAttempt_tenantId_gymId_fkey" FOREIGN KEY ("tenantId", "gymId") REFERENCES "ApymGymTenantLink"("tenantId", "gymId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymPaymentSyncAttempt" ADD CONSTRAINT "ApymPaymentSyncAttempt_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymPaymentSyncEvent" ADD CONSTRAINT "ApymPaymentSyncEvent_tenantId_gymId_paymentAttemptId_fkey" FOREIGN KEY ("tenantId", "gymId", "paymentAttemptId") REFERENCES "ApymPaymentSyncAttempt"("tenantId", "gymId", "paymentAttemptId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymPaymentSyncEvent" ADD CONSTRAINT "ApymPaymentSyncEvent_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymPaymentSyncEvent" ADD CONSTRAINT "ApymPaymentSyncEvent_tenantId_gymId_fkey" FOREIGN KEY ("tenantId", "gymId") REFERENCES "ApymGymTenantLink"("tenantId", "gymId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymPaymentSyncEvent" ADD CONSTRAINT "ApymPaymentSyncEvent_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymPaymentSyncEvent" ADD CONSTRAINT "ApymPaymentSyncEvent_invoiceTransactionId_fkey" FOREIGN KEY ("invoiceTransactionId") REFERENCES "InvoiceTransaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymSyncJwtReplay" ADD CONSTRAINT "ApymSyncJwtReplay_tenantId_gymId_fkey" FOREIGN KEY ("tenantId", "gymId") REFERENCES "ApymGymTenantLink"("tenantId", "gymId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymIdentityLinkAudit" ADD CONSTRAINT "ApymIdentityLinkAudit_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymIdentityLinkAudit" ADD CONSTRAINT "ApymIdentityLinkAudit_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymFeePolicySyncAudit" ADD CONSTRAINT "ApymFeePolicySyncAudit_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymFeePolicySyncAudit" ADD CONSTRAINT "ApymFeePolicySyncAudit_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApymFeePolicySyncAudit" ADD CONSTRAINT "ApymFeePolicySyncAudit_adminIdentityLinkId_fkey" FOREIGN KEY ("adminIdentityLinkId") REFERENCES "ApymAdminIdentityLink"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GymPaymentGatewayFeePolicy" ADD CONSTRAINT "GymPaymentGatewayFeePolicy_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GymPaymentGatewayFeePolicy" ADD CONSTRAINT "GymPaymentGatewayFeePolicy_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Payment-origin and administrator/member link invariants enforced in PostgreSQL.
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_apym_origin_actor_check" CHECK (
  (
    "source"::text = 'APYM'
    AND "receivedById" IS NULL
    AND "apymPaymentAttemptId" IS NOT NULL
    AND "apymOutcomeVersion" > 0
    AND NULLIF("apymWorkloadIssuer", '') IS NOT NULL
    AND NULLIF("apymWorkloadSubject", '') IS NOT NULL
    AND "customerChargeAmount" IS NOT NULL
    AND "gatewayFeeAmount" IS NOT NULL
    AND "apymFeeAmount" IS NOT NULL
    AND "currencyCode" = 'BRL'
    AND "status"::text IN ('COMPLETED', 'REFUNDED', 'DISPUTED')
  ) OR (
    "source"::text IS DISTINCT FROM 'APYM'
    AND "receivedById" IS NOT NULL
    AND "apymPaymentAttemptId" IS NULL
    AND "apymOutcomeVersion" IS NULL
    AND "apymWorkloadIssuer" IS NULL
    AND "apymWorkloadSubject" IS NULL
    AND "customerChargeAmount" IS NULL
    AND "gatewayFeeAmount" IS NULL
    AND "apymFeeAmount" IS NULL
    AND "currencyCode" IS NULL
    AND "status"::text <> 'DISPUTED'
  )
);
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_apym_amounts_check" CHECK (
  "source"::text IS DISTINCT FROM 'APYM'
  OR (
    "amount" > 0
    AND "customerChargeAmount" >= "amount"
    AND "gatewayFeeAmount" >= 0
    AND "apymFeeAmount" >= 0
  )
);

-- Active admin/member links are unique only within the same Gym. A user may link in another Gym.
CREATE UNIQUE INDEX "ApymMemberIdentityLink_active_member_key"
  ON "ApymMemberIdentityLink" ("gymId", "memberId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "ApymMemberIdentityLink_active_auth_user_key"
  ON "ApymMemberIdentityLink" ("gymId", "authUserId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "ApymAdminIdentityLink_active_user_key"
  ON "ApymAdminIdentityLink" ("gymId", "userId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "ApymAdminIdentityLink_active_auth_user_key"
  ON "ApymAdminIdentityLink" ("gymId", "authUserId") WHERE "status" = 'ACTIVE';
ALTER TABLE "ApymGymTenantLink" ADD CONSTRAINT "ApymGymTenantLink_revocation_check" CHECK (
  ("status" = 'ACTIVE' AND "revokedAt" IS NULL)
  OR ("status" = 'REVOKED' AND "revokedAt" IS NOT NULL)
);
ALTER TABLE "ApymMemberIdentityLink" ADD CONSTRAINT "ApymMemberIdentityLink_revocation_check" CHECK (
  ("status" = 'ACTIVE' AND "revokedAt" IS NULL)
  OR ("status" = 'REVOKED' AND "revokedAt" IS NOT NULL)
);
ALTER TABLE "ApymAdminIdentityLink" ADD CONSTRAINT "ApymAdminIdentityLink_revocation_check" CHECK (
  ("status" = 'ACTIVE' AND "revokedAt" IS NULL)
  OR ("status" = 'REVOKED' AND "revokedAt" IS NOT NULL)
);
ALTER TABLE "ApymIdentityLinkAudit" ADD CONSTRAINT "ApymIdentityLinkAudit_admin_identity_check" CHECK (
  "action"::text NOT IN ('ADMIN_LINKED', 'ADMIN_REVOKED')
  OR ("adminUserId" IS NOT NULL AND "authUserId" IS NOT NULL)
);

-- Event transitions bind idempotency keys, amounts, methods and source workload metadata.
ALTER TABLE "ApymPaymentSyncEvent" ADD CONSTRAINT "ApymPaymentSyncEvent_contract_check" CHECK (
  "outcomeVersion" > 0
  AND "idempotencyKey" = lower(replace("paymentAttemptId"::text, '-', '')) || ':v' || "outcomeVersion"::text
  AND "payloadHash" ~ '^[0-9a-f]{64}$'
  AND "providerMethod"::text IN ('PIX', 'CARD')
  AND "baseAmount" > 0
  AND "customerChargeAmount" >= "baseAmount"
  AND "gatewayFeeAmount" >= 0
  AND "apymFeeAmount" >= 0
  AND "currencyCode" = 'BRL'
  AND NULLIF("workloadIssuer", '') IS NOT NULL
  AND NULLIF("workloadSubject", '') IS NOT NULL
  AND NULLIF("keyId", '') IS NOT NULL
  AND NULLIF("jwtId", '') IS NOT NULL
  AND NULLIF("providerPaymentId", '') IS NOT NULL
  AND NULLIF("providerEventId", '') IS NOT NULL
);
ALTER TABLE "ApymPaymentSyncAttempt" ADD CONSTRAINT "ApymPaymentSyncAttempt_version_check"
  CHECK ("latestOutcomeVersion" >= 0);
ALTER TABLE "ApymSyncJwtReplay" ADD CONSTRAINT "ApymSyncJwtReplay_required_claims_check"
  CHECK (NULLIF("issuer", '') IS NOT NULL AND NULLIF("jwtId", '') IS NOT NULL
    AND NULLIF("subject", '') IS NOT NULL AND NULLIF("keyId", '') IS NOT NULL
    AND "expiresAt" > "createdAt");

-- Only BRL Pix/card policies are accepted; one active Gym fee policy per method.
ALTER TABLE "GymPaymentGatewayFeePolicy" ADD CONSTRAINT "GymPaymentGatewayFeePolicy_contract_check" CHECK (
  "method"::text IN ('PIX', 'CARD')
  AND "version" > 0
  AND "rate" >= 0 AND "rate" < 1
  AND "fixedFee" >= 0
  AND "currencyCode" = 'BRL'
);
CREATE UNIQUE INDEX "GymPaymentGatewayFeePolicy_one_active_method_key"
  ON "GymPaymentGatewayFeePolicy" ("gymId", "method") WHERE "active";

-- Policy S2S audit captures request identity, workload, remote version and operation result.
ALTER TABLE "ApymFeePolicySyncAudit" ADD CONSTRAINT "ApymFeePolicySyncAudit_contract_check" CHECK (
  "method"::text IN ('PIX', 'CARD')
  AND "currencyCode" = 'BRL'
  AND "rate" >= 0 AND "rate" < 1
  AND "fixedFee" >= 0
  AND NULLIF("idempotencyKey", '') IS NOT NULL
  AND "requestFingerprint" ~ '^[0-9a-f]{64}$'
  AND NULLIF("workloadIssuer", '') IS NOT NULL
  AND NULLIF("workloadSubject", '') IS NOT NULL
  AND NULLIF("jwtId", '') IS NOT NULL
  AND (
    ("status" = 'REQUESTED' AND "completedAt" IS NULL AND "responseStatus" IS NULL AND "errorCode" IS NULL)
    OR ("status" = 'SUCCEEDED' AND "completedAt" IS NOT NULL AND "policyVersion" > 0
      AND NULLIF("remotePolicyId", '') IS NOT NULL AND "responseStatus" = 200 AND "responsePayload" IS NOT NULL)
    OR ("status" = 'FAILED' AND "completedAt" IS NOT NULL AND NULLIF("errorCode", '') IS NOT NULL)
  )
);
