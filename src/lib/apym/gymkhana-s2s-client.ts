import { readFile } from "node:fs/promises";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { SignJWT, importPKCS8 } from "jose";
import { z } from "zod";
import type { WorkoutDelegationBatchPayload } from "./workout-delegation-dispatch";
import { getGymkhanaPublicJwks } from "./gymkhana-jwks";
import type { GymGatewayFeePolicyInput } from "./gym-gateway-fee-policy";
import { ApymFeePolicyForwardError } from "./apym-fee-policy-errors";
export { ApymFeePolicyForwardError } from "./apym-fee-policy-errors";

const ApymFeePolicyResponseSchema = z.object({
  policyId: z.string().uuid(),
  tenantId: z.string().uuid(),
  method: z.enum(["pix", "card"]),
  version: z.number().int().positive().safe(),
  disposition: z.enum(["absorbed_by_gym", "passed_to_member"]),
  rate: z.number().finite().min(0).max(0.999999),
  fixedFee: z.number().finite().nonnegative(),
  currencyCode: z.literal("BRL"),
  createdAt: z.iso.datetime({ offset: true }),
}).strict();

export type ApymFeePolicyResponse = z.infer<typeof ApymFeePolicyResponseSchema>;

const ApymExerciseCatalogResponseSchema = z.object({
  items: z.array(z.object({
    exerciseId: z.string().uuid(),
    name: z.string().min(1).max(200),
    instructions: z.string().nullable(),
  }).strict()).max(100),
}).strict();

const ApymWorkoutPublicationResponseSchema = z.object({
  prescriptionVersionId: z.string().uuid(),
  planId: z.string().uuid(),
  version: z.number().int().positive().safe(),
  status: z.literal("published"),
  duplicate: z.boolean(),
}).strict();

export type ApymWorkoutPublicationResponse = z.infer<typeof ApymWorkoutPublicationResponseSchema>;

export async function signGymkhanaWorkloadAssertion(input: {
  authUserId: string;
  gymkhanaUserId: string;
  tenantId: string;
  gymId: string;
  jwtId: string;
  scope: string;
}, env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<string> {
  const issuer = env.GYMKHANA_INTEGRATION_ISSUER?.trim();
  const audience = env.GYMKHANA_APYM_AUDIENCE?.trim();
  const workload = env.GYMKHANA_INTEGRATION_WORKLOAD?.trim();
  const keyId = env.GYMKHANA_INTEGRATION_KID?.trim();
  const keyPath = env.GYMKHANA_INTEGRATION_PRIVATE_KEY_PATH?.trim();
  if (!issuer || !audience || !workload || !keyId || !keyPath || !input.scope.trim()) {
    throw new ApymFeePolicyForwardError(503, "s2s_signing_not_configured");
  }
  try {
    const issuerUrl = new URL(issuer);
    if (issuerUrl.protocol !== "https:" || issuer.endsWith("/")) throw new Error("invalid_issuer");
    const publishedKey = getGymkhanaPublicJwks(env)?.keys.find((key) => key.kid === keyId);
    if (!publishedKey) throw new Error("active_kid_not_published");
    const pem = await readFile(keyPath, "utf8");
    const publicPart = createPublicKey(createPrivateKey(pem)).export({ format: "jwk" });
    if (publicPart.x !== publishedKey.x || publicPart.y !== publishedKey.y) throw new Error("published_key_mismatch");
    const privateKey = await importPKCS8(pem, "ES256");
    const issuedAt = Math.floor(now.getTime() / 1000);
    return new SignJWT({
      "act.sub": input.gymkhanaUserId,
      apym_tenant_id: input.tenantId.toLowerCase(),
      gymkhana_gym_id: input.gymId.toLowerCase(),
      workload,
      scope: input.scope,
    })
      .setProtectedHeader({ alg: "ES256", typ: "JWT", kid: keyId })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(input.authUserId.toLowerCase())
      .setJti(input.jwtId)
      .setIssuedAt(issuedAt)
      .setNotBefore(issuedAt)
      .setExpirationTime(issuedAt + 90)
      .sign(privateKey);
  } catch (error) {
    if (error instanceof ApymFeePolicyForwardError) throw error;
    throw new ApymFeePolicyForwardError(503, "s2s_signing_configuration_invalid");
  }
}

export async function signGymkhanaFeePolicyAssertion(input: {
  authUserId: string;
  gymkhanaUserId: string;
  tenantId: string;
  gymId: string;
  jwtId: string;
}, env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<string> {
  return signGymkhanaWorkloadAssertion({ ...input, scope: "payment-fees:write" }, env, now);
}

export async function fetchApymExerciseCatalog(input: {
  authUserId: string;
  gymkhanaUserId: string;
  tenantId: string;
  gymId: string;
  search?: string;
  limit?: number;
  jwtId: string;
}, options: { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: Date } = {}) {
  const env = options.env ?? process.env;
  const target = apymBaseUrl(env);
  const token = await signGymkhanaWorkloadAssertion({ ...input, scope: "workouts:catalog:read" }, env, options.now);
  const url = new URL(`/api/v1/integrations/gymkhana/tenants/${encodeURIComponent(input.tenantId)}/exercises`, target);
  if (input.search) url.searchParams.set("search", input.search);
  if (input.limit !== undefined) url.searchParams.set("limit", String(input.limit));
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(url, {
      method: "GET", headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new ApymFeePolicyForwardError(503, "apym_unavailable");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw forwardError(response.status, body);
  const parsed = ApymExerciseCatalogResponseSchema.safeParse(body);
  if (!parsed.success) throw new ApymFeePolicyForwardError(502, "apym_catalog_contract_invalid");
  return parsed.data;
}

export async function publishApymWorkoutPrescription(input: {
  authUserId: string;
  gymkhanaUserId: string;
  tenantId: string;
  gymId: string;
  idempotencyKey: string;
  jwtId: string;
  request: { memberId: string; planId: string; snapshot: { items: Array<Record<string, unknown>> } };
}, options: { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: Date } = {}): Promise<ApymWorkoutPublicationResponse> {
  const env = options.env ?? process.env;
  const target = apymBaseUrl(env);
  const token = await signGymkhanaWorkloadAssertion({ ...input, scope: "workouts:publish" }, env, options.now);
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(new URL(
      `/api/v1/integrations/gymkhana/tenants/${encodeURIComponent(input.tenantId)}/workout-prescriptions`, target,
    ), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": input.idempotencyKey },
      body: JSON.stringify(input.request), cache: "no-store", signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new ApymFeePolicyForwardError(503, "apym_unavailable");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw forwardError(response.status, body);
  const parsed = ApymWorkoutPublicationResponseSchema.safeParse(body);
  if (!parsed.success || parsed.data.planId.toLowerCase() !== input.request.planId.toLowerCase()) {
    throw new ApymFeePolicyForwardError(502, "apym_workout_publication_contract_invalid");
  }
  return parsed.data;
}


const ApymDelegationBatchResponseSchema = z.object({
  batchVersion: z.number().int().positive().safe(),
  accepted: z.number().int().nonnegative().safe(),
  duplicate: z.boolean(),
}).strict();

export async function sendApymWorkoutDelegationBatch(input: {
  authUserId: string;
  gymkhanaUserId: string;
  tenantId: string;
  gymId: string;
  idempotencyKey: string;
  jwtId: string;
  request: import("./workout-delegation-dispatch").WorkoutDelegationBatchPayload;
}, options: { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: Date } = {}) {
  const env = options.env ?? process.env;
  const target = apymBaseUrl(env);
  const token = await signGymkhanaWorkloadAssertion({ ...input, scope: "workout-delegations:write" }, env, options.now);
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(new URL(
      "/api/v1/integrations/gymkhana/tenants/" + encodeURIComponent(input.tenantId) + "/workout-delegations/batches",
      target,
    ), {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "Idempotency-Key": input.idempotencyKey },
      body: JSON.stringify(input.request),
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new ApymFeePolicyForwardError(503, "apym_unavailable");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw forwardError(response.status, body);
  const parsed = ApymDelegationBatchResponseSchema.safeParse(body);
  if (!parsed.success || parsed.data.batchVersion !== input.request.batchVersion
    || parsed.data.accepted !== input.request.entries.length) {
    throw new ApymFeePolicyForwardError(502, "apym_delegation_batch_contract_invalid");
  }
  return parsed.data;
}


const IdentityProjectionResponseSchema = z.object({
  identityType: z.enum(["admin", "trainer", "member"]),
  gymkhanaIdentityId: z.string().min(1),
  authUserId: z.string().uuid(),
  sourceVersion: z.number().int().positive().safe(),
  status: z.enum(["active", "revoked"]),
  duplicate: z.boolean(),
}).strict();
const AssessmentForwardResponseSchema = z.object({
  assessmentId: z.string().uuid(), sourceAssessmentId: z.string().min(1),
  sourceVersion: z.number().int().positive().safe(), assessedAt: z.iso.datetime({ offset: true }), duplicate: z.boolean(),
}).strict();
const NotificationForwardResponseSchema = z.object({
  notificationId: z.string().uuid(), sourceEventId: z.string().uuid(),
  status: z.enum(["scheduled", "suppressed"]), duplicate: z.boolean(),
}).strict();
const MemberProgressSchema = z.object({
  loads: z.array(z.object({
    sessionId: z.string().uuid(), setId: z.string().uuid(), exerciseId: z.string().uuid(),
    exerciseName: z.string().optional(), loadKg: z.number().finite().nonnegative(),
    repetitions: z.number().int().nonnegative(), performedAt: z.iso.datetime({ offset: true }),
  }).strict()).max(1000),
  measurements: z.array(z.object({
    assessmentId: z.string().min(1), metric: z.string().min(1),
    value: z.number().finite(), unit: z.string().min(1), measuredAt: z.iso.datetime({ offset: true }),
  }).strict()).max(1000),
}).strict();

async function callApymS2s<T>(input: {
  authUserId: string; gymkhanaUserId: string; tenantId: string; gymId: string;
  jwtId: string; scope: string; method: "GET" | "POST"; path: string;
  body?: unknown; idempotencyKey?: string; query?: Record<string, string | undefined>;
}, schema: z.ZodType<T>, options: { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: Date } = {}): Promise<T> {
  const env = options.env ?? process.env;
  const target = apymBaseUrl(env);
  const token = await signGymkhanaWorkloadAssertion(input, env, options.now);
  const url = new URL(input.path, target);
  for (const [key, value] of Object.entries(input.query ?? {})) if (value) url.searchParams.set(key, value);
  const headers: Record<string, string> = { Authorization: "Bearer " + token };
  if (input.body !== undefined) headers["Content-Type"] = "application/json";
  if (input.idempotencyKey) headers["Idempotency-Key"] = input.idempotencyKey;
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(url, {
      method: input.method, headers, ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      cache: "no-store", signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new ApymFeePolicyForwardError(503, "apym_unavailable");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw forwardError(response.status, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApymFeePolicyForwardError(502, "apym_s2s_contract_invalid");
  return parsed.data;
}

export async function sendApymIdentityProjection(input: {
  authUserId: string; gymkhanaUserId: string; tenantId: string; gymId: string;
  idempotencyKey: string; jwtId: string;
  request: { sourceEventId: string; identityType: "admin" | "trainer" | "member"; gymkhanaIdentityId: string; authUserId: string; sourceVersion: number; status: "active" | "revoked" };
}, options: { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: Date } = {}) {
  const tenant = encodeURIComponent(input.tenantId);
  return callApymS2s({
    ...input, scope: "identities:write", method: "POST",
    path: "/api/v1/integrations/gymkhana/tenants/" + tenant + "/identity-links",
    body: input.request, idempotencyKey: input.idempotencyKey,
  }, IdentityProjectionResponseSchema, options);
}

export async function sendApymAssessmentProjection(input: {
  authUserId: string; gymkhanaUserId: string; tenantId: string; gymId: string;
  memberAuthUserId: string; idempotencyKey: string; jwtId: string; request: unknown;
}, options: { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: Date } = {}) {
  return callApymS2s({
    ...input, scope: "assessment:write", method: "POST",
    path: "/api/v1/integrations/gymkhana/tenants/" + encodeURIComponent(input.tenantId) +
      "/members/" + encodeURIComponent(input.memberAuthUserId) + "/assessments",
    body: input.request, idempotencyKey: input.idempotencyKey,
  }, AssessmentForwardResponseSchema, options);
}

export async function fetchApymProgress(input: {
  authUserId: string; gymkhanaUserId: string; tenantId: string; gymId: string;
  memberAuthUserId: string; jwtId: string; from?: string; to?: string;
}, options: { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: Date } = {}) {
  return callApymS2s({
    ...input, scope: "progress:read", method: "GET",
    path: "/api/v1/integrations/gymkhana/tenants/" + encodeURIComponent(input.tenantId) +
      "/members/" + encodeURIComponent(input.memberAuthUserId) + "/progress",
    query: { from: input.from, to: input.to },
  }, MemberProgressSchema, options);
}

export async function sendApymNotificationProjection(input: {
  authUserId: string; gymkhanaUserId: string; tenantId: string; gymId: string;
  memberAuthUserId: string; idempotencyKey: string; jwtId: string; request: unknown;
}, options: { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: Date } = {}) {
  return callApymS2s({
    ...input, scope: "notifications:events:write", method: "POST",
    path: "/api/v1/integrations/gymkhana/tenants/" + encodeURIComponent(input.tenantId) +
      "/members/" + encodeURIComponent(input.memberAuthUserId) + "/notification-events",
    body: input.request, idempotencyKey: input.idempotencyKey,
  }, NotificationForwardResponseSchema, options);
}


function apymBaseUrl(env: NodeJS.ProcessEnv): URL {
  try {
    const target = new URL(env.APYM_BASE_URL?.trim() ?? "");
    const allowLocalE2eHttp = env.NODE_ENV !== "production"
      && env.APYM_E2E_INTERNAL_HTTP_APYM === "true"
      && target.protocol === "http:"
      && target.hostname === "apym-workout-middleware"
      && target.port === "8081";
    if ((target.protocol !== "https:" && !allowLocalE2eHttp) || target.username || target.password) throw new Error("invalid_url");
    return target;
  } catch {
    throw new ApymFeePolicyForwardError(503, "apym_base_url_invalid");
  }
}

function forwardError(status: number, body: unknown): ApymFeePolicyForwardError {
  const code = typeof body === "object" && body !== null && "code" in body && typeof body.code === "string" && /^[a-z0-9_]{1,80}$/.test(body.code)
    ? body.code : `apym_http_${status}`;
  return new ApymFeePolicyForwardError(status, code, body);
}

export async function forwardApymFeePolicy(input: {
  authUserId: string;
  gymkhanaUserId: string;
  tenantId: string;
  gymId: string;
  method: "pix" | "card";
  idempotencyKey: string;
  jwtId: string;
  policy: GymGatewayFeePolicyInput;
}, options: {
  env?: NodeJS.ProcessEnv;
  fetcher?: typeof fetch;
  now?: Date;
} = {}): Promise<ApymFeePolicyResponse> {
  const env = options.env ?? process.env;
  const baseUrl = env.APYM_BASE_URL?.trim();
  let target: URL;
  try {
    target = new URL(baseUrl ?? "");
    if (target.protocol !== "https:" || target.username || target.password) throw new Error("invalid_url");
  } catch {
    throw new ApymFeePolicyForwardError(503, "apym_base_url_invalid");
  }
  const token = await signGymkhanaFeePolicyAssertion({
    authUserId: input.authUserId,
    gymkhanaUserId: input.gymkhanaUserId,
    tenantId: input.tenantId,
    gymId: input.gymId,
    jwtId: input.jwtId,
  }, env, options.now);
  const disposition = input.policy.disposition === "absorbed" ? "absorbed_by_gym" : "passed_to_member";
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(new URL(
      `/api/v1/integrations/gymkhana/tenants/${encodeURIComponent(input.tenantId)}/payment-fee-policies/${input.method}`,
      target,
    ), {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      body: JSON.stringify({ disposition, rate: input.policy.rate, fixedFee: input.policy.fixedFee, currencyCode: "BRL" }),
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new ApymFeePolicyForwardError(503, "apym_unavailable");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const code = typeof body?.code === "string" && /^[a-z0-9_]{1,80}$/.test(body.code)
      ? body.code
      : `apym_http_${response.status}`;
    throw new ApymFeePolicyForwardError(response.status, code, body);
  }
  const parsed = ApymFeePolicyResponseSchema.safeParse(body);
  if (!parsed.success || parsed.data.tenantId.toLowerCase() !== input.tenantId.toLowerCase()
    || parsed.data.method !== input.method || parsed.data.disposition !== disposition
    || parsed.data.rate !== input.policy.rate || parsed.data.fixedFee !== input.policy.fixedFee) {
    throw new ApymFeePolicyForwardError(502, "apym_response_contract_invalid");
  }
  return parsed.data;
}
