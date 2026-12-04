const assert = require("node:assert/strict");
const { after, describe, it } = require("node:test");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { exportJWK, exportPKCS8, generateKeyPair, jwtVerify, createLocalJWKSet } = require("jose");
const { sendApymAssessmentProjection, fetchApymProgress, sendApymIdentityProjection, sendApymNotificationProjection } = require("../gymkhana-s2s-client.ts");
const dirs = [];
after(async () => Promise.all(dirs.map((path) => rm(path, { recursive: true, force: true }))));
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "gymkhana-apym-s2s-")); dirs.push(dir);
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
  const jwk = await exportJWK(publicKey); const kid = "apym-test-kid"; const keyPath = join(dir, "key.pem");
  await writeFile(keyPath, await exportPKCS8(privateKey), { mode: 0o600 });
  const env = {
    GYMKHANA_INTEGRATION_ISSUER: "https://gymkhana.example.test/integrations/apym",
    GYMKHANA_APYM_AUDIENCE: "apym-api", GYMKHANA_INTEGRATION_WORKLOAD: "gymkhana-api",
    GYMKHANA_INTEGRATION_KID: kid, GYMKHANA_INTEGRATION_PRIVATE_KEY_PATH: keyPath,
    GYMKHANA_PUBLIC_JWKS_JSON: JSON.stringify({ keys: [{ ...jwk, kid, use: "sig", alg: "ES256", key_ops: ["verify"] }] }),
    APYM_BASE_URL: "https://apym.example.test",
  };
  return { env, jwk, kid };
}
const tenantId = "11111111-1111-4111-8111-111111111111";
const gymId = "22222222-2222-4222-8222-222222222222";
const trainerAuth = "33333333-3333-4333-8333-333333333333";
const memberAuth = "44444444-4444-4444-8444-444444444444";
const eventId = "55555555-5555-4555-8555-555555555555";
const jwtId = "66666666-6666-4666-8666-666666666666";
const now = new Date("2026-11-22T12:00:00Z");
describe("APYM assessment and progress S2S client", () => {
  it("forwards canonical assessment idempotently with ES256 trainer and actor claims", async () => {
    const { env, jwk, kid } = await fixture();
    const request = {
      sourceEventId: eventId, sourceAssessmentId: "assessment-cuid", sourceVersion: 3,
      gymkhanaMemberId: "member-cuid", assessedAt: "2026-11-22T10:00:00.000Z",
      notes: null, measurements: [{ metric: "body_weight", value: 72, unit: "kg" }],
    };
    let sent;
    await sendApymAssessmentProjection({
      authUserId: trainerAuth, gymkhanaUserId: "trainer-cuid", tenantId, gymId,
      memberAuthUserId: memberAuth, idempotencyKey: eventId, jwtId, request,
    }, {
      env, now,
      fetcher: async (url, init) => {
        sent = { url: String(url), init };
        return new Response(JSON.stringify({ assessmentId: "77777777-7777-4777-8777-777777777777", sourceAssessmentId: "assessment-cuid", sourceVersion: 3, assessedAt: request.assessedAt, duplicate: false }), { status: 201 });
      },
    });
    assert.ok(sent.url.includes("/members/" + memberAuth + "/assessments"));
    assert.equal(sent.init.headers["Idempotency-Key"], eventId);
    assert.deepEqual(JSON.parse(sent.init.body), request);
    const verified = await jwtVerify(sent.init.headers.Authorization.slice(7), createLocalJWKSet({ keys: [{ ...jwk, kid, use: "sig", alg: "ES256" }] }), { issuer: env.GYMKHANA_INTEGRATION_ISSUER, audience: env.GYMKHANA_APYM_AUDIENCE, currentDate: now });
    assert.equal(verified.payload.sub, trainerAuth);
    assert.equal(verified.payload["act.sub"], "trainer-cuid");
    assert.equal(verified.payload.scope, "assessment:write");
  });

  it("fetches tenant and member scoped history using only progress:read", async () => {
    const { env, jwk, kid } = await fixture(); let sent;
    await fetchApymProgress({
      authUserId: trainerAuth, gymkhanaUserId: "trainer-cuid", tenantId, gymId, memberAuthUserId: memberAuth,
      jwtId, from: "2026-11-01T00:00:00Z",
    }, {
      env, now,
      fetcher: async (url, init) => { sent = { url: String(url), init }; return new Response(JSON.stringify({ loads: [], measurements: [] }), { status: 200 }); },
    });
    assert.ok(sent.url.includes("/tenants/" + tenantId + "/members/" + memberAuth + "/progress"));
    const verified = await jwtVerify(sent.init.headers.Authorization.slice(7), createLocalJWKSet({ keys: [{ ...jwk, kid, use: "sig", alg: "ES256" }] }), { issuer: env.GYMKHANA_INTEGRATION_ISSUER, audience: env.GYMKHANA_APYM_AUDIENCE, currentDate: now });
    assert.equal(verified.payload.scope, "progress:read");
  });

  it("requires typed idempotent identity and notification payloads", async () => {
    const { env } = await fixture(); let identitySent; let notificationSent;
    const identity = { sourceEventId: eventId, identityType: "trainer", gymkhanaIdentityId: "trainer-cuid", authUserId: trainerAuth, sourceVersion: 2, status: "revoked" };
    await sendApymIdentityProjection({
      authUserId: trainerAuth, gymkhanaUserId: "admin-cuid", tenantId, gymId, idempotencyKey: eventId, jwtId, request: identity,
    }, {
      env, now,
      fetcher: async (_url, init) => { identitySent = init; return new Response(JSON.stringify({ identityType: identity.identityType, gymkhanaIdentityId: identity.gymkhanaIdentityId, authUserId: identity.authUserId, sourceVersion: identity.sourceVersion, status: identity.status, duplicate: false }), { status: 200 }); },
    });
    const notification = { sourceEventId: eventId, sourceMemberId: "member-cuid", category: "billing", eventType: "bill_due", scheduledAt: "2026-11-22T12:00:00.000Z" };
    await sendApymNotificationProjection({
      authUserId: trainerAuth, gymkhanaUserId: "admin-cuid", tenantId, gymId, memberAuthUserId: memberAuth,
      idempotencyKey: eventId, jwtId, request: notification,
    }, {
      env, now,
      fetcher: async (_url, init) => { notificationSent = init; return new Response(JSON.stringify({ notificationId: "77777777-7777-4777-8777-777777777777", sourceEventId: eventId, status: "scheduled", duplicate: false }), { status: 201 }); },
    });
    assert.deepEqual(JSON.parse(identitySent.body), identity);
    assert.deepEqual(JSON.parse(notificationSent.body), notification);
    assert.equal(JSON.parse(notificationSent.body).message, undefined);
  });
});
