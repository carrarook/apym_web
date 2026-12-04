import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { E2E_CONTACT, E2E_PASSWORD } from "./helpers/auth";
import { withGymDatabaseTransaction } from "../src/lib/prisma";
import { DEFAULT_DEMO_ACCOUNT_ID, DEFAULT_DEMO_GYM_ID } from "../src/lib/gym-constants";

test.use({ screenshot: "off", trace: "off" });

test("synthetic gym owner can save and reload gym branding", async ({ page }) => {
  test.setTimeout(75_000);
  const prisma = new PrismaClient();
  const pageErrors: string[] = [];
  const failedHttp: string[] = [];
  const externalRequests: string[] = [];
  const appOrigin = new URL(process.env.BASE_URL ?? "http://localhost:3000").origin;
  let ownerId = "";
  let originalProfile: { name: string; logoUrl: string | null } | undefined;

  page.on("pageerror", (error) => pageErrors.push(error.name));
  page.on("response", (response) => {
    if (response.status() >= 500) failedHttp.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== appOrigin) externalRequests.push(url.origin);
  });

  try {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    await page.locator("#contactNumber").fill(E2E_CONTACT);
    await page.locator("#password").fill(E2E_PASSWORD);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(/\/dashboard(?:\/|$)/, { timeout: 20_000, waitUntil: "domcontentloaded" });
    ownerId = await page.evaluate(async () => {
      const response = await fetch("/api/auth/session");
      const session = await response.json();
      return session?.user?.id ?? "";
    });
    expect(ownerId).toBeTruthy();

    await page.goto("/dashboard/settings?tab=gym", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#gymName")).toBeVisible();
    await expect(page.locator("#gymName")).toBeEnabled();
    const initialResponse = await page.evaluate(async () => {
      const response = await fetch("/api/gym/profile");
      return { status: response.status, body: await response.json() };
    });
    expect(initialResponse.status).toBe(200);
    originalProfile = { name: initialResponse.body.name, logoUrl: initialResponse.body.logoUrl ?? null };
    await expect(page.locator("#gymName")).toHaveValue(originalProfile.name);

    const syntheticName = `Synthetic Academy ${Date.now()}`;
    const syntheticLogo = "https://example.invalid/synthetic-academy.svg";
    await page.locator("#gymName").fill(syntheticName);
    await page.locator("#logoUrl").fill(syntheticLogo);
    await expect(page.locator("#gymName")).toHaveValue(syntheticName);
    const saveResponsePromise = page.waitForResponse((response) =>
      response.request().method() === "PUT" && new URL(response.url()).pathname === "/api/gym/profile",
    );
    await page.getByRole("button", { name: "Salvar perfil da academia" }).click();
    const saveResponse = await saveResponsePromise;
    const saveBody = await saveResponse.json();
    expect(saveResponse.status()).toBe(200);
    expect(saveBody).toMatchObject({ name: syntheticName, logoUrl: syntheticLogo });

    const reloaded = await page.evaluate(async () => {
      const response = await fetch("/api/gym/profile");
      return { status: response.status, body: await response.json() };
    });
    expect(reloaded.status).toBe(200);
    expect(reloaded.body).toMatchObject({ name: syntheticName, logoUrl: syntheticLogo });
    expect(pageErrors).toEqual([]);
    expect(failedHttp).toEqual([]);
    expect(externalRequests).toEqual([]);
  } finally {
    if (ownerId && originalProfile) {
      await withGymDatabaseTransaction(
        { kind: "account_admin", accountId: DEFAULT_DEMO_ACCOUNT_ID, gymId: DEFAULT_DEMO_GYM_ID, userId: ownerId },
        (tx) => tx.gym.update({ where: { id: DEFAULT_DEMO_GYM_ID }, data: originalProfile! }),
      );
    }
    await prisma.$disconnect();
  }
});
