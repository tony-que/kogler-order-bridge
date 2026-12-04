import { expect, test, type Page } from "@playwright/test";
import { E2E_ADMIN } from "./global-setup";

// The main flow: an admin sees the order log (in dry run) and the admin page,
// and someone off the allow-list sees nothing.

async function signIn(page: Page, email: string) {
  await page.goto("/signin");
  await page.fill("#dev-email", email);
  await page.click("text=Sign in as this email");
  await page.waitForURL((u) => !u.pathname.startsWith("/signin"));
}

test("admin sees the order log and the admin page", async ({ page }) => {
  await signIn(page, E2E_ADMIN);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
  await expect(page.getByText("Nothing is entered in Odoo.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run now" })).toBeVisible();

  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Bridge settings" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "QuickBooks (Kogler Inc)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Who can sign in" })).toBeVisible();
});

test("someone not on the allow-list sees nothing", async ({ page }) => {
  await signIn(page, "stranger@example.com");
  await page.goto("/");
  await expect(page).toHaveURL(/\/no-access/);
  await expect(page.getByRole("heading", { name: "Ask your admin for access" })).toBeVisible();
  expect((await page.request.get("/api/me")).status()).toBe(403);
});
