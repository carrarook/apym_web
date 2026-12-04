import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";

const DELEGATION_SCOPES = [
  "sessions:operations:review",
  "workouts:policy:approve",
  "workouts:policy:revoke",
  "workouts:publish",
] as const;

export class ApymDelegationSyncError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ApymDelegationSyncError";
  }
}

export type EnqueueApymDelegationInput = {
  tenantId: string;
  gymId: string;
  trainerClientId: string;
  actorUserId: string;
  idempotencyKey: string;
  revokedAt?: Date;
};

/**
 * Persist one immutable, monotonically versioned delegation batch in the caller's
 * Prisma transaction. Call this in the same transaction as every TrainerClient
 * grant, expiry change, reassignment, or revocation.
 */
export async function enqueueApymWorkoutDelegation(
  tx: Prisma.TransactionClient,
  input: EnqueueApymDelegationInput,
) {
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 255) {
    throw new ApymDelegationSyncError("invalid_idempotency_key");
  }

  const link = await tx.apymGymTenantLink.findFirst({
    where: { tenantId: input.tenantId, gymId: input.gymId, status: "ACTIVE", revokedAt: null },
    select: { id: true },
  });
  if (!link) throw new ApymDelegationSyncError("active_apym_tenant_link_required");

  const assignment = await tx.trainerClient.findFirst({
    where: { id: input.trainerClientId, gymId: input.gymId },
    select: { id: true, trainerId: true, memberId: true, startDate: true, endDate: true, isActive: true },
  });
  if (!assignment) throw new ApymDelegationSyncError("trainer_client_assignment_not_found");

  const prior = await tx.apymWorkoutDelegationSyncItem.findFirst({
    where: { tenantId: input.tenantId, sourceDelegationId: assignment.id },
    orderBy: { sourceVersion: "desc" },
  });
  const revoked = input.revokedAt ?? (!assignment.isActive ? new Date() : null);
  // Legacy local assignments with no emitted APYM projection fail closed at the API.
  // Revoking one does not need an APYM tombstone because no projected permission exists.
  if (revoked && !prior) return null;
  let trainerAuthUserId: string;
  let studentAuthUserId: string;
  let validFrom: Date;
  let expiresAt: Date;
  let scopes: Prisma.InputJsonValue;

  if (revoked) {
    if (!prior) throw new ApymDelegationSyncError("cannot_revoke_unprojected_delegation");
    trainerAuthUserId = prior.trainerAuthUserId;
    studentAuthUserId = prior.studentAuthUserId;
    validFrom = prior.validFrom;
    expiresAt = prior.expiresAt;
    scopes = prior.scopes as Prisma.InputJsonValue;
  } else {
    if (!assignment.isActive) throw new ApymDelegationSyncError("inactive_trainer_client_assignment");
    if (!assignment.endDate) throw new ApymDelegationSyncError("delegation_expiry_required");
    if (assignment.endDate <= assignment.startDate) throw new ApymDelegationSyncError("invalid_delegation_window");

    const [trainerLink, studentLink, trainer, activeStaff, activeMember] = await Promise.all([
      tx.apymTrainerIdentityLink.findFirst({
        where: { tenantId: input.tenantId, gymId: input.gymId, trainerUserId: assignment.trainerId, status: "ACTIVE", revokedAt: null },
        select: { authUserId: true },
      }),
      tx.apymMemberIdentityLink.findFirst({
        where: { tenantId: input.tenantId, gymId: input.gymId, memberId: assignment.memberId, status: "ACTIVE", revokedAt: null },
        select: { authUserId: true },
      }),
      tx.user.findFirst({ where: { id: assignment.trainerId, isActive: true }, select: { id: true } }),
      tx.gymStaffAssignment.findFirst({
        where: { userId: assignment.trainerId, gymId: input.gymId, isActive: true, role: "TRAINER" },
        select: { id: true },
      }),
      tx.member.findFirst({
        where: { id: assignment.memberId, gymId: input.gymId, status: "ACTIVE", deletedAt: null },
        select: { id: true },
      }),
    ]);
    if (!trainerLink || !studentLink || !trainer || !activeStaff || !activeMember) {
      throw new ApymDelegationSyncError("active_trainer_and_student_identity_links_required");
    }
    trainerAuthUserId = trainerLink.authUserId;
    studentAuthUserId = studentLink.authUserId;
    validFrom = assignment.startDate;
    expiresAt = assignment.endDate;
    scopes = [...DELEGATION_SCOPES];
  }

  const fingerprint = createHash("sha256").update(JSON.stringify({
    tenantId: input.tenantId,
    gymId: input.gymId,
    sourceDelegationId: assignment.id,
    trainerAuthUserId,
    studentAuthUserId,
    scopes,
    validFrom: validFrom.toISOString(),
    expiresAt: expiresAt.toISOString(),
    revokedAt: revoked?.toISOString() ?? null,
  })).digest();

  // Serialize both idempotency lookups and version allocation for a Gym tenant link.
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "gymkhana"."ApymGymTenantLink"
    WHERE "tenantId" = ${input.tenantId}::uuid AND "gymId" = ${input.gymId}::uuid
    FOR UPDATE
  `;

  const existing = await tx.apymWorkoutDelegationSyncBatch.findUnique({
    where: { tenantId_idempotencyKey: { tenantId: input.tenantId, idempotencyKey: input.idempotencyKey } },
    include: { Items: true },
  });
  if (existing) {
    if (Buffer.compare(existing.payloadHash, fingerprint) !== 0) throw new ApymDelegationSyncError("idempotency_key_conflict");
    return existing;
  }

  const cursor = await tx.apymWorkoutDelegationSyncCursor.upsert({
    where: { tenantId_gymId: { tenantId: input.tenantId, gymId: input.gymId } },
    create: { tenantId: input.tenantId, gymId: input.gymId, nextVersion: BigInt(2) },
    update: { nextVersion: { increment: BigInt(1) } },
    select: { nextVersion: true },
  });
  const version = cursor.nextVersion - BigInt(1);
  return tx.apymWorkoutDelegationSyncBatch.create({
    data: {
      tenantId: input.tenantId,
      gymId: input.gymId,
      version,
      actorUserId: input.actorUserId,
      idempotencyKey: input.idempotencyKey,
      payloadHash: fingerprint,
      Items: {
        create: {
          sourceDelegationId: assignment.id,
          sourceVersion: version,
          trainerAuthUserId,
          studentAuthUserId,
          scopes,
          validFrom,
          expiresAt,
          revokedAt: revoked,
        },
      },
    },
    include: { Items: true },
  });
}
