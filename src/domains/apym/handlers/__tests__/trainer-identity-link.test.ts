import { linkApymTrainerIdentity, revokeApymTrainerIdentity } from "../trainer-identity-link";
import type { GymAuthorizationContext } from "@/lib/rbac/types";

const gymId = "22222222-2222-4222-8222-222222222222";
const accountId = "33333333-3333-4333-8333-333333333333";
const tenantId = "11111111-1111-4111-8111-111111111111";
const adminId = "admin-1";
const trainerId = "trainer-1";
const adminAuthId = "44444444-4444-4444-8444-444444444444";
const trainerAuthId = "55555555-5555-4555-8555-555555555555";
const context: GymAuthorizationContext = {
  userId: adminId, accountId, gymId, accountMemberRole: "ADMIN", gymStaffRole: null, userActive: true,
};

function database(overrides: Record<string, any> = {}) {
  const existing = { id: "link-1", gymId, tenantId, trainerUserId: trainerId, authUserId: trainerAuthId, status: "ACTIVE", version: 2, revokedAt: null };
  const tx: Record<string, any> = {
    gym: { findFirst: jest.fn().mockResolvedValue({ id: gymId }) },
    apymGymTenantLink: { findFirst: jest.fn().mockResolvedValue({ tenantId }) },
    user: { findFirst: jest.fn().mockImplementation(async ({ where }: any) => where.id === trainerId ? { id: trainerId, isTrainer: true } : { id: adminId }) },
    gymStaffAssignment: { findFirst: jest.fn().mockResolvedValue({ id: "staff-1" }) },
    apymAdminIdentityLink: { findFirst: jest.fn().mockResolvedValue({ authUserId: adminAuthId }) },
    apymTrainerIdentityLink: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockImplementation(async ({ data }: any) => ({ ...existing, ...data, version: 1 })),
      update: jest.fn().mockImplementation(async ({ data }: any) => ({ ...existing, ...data })),
    },
    apymIntegrationOutbox: { create: jest.fn().mockResolvedValue({ id: "outbox-1" }) },
    apymIdentityLinkAudit: { create: jest.fn().mockResolvedValue({ id: "audit-1" }) },
    auditLog: { create: jest.fn().mockResolvedValue({ id: "audit-log-1" }) },
  };
  for (const [key, value] of Object.entries(overrides)) tx[key] = { ...tx[key], ...value };
  return { $transaction: jest.fn(async (callback: (tx: Record<string, any>) => Promise<unknown>) => callback(tx)), tx } as any;
}

describe("admin-managed trainer Supabase identity links", () => {
  it("creates an explicit trainer mapping and identity projection outbox atomically", async () => {
    const db = database({ apymTrainerIdentityLink: { findUnique: jest.fn().mockResolvedValue(null) } });
    const result = await linkApymTrainerIdentity({ context, trainerUserId: trainerId, authUserId: trainerAuthId, database: db, now: new Date("2026-11-22T12:00:00Z") });
    expect(result.version).toBe(1);
    expect(db.tx.apymIntegrationOutbox.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      tenantId, gymId, memberId: trainerId, memberAuthUserId: trainerAuthId, actorUserId: adminId, actorAuthUserId: adminAuthId,
      eventType: "identity.link.changed", sourceType: "identity_link", sourceVersion: 1,
      payload: expect.objectContaining({ identityType: "trainer", gymkhanaIdentityId: trainerId, authUserId: trainerAuthId, status: "active", sourceVersion: 1 }),
    }) }));
    expect(db.tx.apymIdentityLinkAudit.create).toHaveBeenCalled();
  });

  it("uses the active gym trainer assignment instead of the legacy global trainer flag", async () => {
    const db = database({
      apymTrainerIdentityLink: { findUnique: jest.fn().mockResolvedValue(null) },
      user: {
        findFirst: jest.fn().mockImplementation(async ({ where }: any) => {
          if (where.id === trainerId && where.isActive && !("isTrainer" in where)) return { id: trainerId, isTrainer: false };
          if (where.id === adminId) return { id: adminId };
          return null;
        }),
      },
    });

    const result = await linkApymTrainerIdentity({ context, trainerUserId: trainerId, authUserId: trainerAuthId, database: db });

    expect(result.version).toBe(1);
    expect(db.tx.user.findFirst).toHaveBeenCalledWith({ where: { id: trainerId, isActive: true }, select: { id: true } });
  });

  it.each([
    ["no tenant mapping", { apymGymTenantLink: { findFirst: jest.fn().mockResolvedValue(null) } }, "apym_tenant_link_required"],
    ["actor has no self identity mapping", { apymAdminIdentityLink: { findFirst: jest.fn().mockResolvedValue(null) } }, "active_admin_identity_link_required"],
    ["target is not a trainer", { user: { findFirst: jest.fn().mockResolvedValue(null) } }, "active_trainer_required"],
    ["target lacks active gym staff assignment", { gymStaffAssignment: { findFirst: jest.fn().mockResolvedValue(null) } }, "active_trainer_required"],
  ])("fails closed when %s", async (_name, overrides, code) => {
    const db = database(overrides);
    await expect(linkApymTrainerIdentity({ context, trainerUserId: trainerId, authUserId: trainerAuthId, database: db }))
      .rejects.toMatchObject({ code });
    expect(db.tx.apymIntegrationOutbox.create).not.toHaveBeenCalled();
  });

  it("emits a higher-version tombstone when revoking a current mapping", async () => {
    const db = database();
    const result = await revokeApymTrainerIdentity({ context, trainerUserId: trainerId, database: db, now: new Date("2026-11-22T12:00:00Z") });
    expect(result).toMatchObject({ revoked: true, version: 3 });
    expect(db.tx.apymTrainerIdentityLink.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "REVOKED", version: 3 }) }));
    expect(db.tx.apymIntegrationOutbox.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      sourceVersion: 3, eventType: "identity.link.changed", payload: expect.objectContaining({ status: "revoked", sourceVersion: 3 }),
    }) }));
  });
});
