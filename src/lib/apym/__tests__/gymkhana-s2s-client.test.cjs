const assert = require("node:assert/strict");
const { after, describe, it } = require("node:test");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { exportJWK, exportPKCS8, generateKeyPair, jwtVerify, createLocalJWKSet } = require("jose");
const { forwardApymFeePolicy, fetchApymExerciseCatalog, publishApymWorkoutPrescription, sendApymWorkoutDelegationBatch } = require("../gymkhana-s2s-client.ts");

const scratchDirs = [];
after(async () => {
  await Promise.all(scratchDirs.map((path) => rm(path, { recursive: true, force: true })));
});

describe("Gymkhana to APYM fee-policy S2S client", () => {
  it("signs the mapped Supabase actor and separates Gymkhana actor and workload", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gymkhana-apym-s2s-"));
    scratchDirs.push(dir);
    const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
    const publicJwk = await exportJWK(publicKey);
    const privatePem = await exportPKCS8(privateKey);
    const keyPath = join(dir, "signing-key.pem");
    await writeFile(keyPath, privatePem, { mode: 0o600 });
    const keyId = "gymkhana-test-2026-11";
    const env = {
      GYMKHANA_INTEGRATION_ISSUER: "https://gymkhana.example.test/integrations/apym",
      GYMKHANA_APYM_AUDIENCE: "apym-api",
      GYMKHANA_INTEGRATION_WORKLOAD: "gymkhana-finance-api",
      GYMKHANA_INTEGRATION_KID: keyId,
      GYMKHANA_INTEGRATION_PRIVATE_KEY_PATH: keyPath,
      GYMKHANA_PUBLIC_JWKS_JSON: JSON.stringify({ keys: [{
        ...publicJwk, kid: keyId, use: "sig", alg: "ES256", key_ops: ["verify"],
      }] }),
      APYM_BASE_URL: "https://apym.example.test",
    };
    const authUserId = "33333333-3333-4333-8333-333333333333";
    const tenantId = "11111111-1111-4111-8111-111111111111";
    const gymId = "22222222-2222-4222-8222-222222222222";
    const responseBody = {
      policyId: "44444444-4444-4444-8444-444444444444",
      tenantId, method: "pix", version: 8, disposition: "passed_to_member",
      rate: 0.0125, fixedFee: 0.5, currencyCode: "BRL", createdAt: "2026-11-20T12:00:00Z",
    };
    let sentUrl;
    let sentRequest;
    const result = await forwardApymFeePolicy({
      authUserId,
      gymkhanaUserId: "gym-user-1",
      tenantId,
      gymId,
      method: "pix",
      idempotencyKey: "policy-change-1",
      jwtId: "55555555-5555-4555-8555-555555555555",
      policy: { disposition: "passedToCustomer", rate: 0.0125, fixedFee: 0.5, currencyCode: "BRL" },
    }, {
      env,
      now: new Date("2026-11-20T12:00:00Z"),
      fetcher: async (url, request) => {
        sentUrl = String(url);
        sentRequest = request;
        return new Response(JSON.stringify(responseBody), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });

    assert.deepEqual(result, responseBody);
    assert.equal(sentUrl, `https://apym.example.test/api/v1/integrations/gymkhana/tenants/${tenantId}/payment-fee-policies/pix`);
    const token = sentRequest.headers.Authorization.slice("Bearer ".length);
    const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet({
      keys: [{ ...publicJwk, kid: keyId, use: "sig", alg: "ES256" }],
    }), {
      issuer: env.GYMKHANA_INTEGRATION_ISSUER,
      audience: env.GYMKHANA_APYM_AUDIENCE,
      currentDate: new Date("2026-11-20T12:00:00Z"),
    });
    assert.equal(protectedHeader.kid, keyId);
    assert.equal(payload.sub, authUserId);
    assert.equal(payload["act.sub"], "gym-user-1");
    assert.equal(payload.apym_tenant_id, tenantId);
    assert.equal(payload.gymkhana_gym_id, gymId);
    assert.equal(payload.workload, "gymkhana-finance-api");
    assert.equal(payload.scope, "payment-fees:write");
    assert.equal(payload.exp - payload.iat, 90);
    assert.equal(sentRequest.headers["Idempotency-Key"], "policy-change-1");
    assert.deepEqual(JSON.parse(sentRequest.body), {
      disposition: "passed_to_member", rate: 0.0125, fixedFee: 0.5, currencyCode: "BRL",
    });
  });
});

describe("Gymkhana to APYM workout S2S client", () => {
  async function fixture() {
    const dir = await mkdtemp(join(tmpdir(), "gymkhana-apym-workout-s2s-"));
    scratchDirs.push(dir);
    const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
    const jwk = await exportJWK(publicKey);
    const keyPath = join(dir, "signing-key.pem");
    await writeFile(keyPath, await exportPKCS8(privateKey), { mode: 0o600 });
    const keyId = "gymkhana-workout-test-kid";
    return {
      jwk,
      keyId,
      env: {
        GYMKHANA_INTEGRATION_ISSUER: "https://gymkhana.example.test/integrations/apym",
        GYMKHANA_APYM_AUDIENCE: "apym-api",
        GYMKHANA_INTEGRATION_WORKLOAD: "gymkhana-api",
        GYMKHANA_INTEGRATION_KID: keyId,
        GYMKHANA_INTEGRATION_PRIVATE_KEY_PATH: keyPath,
        GYMKHANA_PUBLIC_JWKS_JSON: JSON.stringify({ keys: [{ ...jwk, kid: keyId, use: "sig", alg: "ES256", key_ops: ["verify"] }] }),
        APYM_BASE_URL: "https://apym.example.test",
      },
    };
  }

  const actor = {
    authUserId: "33333333-3333-4333-8333-333333333333",
    gymkhanaUserId: "gym-user-1",
    tenantId: "11111111-1111-4111-8111-111111111111",
    gymId: "22222222-2222-4222-8222-222222222222",
    jwtId: "55555555-5555-4555-8555-555555555555",
  };

  it("reads the APYM exercise catalog using a scoped short-lived assertion", async () => {
    const { env, jwk, keyId } = await fixture();
    let sent;
    const result = await fetchApymExerciseCatalog({ ...actor, search: "remo", limit: 12 }, {
      env,
      now: new Date("2026-11-22T12:00:00Z"),
      fetcher: async (url, request) => {
        sent = { url: String(url), request };
        return new Response(JSON.stringify({ items: [{ exerciseId: "44444444-4444-4444-8444-444444444444", name: "Remada", instructions: null }] }), { status: 200 });
      },
    });
    assert.equal(result.items[0].name, "Remada");
    const token = sent.request.headers.Authorization.slice("Bearer ".length);
    const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet({ keys: [{ ...jwk, kid: keyId, use: "sig", alg: "ES256" }] }), {
      issuer: env.GYMKHANA_INTEGRATION_ISSUER, audience: env.GYMKHANA_APYM_AUDIENCE, currentDate: new Date("2026-11-22T12:00:00Z"),
    });
    assert.equal(new URL(sent.url).pathname, `/api/v1/integrations/gymkhana/tenants/${actor.tenantId}/exercises`);
    assert.equal(new URL(sent.url).searchParams.get("search"), "remo");
    assert.equal(payload.scope, "workouts:catalog:read");
    assert.equal(payload.sub, actor.authUserId);
    assert.equal(protectedHeader.kid, keyId);
    assert.equal(payload.exp - payload.iat, 90);
  });

  it("publishes a tenant-scoped prescription with an idempotency key and publish scope", async () => {
    const { env, jwk, keyId } = await fixture();
    const memberId = "66666666-6666-4666-8666-666666666666";
    const planId = "77777777-7777-4777-8777-777777777777";
    const requestBody = { memberId, planId, snapshot: { items: [{ exerciseId: "44444444-4444-4444-8444-444444444444", name: "Remada", estimatedMinutesPerSet: 2.5, sets: [{ setId: "88888888-8888-4888-8888-888888888888", repetitions: 10, restSeconds: 60 }] }] } };
    let sent;
    const result = await publishApymWorkoutPrescription({ ...actor, idempotencyKey: "prescription-v2", request: requestBody }, {
      env,
      now: new Date("2026-11-22T12:00:00Z"),
      fetcher: async (url, request) => {
        sent = { url: String(url), request };
        return new Response(JSON.stringify({ prescriptionVersionId: "99999999-9999-4999-8999-999999999999", planId, version: 2, status: "published", duplicate: false }), { status: 201 });
      },
    });
    assert.equal(result.version, 2);
    assert.equal(sent.request.headers["Idempotency-Key"], "prescription-v2");
    assert.deepEqual(JSON.parse(sent.request.body), requestBody);
    const token = sent.request.headers.Authorization.slice("Bearer ".length);
    const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet({ keys: [{ ...jwk, kid: keyId, use: "sig", alg: "ES256" }] }), {
      issuer: env.GYMKHANA_INTEGRATION_ISSUER, audience: env.GYMKHANA_APYM_AUDIENCE, currentDate: new Date("2026-11-22T12:00:00Z"),
    });
    assert.equal(new URL(sent.url).pathname, `/api/v1/integrations/gymkhana/tenants/${actor.tenantId}/workout-prescriptions`);
    assert.equal(payload.scope, "workouts:publish");
    assert.equal(payload.sub, actor.authUserId);
    assert.equal(payload["act.sub"], actor.gymkhanaUserId);
    assert.equal(payload.gymkhana_gym_id, actor.gymId);
    assert.equal(protectedHeader.alg, "ES256");
    assert.equal(payload.exp - payload.iat, 90);
  });
});

describe("Gymkhana to APYM delegation outbox client", () => {
  it("sends a versioned tombstone batch with a scoped short-lived assertion and stable idempotency key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gymkhana-apym-delegation-s2s-"));
    scratchDirs.push(dir);
    const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
    const jwk = await exportJWK(publicKey);
    const keyPath = join(dir, "signing-key.pem");
    await writeFile(keyPath, await exportPKCS8(privateKey), { mode: 0o600 });
    const keyId = "gymkhana-delegation-test-kid";
    const env = {
      GYMKHANA_INTEGRATION_ISSUER: "https://gymkhana.example.test/integrations/apym",
      GYMKHANA_APYM_AUDIENCE: "apym-api",
      GYMKHANA_INTEGRATION_WORKLOAD: "gymkhana-api",
      GYMKHANA_INTEGRATION_KID: keyId,
      GYMKHANA_INTEGRATION_PRIVATE_KEY_PATH: keyPath,
      GYMKHANA_PUBLIC_JWKS_JSON: JSON.stringify({ keys: [{ ...jwk, kid: keyId, use: "sig", alg: "ES256", key_ops: ["verify"] }] }),
      APYM_BASE_URL: "https://apym.example.test",
    };
    const tenantId = "11111111-1111-4111-8111-111111111111";
    const gymId = "22222222-2222-4222-8222-222222222222";
    const request = {
      batchVersion: 9,
      entries: [{
        sourceDelegationId: "trainer-client-1",
        trainerAuthUserId: "33333333-3333-4333-8333-333333333333",
        studentAuthUserId: "44444444-4444-4444-8444-444444444444",
        scopes: ["workouts:publish"],
        validFrom: "2026-11-01T00:00:00.000Z",
        expiresAt: "2026-12-01T00:00:00.000Z",
        revokedAt: "2026-11-22T09:00:00.000Z",
      }],
    };
    let sent;
    const result = await sendApymWorkoutDelegationBatch({
      authUserId: "55555555-5555-4555-8555-555555555555",
      gymkhanaUserId: "actor-cuid",
      tenantId, gymId,
      idempotencyKey: "batch-retry-stable-key",
      jwtId: "66666666-6666-4666-8666-666666666666",
      request,
    }, {
      env, now: new Date("2026-11-22T12:00:00Z"),
      fetcher: async (url, init) => {
        sent = { url: String(url), init };
        return new Response(JSON.stringify({ batchVersion: 9, accepted: 1, duplicate: false }), { status: 200 });
      },
    });
    assert.equal(result.accepted, 1);
    assert.equal(sent.url, "https://apym.example.test/api/v1/integrations/gymkhana/tenants/" + tenantId + "/workout-delegations/batches");
    assert.equal(sent.init.headers["Idempotency-Key"], "batch-retry-stable-key");
    assert.deepEqual(JSON.parse(sent.init.body), request);
    const token = sent.init.headers.Authorization.slice("Bearer ".length);
    const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet({ keys: [{ ...jwk, kid: keyId, use: "sig", alg: "ES256" }] }), {
      issuer: env.GYMKHANA_INTEGRATION_ISSUER, audience: env.GYMKHANA_APYM_AUDIENCE, currentDate: new Date("2026-11-22T12:00:00Z"),
    });
    assert.equal(protectedHeader.alg, "ES256");
    assert.equal(protectedHeader.kid, keyId);
    assert.equal(payload.sub, "55555555-5555-4555-8555-555555555555");
    assert.equal(payload["act.sub"], "actor-cuid");
    assert.equal(payload.apym_tenant_id, tenantId);
    assert.equal(payload.gymkhana_gym_id, gymId);
    assert.equal(payload.scope, "workout-delegations:write");
    assert.equal(payload.exp - payload.iat, 90);
  });
});

describe("Gymkhana internal E2E transport guard", () => {
  const input = {
    authUserId: "11111111-1111-4111-8111-111111111111",
    gymkhanaUserId: "e2e-actor",
    tenantId: "22222222-2222-4222-8222-222222222222",
    gymId: "33333333-3333-4333-8333-333333333333",
    idempotencyKey: "transport-test",
    jwtId: "44444444-4444-4444-8444-444444444444",
    request: { batchVersion: 1, entries: [] },
  };

  it("rejects plain HTTP except for the exact internal E2E service in non-production", async () => {
    const rejected = async (env) => assert.rejects(
      sendApymWorkoutDelegationBatch(input, { env }),
      (error) => error.code === "apym_base_url_invalid",
    );
    await rejected({ APYM_BASE_URL: "http://apym-workout-middleware:8081", NODE_ENV: "production", APYM_E2E_INTERNAL_HTTP_APYM: "true" });
    await rejected({ APYM_BASE_URL: "http://localhost:8081", NODE_ENV: "development", APYM_E2E_INTERNAL_HTTP_APYM: "true" });
    await rejected({ APYM_BASE_URL: "http://apym-workout-middleware:8080", NODE_ENV: "development", APYM_E2E_INTERNAL_HTTP_APYM: "true" });
    await rejected({ APYM_BASE_URL: "http://apym-workout-middleware:8081", NODE_ENV: "development" });
    await assert.rejects(
      sendApymWorkoutDelegationBatch(input, { env: { APYM_BASE_URL: "http://apym-workout-middleware:8081", NODE_ENV: "development", APYM_E2E_INTERNAL_HTTP_APYM: "true" } }),
      (error) => error.code === "s2s_signing_not_configured",
    );
  });
});
