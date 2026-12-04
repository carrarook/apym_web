import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { E2E_CONTACT, E2E_PASSWORD } from "./helpers/auth";
import { withGymDatabaseTransaction } from "../src/lib/prisma";
import { DEFAULT_DEMO_ACCOUNT_ID, DEFAULT_DEMO_GYM_ID } from "../src/lib/gym-constants";

test.use({ screenshot: "off", trace: "off" });

test("synthetic trainer can save an authorized workout prescription draft", async ({ page }) => {
  test.setTimeout(90_000);
  const prisma = new PrismaClient();
  const runtimeErrors: string[] = [];
  const failedHttp: string[] = [];
  const externalRequests: string[] = [];
  const appOrigin = new URL(process.env.BASE_URL ?? "http://localhost:3000").origin;
  let createdUserId: string | undefined;
  let prescriptionId: string | undefined;
  const ownerSession = { userId: "", accountId: DEFAULT_DEMO_ACCOUNT_ID, gymId: DEFAULT_DEMO_GYM_ID };

  page.on("pageerror", (error) => runtimeErrors.push(error.name));
  page.on("response", (response) => {
    if (response.status() >= 500) failedHttp.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== appOrigin) {
      externalRequests.push(url.origin);
    }
  });

  try {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    await page.locator("#contactNumber").fill(E2E_CONTACT);
    await page.locator("#password").fill(E2E_PASSWORD);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(/\/dashboard(?:\/|$)/, { timeout: 20_000, waitUntil: "domcontentloaded" });
    ownerSession.userId = await page.evaluate(async () => {
      const response = await fetch("/api/auth/session");
      const session = await response.json();
      return session?.user?.id ?? "";
    });
    expect(ownerSession.userId).toBeTruthy();

    await page.goto("/dashboard/employees", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Gestão de funcionários" })).toBeVisible();
    const suffix = Date.now().toString().slice(-9);
    const trainerName = `Synthetic Workout Trainer ${suffix}`;
    const trainerContact = `555${suffix}`;
    await page.getByRole("button", { name: "Adicionar funcionário" }).click();
    await page.locator('input[type="text"]').last().fill(trainerName);
    await page.locator('input[type="tel"]').last().fill(trainerContact);
    await page.locator('input[type="password"]').last().fill(`synthetic-only-${suffix}`);
    const createResponsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/users",
    );
    await page.getByRole("button", { name: "Criar", exact: true }).click();
    const createResponse = await createResponsePromise;
    expect(createResponse.status()).toBe(201);
    const createdUser = await createResponse.json() as { id: string; temporaryPassword: string };
    createdUserId = createdUser.id;
    expect(createdUser.temporaryPassword).toBeTruthy();
    await page.getByRole("button", { name: "Salvei a senha" }).click();

    const staffListPromise = page.waitForResponse((response) =>
      response.request().method() === "GET" && /^\/api\/gyms\/[^/]+\/staff$/.test(new URL(response.url()).pathname),
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Gestão de funcionários" })).toBeVisible();
    expect((await staffListPromise).status()).toBe(200);
    const staffRow = page.getByText(trainerName, { exact: true }).first().locator("xpath=../..");
    await expect(staffRow.getByRole("combobox")).toHaveValue("RECEPTION");
    const assignPromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && /^\/api\/gyms\/[^/]+\/staff$/.test(new URL(response.url()).pathname),
    );
    await staffRow.getByRole("combobox").selectOption("TRAINER");
    await staffRow.getByRole("button", { name: "Salvar", exact: true }).click();
    expect((await assignPromise).status()).toBe(201);

    const gymResponse = await page.evaluate(async () => {
      const response = await fetch("/api/gyms");
      return { status: response.status, body: await response.json() };
    });
    expect(gymResponse.status).toBe(200);
    const gymId = gymResponse.body.gyms?.[0]?.id as string | undefined;
    expect(gymId).toBeTruthy();
    expect(gymId).toBe(DEFAULT_DEMO_GYM_ID);
    const optionsResponse = await page.evaluate(async () => {
      const response = await fetch("/api/apym/workout-prescription-options");
      return { status: response.status, body: await response.json() };
    });
    expect(optionsResponse.status).toBe(200);
    const options = optionsResponse.body.data as { members: Array<{ id: string; name: string }>; trainers: Array<{ id: string; name: string }> };
    const member = options.members[0];
    const trainer = options.trainers.find((item) => item.id === createdUserId);
    expect(member).toBeTruthy();
    expect(trainer).toBeTruthy();

    // Fixture-only delegation seed isolates the teacher authoring UI from the unavailable APYM tenant link.
    // It intentionally does not claim to validate the grant endpoint or its Middleware outbox sync.
    const delegationStart = new Date(Date.now() - 60_000);
    const delegationEnd = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await withGymDatabaseTransaction(
      { kind: "account_admin", accountId: ownerSession.accountId, gymId: gymId!, userId: ownerSession.userId },
      (tx) => tx.trainerClient.upsert({
        where: { trainerId_memberId: { trainerId: trainer!.id, memberId: member!.id } },
        create: { gymId: gymId!, trainerId: trainer!.id, memberId: member!.id, startDate: delegationStart, endDate: delegationEnd, isActive: true },
        update: { gymId: gymId!, startDate: delegationStart, endDate: delegationEnd, isActive: true },
      }),
    );
    await page.context().clearCookies();
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    await page.locator("#contactNumber").fill(trainerContact);
    await page.locator("#password").fill(createdUser.temporaryPassword);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(/\/dashboard(?:\/|$)/, { timeout: 20_000, waitUntil: "domcontentloaded" });
    await page.goto("/dashboard/workout-prescriptions", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Prescrições de treino APYM" })).toBeVisible();
    await expect(page.getByRole("status")).toContainText("apym_tenant_link_required");

    const prescriptionName = `Treino sintético ${suffix}`;
    await page.getByLabel("Aluno").selectOption(member!.id);
    await page.getByLabel("Nome do treino").fill(prescriptionName);
    await page.getByLabel("Nome local").fill("Agachamento sintético");
    await page.getByLabel("Séries").fill("3");
    await page.getByLabel("Repetições").fill("10");
    await page.getByLabel("Minutos por série").fill("1.5");
    await page.getByLabel("Descanso (segundos)").fill("60");
    const savePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/apym/workout-prescriptions",
    );
    await page.getByRole("button", { name: "Salvar rascunho" }).click();
    const saveResponse = await savePromise;
    expect(saveResponse.status()).toBe(201);
    const saved = await saveResponse.json() as { data?: { id?: string } };
    prescriptionId = saved.data?.id;
    expect(prescriptionId).toBeTruthy();
    await expect(page.getByText(prescriptionName, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Aluno")).toHaveValue(member!.id);

    expect(runtimeErrors).toEqual([]);
    expect(failedHttp).toEqual([]);
    expect(externalRequests).toEqual([]);
  } finally {
    await prisma.$disconnect();
  }
});
