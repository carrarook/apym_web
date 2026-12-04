import { grantTrainerClient, revokeTrainerClient } from "../trainer-client-delegations";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import { enqueueApymWorkoutDelegation } from "@/lib/apym/workout-delegation-sync";

jest.mock("@/lib/apym/workout-delegation-sync", () => ({
  enqueueApymWorkoutDelegation: jest.fn().mockResolvedValue({ id: "batch-1" }),
  ApymDelegationSyncError: class ApymDelegationSyncError extends Error { code = "delegation_sync_error"; },
}));

const gymId = "22222222-2222-4222-8222-222222222222";
const accountId = "33333333-3333-4333-8333-333333333333";
const tenantId = "11111111-1111-4111-8111-111111111111";
const actorUserId = "admin-1";
const context: GymAuthorizationContext = {
  userId: actorUserId, accountId, gymId, accountMemberRole: "OWNER", gymStaffRole: null, userActive: true,
};
const window = { startDate: new Date("2026-11-01T00:00:00Z"), endDate: new Date("2026-12-01T00:00:00Z") };

function database(existing = null) {
  const tx: Record<string, any> = {
    gym: { findFirst: jest.fn().mockResolvedValue({ id: gymId }) },
    user: { findFirst: jest.fn().mockResolvedValue({ id: "trainer-1" }) },
    gymStaffAssignment: { findFirst: jest.fn().mockResolvedValue({ id: "staff-1" }) },
    member: { findFirst: jest.fn().mockResolvedValue({ id: "member-1" }) },
    trainerClient: {
      findUnique: jest.fn().mockResolvedValue(existing),
      upsert: jest.fn().mockResolvedValue({ id: "delegation-1", gymId, trainerId: "trainer-1", memberId: "member-1", isActive: true }),
      findFirst: jest.fn().mockResolvedValue({ id: "delegation-1", trainerId: "trainer-1", memberId: "member-1", isActive: true }),
      update: jest.fn().mockResolvedValue({ id: "delegation-1", trainerId: "trainer-1", memberId: "member-1", isActive: false }),
    },
    apymGymTenantLink: { findFirst: jest.fn().mockResolvedValue({ tenantId }) },
    auditLog: { create: jest.fn().mockResolvedValue({ id: "audit-1" }) },
  };
  const db = { tx } as any; db[String.fromCharCode(36) + "transaction"] = jest.fn((callback: (tx: unknown) => unknown) => callback(tx)); return db;
}

describe("trainer-client delegation handlers", () => {
  beforeEach(() => jest.clearAllMocks());

  it("grants an assignment and writes delegation outbox plus audit in the same transaction", async () => {
    const db = database();
    const result = await grantTrainerClient({
      context, actorUserId, trainerId: "trainer-1", memberId: "member-1", ...window,
      idempotencyKey: "grant-1", database: db,
    });
    expect(result).toMatchObject({ id: "delegation-1", isActive: true });
    expect(db.tx.trainerClient.upsert).toHaveBeenCalledTimes(1);
    expect(enqueueApymWorkoutDelegation).toHaveBeenCalledWith(db.tx, expect.objectContaining({
      tenantId, gymId, trainerClientId: "delegation-1", actorUserId, idempotencyKey: "grant-1",
    }));
    expect(db.tx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it("revokes only a gym-scoped assignment and emits the existing tombstone transactionally", async () => {
    const db = database();
    const result = await revokeTrainerClient({ context, actorUserId, trainerClientId: "delegation-1", idempotencyKey: "revoke-1", database: db });
    expect(result).toEqual({ revoked: true, id: "delegation-1" });
    expect(db.tx.trainerClient.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "delegation-1", gymId } }));
    expect(enqueueApymWorkoutDelegation).toHaveBeenCalledWith(db.tx, expect.objectContaining({
      tenantId, gymId, trainerClientId: "delegation-1", actorUserId, idempotencyKey: "revoke-1", revokedAt: expect.any(Date),
    }));
    expect(db.tx.auditLog.create).toHaveBeenCalledTimes(1);
  });
});
