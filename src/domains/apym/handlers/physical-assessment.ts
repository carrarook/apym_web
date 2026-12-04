import { createHash } from "node:crypto";
import type { PhysicalAssessmentMetric as PrismaPhysicalAssessmentMetric, PrismaClient } from "@prisma/client";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import { hasPermission } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import type { PhysicalAssessmentInput } from "@/lib/apym/physical-assessment-contract";

export class PhysicalAssessmentError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 | 422 | 503) {
    super(code);
    this.name = "PhysicalAssessmentError";
  }
}

const include = { Measurements: { orderBy: { metric: "asc" as const } }, Trainer: { select: { id: true, name: true } } };

function fingerprint(input: PhysicalAssessmentInput): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function isActiveDelegation(value: { startDate: Date; endDate: Date | null; isActive: boolean } | null, now: Date): boolean {
  return Boolean(value && value.isActive && value.startDate <= now && value.endDate && value.endDate > now);
}

function canReadAssessment(context: GymAuthorizationContext): boolean {
  return hasPermission(context, "canEditMembers") || hasPermission(context, "canViewAssignedMembers");
}

export async function listPhysicalAssessments(input: {
  context: GymAuthorizationContext;
  memberId: string;
  database?: PrismaClient;
}) {
  const database = input.database ?? prisma;
  if (!canReadAssessment(input.context)) throw new PhysicalAssessmentError("forbidden", 403);
  if (!hasPermission(input.context, "canEditMembers")) {
    const now = new Date();
    const [member, staff, assignment, tenant] = await Promise.all([
      database.member.findFirst({
        where: { id: input.memberId, gymId: input.context.gymId, status: "ACTIVE", deletedAt: null },
        select: { id: true },
      }),
      database.gymStaffAssignment.findFirst({
        where: {
          userId: input.context.userId,
          accountId: input.context.accountId,
          gymId: input.context.gymId,
          role: "TRAINER",
          isActive: true,
        },
        select: { id: true },
      }),
      database.trainerClient.findFirst({
        where: {
          gymId: input.context.gymId,
          memberId: input.memberId,
          trainerId: input.context.userId,
          isActive: true,
          startDate: { lte: now },
          endDate: { gt: now },
          Member: { status: "ACTIVE", deletedAt: null },
        },
        select: { id: true },
      }),
      database.apymGymTenantLink.findFirst({
        where: { gymId: input.context.gymId, status: "ACTIVE", revokedAt: null },
        select: { tenantId: true },
      }),
    ]);
    if (!member || !staff || !assignment) throw new PhysicalAssessmentError("forbidden", 403);
    if (!tenant) throw new PhysicalAssessmentError("apym_identity_mapping_required", 409);
    const [trainerIdentity, memberIdentity] = await Promise.all([
      database.apymTrainerIdentityLink.findFirst({
        where: {
          gymId: input.context.gymId,
          tenantId: tenant.tenantId,
          trainerUserId: input.context.userId,
          status: "ACTIVE",
          revokedAt: null,
        },
        select: { id: true },
      }),
      database.apymMemberIdentityLink.findFirst({
        where: {
          gymId: input.context.gymId,
          tenantId: tenant.tenantId,
          memberId: input.memberId,
          status: "ACTIVE",
          revokedAt: null,
        },
        select: { id: true },
      }),
    ]);
    if (!trainerIdentity || !memberIdentity) {
      throw new PhysicalAssessmentError("apym_identity_mapping_required", 409);
    }
  }
  return database.memberPhysicalAssessment.findMany({
    where: { gymId: input.context.gymId, memberId: input.memberId },
    orderBy: [{ assessedAt: "desc" }, { version: "desc" }],
    take: 100,
    include,
  });
}

export async function recordPhysicalAssessment(input: {
  context: GymAuthorizationContext;
  memberId: string;
  actorUserId: string;
  assessment: PhysicalAssessmentInput;
  database?: PrismaClient;
  now?: Date;
}) {
  const database = input.database ?? prisma;
  const { context, assessment } = input;
  if (!hasPermission(context, "canPrescribeWorkouts") || context.userId !== input.actorUserId) {
    throw new PhysicalAssessmentError("forbidden", 403);
  }
  const requestHash = fingerprint(assessment);
  const now = input.now ?? new Date();

  try {
    return await database.$transaction(async (tx) => {
      const [member, trainer, staff, delegation, tenantLink] = await Promise.all([
        tx.member.findFirst({ where: { id: input.memberId, gymId: context.gymId, status: "ACTIVE", deletedAt: null }, select: { id: true } }),
        tx.user.findFirst({ where: { id: input.actorUserId, isActive: true }, select: { id: true } }),
        tx.gymStaffAssignment.findFirst({ where: { userId: input.actorUserId, accountId: context.accountId, gymId: context.gymId, role: "TRAINER", isActive: true }, select: { id: true } }),
        tx.trainerClient.findFirst({ where: { trainerId: input.actorUserId, memberId: input.memberId, gymId: context.gymId, isActive: true }, select: { startDate: true, endDate: true, isActive: true } }),
        tx.apymGymTenantLink.findFirst({ where: { gymId: context.gymId, status: "ACTIVE", revokedAt: null }, select: { tenantId: true } }),
      ]);
      if (!member) throw new PhysicalAssessmentError("member_not_found", 404);
      if (!trainer || !staff || !isActiveDelegation(delegation, now)) throw new PhysicalAssessmentError("active_expiring_trainer_delegation_required", 403);
      if (!tenantLink) throw new PhysicalAssessmentError("apym_tenant_link_required", 409);

      const [trainerIdentity, memberIdentity] = await Promise.all([
        tx.apymTrainerIdentityLink.findFirst({ where: { tenantId: tenantLink.tenantId, gymId: context.gymId, trainerUserId: input.actorUserId, status: "ACTIVE", revokedAt: null, Trainer: { isActive: true } }, select: { authUserId: true } }),
        tx.apymMemberIdentityLink.findFirst({ where: { tenantId: tenantLink.tenantId, gymId: context.gymId, memberId: input.memberId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } }),
      ]);
      if (!trainerIdentity || !memberIdentity) throw new PhysicalAssessmentError("apym_identity_links_required", 409);

      // Idempotency must not outlive authorization: a replay is still a read of
      // the prior assessment and therefore requires current delegation/identity.
      const existing = await tx.memberPhysicalAssessment.findUnique({
        where: { sourceEventId: assessment.sourceEventId }, include,
      });
      if (existing) {
        if (existing.gymId !== context.gymId || existing.memberId !== input.memberId || existing.requestHash !== requestHash) {
          throw new PhysicalAssessmentError("idempotency_key_conflict", 409);
        }
        return { assessment: existing, duplicate: true };
      }

      const latest = await tx.memberPhysicalAssessment.findFirst({
        where: { gymId: context.gymId, memberId: input.memberId }, orderBy: { version: "desc" }, select: { version: true },
      });
      const version = (latest?.version ?? 0) + 1;
      const assessmentRow = await tx.memberPhysicalAssessment.create({
        data: {
          gymId: context.gymId,
          memberId: input.memberId,
          trainerUserId: input.actorUserId,
          sourceEventId: assessment.sourceEventId,
          version,
          assessedAt: new Date(assessment.assessedAt),
          notes: assessment.notes,
          requestHash,
          Measurements: { create: assessment.measurements.map((item) => ({
            metric: item.metric.toUpperCase() as PrismaPhysicalAssessmentMetric,
            value: item.value,
            unit: item.unit,
          })) },
        }, include,
      });
      const payload = {
        sourceEventId: assessment.sourceEventId,
        sourceAssessmentId: assessmentRow.id,
        gymkhanaMemberId: input.memberId,
        sourceVersion: version,
        assessedAt: assessment.assessedAt,
        notes: assessment.notes,
        measurements: assessment.measurements,
      };
      await tx.apymIntegrationOutbox.create({
        data: {
          sourceEventId: assessment.sourceEventId,
          tenantId: tenantLink.tenantId,
          gymId: context.gymId,
          memberId: input.memberId,
          memberAuthUserId: memberIdentity.authUserId,
          actorUserId: input.actorUserId,
          actorAuthUserId: trainerIdentity.authUserId,
          eventType: "assessment.created",
          sourceType: "physical_assessment",
          sourceId: assessmentRow.id,
          sourceVersion: version,
          payload,
        },
      });
      await tx.auditLog.create({ data: {
        gymId: context.gymId, userId: input.actorUserId,
        action: "physical_assessment_recorded", entityType: "MemberPhysicalAssessment",
        entityId: assessmentRow.id,
        details: { memberId: input.memberId, version, sourceEventId: assessment.sourceEventId },
      } });
      return { assessment: assessmentRow, duplicate: false };
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (error instanceof PhysicalAssessmentError) throw error;
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      const existing = await database.memberPhysicalAssessment.findUnique({ where: { sourceEventId: assessment.sourceEventId }, include });
      if (existing && existing.gymId === context.gymId && existing.memberId === input.memberId && existing.requestHash === requestHash) {
        return { assessment: existing, duplicate: true };
      }
      throw new PhysicalAssessmentError("idempotency_key_conflict", 409);
    }
    if (error && typeof error === "object" && "code" in error && error.code === "P2034") {
      throw new PhysicalAssessmentError("assessment_concurrency_conflict_retry", 409);
    }
    throw error;
  }
}
