import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import { hasPermission } from "@/lib/permissions";
import { hasActiveTrainerDelegation } from "@/lib/security/trainer-delegation";
import { prisma } from "@/lib/prisma";
import { buildApymWorkoutPrescriptionSnapshot } from "@/lib/apym/workout-prescription-contract";
import { ApymFeePolicyForwardError, fetchApymExerciseCatalog, publishApymWorkoutPrescription } from "@/lib/apym/gymkhana-s2s-client";

export class ApymWorkoutPrescriptionError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 | 422 | 502 | 503) {
    super(code);
    this.name = "ApymWorkoutPrescriptionError";
  }
}

export type WorkoutPrescriptionExerciseInput = {
  apymExerciseId?: string | null;
  exerciseName: string;
  estimatedMinutesPerSet?: number | null;
  restTime?: number | null;
  notes?: string | null;
  sets: Array<{ repetitions: number }>;
};

export type WorkoutPrescriptionInput = {
  memberId: string;
  trainerUserId: string;
  name: string;
  description?: string | null;
  exercises: WorkoutPrescriptionExerciseInput[];
};

const versionInclude = {
  Exercises: { orderBy: { position: "asc" as const }, include: { Sets: { orderBy: { setIndex: "asc" as const } } } },
};

function canManageDraft(context: GymAuthorizationContext, trainerUserId: string): boolean {
  if (hasPermission(context, "canEditMembers")) return true;
  return hasPermission(context, "canPrescribeWorkouts") && context.userId === trainerUserId;
}

async function validateTrainerAssignment(
  context: GymAuthorizationContext,
  memberId: string,
  trainerUserId: string,
  transaction?: Prisma.TransactionClient,
) {
  if (!canManageDraft(context, trainerUserId)) throw new ApymWorkoutPrescriptionError("forbidden", 403);
  const allowed = await hasActiveTrainerDelegation({ trainerId: trainerUserId, memberId, gymId: context.gymId }, transaction);
  if (!allowed) throw new ApymWorkoutPrescriptionError("active_expiring_trainer_delegation_required", 403);
}

function prescriptionData(input: WorkoutPrescriptionInput) {
  if (!input.name.trim() || input.name.trim().length > 120) throw new ApymWorkoutPrescriptionError("invalid_prescription_name", 400);
  if (!Array.isArray(input.exercises) || input.exercises.length < 1 || input.exercises.length > 100) {
    throw new ApymWorkoutPrescriptionError("prescription_exercises_required", 400);
  }
  return input.exercises.map((exercise, position) => {
    const name = exercise.exerciseName.trim();
    if (!name || name.length > 200) throw new ApymWorkoutPrescriptionError("invalid_exercise_name", 400);
    if (exercise.apymExerciseId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(exercise.apymExerciseId)) {
      throw new ApymWorkoutPrescriptionError("invalid_apym_exercise_id", 400);
    }
    if (exercise.estimatedMinutesPerSet != null && (!Number.isFinite(exercise.estimatedMinutesPerSet) || exercise.estimatedMinutesPerSet <= 0 || exercise.estimatedMinutesPerSet > 60)) {
      throw new ApymWorkoutPrescriptionError("invalid_estimated_minutes_per_set", 400);
    }
    if (exercise.restTime != null && (!Number.isInteger(exercise.restTime) || exercise.restTime < 0 || exercise.restTime > 3600)) {
      throw new ApymWorkoutPrescriptionError("invalid_rest_time", 400);
    }
    if (!Array.isArray(exercise.sets) || exercise.sets.length < 1 || exercise.sets.length > 50
      || exercise.sets.some((set) => !Number.isInteger(set.repetitions) || set.repetitions < 1 || set.repetitions > 100)) {
      throw new ApymWorkoutPrescriptionError("invalid_prescribed_sets", 400);
    }
    return {
      apymExerciseId: exercise.apymExerciseId ?? null,
      exerciseName: name,
      position,
      estimatedMinutesPerSet: exercise.estimatedMinutesPerSet ?? null,
      restTime: exercise.restTime ?? null,
      notes: exercise.notes?.trim() || null,
      Sets: { create: exercise.sets.map((set, setIndex) => ({ setIndex, repetitions: set.repetitions })) },
    };
  });
}

export async function createWorkoutPrescriptionDraft(input: {
  context: GymAuthorizationContext;
  actorUserId: string;
  data: WorkoutPrescriptionInput;
}, database: PrismaClient = prisma) {
  const { context, actorUserId, data } = input;
  await validateTrainerAssignment(context, data.memberId, data.trainerUserId);
  const exercises = prescriptionData(data);
  return database.$transaction(async (tx) => {
    const member = await tx.member.findFirst({ where: { id: data.memberId, gymId: context.gymId, status: "ACTIVE", deletedAt: null }, select: { id: true } });
    if (!member) throw new ApymWorkoutPrescriptionError("member_not_found", 404);
    return tx.workoutPrescription.create({
      data: {
        gymId: context.gymId,
        memberId: data.memberId,
        trainerUserId: data.trainerUserId,
        name: data.name.trim(),
        description: data.description?.trim() || null,
        createdById: actorUserId,
        Versions: { create: { version: 1, createdById: actorUserId, Exercises: { create: exercises } } },
      },
      include: { Versions: { orderBy: { version: "desc" }, include: versionInclude } },
    });
  });
}

export async function updateWorkoutPrescriptionDraft(input: {
  context: GymAuthorizationContext;
  actorUserId: string;
  prescriptionId: string;
  data: WorkoutPrescriptionInput;
}, database: PrismaClient = prisma) {
  const { context, actorUserId, prescriptionId, data } = input;
  return database.$transaction(async (tx) => {
    // Serialize reassignment before checking the persisted member and trainer.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM gymkhana."WorkoutPrescription"
      WHERE "id" = ${prescriptionId} AND "gymId" = ${context.gymId}::uuid
      FOR UPDATE
    `;
    await validateTrainerAssignment(context, data.memberId, data.trainerUserId, tx);
    const exercises = prescriptionData(data);
    if (locked.length === 0) throw new ApymWorkoutPrescriptionError("prescription_not_found", 404);

    const prescription = await tx.workoutPrescription.findFirst({
      where: { id: prescriptionId, gymId: context.gymId },
      include: { Versions: { orderBy: { version: "desc" }, take: 1 } },
    });
    if (!prescription) throw new ApymWorkoutPrescriptionError("prescription_not_found", 404);
    if (!canManageDraft(context, prescription.trainerUserId)) throw new ApymWorkoutPrescriptionError("forbidden", 403);
    if (prescription.memberId !== data.memberId && !hasPermission(context, "canEditMembers")) {
      await validateTrainerAssignment(context, prescription.memberId, prescription.trainerUserId, tx);
    }
    const member = await tx.member.findFirst({ where: { id: data.memberId, gymId: context.gymId, status: "ACTIVE", deletedAt: null }, select: { id: true } });
    if (!member) throw new ApymWorkoutPrescriptionError("member_not_found", 404);

    await tx.workoutPrescription.update({ where: { id: prescriptionId, gymId: context.gymId }, data: { memberId: data.memberId, trainerUserId: data.trainerUserId, name: data.name.trim(), description: data.description?.trim() || null } });
    const latest = prescription.Versions[0];
    const versionNumber = latest?.version ?? 0;
    if (latest?.status === "DRAFT") {
      const oldExercises = await tx.workoutPrescriptionExercise.findMany({ where: { versionId: latest.id }, select: { id: true } });
      await tx.workoutPrescriptionSet.deleteMany({ where: { exerciseId: { in: oldExercises.map((exercise) => exercise.id) } } });
      await tx.workoutPrescriptionExercise.deleteMany({ where: { versionId: latest.id } });
      await tx.workoutPrescriptionVersion.update({ where: { id: latest.id }, data: { createdById: actorUserId, Exercises: { create: exercises } } });
    } else {
      await tx.workoutPrescriptionVersion.create({ data: { prescriptionId, version: versionNumber + 1, createdById: actorUserId, Exercises: { create: exercises } } });
    }
    return tx.workoutPrescription.findUniqueOrThrow({ where: { id: prescriptionId }, include: { Versions: { orderBy: { version: "desc" }, include: versionInclude } } });
  });
}

export async function listWorkoutPrescriptionDrafts(context: GymAuthorizationContext, database: PrismaClient = prisma) {
  const now = new Date();
  const where = hasPermission(context, "canEditMembers")
    ? { gymId: context.gymId }
    : {
      gymId: context.gymId,
      trainerUserId: context.userId,
      Member: {
        deletedAt: null,
        TrainerClient: {
          some: {
            gymId: context.gymId,
            trainerId: context.userId,
            isActive: true,
            startDate: { lte: now },
            endDate: { gte: now },
          },
        },
      },
    };
  return database.workoutPrescription.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    include: { Member: { select: { id: true, name: true } }, Trainer: { select: { id: true, name: true } }, Versions: { orderBy: { version: "desc" }, take: 1, include: versionInclude } },
  });
}

export async function listWorkoutPrescriptionOptions(context: GymAuthorizationContext, database: PrismaClient = prisma) {
  if (!hasPermission(context, "canEditMembers") && !hasPermission(context, "canPrescribeWorkouts")) {
    throw new ApymWorkoutPrescriptionError("forbidden", 403);
  }
  if (hasPermission(context, "canEditMembers")) {
    const [members, staffAssignments] = await Promise.all([
      database.member.findMany({ where: { gymId: context.gymId, status: "ACTIVE", deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
      database.gymStaffAssignment.findMany({ where: { gymId: context.gymId, accountId: context.accountId, isActive: true, role: "TRAINER" }, select: { userId: true } }),
    ]);
    const trainers = await database.user.findMany({
      where: { id: { in: staffAssignments.map((assignment) => assignment.userId) }, isActive: true },
      orderBy: { name: "asc" }, select: { id: true, name: true },
    });
    return { members, trainers, canChooseTrainer: true };
  }
  const memberships = await database.trainerClient.findMany({
    where: {
      trainerId: context.userId,
      gymId: context.gymId,
      isActive: true,
      startDate: { lte: new Date() },
      endDate: { gte: new Date() },
      Member: { status: "ACTIVE", deletedAt: null },
    },
    orderBy: { Member: { name: "asc" } },
    select: { Member: { select: { id: true, name: true } } },
  });
  const trainer = await database.user.findUnique({ where: { id: context.userId }, select: { id: true, name: true } });
  return {
    members: memberships.map((membership) => membership.Member),
    trainers: trainer ? [trainer] : [],
    canChooseTrainer: false,
  };
}

export async function publishWorkoutPrescription(input: {
  context: GymAuthorizationContext;
  actorUserId: string;
  prescriptionId: string;
}, dependencies: {
  database?: PrismaClient;
  forwarder?: typeof publishApymWorkoutPrescription;
  env?: NodeJS.ProcessEnv;
} = {}) {
  const database = dependencies.database ?? prisma;
  const forwarder = dependencies.forwarder ?? publishApymWorkoutPrescription;
  const { context, actorUserId, prescriptionId } = input;
  if (!hasPermission(context, "canEditMembers") && !hasPermission(context, "canPrescribeWorkouts")) {
    throw new ApymWorkoutPrescriptionError("forbidden", 403);
  }
  const prescription = await database.workoutPrescription.findFirst({
    where: { id: prescriptionId, gymId: context.gymId },
    include: { Member: { select: { id: true } }, Trainer: { select: { id: true, isActive: true } }, Versions: { orderBy: { version: "desc" }, take: 1, include: versionInclude } },
  });
  if (!prescription) throw new ApymWorkoutPrescriptionError("prescription_not_found", 404);
  if (!canManageDraft(context, prescription.trainerUserId)) throw new ApymWorkoutPrescriptionError("forbidden", 403);
  const latest = prescription.Versions[0];
  if (!latest || latest.status !== "DRAFT") throw new ApymWorkoutPrescriptionError("draft_version_required", 409);
  if (!prescription.Trainer.isActive
    || !(await hasActiveTrainerDelegation({ trainerId: prescription.trainerUserId, memberId: prescription.memberId, gymId: context.gymId }))) {
    throw new ApymWorkoutPrescriptionError("active_expiring_trainer_delegation_required", 403);
  }

  const env = dependencies.env ?? process.env;
  const tenantLink = await database.apymGymTenantLink.findFirst({ where: { gymId: context.gymId, status: "ACTIVE", revokedAt: null }, select: { tenantId: true } });
  if (!tenantLink) throw new ApymWorkoutPrescriptionError("apym_tenant_link_required", 409);
  const [trainerIdentity, memberIdentity] = await Promise.all([
    database.apymTrainerIdentityLink.findFirst({ where: { tenantId: tenantLink.tenantId, gymId: context.gymId, trainerUserId: prescription.trainerUserId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } }),
    database.apymMemberIdentityLink.findFirst({ where: { tenantId: tenantLink.tenantId, gymId: context.gymId, memberId: prescription.memberId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } }),
  ]);
  if (!trainerIdentity || !memberIdentity) throw new ApymWorkoutPrescriptionError("apym_trainer_and_member_identity_links_required", 409);

  let snapshot: ReturnType<typeof buildApymWorkoutPrescriptionSnapshot>;
  try {
    snapshot = buildApymWorkoutPrescriptionSnapshot(latest.Exercises.map((exercise) => ({
      apymExerciseId: exercise.apymExerciseId,
      exerciseName: exercise.exerciseName,
      position: exercise.position,
      estimatedMinutesPerSet: exercise.estimatedMinutesPerSet,
      restTime: exercise.restTime,
      Sets: exercise.Sets,
    })));
  } catch (error) {
    if (error instanceof Error && error.name === "WorkoutPrescriptionContractError") throw new ApymWorkoutPrescriptionError(error.message, 422);
    throw error;
  }

  const idempotencyKey = `apym-workout:${prescription.id}:${latest.id}`;
  let response;
  try {
    response = await forwarder({
      authUserId: trainerIdentity.authUserId,
      gymkhanaUserId: actorUserId,
      tenantId: tenantLink.tenantId,
      gymId: context.gymId,
      idempotencyKey,
      jwtId: randomUUID(),
      request: { memberId: memberIdentity.authUserId, planId: prescription.apymPlanId, snapshot },
    }, { env });
  } catch (error) {
    if (error instanceof ApymFeePolicyForwardError) {
      const status = error.status === 503 ? 503 : error.status === 409 ? 409 : 502;
      throw new ApymWorkoutPrescriptionError(error.code, status);
    }
    throw new ApymWorkoutPrescriptionError("apym_unavailable", 503);
  }

  const persisted = await database.$transaction(async (tx) => {
    const result = await tx.workoutPrescriptionVersion.updateMany({
      where: { id: latest.id, status: "DRAFT" },
      data: { status: "PUBLISHED", apymPrescriptionVersionId: response.prescriptionVersionId, publishedAt: new Date() },
    });
    if (result.count === 1) {
      await tx.auditLog.create({ data: {
        gymId: context.gymId,
        userId: actorUserId,
        action: "workout_prescription_published",
        entityType: "WorkoutPrescriptionVersion",
        entityId: latest.id,
        details: { apymTenantId: tenantLink.tenantId, apymPrescriptionVersionId: response.prescriptionVersionId, planId: response.planId, version: response.version, duplicate: response.duplicate },
      } });
      return true;
    }
    const current = await tx.workoutPrescriptionVersion.findUnique({ where: { id: latest.id }, select: { status: true, apymPrescriptionVersionId: true } });
    return current?.status === "PUBLISHED" && current.apymPrescriptionVersionId === response.prescriptionVersionId;
  });
  if (!persisted) {
    throw new ApymWorkoutPrescriptionError("prescription_version_changed_after_remote_publish", 409);
  }
  return { ...response, localVersionId: latest.id, localPrescriptionId: prescription.id };
}

export async function readApymExerciseCatalog(input: {
  context: GymAuthorizationContext;
  actorUserId: string;
  search?: string;
  limit?: number;
}, dependencies: {
  database?: PrismaClient;
  reader?: typeof fetchApymExerciseCatalog;
  env?: NodeJS.ProcessEnv;
} = {}) {
  const database = dependencies.database ?? prisma;
  const reader = dependencies.reader ?? fetchApymExerciseCatalog;
  const { context, actorUserId } = input;
  if (!hasPermission(context, "canEditMembers") && !hasPermission(context, "canPrescribeWorkouts")) {
    throw new ApymWorkoutPrescriptionError("forbidden", 403);
  }
  const env = dependencies.env ?? process.env;
  const link = await database.apymGymTenantLink.findFirst({ where: { gymId: context.gymId, status: "ACTIVE", revokedAt: null }, select: { tenantId: true } });
  if (!link) throw new ApymWorkoutPrescriptionError("apym_tenant_link_required", 409);
  const isManager = hasPermission(context, "canEditMembers");
  const identity = isManager
    ? await database.apymAdminIdentityLink.findFirst({ where: { tenantId: link.tenantId, gymId: context.gymId, userId: actorUserId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } })
    : await database.apymTrainerIdentityLink.findFirst({ where: { tenantId: link.tenantId, gymId: context.gymId, trainerUserId: actorUserId, status: "ACTIVE", revokedAt: null }, select: { authUserId: true } });
  if (!identity) throw new ApymWorkoutPrescriptionError(isManager ? "apym_admin_identity_link_required" : "apym_trainer_identity_link_required", 409);
  try {
    return await reader({
      authUserId: identity.authUserId,
      gymkhanaUserId: actorUserId,
      tenantId: link.tenantId,
      gymId: context.gymId,
      search: input.search,
      limit: input.limit,
      jwtId: randomUUID(),
    }, { env });
  } catch (error) {
    if (error instanceof ApymFeePolicyForwardError) {
      const status = error.status === 503 ? 503 : 502;
      throw new ApymWorkoutPrescriptionError(error.code, status);
    }
    throw new ApymWorkoutPrescriptionError("apym_catalog_unavailable", 503);
  }
}
