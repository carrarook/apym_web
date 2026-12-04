import { createHash, randomUUID } from "node:crypto";
import { ApymFeePolicySyncStatus, PaymentMethod, Prisma, type PrismaClient } from "@prisma/client";
import { hasPermission } from "@/lib/permissions";
import type { GymAuthorizationContext } from "@/lib/rbac/types";
import { prisma } from "@/lib/prisma";
import type { GymGatewayFeePolicyInput } from "@/lib/apym/gym-gateway-fee-policy";
import { resolveApymAdminIdentity } from "@/lib/apym/admin-identity";
import { ApymFeePolicyForwardError } from "@/lib/apym/apym-fee-policy-errors";
import type { ApymFeePolicyResponse } from "@/lib/apym/gymkhana-s2s-client";

export class ApymFeePolicyAdminError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 | 422 | 502 | 503) {
    super(code);
    this.name = "ApymFeePolicyAdminError";
  }
}

export type ApymFeePolicyMethod = "pix" | "card";
type ApymFeePolicyForwarder = (input: {
  authUserId: string; gymkhanaUserId: string; tenantId: string; gymId: string;
  method: ApymFeePolicyMethod; idempotencyKey: string; jwtId: string; policy: GymGatewayFeePolicyInput;
}, options?: { env?: NodeJS.ProcessEnv }) => Promise<ApymFeePolicyResponse>;

export function apymFeePolicyRequestFingerprint(input: {
  tenantId: string;
  gymId: string;
  adminUserId: string;
  authUserId: string;
  method: ApymFeePolicyMethod;
  policy: GymGatewayFeePolicyInput;
}): string {
  const canonical = JSON.stringify({
    tenantId: input.tenantId.toLowerCase(),
    gymId: input.gymId.toLowerCase(),
    adminUserId: input.adminUserId,
    authUserId: input.authUserId.toLowerCase(),
    method: input.method,
    disposition: input.policy.disposition,
    rate: input.policy.rate,
    fixedFee: input.policy.fixedFee,
    currencyCode: input.policy.currencyCode,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function toDbMethod(method: ApymFeePolicyMethod): PaymentMethod {
  return method === "pix" ? PaymentMethod.PIX : PaymentMethod.CARD;
}

function resultFromAudit(value: Prisma.JsonValue | null): ApymFeePolicyResponse | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = value as unknown as ApymFeePolicyResponse;
  return result.policyId && result.tenantId && result.version > 0 ? result : null;
}

function safeStatus(error: unknown): { status: 409 | 502 | 503; code: string; upstreamStatus: number | null } {
  if (error instanceof ApymFeePolicyForwardError) {
    const status = error.status === 503 ? 503 : error.status === 409 ? 409 : 502;
    return { status, code: error.code, upstreamStatus: error.status };
  }
  return { status: 503, code: "apym_unavailable", upstreamStatus: null };
}

export async function updateApymFeePolicy(input: {
  authorization: GymAuthorizationContext;
  method: ApymFeePolicyMethod;
  idempotencyKey: string;
  policy: GymGatewayFeePolicyInput;
}, dependencies: {
  database?: PrismaClient;
  forwarder?: ApymFeePolicyForwarder;
  env?: NodeJS.ProcessEnv;
} = {}): Promise<{ result: ApymFeePolicyResponse; replayed: boolean }> {
  const database = dependencies.database ?? prisma;
  const forwarder: ApymFeePolicyForwarder = dependencies.forwarder ?? (async (args, options) => {
    const { forwardApymFeePolicy } = await import("@/lib/apym/gymkhana-s2s-client");
    return forwardApymFeePolicy(args, options);
  });
  const context = input.authorization;
  if (!hasPermission(context, "canEditPayments")) throw new ApymFeePolicyAdminError("forbidden", 403);
  if (!/^[A-Za-z0-9._:-]{1,255}$/.test(input.idempotencyKey)) {
    throw new ApymFeePolicyAdminError("invalid_idempotency_key", 400);
  }

  const env = dependencies.env ?? process.env;
  const workloadIssuer = env.GYMKHANA_INTEGRATION_ISSUER?.trim() || "unconfigured";
  const workloadSubject = env.GYMKHANA_INTEGRATION_WORKLOAD?.trim() || "unconfigured";
  const jwtId = randomUUID();
  let auditId = "";
  let tenantId = "";
  let authUserId = "";
  let hash = "";

  try {
    const prepared = await database.$transaction(async (tx) => {
      const gym = await tx.gym.findFirst({
        where: { id: context.gymId, accountId: context.accountId },
        select: { id: true, currencyCode: true },
      });
      if (!gym) throw new ApymFeePolicyAdminError("gym_unavailable", 404);
      if (gym.currencyCode !== "BRL" || input.policy.currencyCode !== "BRL") {
        throw new ApymFeePolicyAdminError("currency_unsupported", 422);
      }

      const tenantRows = await tx.$queryRaw<Array<{ id: string; tenantId: string }>>`
        SELECT "id", "tenantId" FROM "gymkhana"."ApymGymTenantLink"
        WHERE "gymId" = ${context.gymId}::uuid AND "status" = 'ACTIVE' AND "revokedAt" IS NULL
        FOR SHARE
      `;
      if (tenantRows.length === 0) throw new ApymFeePolicyAdminError("tenant_link_required", 409);
      const activeTenantId = tenantRows[0].tenantId;
      const adminLink = await tx.apymAdminIdentityLink.findFirst({
        where: {
          gymId: context.gymId,
          tenantId: activeTenantId,
          userId: context.userId,
          status: "ACTIVE",
          revokedAt: null,
        },
        select: { id: true, gymId: true, tenantId: true, userId: true, authUserId: true, status: true, revokedAt: true },
      });
      if (!adminLink) throw new ApymFeePolicyAdminError("admin_identity_link_required", 403);
      const identityRows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "gymkhana"."ApymAdminIdentityLink"
        WHERE "id" = ${adminLink.id} AND "status" = 'ACTIVE' AND "revokedAt" IS NULL
        FOR SHARE
      `;
      if (identityRows.length === 0) throw new ApymFeePolicyAdminError("admin_identity_link_required", 403);
      const mappedAuthUserId = resolveApymAdminIdentity({
        hasFinancialPermission: hasPermission(context, "canEditPayments"),
        gymId: context.gymId,
        tenantId: activeTenantId,
        authenticatedUserId: context.userId,
        link: adminLink,
      });
      const requestHash = apymFeePolicyRequestFingerprint({
        tenantId: activeTenantId,
        gymId: context.gymId,
        adminUserId: context.userId,
        authUserId: mappedAuthUserId,
        method: input.method,
        policy: input.policy,
      });
      const existing = await tx.apymFeePolicySyncAudit.findUnique({
        where: { gymId_idempotencyKey: { gymId: context.gymId, idempotencyKey: input.idempotencyKey } },
      });
      if (existing) {
        if (existing.tenantId !== activeTenantId || existing.adminUserId !== context.userId
          || existing.authUserId.toLowerCase() !== mappedAuthUserId.toLowerCase()
          || existing.adminIdentityLinkId !== adminLink.id) {
          throw new ApymFeePolicyAdminError("admin_identity_diverged", 409);
        }
        if (existing.requestFingerprint !== requestHash) {
          throw new ApymFeePolicyAdminError("idempotency_key_conflict", 409);
        }
        if (existing.status === ApymFeePolicySyncStatus.SUCCEEDED) {
          const savedResponse = resultFromAudit(existing.responsePayload);
          if (!savedResponse) throw new ApymFeePolicyAdminError("stored_apym_response_invalid", 503);
          return { replayed: true as const, result: savedResponse };
        }
        await tx.apymFeePolicySyncAudit.update({
          where: { id: existing.id },
          data: {
            status: ApymFeePolicySyncStatus.REQUESTED,
            jwtId,
            workloadIssuer,
            workloadSubject,
            errorCode: null,
            responseStatus: null,
            responsePayload: Prisma.DbNull,
            completedAt: null,
          },
        });
        return { replayed: false as const, id: existing.id, tenantId: activeTenantId, authUserId: mappedAuthUserId, requestHash };
      }

      const audit = await tx.apymFeePolicySyncAudit.create({
        data: {
          gymId: context.gymId,
          tenantId: activeTenantId,
          adminUserId: context.userId,
          authUserId: mappedAuthUserId,
          adminIdentityLinkId: adminLink.id,
          method: toDbMethod(input.method),
          disposition: input.policy.disposition === "absorbed" ? "ABSORBED" : "PASSED_TO_CUSTOMER",
          rate: input.policy.rate,
          fixedFee: input.policy.fixedFee,
          currencyCode: "BRL",
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: requestHash,
          workloadIssuer,
          workloadSubject,
          jwtId,
          status: ApymFeePolicySyncStatus.REQUESTED,
        },
        select: { id: true },
      });
      return { replayed: false as const, id: audit.id, tenantId: activeTenantId, authUserId: mappedAuthUserId, requestHash };
    });

    if (prepared.replayed) return { result: prepared.result, replayed: true };
    auditId = prepared.id;
    tenantId = prepared.tenantId;
    authUserId = prepared.authUserId;
    hash = prepared.requestHash;
  } catch (error) {
    if (error instanceof ApymFeePolicyAdminError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ApymFeePolicyAdminError("idempotency_key_conflict", 409);
    }
    throw new ApymFeePolicyAdminError("fee_policy_preflight_unavailable", 503);
  }

  try {
    const result = await forwarder({
      authUserId,
      gymkhanaUserId: context.userId,
      tenantId,
      gymId: context.gymId,
      method: input.method,
      idempotencyKey: input.idempotencyKey,
      jwtId,
      policy: input.policy,
    }, { env });
    if (result.tenantId.toLowerCase() !== tenantId.toLowerCase()) {
      throw new ApymFeePolicyForwardError(502, "apym_identity_divergent");
    }
    await database.apymFeePolicySyncAudit.update({
      where: { id: auditId },
      data: {
        status: ApymFeePolicySyncStatus.SUCCEEDED,
        policyVersion: result.version,
        remotePolicyId: result.policyId,
        responseStatus: 200,
        responsePayload: result as Prisma.InputJsonValue,
        completedAt: new Date(),
      },
    });
    return { result, replayed: false };
  } catch (error) {
    const failure = safeStatus(error);
    await database.apymFeePolicySyncAudit.update({
      where: { id: auditId },
      data: {
        status: ApymFeePolicySyncStatus.FAILED,
        requestFingerprint: hash,
        responseStatus: failure.upstreamStatus,
        responsePayload: Prisma.JsonNull,
        errorCode: failure.code,
        completedAt: new Date(),
      },
    }).catch(() => undefined);
    throw new ApymFeePolicyAdminError(failure.code, failure.status);
  }
}
