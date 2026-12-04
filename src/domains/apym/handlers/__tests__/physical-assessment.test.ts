import { listPhysicalAssessments, recordPhysicalAssessment, PhysicalAssessmentError } from "../physical-assessment";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import type { PhysicalAssessmentInput } from "@/lib/apym/physical-assessment-contract";
import { createHash } from "node:crypto";

const gymId = "22222222-2222-4222-8222-222222222222";
const accountId = "33333333-3333-4333-8333-333333333333";
const tenantId = "11111111-1111-4111-8111-111111111111";
const trainerId = "trainer-1";
const memberId = "member-1";
const trainerAuthId = "44444444-4444-4444-8444-444444444444";
const memberAuthId = "55555555-5555-4555-8555-555555555555";
const sourceEventId = "66666666-6666-4666-8666-666666666666";
const now = new Date("2026-11-22T12:00:00.000Z");
const context: GymAuthorizationContext = {
  userId: trainerId, accountId, gymId, accountMemberRole: "STAFF", gymStaffRole: "TRAINER", userActive: true,
};
const assessment: PhysicalAssessmentInput = {
  sourceEventId, assessedAt: "2026-11-22T11:00:00.000Z", notes: null,
  measurements: [{ metric: "body_weight", value: 72.5, unit: "kg" }],
};

function database(overrides: Record<string, any> = {}) {
  const row = {
    id: "assessment-1", gymId, memberId, trainerUserId: trainerId, sourceEventId, version: 1,
    assessedAt: new Date(assessment.assessedAt), notes: null, requestHash: "", Measurements: [], Trainer: { id: trainerId, name: "Trainer" },
  };
  const tx: Record<string, any> = {
    memberPhysicalAssessment: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation(async ({ data }: any) => ({ ...row, ...data, requestHash: data.requestHash })),
    },
    member: { findFirst: jest.fn().mockResolvedValue({ id: memberId }) },
    user: { findFirst: jest.fn().mockResolvedValue({ id: trainerId }) },
    gymStaffAssignment: { findFirst: jest.fn().mockResolvedValue({ id: "staff-1" }) },
    trainerClient: { findFirst: jest.fn().mockResolvedValue({ startDate: new Date("2026-11-01T00:00:00Z"), endDate: new Date("2026-12-01T00:00:00Z"), isActive: true }) },
    apymGymTenantLink: { findFirst: jest.fn().mockResolvedValue({ tenantId }) },
    apymTrainerIdentityLink: { findFirst: jest.fn().mockResolvedValue({ authUserId: trainerAuthId }) },
    apymMemberIdentityLink: { findFirst: jest.fn().mockResolvedValue({ authUserId: memberAuthId }) },
    apymIntegrationOutbox: { create: jest.fn().mockResolvedValue({ id: "outbox-1" }) },
    auditLog: { create: jest.fn().mockResolvedValue({ id: "audit-1" }) },
  };
  for (const [key, value] of Object.entries(overrides)) tx[key] = { ...tx[key], ...value };
  return { ...tx, $transaction: jest.fn(async (callback: (tx: Record<string, any>) => Promise<unknown>) => callback(tx)), tx, row } as any;
}

describe("canonical trainer physical assessments", () => {
  it("lists only same-gym assessments for an actively delegated trainer with both APYM identity links", async () => {
    const db = database();
    const result = await listPhysicalAssessments({ context, memberId, database: db });
    expect(result).toEqual([]);
    expect(db.tx.member.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: memberId, gymId, status: "ACTIVE", deletedAt: null } }));
    expect(db.tx.trainerClient.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ trainerId, memberId, gymId, isActive: true }) }));
    expect(db.tx.apymTrainerIdentityLink.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId, trainerUserId: trainerId, status: "ACTIVE", revokedAt: null }) }));
    expect(db.tx.apymMemberIdentityLink.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId, memberId, status: "ACTIVE", revokedAt: null }) }));
    expect(db.tx.memberPhysicalAssessment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { gymId, memberId } }));
  });

  it.each([
    ["revoked delegation", { trainerClient: { findFirst: jest.fn().mockResolvedValue(null) } }, 403],
    ["missing tenant identity", { apymGymTenantLink: { findFirst: jest.fn().mockResolvedValue(null) } }, 409],
    ["revoked member identity", { apymMemberIdentityLink: { findFirst: jest.fn().mockResolvedValue(null) } }, 409],
  ])("denies assessment history for %s", async (_label, overrides, status) => {
    const db = database(overrides);
    await expect(listPhysicalAssessments({ context, memberId, database: db }))
      .rejects.toMatchObject({ status });
    expect(db.tx.memberPhysicalAssessment.findMany).not.toHaveBeenCalled();
  });

  it("requires the current, explicit, expiring trainer delegation and identity mappings", async () => {
    const db = database();
    const result = await recordPhysicalAssessment({ context, memberId, actorUserId: trainerId, assessment, database: db, now });
    expect(result.duplicate).toBe(false);
    expect(db.tx.memberPhysicalAssessment.create).toHaveBeenCalledTimes(1);
    expect(db.tx.memberPhysicalAssessment.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        Measurements: { create: [{ metric: "BODY_WEIGHT", value: 72.5, unit: "kg" }] },
      }),
    }));
    expect(db.tx.apymIntegrationOutbox.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        sourceEventId, tenantId, gymId, memberId, memberAuthUserId: memberAuthId,
        actorUserId: trainerId, actorAuthUserId: trainerAuthId, eventType: "assessment.created", sourceVersion: 1,
      }),
    }));
  });

  it.each([
    ["missing member", { member: { findFirst: jest.fn().mockResolvedValue(null) } }, "member_not_found"],
    ["missing delegation", { trainerClient: { findFirst: jest.fn().mockResolvedValue(null) } }, "active_expiring_trainer_delegation_required"],
    ["open-ended legacy delegation", { trainerClient: { findFirst: jest.fn().mockResolvedValue({ startDate: new Date("2026-11-01"), endDate: null, isActive: true }) } }, "active_expiring_trainer_delegation_required"],
    ["missing APYM identity", { apymMemberIdentityLink: { findFirst: jest.fn().mockResolvedValue(null) } }, "apym_identity_links_required"],
  ])("fails closed for %s", async (_label, overrides, code) => {
    const db = database(overrides);
    await expect(recordPhysicalAssessment({ context, memberId, actorUserId: trainerId, assessment, database: db, now }))
      .rejects.toMatchObject({ code });
    expect(db.tx.memberPhysicalAssessment.create).not.toHaveBeenCalled();
    expect(db.tx.apymIntegrationOutbox.create).not.toHaveBeenCalled();
  });

  it("rejects an idempotency key reused with a different payload", async () => {
    const db = database({ memberPhysicalAssessment: { findUnique: jest.fn().mockResolvedValue({ gymId, memberId, requestHash: "different" }) } });
    await expect(recordPhysicalAssessment({ context, memberId, actorUserId: trainerId, assessment, database: db, now }))
      .rejects.toMatchObject({ code: "idempotency_key_conflict", status: 409 });
    expect(db.tx.memberPhysicalAssessment.create).not.toHaveBeenCalled();
  });

  it.each([
    ["revoked delegation", { trainerClient: { findFirst: jest.fn().mockResolvedValue(null) } }, "active_expiring_trainer_delegation_required"],
    ["revoked member identity", { apymMemberIdentityLink: { findFirst: jest.fn().mockResolvedValue(null) } }, "apym_identity_links_required"],
  ])("requires current authorization before returning an idempotent replay after %s", async (_label, overrides, code) => {
    const requestHash = createHash("sha256").update(JSON.stringify(assessment)).digest("hex");
    const db = database({
      memberPhysicalAssessment: {
        findUnique: jest.fn().mockResolvedValue({ ...database().row, requestHash }),
      },
      ...overrides,
    });

    await expect(recordPhysicalAssessment({ context, memberId, actorUserId: trainerId, assessment, database: db, now }))
      .rejects.toMatchObject({ code });
    expect(db.tx.memberPhysicalAssessment.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a request if the authenticated actor differs from the selected trainer", async () => {
    const db = database();
    await expect(recordPhysicalAssessment({ context, memberId, actorUserId: "other-trainer", assessment, database: db, now }))
      .rejects.toBeInstanceOf(PhysicalAssessmentError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
