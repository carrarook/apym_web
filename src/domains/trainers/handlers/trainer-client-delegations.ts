import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { enqueueApymWorkoutDelegation } from "@/lib/apym/workout-delegation-sync";
import { canGrantTrainerClient, canRevokeTrainerClient } from "@/lib/security/trainer-client-management";
import { hasActiveTrainerDelegation } from "@/lib/security/trainer-delegation";
import type { GymAuthorizationContext } from "@/lib/rbac/types";

export async function grantTrainerClient(input: {
  context: GymAuthorizationContext;
  actorUserId: string;
  trainerId: string;
  memberId: string;
  startDate: Date;
  endDate: Date;
  idempotencyKey: string;
  database?: PrismaClient;
}) {
  const database = input.database ?? prisma;
  if (!canGrantTrainerClient(input.context)) throw new Error("forbidden");

  return database.$transaction(async (tx) => {
    const gym = await tx.gym.findFirst({
      where: { id: input.context.gymId, accountId: input.context.accountId },
      select: { id: true },
    });
    if (!gym) return null;
    const [trainer, staff, member, existing] = await Promise.all([
      tx.user.findFirst({ where: { id: input.trainerId, isActive: true, isTrainer: true }, select: { id: true } }),
      tx.gymStaffAssignment.findFirst({ where: { userId: input.trainerId, gymId: input.context.gymId, accountId: input.context.accountId, role: "TRAINER", isActive: true }, select: { id: true } }),
      tx.member.findFirst({ where: { id: input.memberId, gymId: input.context.gymId, status: "ACTIVE", deletedAt: null }, select: { id: true } }),
      tx.trainerClient.findUnique({ where: { trainerId_memberId: { trainerId: input.trainerId, memberId: input.memberId } }, select: { id: true, gymId: true } }),
    ]);
    if (!trainer || !staff) throw new Error("trainer_not_active_in_gym");
    if (!member) throw new Error("member_not_found");
    if (existing && existing.gymId !== input.context.gymId) throw new Error("trainer_client_other_gym_conflict");

    const linked = await tx.apymGymTenantLink.findFirst({
      where: { gymId: input.context.gymId, status: "ACTIVE", revokedAt: null },
      select: { tenantId: true },
    });
    if (!linked) throw new Error("apym_tenant_link_required");
    const row = await tx.trainerClient.upsert({
      where: { trainerId_memberId: { trainerId: input.trainerId, memberId: input.memberId } },
      create: { gymId: input.context.gymId, trainerId: input.trainerId, memberId: input.memberId, startDate: input.startDate, endDate: input.endDate, isActive: true },
      update: { gymId: input.context.gymId, startDate: input.startDate, endDate: input.endDate, isActive: true },
    });
    await enqueueApymWorkoutDelegation(tx, {
      tenantId: linked.tenantId, gymId: input.context.gymId, trainerClientId: row.id,
      actorUserId: input.actorUserId, idempotencyKey: input.idempotencyKey,
    });
    await tx.auditLog.create({
      data: {
        gymId: input.context.gymId, userId: input.actorUserId,
        action: "trainer_client_granted", entityType: "TrainerClient", entityId: row.id,
        details: {
          tenantId: linked.tenantId, trainerId: row.trainerId, memberId: row.memberId,
          startDate: input.startDate.toISOString(), endDate: input.endDate.toISOString(),
        },
      },
    });
    return row;
  });
}

export async function revokeTrainerClient(input: {
  context: GymAuthorizationContext;
  actorUserId: string;
  trainerClientId: string;
  idempotencyKey: string;
  database?: PrismaClient;
  now?: Date;
}) {
  const database = input.database ?? prisma;
  return database.$transaction(async (tx) => {
    const assignment = await tx.trainerClient.findFirst({
      where: { id: input.trainerClientId, gymId: input.context.gymId },
      select: { id: true, trainerId: true, memberId: true, isActive: true },
    });
    if (!assignment) return { notFound: true as const };
    if (!canRevokeTrainerClient(input.context, assignment)) return { forbidden: true as const };
    if (!assignment.isActive) return { alreadyRevoked: true as const, id: assignment.id };
    if (input.context.userId === assignment.trainerId && !(await hasActiveTrainerDelegation({
      trainerId: assignment.trainerId,
      memberId: assignment.memberId,
      gymId: input.context.gymId,
      now: input.now,
    }))) return { forbidden: true as const };

    const linked = await tx.apymGymTenantLink.findFirst({
      where: { gymId: input.context.gymId, status: "ACTIVE", revokedAt: null },
      select: { tenantId: true },
    });
    if (!linked) throw new Error("apym_tenant_link_required");
    const revokedAt = input.now ?? new Date();
    const row = await tx.trainerClient.update({
      where: { id: assignment.id },
      data: { isActive: false },
    });
    await enqueueApymWorkoutDelegation(tx, {
      tenantId: linked.tenantId, gymId: input.context.gymId, trainerClientId: row.id,
      actorUserId: input.actorUserId, idempotencyKey: input.idempotencyKey, revokedAt,
    });
    await tx.auditLog.create({
      data: {
        gymId: input.context.gymId, userId: input.actorUserId,
        action: "trainer_client_revoked", entityType: "TrainerClient", entityId: row.id,
        details: { tenantId: linked.tenantId, trainerId: row.trainerId, memberId: row.memberId, revokedAt: revokedAt.toISOString() },
      },
    });
    return { revoked: true as const, id: row.id };
  });
}
