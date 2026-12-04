import { prisma } from "@/lib/prisma";
import {
  dispatchPendingDelegationBatches,
  type DelegationBatchSnapshot,
  type DelegationDispatchResult,
  type DelegationIdentityCandidate,
} from "./workout-delegation-dispatch";
import { sendApymWorkoutDelegationBatch } from "./gymkhana-s2s-client";

export async function dispatchApymWorkoutDelegationOutbox(limit = 100): Promise<DelegationDispatchResult> {
  return dispatchPendingDelegationBatches({
    limit,
    store: {
      async listPending(maximum) {
        const rows = await prisma.apymWorkoutDelegationSyncBatch.findMany({
          where: {
            deliveredAt: null,
            TenantLink: { is: { status: "ACTIVE", revokedAt: null } },
          },
          orderBy: [{ createdAt: "asc" }, { tenantId: "asc" }, { gymId: "asc" }, { version: "asc" }],
          take: maximum,
          include: { Items: true },
        });
        return rows.map((row): DelegationBatchSnapshot => ({
          id: row.id,
          tenantId: row.tenantId,
          gymId: row.gymId,
          version: row.version,
          idempotencyKey: row.idempotencyKey,
          createdAt: row.createdAt,
          actorUserId: row.actorUserId,
          Items: row.Items.map((item) => ({
            sourceDelegationId: item.sourceDelegationId,
            trainerAuthUserId: item.trainerAuthUserId,
            studentAuthUserId: item.studentAuthUserId,
            scopes: item.scopes,
            validFrom: item.validFrom,
            expiresAt: item.expiresAt,
            revokedAt: item.revokedAt,
          })),
        }));
      },
      async identityCandidates(batch) {
        const [admin, trainer] = await Promise.all([
          prisma.apymAdminIdentityLink.findFirst({
            where: {
              tenantId: batch.tenantId, gymId: batch.gymId, userId: batch.actorUserId,
              status: "ACTIVE", revokedAt: null, User: { isActive: true },
            },
            select: { authUserId: true },
          }),
          prisma.apymTrainerIdentityLink.findFirst({
            where: {
              tenantId: batch.tenantId, gymId: batch.gymId, trainerUserId: batch.actorUserId,
              status: "ACTIVE", revokedAt: null, Trainer: { isActive: true },
            },
            select: { authUserId: true },
          }),
        ]);
        const candidates: DelegationIdentityCandidate[] = [];
        if (admin) candidates.push({
          kind: "admin", userId: batch.actorUserId, authUserId: admin.authUserId,
          tenantId: batch.tenantId, gymId: batch.gymId, active: true,
        });
        if (trainer) candidates.push({
          kind: "trainer", userId: batch.actorUserId, authUserId: trainer.authUserId,
          tenantId: batch.tenantId, gymId: batch.gymId, active: true,
        });
        return candidates;
      },
      async markDelivered(batchId, deliveredAt) {
        await prisma.apymWorkoutDelegationSyncBatch.updateMany({
          where: { id: batchId, deliveredAt: null },
          data: { deliveredAt },
        });
      },
    },
    send: ({ batch, actor, payload, jwtId }) => sendApymWorkoutDelegationBatch({
      authUserId: actor.authUserId,
      gymkhanaUserId: actor.gymkhanaUserId,
      tenantId: batch.tenantId,
      gymId: batch.gymId,
      idempotencyKey: batch.idempotencyKey,
      jwtId,
      request: payload,
    }),
  });
}
