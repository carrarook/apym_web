import {
  createDelegationBatchPayload,
  dispatchPendingDelegationBatches,
  resolveDelegationWorkloadActor,
  type DelegationBatchSnapshot,
  type DelegationIdentityCandidate,
} from "../workout-delegation-dispatch";

const timestamp = (value: string) => new Date(value);
const batch: DelegationBatchSnapshot = {
  id: "batch-1",
  tenantId: "11111111-1111-4111-8111-111111111111",
  gymId: "22222222-2222-4222-8222-222222222222",
  version: BigInt(3),
  idempotencyKey: "delegation-3",
  createdAt: timestamp("2026-11-22T10:00:00.000Z"),
  actorUserId: "actor-1",
  Items: [{
    sourceDelegationId: "delegation-1",
    trainerAuthUserId: "33333333-3333-4333-8333-333333333333",
    studentAuthUserId: "44444444-4444-4444-8444-444444444444",
    scopes: ["sessions:operations:review", "workouts:publish"],
    validFrom: timestamp("2026-11-01T00:00:00.000Z"),
    expiresAt: timestamp("2026-12-01T00:00:00.000Z"),
    revokedAt: timestamp("2026-11-22T09:00:00.000Z"),
  }],
};

describe("delegation outbox dispatch contract", () => {
  it("serializes the immutable batch payload with monotonic version and tombstone", () => {
    expect(createDelegationBatchPayload(batch)).toEqual({
      batchVersion: 3,
      entries: [{
        sourceDelegationId: "delegation-1",
        trainerAuthUserId: "33333333-3333-4333-8333-333333333333",
        studentAuthUserId: "44444444-4444-4444-8444-444444444444",
        scopes: ["sessions:operations:review", "workouts:publish"],
        validFrom: "2026-11-01T00:00:00.000Z",
        expiresAt: "2026-12-01T00:00:00.000Z",
        revokedAt: "2026-11-22T09:00:00.000Z",
      }],
    });
  });

  it("fails closed for malformed stored scope data", () => {
    expect(() => createDelegationBatchPayload({
      ...batch,
      Items: [{ ...batch.Items[0], scopes: ["workouts:publish", "admin:*"] }],
    })).toThrow("invalid_delegation_outbox_payload");
  });

  it("uses only an active identity link bound to the recorded actor and tenant", () => {
    const candidates: DelegationIdentityCandidate[] = [
      { kind: "trainer", userId: "actor-1", authUserId: "55555555-5555-4555-8555-555555555555", tenantId: batch.tenantId, gymId: batch.gymId, active: false },
      { kind: "admin", userId: "actor-1", authUserId: "66666666-6666-4666-8666-666666666666", tenantId: batch.tenantId, gymId: batch.gymId, active: true },
    ];
    expect(resolveDelegationWorkloadActor(batch, candidates)).toEqual({
      authUserId: "66666666-6666-4666-8666-666666666666",
      gymkhanaUserId: "actor-1",
    });
  });

  it("fails closed when no current explicit identity mapping exists", () => {
    expect(() => resolveDelegationWorkloadActor(batch, [])).toThrow("delegation_actor_identity_unavailable");
  });

  it("preserves tenant batch order, marks only confirmed sends, and blocks later versions after failure", async () => {
    const batchAt = (version: bigint): DelegationBatchSnapshot => ({ ...batch, id: "batch-" + version, version, idempotencyKey: "key-" + version });
    const batches = [batchAt(BigInt(2)), batchAt(BigInt(1)), batchAt(BigInt(3))];
    const marked: string[] = [];
    const sent: bigint[] = [];
    const result = await dispatchPendingDelegationBatches({
      store: {
        listPending: async () => batches,
        identityCandidates: async () => [{ kind: "admin", userId: "actor-1", authUserId: "66666666-6666-4666-8666-666666666666", tenantId: batch.tenantId, gymId: batch.gymId, active: true }],
        markDelivered: async (batchId) => { marked.push(batchId); },
      },
      send: async ({ batch: selected }) => {
        sent.push(selected.version);
        if (selected.version === BigInt(2)) throw new Error("temporary transport failure");
        return { batchVersion: Number(selected.version), accepted: 1, duplicate: false };
      },
      createJwtId: () => "77777777-7777-4777-8777-777777777777",
      now: () => timestamp("2026-11-22T12:00:00.000Z"),
    });
    expect(sent).toEqual([BigInt(1), BigInt(2)]);
    expect(marked).toEqual(["batch-1"]);
    expect(result).toEqual({ selected: 3, delivered: 1, failed: 1, blocked: 1, failures: [{ batchId: "batch-2", code: "dispatch_failed" }] });
  });
});
