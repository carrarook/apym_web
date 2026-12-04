import { prisma } from "@/lib/prisma";

export async function linkApymTenant(input: { gymId: string; accountId: string; userId: string; tenantId: string }) {
  return prisma.$transaction(async (tx) => {
    const [gymOwner, existingGymLink, existingTenantLink] = await Promise.all([
      tx.gym.findFirst({ where: { id: input.gymId, accountId: input.accountId }, select: { id: true } }),
      tx.apymGymTenantLink.findUnique({ where: { gymId: input.gymId } }),
      tx.apymGymTenantLink.findUnique({ where: { tenantId: input.tenantId } }),
    ]);
    if (!gymOwner) return { conflict: true as const };
    if (existingTenantLink && existingTenantLink.gymId !== input.gymId) return { conflict: true as const };
    if (existingGymLink?.status === "ACTIVE" && existingGymLink.tenantId !== input.tenantId) return { conflict: true as const };
    if (existingGymLink?.status === "ACTIVE" && existingGymLink.tenantId === input.tenantId) {
      return { conflict: false as const, link: existingGymLink };
    }

    const previousTenantId = existingGymLink?.tenantId ?? null;
    const link = existingGymLink
      ? await tx.apymGymTenantLink.update({
          where: { id: existingGymLink.id },
          data: { tenantId: input.tenantId, status: "ACTIVE", revokedAt: null, revokedById: null, createdById: input.userId, verifiedAt: new Date() },
        })
      : await tx.apymGymTenantLink.create({
          data: { gymId: input.gymId, tenantId: input.tenantId, status: "ACTIVE", createdById: input.userId, verifiedAt: new Date() },
        });
    await tx.apymIdentityLinkAudit.create({
      data: { gymId: input.gymId, tenantId: input.tenantId, action: "TENANT_LINKED", actorUserId: input.userId, details: { previousTenantId } },
    });
    return { conflict: false as const, link };
  });
}

export async function revokeApymTenantLink(input: { gymId: string; userId: string }) {
  return prisma.$transaction(async (tx) => {
    const link = await tx.apymGymTenantLink.findFirst({ where: { gymId: input.gymId, status: "ACTIVE", revokedAt: null } });
    if (!link) return false;
    const now = new Date();
    await tx.apymGymTenantLink.update({ where: { id: link.id }, data: { status: "REVOKED", revokedAt: now, revokedById: input.userId } });
    const memberLinks = await tx.apymMemberIdentityLink.findMany({
      where: { tenantId: link.tenantId, gymId: input.gymId, status: "ACTIVE", revokedAt: null },
      select: { memberId: true, authUserId: true },
    });
    await tx.apymMemberIdentityLink.updateMany({
      where: { tenantId: link.tenantId, gymId: input.gymId, status: "ACTIVE" },
      data: { status: "REVOKED", revokedAt: now, revokedById: input.userId },
    });
    await tx.apymIdentityLinkAudit.create({
      data: { gymId: input.gymId, tenantId: link.tenantId, action: "TENANT_REVOKED", actorUserId: input.userId },
    });
    await tx.apymIdentityLinkAudit.createMany({
      data: memberLinks.map(({ memberId, authUserId }) => ({
        gymId: input.gymId, tenantId: link.tenantId, memberId, authUserId,
        action: "MEMBER_REVOKED" as const, actorUserId: input.userId, details: { reason: "tenant_link_revoked" },
      })),
    });
    return true;
  });
}
