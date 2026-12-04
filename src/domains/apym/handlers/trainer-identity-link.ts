import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import { prisma } from "@/lib/prisma";

export class TrainerIdentityLinkError extends Error {
  constructor(readonly code: string, readonly status: 403 | 404 | 409 | 503 = 409) {
    super(code);
    this.name = "TrainerIdentityLinkError";
  }
}

function assertAdmin(context: GymAuthorizationContext): void {
  if (!context.userActive || (context.accountMemberRole !== "OWNER" && context.accountMemberRole !== "ADMIN")) {
    throw new TrainerIdentityLinkError("admin_membership_required", 403);
  }
}

function toResponse(link: { id: string; gymId: string; tenantId: string; trainerUserId: string; authUserId: string; status: string; version: number }) {
  return { id: link.id, gymId: link.gymId, tenantId: link.tenantId, trainerUserId: link.trainerUserId, authUserId: link.authUserId, status: link.status, version: link.version };
}

export async function linkApymTrainerIdentity(input: {
  context: GymAuthorizationContext;
  trainerUserId: string;
  authUserId: string;
  database?: PrismaClient;
  now?: Date;
}) {
  assertAdmin(input.context);
  const database = input.database ?? prisma;
  const now = input.now ?? new Date();
  const authUserId = input.authUserId.toLowerCase();

  try {
    return await database.$transaction(async (tx) => {
      const [gym, tenantLink, trainer, staff, actorIdentity] = await Promise.all([
        tx.gym.findFirst({ where: { id: input.context.gymId, accountId: input.context.accountId }, select: { id: true } }),
        tx.apymGymTenantLink.findFirst({ where: { gymId: input.context.gymId, status: "ACTIVE", revokedAt: null }, select: { tenantId: true } }),
        tx.user.findFirst({ where: { id: input.trainerUserId, isActive: true }, select: { id: true } }),
        tx.gymStaffAssignment.findFirst({ where: { userId: input.trainerUserId, accountId: input.context.accountId, gymId: input.context.gymId, role: "TRAINER", isActive: true }, select: { id: true } }),
        tx.apymAdminIdentityLink.findFirst({ where: { gymId: input.context.gymId, userId: input.context.userId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } }),
      ]);
      if (!gym) throw new TrainerIdentityLinkError("trainer_gym_unavailable", 404);
      if (!tenantLink) throw new TrainerIdentityLinkError("apym_tenant_link_required");
      if (!trainer || !staff) throw new TrainerIdentityLinkError("active_trainer_required", 404);
      if (!actorIdentity) throw new TrainerIdentityLinkError("active_admin_identity_link_required");

      const [existing, authConflict] = await Promise.all([
        tx.apymTrainerIdentityLink.findUnique({ where: { tenantId_trainerUserId: { tenantId: tenantLink.tenantId, trainerUserId: input.trainerUserId } } }),
        tx.apymTrainerIdentityLink.findFirst({ where: { tenantId: tenantLink.tenantId, authUserId, status: "ACTIVE", revokedAt: null, trainerUserId: { not: input.trainerUserId } }, select: { id: true } }),
      ]);
      if (authConflict) throw new TrainerIdentityLinkError("trainer_identity_link_conflict");
      if (existing?.status === "ACTIVE" && existing.revokedAt === null && existing.authUserId === authUserId) {
        return { ...toResponse(existing), duplicate: true };
      }

      const version = (existing?.version ?? 0) + 1;
      const link = existing
        ? await tx.apymTrainerIdentityLink.update({ where: { id: existing.id }, data: {
            authUserId, status: "ACTIVE", version, createdById: input.context.userId,
            revokedById: null, revokedAt: null, verifiedAt: now,
          } })
        : await tx.apymTrainerIdentityLink.create({ data: {
            gymId: input.context.gymId, tenantId: tenantLink.tenantId, trainerUserId: input.trainerUserId,
            authUserId, status: "ACTIVE", version, createdById: input.context.userId, verifiedAt: now,
          } });
      const sourceEventId = randomUUID();
      const payload = { sourceEventId, identityType: "trainer", gymkhanaIdentityId: input.trainerUserId, authUserId, sourceVersion: version, status: "active" };
      await tx.apymIntegrationOutbox.create({ data: {
        sourceEventId, tenantId: tenantLink.tenantId, gymId: input.context.gymId,
        memberId: input.trainerUserId, memberAuthUserId: authUserId,
        actorUserId: input.context.userId, actorAuthUserId: actorIdentity.authUserId,
        eventType: "identity.link.changed", sourceType: "identity_link",
        sourceId: "trainer:" + input.trainerUserId, sourceVersion: version, payload,
      } });
      await tx.apymIdentityLinkAudit.create({ data: {
        gymId: input.context.gymId, tenantId: tenantLink.tenantId, trainerUserId: input.trainerUserId,
        authUserId, action: "TRAINER_LINKED", actorUserId: input.context.userId,
        details: { version, sourceEventId },
      } });
      await tx.auditLog.create({ data: {
        gymId: input.context.gymId, userId: input.context.userId, action: "apym_trainer_identity_linked",
        entityType: "ApymTrainerIdentityLink", entityId: link.id,
        details: { trainerUserId: input.trainerUserId, version, sourceEventId },
      } });
      return { ...toResponse(link), duplicate: false };
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (error instanceof TrainerIdentityLinkError) throw error;
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      throw new TrainerIdentityLinkError("trainer_identity_link_conflict", 409);
    }
    throw error;
  }
}

export async function revokeApymTrainerIdentity(input: {
  context: GymAuthorizationContext;
  trainerUserId: string;
  database?: PrismaClient;
  now?: Date;
}) {
  assertAdmin(input.context);
  const database = input.database ?? prisma;
  const now = input.now ?? new Date();
  return database.$transaction(async (tx) => {
    const tenantLink = await tx.apymGymTenantLink.findFirst({ where: { gymId: input.context.gymId, status: "ACTIVE", revokedAt: null }, select: { tenantId: true } });
    const actorIdentity = await tx.apymAdminIdentityLink.findFirst({ where: { gymId: input.context.gymId, userId: input.context.userId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } });
    const link = tenantLink ? await tx.apymTrainerIdentityLink.findUnique({ where: { tenantId_trainerUserId: { tenantId: tenantLink.tenantId, trainerUserId: input.trainerUserId } } }) : null;
    if (!tenantLink) throw new TrainerIdentityLinkError("apym_tenant_link_required");
    if (!actorIdentity) throw new TrainerIdentityLinkError("active_admin_identity_link_required");
    const current = link;
    if (!current || current.gymId !== input.context.gymId || current.status !== "ACTIVE" || current.revokedAt !== null) {
      return { revoked: false };
    }
    const version = current.version + 1;
    const updated = await tx.apymTrainerIdentityLink.update({ where: { id: current.id }, data: { status: "REVOKED", version, revokedAt: now, revokedById: input.context.userId } });
    const sourceEventId = randomUUID();
    const payload = { sourceEventId, identityType: "trainer", gymkhanaIdentityId: input.trainerUserId, authUserId: current.authUserId, sourceVersion: version, status: "revoked" };
    await tx.apymIntegrationOutbox.create({ data: {
      sourceEventId, tenantId: current.tenantId, gymId: input.context.gymId,
      memberId: input.trainerUserId, memberAuthUserId: current.authUserId,
      actorUserId: input.context.userId, actorAuthUserId: actorIdentity.authUserId,
      eventType: "identity.link.changed", sourceType: "identity_link",
      sourceId: "trainer:" + input.trainerUserId, sourceVersion: version, payload,
    } });
    await tx.apymIdentityLinkAudit.create({ data: {
      gymId: input.context.gymId, tenantId: current.tenantId, trainerUserId: input.trainerUserId,
      authUserId: current.authUserId, action: "TRAINER_REVOKED", actorUserId: input.context.userId,
      details: { version, sourceEventId },
    } });
    await tx.auditLog.create({ data: {
      gymId: input.context.gymId, userId: input.context.userId, action: "apym_trainer_identity_revoked",
      entityType: "ApymTrainerIdentityLink", entityId: updated.id,
      details: { trainerUserId: input.trainerUserId, version, sourceEventId },
    } });
    return { revoked: true, ...toResponse(updated), duplicate: false };
  }, { isolationLevel: "Serializable" });
}
