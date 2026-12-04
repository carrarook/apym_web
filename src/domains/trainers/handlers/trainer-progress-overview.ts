import type { PrismaClient } from "@prisma/client";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";

export class TrainerProgressOverviewError extends Error {
  constructor(readonly code: string, readonly status: 403 | 404 | 409) {
    super(code);
    this.name = "TrainerProgressOverviewError";
  }
}

/** Returns only the member identity needed to label the delegated progress screen. */
export async function getTrainerProgressOverview(input: {
  context: GymAuthorizationContext;
  memberId: string;
  database?: PrismaClient;
  now?: Date;
}) {
  const { context } = input;
  if (!context.userActive || context.gymStaffRole !== "TRAINER"
    || !hasPermission(context, "canViewAssignedMembers")) {
    throw new TrainerProgressOverviewError("forbidden", 403);
  }

  const database = input.database ?? prisma;
  const now = input.now ?? new Date();
  return database.$transaction(async (tx) => {
    const member = await tx.member.findFirst({
      where: { id: input.memberId, gymId: context.gymId, status: "ACTIVE", deletedAt: null },
      select: { id: true, name: true },
    });
    if (!member) throw new TrainerProgressOverviewError("delegation_required", 404);

    const [trainer, assignment, delegation, tenant] = await Promise.all([
      tx.user.findFirst({ where: { id: context.userId, isActive: true }, select: { id: true } }),
      tx.gymStaffAssignment.findFirst({
        where: { userId: context.userId, accountId: context.accountId, gymId: context.gymId, role: "TRAINER", isActive: true },
        select: { id: true },
      }),
      tx.trainerClient.findFirst({
        where: {
          trainerId: context.userId,
          memberId: member.id,
          gymId: context.gymId,
          isActive: true,
          startDate: { lte: now },
          endDate: { gt: now },
        },
        select: { id: true },
      }),
      tx.apymGymTenantLink.findFirst({
        where: { gymId: context.gymId, status: "ACTIVE", revokedAt: null },
        select: { tenantId: true },
      }),
    ]);
    if (!trainer || !assignment || !delegation) {
      throw new TrainerProgressOverviewError("delegation_required", 404);
    }
    if (!tenant) throw new TrainerProgressOverviewError("apym_identity_mapping_required", 409);

    const [trainerIdentity, memberIdentity] = await Promise.all([
      tx.apymTrainerIdentityLink.findFirst({
        where: {
          gymId: context.gymId,
          tenantId: tenant.tenantId,
          trainerUserId: context.userId,
          status: "ACTIVE",
          revokedAt: null,
        },
        select: { id: true },
      }),
      tx.apymMemberIdentityLink.findFirst({
        where: {
          gymId: context.gymId,
          tenantId: tenant.tenantId,
          memberId: member.id,
          status: "ACTIVE",
          revokedAt: null,
        },
        select: { id: true },
      }),
    ]);
    if (!trainerIdentity || !memberIdentity) {
      throw new TrainerProgressOverviewError("apym_identity_mapping_required", 409);
    }

    return { id: member.id, name: member.name };
  });
}
