import { ApymFeePolicySyncStatus, type PrismaClient } from "@prisma/client";
import {
  apymFeePolicyRequestFingerprint,
  ApymFeePolicyAdminError,
  updateApymFeePolicy,
} from "../apym-fee-policy";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import type { GymGatewayFeePolicyInput } from "@/lib/apym/gym-gateway-fee-policy";

const gymId = "22222222-2222-4222-8222-222222222222";
const tenantId = "11111111-1111-4111-8111-111111111111";
const adminUserId = "gym-admin-1";
const authUserId = "33333333-3333-4333-8333-333333333333";
const policy: GymGatewayFeePolicyInput = {
  disposition: "passedToCustomer", rate: 0.0125, fixedFee: 0.5, currencyCode: "BRL",
};
const authorization: GymAuthorizationContext = {
  userId: adminUserId, accountId: "account-1", gymId,
  accountMemberRole: "ADMIN", gymStaffRole: null, userActive: true,
};
const identity = {
  id: "admin-link-1", gymId, tenantId, userId: adminUserId,
  authUserId, status: "ACTIVE" as const, revokedAt: null,
};
const remoteResult = {
  policyId: "44444444-4444-4444-8444-444444444444",
  tenantId,
  method: "pix" as const,
  version: 8,
  disposition: "passed_to_member" as const,
  rate: 0.0125,
  fixedFee: 0.5,
  currencyCode: "BRL" as const,
  createdAt: "2026-11-20T12:00:00Z",
};

function database(existing: Record<string, unknown> | null) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: "locked", tenantId }]),
    gym: { findFirst: jest.fn().mockResolvedValue({ id: gymId, currencyCode: "BRL" }) },
    apymAdminIdentityLink: { findFirst: jest.fn().mockResolvedValue(identity) },
    apymFeePolicySyncAudit: {
      findUnique: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockResolvedValue({ id: "audit-1" }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const db = {
    $transaction: jest.fn(async (work: (transaction: typeof tx) => unknown) => work(tx)),
    apymFeePolicySyncAudit: { update: jest.fn().mockResolvedValue({}) },
  };
  return { database: db as unknown as PrismaClient, tx, db };
}

function existingAudit(overrides: Record<string, unknown> = {}) {
  return {
    id: "audit-1",
    gymId,
    tenantId,
    adminUserId,
    authUserId,
    adminIdentityLinkId: identity.id,
    method: "PIX",
    disposition: "PASSED_TO_CUSTOMER",
    rate: 0.0125,
    fixedFee: 0.5,
    idempotencyKey: "policy-change-1",
    requestFingerprint: apymFeePolicyRequestFingerprint({
      tenantId, gymId, adminUserId, authUserId, method: "pix", policy,
    }),
    status: ApymFeePolicySyncStatus.SUCCEEDED,
    responsePayload: remoteResult,
    ...overrides,
  };
}

describe("APYM fee policy administration", () => {
  it("denies administrators without financial permission before opening storage", async () => {
    const db = database(null);
    await expect(updateApymFeePolicy({
      authorization: { ...authorization, accountMemberRole: "STAFF", gymStaffRole: "RECEPTION" },
      method: "pix", idempotencyKey: "policy-change-1", policy,
    }, { database: db.database })).rejects.toMatchObject({ code: "forbidden", status: 403 });
    expect(db.db.$transaction).not.toHaveBeenCalled();
  });

  it("replays the audited response without creating another APYM policy version", async () => {
    const db = database(existingAudit());
    const forwarder = jest.fn();
    await expect(updateApymFeePolicy({
      authorization, method: "pix", idempotencyKey: "policy-change-1", policy,
    }, { database: db.database, forwarder: forwarder as never })).resolves.toEqual({ result: remoteResult, replayed: true });
    expect(forwarder).not.toHaveBeenCalled();
    expect(db.tx.apymFeePolicySyncAudit.create).not.toHaveBeenCalled();
  });

  it("rejects an idempotent retry when the active mapping now points to a different Supabase identity", async () => {
    const db = database(existingAudit({ authUserId: "55555555-5555-4555-8555-555555555555" }));
    const forwarder = jest.fn();
    await expect(updateApymFeePolicy({
      authorization, method: "pix", idempotencyKey: "policy-change-1", policy,
    }, { database: db.database, forwarder: forwarder as never })).rejects.toMatchObject({ code: "admin_identity_diverged", status: 409 });
    expect(forwarder).not.toHaveBeenCalled();
  });

  it("rejects reuse of one idempotency key for different policy values", async () => {
    const db = database(existingAudit({ requestFingerprint: "f".repeat(64) }));
    await expect(updateApymFeePolicy({
      authorization, method: "pix", idempotencyKey: "policy-change-1", policy,
    }, { database: db.database })).rejects.toBeInstanceOf(ApymFeePolicyAdminError);
  });
});
