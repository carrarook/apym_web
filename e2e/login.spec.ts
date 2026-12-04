import { test, expect } from "@playwright/test";

test.describe("APYM sign-in page smoke", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login", { waitUntil: "domcontentloaded" });
  });

  test("shows the APYM shell in the default Brazilian Portuguese locale", async ({ page }) => {
    await expect(page).toHaveTitle(/APYM - Sistema de gestão para academias/i);
    await expect(page.getByRole("heading", { name: /que bom ter você de volta/i })).toBeVisible();
    await expect(page.getByText(/entre na sua conta do APYM/i)).toBeVisible();
  });

  test("shows e-mail or phone and password fields", async ({ page }) => {
    await expect(page.getByLabel(/e-mail ou telefone/i)).toBeVisible();
    await expect(page.locator("#contactNumber")).toBeEditable();
    await expect(page.getByLabel(/^senha$/i)).toBeVisible();
    await expect(page.locator("#password")).toHaveAttribute("type", "password");
  });

  test("shows sign-in and password-recovery actions", async ({ page }) => {
    await expect(page.getByRole("button", { name: /^entrar$/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /esqueceu a senha/i })).toBeVisible();
  });

  test("does not expose default credentials", async ({ page }) => {
    await expect(page.getByText(/credenciais padrão/i)).not.toBeVisible();
    await expect(page.getByText(/Gympass@123!/i)).not.toBeVisible();
  });

  test("stays on login when submitting empty required fields", async ({ page }) => {
    await page.getByRole("button", { name: /^entrar$/i }).click();
    await expect(page).toHaveURL(/\/login/);
  });
});
