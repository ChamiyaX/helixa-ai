/**
 * Centralized Business Management, end to end: the business list and its
 * filters, a platform admin management session (no access before it, the
 * workspace while it lasts, none after it ends), a change made in a session
 * and its audit trail as both the platform and the business see it, the
 * Global AI Behavior editor, and that business users cannot reach any of it.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";
import { SEED_ADMIN_TOTP_SECRET, totp } from "./totp";

const SEED_PASSWORD = "HelixaDev2026!"; // local seed only (supabase/seed.sql)
const SLUG = "acme-lanka";
const ACME_ID = "00000000-0000-4000-b000-00000000000a";
const path = (pathname: string) => (url: URL) => url.pathname === pathname;

async function signIn(page: Page, email: string, next: string) {
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(SEED_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function signInAdmin(page: Page, next: string) {
  await signIn(page, "platform@helixa.test", next);
  await expect(page).toHaveURL(path("/mfa"));
  await page.getByLabel("6-digit code").fill(totp(SEED_ADMIN_TOTP_SECRET));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(path(next));
}

async function as<T>(browser: Browser, email: string, next: string, fn: (p: Page) => Promise<T>) {
  const ctx = await browser.newContext();
  try {
    const page = await ctx.newPage();
    await signIn(page, email, next);
    await expect(page).toHaveURL(path(next));
    return await fn(page);
  } finally {
    await ctx.close();
  }
}

test("business users cannot reach Business Management or another business", async ({ browser }) => {
  await as(browser, "owner@beta.test", "/workspaces", async (page) => {
    for (const url of ["/admin/businesses", `/admin/businesses/${ACME_ID}`, "/admin/ai-behavior"]) {
      const res = await page.goto(url);
      expect(res?.status(), url).toBe(404);
    }
    const res = await page.goto(`/t/${SLUG}/products`);
    expect(res?.status()).toBe(404);
  });
});

test("a platform admin finds a business, manages it in a session and the change is audited", async ({
  page,
  browser,
}) => {
  await signInAdmin(page, "/admin/businesses");

  // The list: search by owner email, then by an unknown term.
  await page.getByPlaceholder(/Name, address, ID/).fill("owner@acme.test");
  await page.getByRole("button", { name: "Search" }).click();
  const rows = page.getByTestId("business-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Acme Lanka");
  await expect(rows.first()).toContainText("Amaya Owner");
  await page.getByPlaceholder(/Name, address, ID/).fill("no-such-business-xyz");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(rows).toHaveCount(0);

  // End any session left over from an earlier run.
  await page.goto(`/admin/businesses/${ACME_ID}`);
  const leftover = page.getByTestId("end-management");
  await expect(page.getByTestId("start-management-form").or(leftover)).toBeVisible();
  if (await leftover.isVisible()) {
    await leftover.getByRole("button", { name: "End session" }).click();
    await expect(page.getByTestId("start-management-form")).toBeVisible();
  }

  // No session: the workspace does not exist for the admin.
  const before = await page.goto(`/t/${SLUG}/orders/settings`);
  expect(before?.status()).toBe(404);

  // Start a session on the store settings.
  await page.goto(`/admin/businesses/${ACME_ID}`);
  const form = page.getByTestId("start-management-form");
  await form.getByLabel("Reason (kept in the audit log)").fill("E2E: correcting the profile");
  await form.getByLabel("Start on").selectOption("store");
  await form.getByRole("button", { name: "Manage business" }).click();
  await expect(page).toHaveURL(path(`/t/${SLUG}/orders/settings`));
  await expect(page.getByTestId("management-banner")).toContainText("Acme Lanka");

  // Change the business profile.
  const category = `E2E category ${Date.now()}`;
  const profile = page.getByTestId("business-profile-form");
  await profile.getByLabel("Business category").fill(category);
  await profile.getByRole("button", { name: "Save business profile" }).click();
  await expect(profile.getByRole("status")).toBeVisible();

  // The platform audit log shows it, attributed to the admin.
  await page.goto(`/admin/audit?tenant=${ACME_ID}&module=store`);
  const audit = page.getByTestId("admin-audit");
  await expect(audit.getByText("store.profile_updated").first()).toBeVisible();
  await expect(audit.getByText(category).first()).toBeVisible();

  // The business's own audit log shows it as a platform admin action.
  await as(browser, "owner@acme.test", `/t/${SLUG}/audit`, async (owner) => {
    await owner.goto(`/t/${SLUG}/audit?category=store`);
    await expect(owner.getByText(category).first()).toBeVisible();
    await expect(owner.getByText("Platform admin", { exact: true }).first()).toBeVisible();
  });

  // End the session: access is gone at once.
  await page.goto(`/t/${SLUG}/orders/settings`);
  await page.getByTestId("management-banner").getByRole("button", { name: "End session" }).click();
  await expect(page).toHaveURL(path(`/admin/businesses/${ACME_ID}`));
  const after = await page.goto(`/t/${SLUG}/orders/settings`);
  expect(after?.status()).toBe(404);
});

test("a platform admin edits the Global AI Behavior", async ({ page }) => {
  await signInAdmin(page, "/admin/ai-behavior");
  const text = `Always greet customers politely. (${Date.now()})`;
  const form = page.getByTestId("global-ai-form");
  await form.getByLabel(/Instructions/).fill(text);
  await form.getByRole("button", { name: "Save Global AI Behavior" }).click();
  await expect(form.getByRole("status")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("global-ai-form").getByLabel(/Instructions/)).toHaveValue(text);

  await page.goto("/admin/audit?module=ai");
  await expect(
    page.getByTestId("admin-audit").getByText("ai.global_behavior_updated").first(),
  ).toBeVisible();
});
