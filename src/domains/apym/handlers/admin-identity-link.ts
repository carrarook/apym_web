import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export class AdminIdentityLinkError extends Error {
  constructor(readonly code: string, readonly status: 403 | 404 | 409 = 409) {
    super(code);
    this.name = "AdminIdentityLinkError";
  }
}

export async function linkApymAdminIdentity(input: {
  gymId: string; accountId: string; targetUserId: string; actorUserId: string; authUserId: string;
  database?: PrismaClient; now?: Date;
}) {
  if (input.targetUserId !== input.actorUserId) throw new AdminIdentityLinkError("admin_identity_self_link_required", 403);
  const database = input.database ?? prisma;
  const now = input.now ?? new Date();
  const authUserId = input.authUserId.toLowerCase();
  return database.$transaction(async (tx) => {
    const [gym, tenantLink, target] = await Promise.all([
      tx.gym.findFirst({ where: { id: input.gymId, accountId: input.accountId }, select: { id: true } }),
      tx.apymGymTenantLink.findFirst({ where: { gymId: input.gymId, status: "ACTIVE", revokedAt: null }, select: { tenantId: true } }),
      tx.user.findFirst({ where: { id: input.targetUserId, isActive: true }, select: { id: true } }),
    ]);
    if (!gym || !target) throw new AdminIdentityLinkError("admin_user_unavailable", 404);
    if (!tenantLink) throw new AdminIdentityLinkError("tenant_link_required");
    const [existing, conflict] = await Promise.all([
      tx.apymAdminIdentityLink.findFirst({ where: { tenantId: tenantLink.tenantId, userId: input.targetUserId }, orderBy: { createdAt: "desc" } }),
      tx.apymAdminIdentityLink.findFirst({ where: {
        tenantId: tenantLink.tenantId, authUserId, status: "ACTIVE", revokedAt: null,
        userId: { not: input.targetUserId },
      }, select: { id: true } }),
    ]);
    if (conflict) throw new AdminIdentityLinkError("admin_identity_link_conflict");
    if (existing?.status === "ACTIVE" && existing.revokedAt === null && existing.authUserId === authUserId) {
      return { error: null as null, link: existing, duplicate: true };
    }
    const version = (existing?.version ?? 0) + 1;
    const link = existing
      ? await tx.apymAdminIdentityLink.update({ where: { id: existing.id }, data: {
          authUserId, status: "ACTIVE", version, createdById: input.actorUserId,
          revokedById: null, revokedAt: null, verifiedAt: now,
        } })
      : await tx.apymAdminIdentityLink.create({ data: {
          gymId: input.gymId, tenantId: tenantLink.tenantId, userId: input.targetUserId,
          authUserId, status: "ACTIVE", version, createdById: input.actorUserId, verifiedAt: now,
        } });
    const sourceEventId = randomUUID();
    const payload = { sourceEventId, identityType: "admin", gymkhanaIdentityId: input.targetUserId, authUserId, sourceVersion: version, status: "active" };
    await tx.apymIntegrationOutbox.create({ data: {
      sourceEventId, tenantId: tenantLink.tenantId, gymId: input.gymId,
      memberId: input.targetUserId, memberAuthUserId: authUserId,
      actorUserId: input.actorUserId, actorAuthUserId: authUserId,
      eventType: "identity.link.changed", sourceType: "identity_link",
      sourceId: "admin:" + input.targetUserId, sourceVersion: version, payload,
    } });
    await tx.apymIdentityLinkAudit.create({ data: {
      gymId: input.gymId, tenantId: tenantLink.tenantId, adminUserId: input.targetUserId,
      authUserId, action: "ADMIN_LINKED", actorUserId: input.actorUserId, details: { version, sourceEventId },
    } });
    await tx.auditLog.create({ data: {
      gymId: input.gymId, userId: input.actorUserId, action: "apym_admin_identity_linked",
      entityType: "ApymAdminIdentityLink", entityId: link.id,
      details: { userId: input.targetUserId, version, sourceEventId },
    } });
    return { error: null as null, link, duplicate: false };
  }, { isolationLevel: "Serializable" });
}

export async function revokeApymAdminIdentity(input: {
  gymId: string; accountId: string; targetUserId: string; actorUserId: string;
  database?: PrismaClient; now?: Date;
}) {
  if (input.targetUserId !== input.actorUserId) throw new AdminIdentityLinkError("admin_identity_self_link_required", 403);
  const database = input.database ?? prisma;
  const now = input.now ?? new Date();
  return database.$transaction(async (tx) => {
    const [gym, tenantLink, link] = await Promise.all([
      tx.gym.findFirst({ where: { id: input.gymId, accountId: input.accountId }, select: { id: true } }),
      tx.apymGymTenantLink.findFirst({ where: { gymId: input.gymId, status: "ACTIVE", revokedAt: null }, select: { tenantId: true } }),
      tx.apymAdminIdentityLink.findFirst({ where: { gymId: input.gymId, userId: input.targetUserId, status: "ACTIVE", revokedAt: null } }),
    ]);
    if (!gym || !tenantLink) return false;
    if (!link || link.tenantId !== tenantLink.tenantId) return false;
    const version = link.version + 1;
    const updated = await tx.apymAdminIdentityLink.update({ where: { id: link.id }, data: {
      status: "REVOKED", version, revokedAt: now, revokedById: input.actorUserId,
    } });
    const sourceEventId = randomUUID();
    const payload = { sourceEventId, identityType: "admin", gymkhanaIdentityId: input.targetUserId, authUserId: link.authUserId, sourceVersion: version, status: "revoked" };
    await tx.apymIntegrationOutbox.create({ data: {
      sourceEventId, tenantId: link.tenantId, gymId: input.gymId,
      memberId: input.targetUserId, memberAuthUserId: link.authUserId,
      actorUserId: input.actorUserId, actorAuthUserId: link.authUserId,
      eventType: "identity.link.changed", sourceType: "identity_link",
      sourceId: "admin:" + input.targetUserId, sourceVersion: version, payload,
    } });
    await tx.apymIdentityLinkAudit.create({ data: {
      gymId: input.gymId, tenantId: link.tenantId, adminUserId: input.targetUserId,
      authUserId: link.authUserId, action: "ADMIN_REVOKED", actorUserId: input.actorUserId,
      details: { version, sourceEventId },
    } });
    await tx.auditLog.create({ data: {
      gymId: input.gymId, userId: input.actorUserId, action: "apym_admin_identity_revoked",
      entityType: "ApymAdminIdentityLink", entityId: updated.id,
      details: { userId: input.targetUserId, version, sourceEventId },
    } });
    return true;
  }, { isolationLevel: "Serializable" });
}
