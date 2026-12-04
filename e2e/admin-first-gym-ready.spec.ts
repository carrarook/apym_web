import { expect, test } from "@playwright/test";

test("synthetic gym owner can admit a student and open admin lists", async ({ page }) => {
  // The first visit compiles the dashboard and its API routes in isolated next dev.
  test.setTimeout(90_000);
  const contact = process.env.E2E_CONTACT;
  const password = process.env.E2E_PASSWORD;
  expect(contact, "E2E_CONTACT must identify a synthetic local DEV account").toBeTruthy();
  expect(password, "E2E_PASSWORD must be supplied from the isolated test environment").toBeTruthy();

  const runtimeErrors: string[] = [];
  const missingMessages: string[] = [];
  const failedHttp: string[] = [];
  const externalRequests: string[] = [];
  const appOrigin = new URL(process.env.BASE_URL ?? "http://localhost:3000").origin;
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("MISSING_MESSAGE")) missingMessages.push(message.text());
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== appOrigin) {
      externalRequests.push(url.origin);
    }
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (response.status() >= 500) failedHttp.push(`${response.status()} ${path}`);
  });

  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await expect(page.locator("form").first()).toHaveAttribute("method", "post");
  await page.waitForLoadState("networkidle");
  await page.locator("#contactNumber").fill(contact!);
  await page.locator("#password").fill(password!);
  await page.getByRole("button", { name: /^entrar$/i }).click();
  await page.waitForURL(/\/dashboard(?:\/|$)/, { timeout: 15_000, waitUntil: "domcontentloaded" });

  const membersResponsePromise = page.waitForResponse((response) =>
    response.request().method() === "GET" && new URL(response.url()).pathname === "/api/members",
  );
  await page.locator('a[href="/dashboard/members"]:visible').first().click();
  await page.waitForURL(/\/dashboard\/members$/, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Alunos" })).toBeVisible();
  const membersResponse = await membersResponsePromise;
  expect(membersResponse.status()).toBe(200);

  const plansResponsePromise = page.waitForResponse((response) =>
    response.request().method() === "GET" && new URL(response.url()).pathname === "/api/plans",
  );
  await page.getByRole("link", { name: /adicionar aluno/i }).first().click();
  await page.waitForURL(/\/dashboard\/members\/new$/, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Adicionar novo aluno" })).toBeVisible();
  const plansResponse = await plansResponsePromise;
  expect(plansResponse.status()).toBe(200);

  const suffix = Date.now().toString().slice(-10);
  const studentName = `Synthetic Browser ${suffix}`;
  const studentPhone = `555${suffix}`;
  await page.locator('form input[type="text"]').first().fill(studentName);
  await page.locator('form input[type="tel"]').first().fill(studentPhone);
  await page.locator('form input[type="number"]').nth(0).fill("1000");
  await expect(page.getByText(/O plano é atribuído automaticamente a partir do valor total pago na admissão/i)).toBeVisible();

  const createResponsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/api/members",
  );
  const memberDetailResponsePromise = page.waitForResponse((response) =>
    response.status() === 200 && response.request().method() === "GET"
      && /^\/api\/members\/[^/]+$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole("button", { name: "Cadastrar aluno" }).click();
  const createResponse = await createResponsePromise;
  expect(createResponse.status()).toBe(201);
  await page.waitForURL((url) => /^\/dashboard\/members\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith("/new"), { timeout: 15_000, waitUntil: "domcontentloaded" });
  const memberDetailResponse = await memberDetailResponsePromise;
  expect(memberDetailResponse.status()).toBe(200);
  await expect(page.getByText(studentName, { exact: true }).first()).toBeVisible();

  await page.locator('a[href="/dashboard/renewals"]:visible').first().click();
  await page.waitForURL(/\/dashboard\/renewals$/, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Renovações" })).toBeVisible();

  expect(runtimeErrors).toEqual([]);
  expect(missingMessages).toEqual([]);
  expect(failedHttp).toEqual([]);
  expect(externalRequests).toEqual([]);
});
