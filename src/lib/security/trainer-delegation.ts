import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export interface ActiveTrainerDelegationInput {
  trainerId: string;
  memberId: string;
  gymId: string;
  now?: Date;
}

/** Verify the trainer's active gym role, user state, member tenancy and delegation window. */
export async function hasActiveTrainerDelegation(
  { trainerId, memberId, gymId, now = new Date() }: ActiveTrainerDelegationInput,
  transaction?: Prisma.TransactionClient,
): Promise<boolean> {
  const database = transaction ?? prisma;
  // Hold the grant against revocation when the caller is about to mutate its resources.
  const activeDelegation = transaction
    ? transaction.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM gymkhana."TrainerClient"
        WHERE "trainerId" = ${trainerId} AND "memberId" = ${memberId}
          AND "gymId" = ${gymId}::uuid AND "isActive"
          AND "startDate" <= ${now} AND "endDate" >= ${now}
        FOR SHARE
      `.then(([row]) => row)
    : database.trainerClient.findFirst({
        where: {
          trainerId,
          memberId,
          gymId,
          isActive: true,
          startDate: { lte: now },
          endDate: { gte: now },
        },
        select: { id: true },
      });
  const [assignment, delegation, trainer, member] = await Promise.all([
    database.gymStaffAssignment.findFirst({
      where: { userId: trainerId, gymId, role: "TRAINER", isActive: true },
      select: { id: true },
    }),
    activeDelegation,
    database.user.findFirst({
      where: { id: trainerId, isActive: true },
      select: { id: true },
    }),
    database.member.findFirst({
      where: { id: memberId, gymId, deletedAt: null },
      select: { id: true },
    }),
  ]);
  return Boolean(assignment && delegation && trainer && member);
}
