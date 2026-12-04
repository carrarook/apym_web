import { randomUUID } from "node:crypto";
const ALLOWED_SCOPES = new Set([
  "sessions:operations:review",
  "workouts:policy:approve",
  "workouts:policy:revoke",
  "workouts:publish",
]);

export type DelegationBatchSnapshot = {
  id: string;
  tenantId: string;
  gymId: string;
  version: bigint;
  idempotencyKey: string;
  createdAt: Date;
  actorUserId: string;
  Items: Array<{
    sourceDelegationId: string;
    trainerAuthUserId: string;
    studentAuthUserId: string;
    scopes: unknown;
    validFrom: Date;
    expiresAt: Date;
    revokedAt: Date | null;
  }>;
};

export type DelegationIdentityCandidate = {
  kind: "admin" | "trainer";
  userId: string;
  authUserId: string;
  tenantId: string;
  gymId: string;
  active: boolean;
};

export type WorkoutDelegationBatchPayload = {
  batchVersion: number;
  entries: Array<{
    sourceDelegationId: string;
    trainerAuthUserId: string;
    studentAuthUserId: string;
    scopes: string[];
    validFrom: string;
    expiresAt: string;
    revokedAt: string | null;
  }>;
};

export function createDelegationBatchPayload(batch: DelegationBatchSnapshot): WorkoutDelegationBatchPayload {
  if (!Number.isSafeInteger(Number(batch.version)) || batch.version <= BigInt(0) || batch.Items.length === 0 || batch.Items.length > 1000) {
    throw new Error("invalid_delegation_outbox_payload");
  }

  return {
    batchVersion: Number(batch.version),
    entries: batch.Items.map((item) => {
      if (!item.sourceDelegationId.trim()
        || !isUuid(item.trainerAuthUserId)
        || !isUuid(item.studentAuthUserId)
        || item.trainerAuthUserId.toLowerCase() === item.studentAuthUserId.toLowerCase()
        || !(item.validFrom instanceof Date) || Number.isNaN(item.validFrom.valueOf())
        || !(item.expiresAt instanceof Date) || Number.isNaN(item.expiresAt.valueOf())
        || item.expiresAt <= item.validFrom) {
        throw new Error("invalid_delegation_outbox_payload");
      }
      const scopes = parseScopes(item.scopes);
      return {
        sourceDelegationId: item.sourceDelegationId,
        trainerAuthUserId: item.trainerAuthUserId.toLowerCase(),
        studentAuthUserId: item.studentAuthUserId.toLowerCase(),
        scopes,
        validFrom: item.validFrom.toISOString(),
        expiresAt: item.expiresAt.toISOString(),
        revokedAt: item.revokedAt?.toISOString() ?? null,
      };
    }),
  };
}

export function resolveDelegationWorkloadActor(
  batch: Pick<DelegationBatchSnapshot, "actorUserId" | "tenantId" | "gymId">,
  candidates: DelegationIdentityCandidate[],
): { authUserId: string; gymkhanaUserId: string } {
  const active = candidates
    .filter((candidate) => candidate.active
      && candidate.userId === batch.actorUserId
      && candidate.tenantId.toLowerCase() === batch.tenantId.toLowerCase()
      && candidate.gymId.toLowerCase() === batch.gymId.toLowerCase()
      && isUuid(candidate.authUserId))
    .sort((left, right) => (left.kind === "admin" ? 0 : 1) - (right.kind === "admin" ? 0 : 1));
  const actor = active[0];
  if (!actor) throw new Error("delegation_actor_identity_unavailable");
  return { authUserId: actor.authUserId.toLowerCase(), gymkhanaUserId: actor.userId };
}

function parseScopes(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((scope) => typeof scope !== "string" || !ALLOWED_SCOPES.has(scope))) {
    throw new Error("invalid_delegation_outbox_payload");
  }
  const scopes = [...new Set(value as string[])].sort();
  if (scopes.length !== value.length) throw new Error("invalid_delegation_outbox_payload");
  return scopes;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export type DelegationDispatchStore = {
  listPending(limit: number): Promise<DelegationBatchSnapshot[]>;
  identityCandidates(batch: DelegationBatchSnapshot): Promise<DelegationIdentityCandidate[]>;
  markDelivered(batchId: string, deliveredAt: Date): Promise<void>;
};

export type DelegationDispatchFailure = { batchId: string; code: string };
export type DelegationDispatchResult = {
  selected: number;
  delivered: number;
  failed: number;
  blocked: number;
  failures: DelegationDispatchFailure[];
};

export async function dispatchPendingDelegationBatches(input: {
  store: DelegationDispatchStore;
  send: (request: {
    batch: DelegationBatchSnapshot;
    actor: { authUserId: string; gymkhanaUserId: string };
    payload: WorkoutDelegationBatchPayload;
    jwtId: string;
  }) => Promise<{ batchVersion: number; accepted: number; duplicate: boolean }>;
  limit?: number;
  now?: () => Date;
  createJwtId?: () => string;
}): Promise<DelegationDispatchResult> {
  const limit = input.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("invalid_delegation_dispatch_limit");
  const batches = await input.store.listPending(limit);
  const ordered = [...batches].sort((left, right) =>
    left.tenantId.localeCompare(right.tenantId)
      || left.gymId.localeCompare(right.gymId)
      || (left.version < right.version ? -1 : left.version > right.version ? 1 : 0));
  const blockedGroups = new Set<string>();
  const result: DelegationDispatchResult = { selected: ordered.length, delivered: 0, failed: 0, blocked: 0, failures: [] };

  for (const batch of ordered) {
    const group = batch.tenantId.toLowerCase() + ":" + batch.gymId.toLowerCase();
    if (blockedGroups.has(group)) {
      result.blocked++;
      continue;
    }
    try {
      const payload = createDelegationBatchPayload(batch);
      const actor = resolveDelegationWorkloadActor(batch, await input.store.identityCandidates(batch));
      const jwtId = (input.createJwtId ?? randomUUID)();
      if (!isUuid(jwtId)) throw new Error("invalid_delegation_dispatch_jti");
      const response = await input.send({ batch, actor, payload, jwtId });
      if (response.batchVersion !== payload.batchVersion || response.accepted !== payload.entries.length) {
        throw new Error("delegation_batch_response_mismatch");
      }
      await input.store.markDelivered(batch.id, (input.now ?? (() => new Date()))());
      result.delivered++;
    } catch (error) {
      blockedGroups.add(group);
      result.failed++;
      result.failures.push({ batchId: batch.id, code: dispatchErrorCode(error) });
    }
  }
  return result;
}

function dispatchErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error
    && typeof error.code === "string" && /^[a-z0-9_]{1,80}$/.test(error.code)) return error.code;
  return "dispatch_failed";
}
