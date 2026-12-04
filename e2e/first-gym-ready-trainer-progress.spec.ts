import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { E2E_CONTACT, E2E_PASSWORD } from "./helpers/auth";
import { withGymDatabaseTransaction } from "../src/lib/prisma";
import { DEFAULT_DEMO_ACCOUNT_ID, DEFAULT_DEMO_GYM_ID } from "../src/lib/gym-constants";

test.use({ screenshot: "off", trace: "off" });

test("assigned synthetic trainer can record student progress without member-profile access", async ({ page }) => {
  test.setTimeout(120_000);
  const prisma = new PrismaClient();
  const owner = { kind: "account_admin" as const, userId: "", accountId: DEFAULT_DEMO_ACCOUNT_ID, gymId: DEFAULT_DEMO_GYM_ID };
  const runtimeErrors: string[] = [];
  const failedHttp: string[] = [];
  const externalRequests: string[] = [];
  const generalProfileReads: string[] = [];
  const appOrigin = new URL(process.env.BASE_URL ?? "http://localhost:3000").origin;
  const suffix = randomUUID().replaceAll("-", "").slice(0, 9);
  const tenantCandidate = randomUUID();
  const trainerAuthUserId = randomUUID();
  const memberAuthUserId = randomUUID();
  const otherGymId = process.env.E2E_OTHER_GYM_ID ?? "";
  const otherMemberId = process.env.E2E_OTHER_MEMBER_ID ?? "";
  let createdUserId = "";
  let createdDelegation = false;
  let createdTenantLink = false;
  let createdTrainerIdentity = false;
  let createdMemberIdentity = false;
  let createdTestMember = false;
  let createdAssessmentId = "";
  let sourceEventId = "";
  let tenantId = "";
  let linkedMemberAuthUserId = "";
  let memberId = "";
  let memberName = "";
  let trainerContact = "";
  let temporaryPassword = "";

  page.on("pageerror", (error) => runtimeErrors.push(error.name));
  page.on("response", (response) => {
    if (response.status() >= 500) failedHttp.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== appOrigin) externalRequests.push(url.origin);
  });
  // The worker has no route to the hosted DEV service. Keep the graph UI deterministic;
  // authenticated assessment and overview APIs still use the real local NOBYPASSRLS DB.
  await page.route("**/api/members/*/apym-progress", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ loads: [{ exerciseId: "synthetic-exercise", exerciseName: "Agachamento sintético", loadKg: 40, repetitions: 8, performedAt: "2026-12-01T12:00:00.000Z" }] }),
  }));
  await page.route("**/api/apym/exercises?limit=100", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ success: true, data: { items: [] } }),
  }));

  try {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    await page.locator("#contactNumber").fill(E2E_CONTACT);
    await page.locator("#password").fill(E2E_PASSWORD);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(/\/dashboard(?:\/|$)/, { timeout: 20_000, waitUntil: "domcontentloaded" });
    owner.userId = await page.evaluate(async () => {
      const response = await fetch("/api/auth/session");
      return (await response.json())?.user?.id ?? "";
    });
    expect(owner.userId).toBeTruthy();
    expect(otherGymId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(otherMemberId).toBeTruthy();

    await page.goto("/dashboard/employees", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Gestão de funcionários" })).toBeVisible();
    const trainerName = `Synthetic Progress Trainer ${suffix}`;
    trainerContact = `556${suffix}`;
    temporaryPassword = `synthetic-only-${suffix}`;
    await page.getByRole("button", { name: "Adicionar funcionário" }).click();
    await page.locator('input[type="text"]').last().fill(trainerName);
    await page.locator('input[type="tel"]').last().fill(trainerContact);
    await page.locator('input[type="password"]').last().fill(temporaryPassword);
    const createResponsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/users",
    );
    await page.getByRole("button", { name: "Criar", exact: true }).click();
    const createResponse = await createResponsePromise;
    expect(createResponse.status()).toBe(201);
    const createdUser = await createResponse.json() as { id: string; temporaryPassword: string };
    createdUserId = createdUser.id;
    temporaryPassword = createdUser.temporaryPassword;
    await page.getByRole("button", { name: "Salvei a senha" }).click();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Gestão de funcionários" })).toBeVisible();
    const staffRow = page.getByText(trainerName, { exact: true }).first().locator("xpath=../..");
    await expect(staffRow.getByRole("combobox")).toHaveValue("RECEPTION");
    const assignResponsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && /^\/api\/gyms\/[^/]+\/staff$/.test(new URL(response.url()).pathname),
    );
    await staffRow.getByRole("combobox").selectOption("TRAINER");
    await staffRow.getByRole("button", { name: "Salvar", exact: true }).click();
    expect((await assignResponsePromise).status()).toBe(201);

    memberId = `synthetic-progress-${suffix}`;
    memberName = `Synthetic Progress Student ${suffix}`;
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === `/api/members/${memberId}`) {
        generalProfileReads.push(memberId);
      }
    });

    await withGymDatabaseTransaction(owner, async (tx) => {
      const tenant = await tx.apymGymTenantLink.findUnique({ where: { gymId: owner.gymId } });
      tenantId = tenant?.tenantId ?? tenantCandidate;
      if (!tenant) {
        await tx.apymGymTenantLink.create({ data: { gymId: owner.gymId, tenantId, createdById: owner.userId } });
        createdTenantLink = true;
      }
      await tx.member.create({ data: { id: memberId, gymId: owner.gymId, name: memberName, phone: `558${suffix}`, createdById: owner.userId } });
      createdTestMember = true;
      await tx.trainerClient.create({
        data: { gymId: owner.gymId, trainerId: createdUserId, memberId, startDate: new Date(Date.now() - 60_000), endDate: new Date(Date.now() + 86_400_000), isActive: true },
      });
      createdDelegation = true;
      await tx.apymTrainerIdentityLink.create({
        data: { gymId: owner.gymId, tenantId, trainerUserId: createdUserId, authUserId: trainerAuthUserId, createdById: owner.userId },
      });
      createdTrainerIdentity = true;
      linkedMemberAuthUserId = memberAuthUserId;
      await tx.apymMemberIdentityLink.create({
        data: { gymId: owner.gymId, tenantId, memberId, authUserId: linkedMemberAuthUserId, createdById: owner.userId },
      });
      createdMemberIdentity = true;
    });

    await page.context().clearCookies();
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    await page.locator("#contactNumber").fill(trainerContact);
    await page.locator("#password").fill(temporaryPassword);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(/\/dashboard(?:\/|$)/, { timeout: 20_000, waitUntil: "domcontentloaded" });
    await page.goto("/dashboard/workout-prescriptions", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Prescrições de treino APYM" })).toBeVisible();
    await page.getByLabel("Aluno").selectOption(memberId);
    await page.getByRole("link", { name: "Evolução do aluno" }).click();
    await page.waitForURL(new RegExp(`/dashboard/trainer/members/${memberId}/progress$`), { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: memberName, exact: true })).toBeVisible();
    await expect(page.getByText("Evolução dos treinos", { exact: true })).toBeVisible();
    await expect(page.getByText("Nova avaliação física", { exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: "Evolução de carga: Agachamento sintético" })).toBeVisible();

    const overview = await page.evaluate(async (id) => {
      const response = await fetch(`/api/trainers/assigned-members/${id}/progress-overview`);
      return { status: response.status, body: await response.json() };
    }, memberId);
    expect(overview).toEqual({ status: 200, body: { id: memberId, name: memberName } });
    const otherTenantAttempt = await page.evaluate(async ({ gymId, memberId: otherId }) => {
      const response = await fetch(`/api/trainers/assigned-members/${otherId}/progress-overview`, { headers: { "x-gym-id": gymId } });
      return { status: response.status, body: await response.json() };
    }, { gymId: otherGymId, memberId: otherMemberId });
    expect(otherTenantAttempt.status).toBe(403);
    expect(otherTenantAttempt.body).toEqual({ error: "forbidden" });

    await page.getByLabel("Valor (kg)").fill("72.5");
    await page.getByLabel("Observações").fill("Avaliação sintética de homologação");
    const assessmentResponsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === `/api/members/${memberId}/physical-assessments`,
    );
    await page.getByRole("button", { name: "Registrar avaliação" }).click();
    const assessmentResponse = await assessmentResponsePromise;
    sourceEventId = String(assessmentResponse.request().postDataJSON()?.sourceEventId ?? "");
    const assessmentBody = await assessmentResponse.json() as { error?: string; assessment?: { id: string; version: number }; duplicate: boolean };
    expect(assessmentResponse.status(), JSON.stringify(assessmentBody)).toBe(201);
    expect(assessmentBody.assessment).toBeTruthy();
    createdAssessmentId = assessmentBody.assessment!.id;
    expect(sourceEventId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(assessmentBody.duplicate).toBe(false);
    await expect(page.getByRole("status")).toContainText("Avaliação registrada.");
    await expect(page.getByText("Avaliação v1")).toBeVisible();
    const persistedDto = await page.evaluate(async (id) => {
      const response = await fetch(`/api/members/${id}/physical-assessments`);
      return { status: response.status, body: await response.json() };
    }, memberId);
    expect(persistedDto.status).toBe(200);
    const serializedHistory = JSON.stringify(persistedDto.body);
    for (const forbiddenField of ["requestHash", "sourceEventId", "trainerUserId", "gymId", "memberId"]) {
      expect(serializedHistory).not.toContain(forbiddenField);
    }

    await withGymDatabaseTransaction(owner, (tx) => tx.apymMemberIdentityLink.updateMany({
      where: { gymId: owner.gymId, tenantId, memberId, authUserId: linkedMemberAuthUserId, status: "ACTIVE" },
      data: { status: "REVOKED", revokedAt: new Date() },
    }));
    const revokedIdentity = await page.evaluate(async (id) => {
      const response = await fetch(`/api/trainers/assigned-members/${id}/progress-overview`);
      return { status: response.status, body: await response.json() };
    }, memberId);
    expect(revokedIdentity).toEqual({ status: 409, body: { error: "apym_identity_mapping_required" } });

    await withGymDatabaseTransaction(owner, (tx) => tx.trainerClient.updateMany({
      where: { gymId: owner.gymId, trainerId: createdUserId, memberId },
      data: { isActive: false, endDate: new Date(Date.now() - 1_000) },
    }));
    const revokedDelegation = await page.evaluate(async (id) => {
      const response = await fetch(`/api/trainers/assigned-members/${id}/progress-overview`);
      return { status: response.status, body: await response.json() };
    }, memberId);
    expect(revokedDelegation).toEqual({ status: 404, body: { error: "delegation_required" } });
    const revokedAssessmentHistory = await page.evaluate(async (id) => (await fetch(`/api/members/${id}/physical-assessments`)).status, memberId);
    expect(revokedAssessmentHistory).toBe(403);

    expect(runtimeErrors).toEqual([]);
    expect(failedHttp).toEqual([]);
    expect(externalRequests).toEqual([]);
    expect(generalProfileReads).toEqual([]);
  } finally {
    if (owner.userId) {
      if (createdAssessmentId) {
        console.info("Synthetic assessment is append-only; host fixture cleanup is required", { memberId, createdAssessmentId });
      } else {
      try {
        await withGymDatabaseTransaction(owner, async (tx) => {
          if (createdTrainerIdentity) await tx.apymTrainerIdentityLink.deleteMany({ where: { gymId: owner.gymId, tenantId, trainerUserId: createdUserId } });
          if (createdMemberIdentity) await tx.apymMemberIdentityLink.deleteMany({ where: { gymId: owner.gymId, tenantId, memberId, authUserId: memberAuthUserId } });
          if (createdDelegation) await tx.trainerClient.deleteMany({ where: { gymId: owner.gymId, trainerId: createdUserId, memberId } });
          if (createdTenantLink) await tx.apymGymTenantLink.deleteMany({ where: { gymId: owner.gymId, tenantId } });
          if (createdTestMember && !createdAssessmentId) await tx.member.deleteMany({ where: { id: memberId, gymId: owner.gymId } });
          if (createdUserId) {
            await tx.gymStaffAssignment.deleteMany({ where: { userId: createdUserId, accountId: owner.accountId, gymId: owner.gymId } });
            await tx.accountMembership.deleteMany({ where: { userId: createdUserId, accountId: owner.accountId } });
            if (!createdAssessmentId) await tx.user.deleteMany({ where: { id: createdUserId } });
          }
        });
      } catch (cleanupError) {
        console.error("Synthetic fixture requires host-admin cleanup", { memberId, createdUserId, createdAssessmentId, sourceEventId, error: cleanupError instanceof Error ? cleanupError.message : "unknown" });
      }
      }
    }
    await prisma.$disconnect();
  }
});
