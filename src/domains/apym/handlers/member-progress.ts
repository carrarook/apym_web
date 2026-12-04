import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import { prisma } from "@/lib/prisma";
import { fetchApymProgress } from "@/lib/apym/gymkhana-s2s-client";

export class MemberProgressError extends Error {
  constructor(readonly code: string, readonly status: 403 | 409) {
    super(code);
    this.name = "MemberProgressError";
  }
}

export async function getMemberApymProgress(input: {
  context: GymAuthorizationContext;
  memberId: string;
  from?: string;
  to?: string;
  database?: PrismaClient;
  reader?: typeof fetchApymProgress;
  now?: Date;
}) {
  const database = input.database ?? prisma;
  const now = input.now ?? new Date();
  const identities = await database.$transaction(async (tx) => {
    const [member, trainer, staff, delegation, tenant] = await Promise.all([
      tx.member.findFirst({ where: { id: input.memberId, gymId: input.context.gymId, status: "ACTIVE", deletedAt: null }, select: { id: true } }),
      tx.user.findFirst({ where: { id: input.context.userId, isActive: true }, select: { id: true } }),
      tx.gymStaffAssignment.findFirst({ where: { userId: input.context.userId, accountId: input.context.accountId, gymId: input.context.gymId, role: "TRAINER", isActive: true }, select: { id: true } }),
      tx.trainerClient.findFirst({ where: { trainerId: input.context.userId, memberId: input.memberId, gymId: input.context.gymId, isActive: true, startDate: { lte: now }, endDate: { gt: now } }, select: { id: true } }),
      tx.apymGymTenantLink.findFirst({ where: { gymId: input.context.gymId, status: "ACTIVE", revokedAt: null }, select: { tenantId: true } }),
    ]);
    if (!member || !trainer || !staff || !delegation) return null;
    if (!tenant) return { unavailable: true as const };
    const [trainerLink, memberLink] = await Promise.all([
      tx.apymTrainerIdentityLink.findFirst({ where: { gymId: input.context.gymId, tenantId: tenant.tenantId, trainerUserId: input.context.userId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } }),
      tx.apymMemberIdentityLink.findFirst({ where: { gymId: input.context.gymId, tenantId: tenant.tenantId, memberId: input.memberId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } }),
    ]);
    if (!trainerLink || !memberLink) return { unavailable: true as const };
    return { tenantId: tenant.tenantId, trainerAuthUserId: trainerLink.authUserId, memberAuthUserId: memberLink.authUserId };
  });

  if (!identities) throw new MemberProgressError("delegation_required", 403);
  if ("unavailable" in identities) throw new MemberProgressError("apym_identity_mapping_required", 409);

  return (input.reader ?? fetchApymProgress)({
    authUserId: identities.trainerAuthUserId,
    gymkhanaUserId: input.context.userId,
    tenantId: identities.tenantId,
    gymId: input.context.gymId,
    memberAuthUserId: identities.memberAuthUserId,
    jwtId: randomUUID(),
    from: input.from,
    to: input.to,
  });
}
