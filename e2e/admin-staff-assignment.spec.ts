import { expect, test } from "@playwright/test";
import { E2E_CONTACT, E2E_PASSWORD } from "./helpers/auth";

test.use({ screenshot: "off", trace: "off" });

test("synthetic account owner creates staff and assigns a gym trainer role", async ({ page }) => {
  // First request compiles the dashboard route in the isolated Next dev server.
  test.setTimeout(90_000);
  const runtimeErrors: string[] = [];
  const failedHttp: string[] = [];
  const externalRequests: string[] = [];
  const appOrigin = new URL(process.env.BASE_URL ?? "http://localhost:3000").origin;
  page.on("pageerror", (error) => runtimeErrors.push(error.name));
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (response.status() >= 500) failedHttp.push(`${response.status()} ${path}`);
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== appOrigin) {
      externalRequests.push(url.origin);
    }
  });

  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle");
  await page.locator("#contactNumber").fill(E2E_CONTACT);
  await page.locator("#password").fill(E2E_PASSWORD);
  await page.locator('form button[type="submit"]').click({ timeout: 15_000 });
  await page.waitForURL(/\/dashboard(?:\/|$)/, { timeout: 25_000, waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 12_000 }).catch(() => undefined);

  const staffLink = page.locator('a[href="/dashboard/employees"]').first();
  await expect(staffLink).toBeVisible();
  const usersPromise = page.waitForResponse((response) =>
    response.request().method() === "GET" && new URL(response.url()).pathname === "/api/users",
    { timeout: 20_000 },
  );
  const gymsPromise = page.waitForResponse((response) =>
    response.request().method() === "GET" && new URL(response.url()).pathname === "/api/gyms",
    { timeout: 20_000 },
  );
  await staffLink.click();
  const [usersResponse, gymsResponse] = await Promise.all([usersPromise, gymsPromise]);
  expect(usersResponse.status()).toBe(200);
  expect(gymsResponse.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Gestão de funcionários" })).toBeVisible({ timeout: 15_000 });

  const suffix = Date.now().toString().slice(-9);
  const staffName = `Synthetic Trainer ${suffix}`;
  const staffContact = `555${suffix}`;
  const createPromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/api/users",
  );
  await page.getByRole("button", { name: "Adicionar funcionário" }).click();
  await page.locator('input[type="text"]').last().fill(staffName);
  await page.locator('input[type="tel"]').last().fill(staffContact);
  // The account API generates a temporary password and ignores this synthetic form value.
  await page.locator('input[type="password"]').last().fill(`synthetic-only-${suffix}`);
  await page.getByRole("button", { name: "Criar", exact: true }).click();
  expect((await createPromise).status()).toBe(201);
  await page.getByRole("button", { name: "Salvei a senha" }).click();

  const staffListPromise = page.waitForResponse((response) =>
    response.request().method() === "GET" && /^\/api\/gyms\/[^/]+\/staff$/.test(new URL(response.url()).pathname),
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Gestão de funcionários" })).toBeVisible();
  const staffRow = page.getByText(staffName, { exact: true }).first().locator("xpath=../..");
  expect((await staffListPromise).status()).toBe(200);
  await expect(staffRow.getByRole("combobox")).toHaveValue("RECEPTION");

  const assignPromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && /^\/api\/gyms\/[^/]+\/staff$/.test(new URL(response.url()).pathname),
  );
  await staffRow.getByRole("combobox").selectOption("TRAINER");
  await staffRow.getByRole("button", { name: "Salvar", exact: true }).click();
  expect((await assignPromise).status()).toBe(201);
  await expect(staffRow.getByRole("combobox")).toHaveValue("TRAINER");

  const revokePromise = page.waitForResponse((response) =>
    response.request().method() === "DELETE" && /^\/api\/gyms\/[^/]+\/staff\/[^/]+$/.test(new URL(response.url()).pathname),
  );
  await staffRow.getByRole("button").last().click();
  expect((await revokePromise).status()).toBe(200);
  await expect(staffRow.getByRole("combobox")).toHaveValue("RECEPTION");

  expect(runtimeErrors).toEqual([]);
  expect(failedHttp).toEqual([]);
  expect(externalRequests).toEqual([]);
});
