import { getTrainerProgressOverview, TrainerProgressOverviewError } from "../trainer-progress-overview";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import { hasPermission } from "@/lib/permissions";

const gymId = "22222222-2222-4222-8222-222222222222";
const accountId = "33333333-3333-4333-8333-333333333333";
const tenantId = "11111111-1111-4111-8111-111111111111";
const context: GymAuthorizationContext = {
  userId: "trainer-1",
  accountId,
  gymId,
  accountMemberRole: "STAFF",
  gymStaffRole: "TRAINER",
  userActive: true,
};

function database(overrides: Record<string, unknown> = {}) {
  const tx: Record<string, any> = {
    member: { findFirst: jest.fn().mockResolvedValue({ id: "member-1", name: "Synthetic Student" }) },
    user: { findFirst: jest.fn().mockResolvedValue({ id: "trainer-1" }) },
    gymStaffAssignment: { findFirst: jest.fn().mockResolvedValue({ id: "assignment-1" }) },
    trainerClient: { findFirst: jest.fn().mockResolvedValue({ id: "delegation-1" }) },
    apymGymTenantLink: { findFirst: jest.fn().mockResolvedValue({ tenantId }) },
    apymTrainerIdentityLink: { findFirst: jest.fn().mockResolvedValue({ authUserId: "trainer-auth" }) },
    apymMemberIdentityLink: { findFirst: jest.fn().mockResolvedValue({ authUserId: "member-auth" }) },
  };
  for (const [model, methods] of Object.entries(overrides)) tx[model] = { ...tx[model], ...(methods as Record<string, unknown>) };
  return { $transaction: jest.fn((callback: (tx: unknown) => unknown) => callback(tx)), tx } as any;
}

describe("trainer progress overview", () => {
  it("authorizes assigned-member viewing independently of member editing and returns only the display name", async () => {
    expect(hasPermission(context, "canViewAssignedMembers")).toBe(true);
    expect(hasPermission(context, "canEditMembers")).toBe(false);

    const db = database();
    const result = await getTrainerProgressOverview({ context, memberId: "member-1", database: db });

    expect(result).toEqual({ id: "member-1", name: "Synthetic Student" });
    expect(db.tx.member.findFirst).toHaveBeenCalledWith({
      where: { id: "member-1", gymId, status: "ACTIVE", deletedAt: null },
      select: { id: true, name: true },
    });
    expect(db.tx.trainerClient.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ trainerId: context.userId, memberId: "member-1", gymId, isActive: true }),
    }));
  });

  it("fails closed when the target is not an active delegated member in this gym", async () => {
    const db = database({ member: { findFirst: jest.fn().mockResolvedValue(null) } });
    await expect(getTrainerProgressOverview({ context, memberId: "other-tenant-member", database: db }))
      .rejects.toMatchObject({ code: "delegation_required", status: 404 } satisfies Partial<TrainerProgressOverviewError>);
  });

  it("fails closed after delegation revocation", async () => {
    const db = database({ trainerClient: { findFirst: jest.fn().mockResolvedValue(null) } });
    await expect(getTrainerProgressOverview({ context, memberId: "member-1", database: db }))
      .rejects.toMatchObject({ code: "delegation_required", status: 404 });
  });

  it("requires the active tenant and both APYM identity links", async () => {
    for (const missing of ["apymGymTenantLink", "apymTrainerIdentityLink", "apymMemberIdentityLink"]) {
      const db = database({ [missing]: { findFirst: jest.fn().mockResolvedValue(null) } });
      await expect(getTrainerProgressOverview({ context, memberId: "member-1", database: db }))
        .rejects.toMatchObject({ code: "apym_identity_mapping_required", status: 409 });
    }
  });
});
