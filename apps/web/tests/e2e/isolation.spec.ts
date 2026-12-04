import { expect, test, type Page } from "@playwright/test";

const SEED_PASSWORD = "HelixaDev2026!"; // local seed only (supabase/seed.sql)

/** Match a URL by exact pathname (query strings like ?next=/t/... must not count). */
function path(pathname: string) {
  return (url: URL) => url.pathname === pathname;
}

async function signIn(page: Page, email: string, next?: string) {
  await page.goto(next ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(SEED_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(path(next ?? "/workspaces"));
}

test("unauthenticated users are redirected to sign in", async ({ page }) => {
  await page.goto("/t/acme-lanka");
  await expect(page).toHaveURL(path("/sign-in"));
  expect(new URL(page.url()).searchParams.get("next")).toBe("/t/acme-lanka");
});

test("a member of one tenant gets 404 for another tenant's workspace", async ({ page }) => {
  await signIn(page, "owner@beta.test");
  await expect(page.getByText("Beta Stores")).toBeVisible();
  await expect(page.getByText("Acme Lanka")).toHaveCount(0);

  const res = await page.goto("/t/acme-lanka/members");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test("agents cannot see the audit log or invite members", async ({ page }) => {
  await signIn(page, "agent@acme.test", "/t/acme-lanka/members");
  await expect(page.getByRole("heading", { name: "Team", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create invite" })).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "Audit log" }),
  ).toHaveCount(0);

  await page.goto("/t/acme-lanka/audit");
  await expect(page.getByText("You do not have access to this page")).toBeVisible();
});
