import { Prisma } from "@prisma/client";
import { ApymDelegationSyncError, enqueueApymWorkoutDelegation } from "@/lib/apym/workout-delegation-sync";

describe("enqueueApymWorkoutDelegation", () => {
  const input = {
    tenantId: "11111111-1111-4111-8111-111111111111",
    gymId: "22222222-2222-4222-8222-222222222222",
    trainerClientId: "trainer-client-1",
    actorUserId: "admin-1",
    idempotencyKey: "delegation-change-1",
  };

  it("rejects missing idempotency keys before accessing persistence", async () => {
    await expect(enqueueApymWorkoutDelegation({} as Prisma.TransactionClient, { ...input, idempotencyKey: " " }))
      .rejects.toMatchObject<Partial<ApymDelegationSyncError>>({ code: "invalid_idempotency_key" });
  });

  it("fails closed when the Gymkhana assignment has no explicit expiry", async () => {
    const tx = {
      apymGymTenantLink: { findFirst: jest.fn().mockResolvedValue({ id: "tenant-link" }) },
      trainerClient: { findFirst: jest.fn().mockResolvedValue({
        id: input.trainerClientId,
        trainerId: "trainer-1",
        memberId: "member-1",
        startDate: new Date("2026-11-01T00:00:00.000Z"),
        endDate: null,
        isActive: true,
      }) },
      apymWorkoutDelegationSyncItem: { findFirst: jest.fn().mockResolvedValue(null) },
    } as unknown as Prisma.TransactionClient;

    await expect(enqueueApymWorkoutDelegation(tx, input))
      .rejects.toMatchObject<Partial<ApymDelegationSyncError>>({ code: "delegation_expiry_required" });
  });

  it("allows revoking a legacy assignment that was never projected without inventing a tombstone", async () => {
    const tx = {
      apymGymTenantLink: { findFirst: jest.fn().mockResolvedValue({ id: "tenant-link" }) },
      trainerClient: { findFirst: jest.fn().mockResolvedValue({
        id: input.trainerClientId,
        trainerId: "trainer-1",
        memberId: "member-1",
        startDate: new Date("2026-11-01T00:00:00.000Z"),
        endDate: null,
        isActive: false,
      }) },
      apymWorkoutDelegationSyncItem: { findFirst: jest.fn().mockResolvedValue(null) },
      apymWorkoutDelegationSyncBatch: { create: jest.fn() },
    } as unknown as Prisma.TransactionClient;

    await expect(enqueueApymWorkoutDelegation(tx, { ...input, revokedAt: new Date("2026-11-22T00:00:00.000Z") }))
      .resolves.toBeNull();
  });
});
