import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export class MemberIdentityLinkError extends Error {
  constructor(readonly code: string, readonly status: 403 | 404 | 409 = 409) {
    super(code);
    this.name = "MemberIdentityLinkError";
  }
}

export async function linkApymMemberIdentity(input: {
  gymId: string; userId: string; memberId: string; authUserId: string;
  database?: PrismaClient; now?: Date;
}) {
  const database = input.database ?? prisma;
  const now = input.now ?? new Date();
  const authUserId = input.authUserId.toLowerCase();
  return database.$transaction(async (tx) => {
    const [tenantLink, member, actorIdentity] = await Promise.all([
      tx.apymGymTenantLink.findFirst({ where: { gymId: input.gymId, status: "ACTIVE", revokedAt: null }, select: { tenantId: true } }),
      tx.member.findFirst({ where: { id: input.memberId, gymId: input.gymId, status: "ACTIVE", deletedAt: null }, select: { id: true } }),
      tx.apymAdminIdentityLink.findFirst({ where: { gymId: input.gymId, userId: input.userId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } }),
    ]);
    if (!tenantLink) throw new MemberIdentityLinkError("tenant_link_required");
    if (!member) throw new MemberIdentityLinkError("member_unavailable", 404);
    if (!actorIdentity) throw new MemberIdentityLinkError("active_admin_identity_link_required", 403);

    const [conflict, existing] = await Promise.all([
      tx.apymMemberIdentityLink.findFirst({
        where: { tenantId: tenantLink.tenantId, status: "ACTIVE", revokedAt: null, OR: [
          { memberId: input.memberId }, { authUserId },
        ] },
      }),
      tx.apymMemberIdentityLink.findFirst({
        where: { tenantId: tenantLink.tenantId, memberId: input.memberId },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    if (conflict && (conflict.memberId !== input.memberId || conflict.authUserId !== authUserId)) {
      throw new MemberIdentityLinkError("member_identity_link_conflict");
    }
    if (conflict) return { link: conflict, duplicate: true };
    const version = (existing?.version ?? 0) + 1;
    const link = existing
      ? await tx.apymMemberIdentityLink.update({ where: { id: existing.id }, data: {
          authUserId, status: "ACTIVE", version, createdById: input.userId,
          revokedById: null, revokedAt: null, verifiedAt: now,
        } })
      : await tx.apymMemberIdentityLink.create({ data: {
          gymId: input.gymId, tenantId: tenantLink.tenantId, memberId: input.memberId,
          authUserId, status: "ACTIVE", version, createdById: input.userId, verifiedAt: now,
        } });
    const sourceEventId = randomUUID();
    const payload = { sourceEventId, identityType: "member", gymkhanaIdentityId: input.memberId, authUserId, sourceVersion: version, status: "active" };
    await tx.apymIntegrationOutbox.create({ data: {
      sourceEventId, tenantId: tenantLink.tenantId, gymId: input.gymId,
      memberId: input.memberId, memberAuthUserId: authUserId,
      actorUserId: input.userId, actorAuthUserId: actorIdentity.authUserId,
      eventType: "identity.link.changed", sourceType: "identity_link",
      sourceId: "member:" + input.memberId, sourceVersion: version, payload,
    } });
    await tx.apymIdentityLinkAudit.create({ data: {
      gymId: input.gymId, tenantId: tenantLink.tenantId, memberId: input.memberId,
      authUserId, action: "MEMBER_LINKED", actorUserId: input.userId, details: { version, sourceEventId },
    } });
    await tx.auditLog.create({ data: {
      gymId: input.gymId, userId: input.userId, action: "apym_member_identity_linked",
      entityType: "ApymMemberIdentityLink", entityId: link.id,
      details: { memberId: input.memberId, version, sourceEventId },
    } });
    return { link, duplicate: false };
  }, { isolationLevel: "Serializable" });
}

export async function revokeApymMemberIdentity(input: {
  gymId: string; userId: string; memberId: string; database?: PrismaClient; now?: Date;
}) {
  const database = input.database ?? prisma;
  const now = input.now ?? new Date();
  return database.$transaction(async (tx) => {
    const [tenantLink, actorIdentity, link] = await Promise.all([
      tx.apymGymTenantLink.findFirst({ where: { gymId: input.gymId, status: "ACTIVE", revokedAt: null }, select: { tenantId: true } }),
      tx.apymAdminIdentityLink.findFirst({ where: { gymId: input.gymId, userId: input.userId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } }),
      tx.apymMemberIdentityLink.findFirst({ where: { gymId: input.gymId, memberId: input.memberId, status: "ACTIVE", revokedAt: null } }),
    ]);
    if (!tenantLink) throw new MemberIdentityLinkError("tenant_link_required");
    if (!actorIdentity) throw new MemberIdentityLinkError("active_admin_identity_link_required", 403);
    if (!link || link.tenantId !== tenantLink.tenantId) return { revoked: false };
    const version = link.version + 1;
    const updated = await tx.apymMemberIdentityLink.update({ where: { id: link.id }, data: {
      status: "REVOKED", version, revokedAt: now, revokedById: input.userId,
    } });
    const sourceEventId = randomUUID();
    const payload = { sourceEventId, identityType: "member", gymkhanaIdentityId: input.memberId, authUserId: link.authUserId, sourceVersion: version, status: "revoked" };
    await tx.apymIntegrationOutbox.create({ data: {
      sourceEventId, tenantId: link.tenantId, gymId: input.gymId,
      memberId: input.memberId, memberAuthUserId: link.authUserId,
      actorUserId: input.userId, actorAuthUserId: actorIdentity.authUserId,
      eventType: "identity.link.changed", sourceType: "identity_link",
      sourceId: "member:" + input.memberId, sourceVersion: version, payload,
    } });
    await tx.apymIdentityLinkAudit.create({ data: {
      gymId: input.gymId, tenantId: link.tenantId, memberId: input.memberId,
      authUserId: link.authUserId, action: "MEMBER_REVOKED", actorUserId: input.userId, details: { version, sourceEventId },
    } });
    await tx.auditLog.create({ data: {
      gymId: input.gymId, userId: input.userId, action: "apym_member_identity_revoked",
      entityType: "ApymMemberIdentityLink", entityId: updated.id,
      details: { memberId: input.memberId, version, sourceEventId },
    } });
    return { revoked: true, version, duplicate: false };
  }, { isolationLevel: "Serializable" });
}
