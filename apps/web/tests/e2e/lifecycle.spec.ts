/**
 * Phase 9 data lifecycle end to end (LOCAL MOCK WhatsApp): a workspace export
 * built by the worker and downloaded by the owner; workspace deletion with the
 * typed confirmation, banner, admin visibility and an admin cancel; and erasing
 * one customer's data from the inbox.
 */
import { gunzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { SEED_ADMIN_TOTP_SECRET, totp } from "./totp";

const SEED_PASSWORD = "HelixaDev2026!"; // local seed only (supabase/seed.sql)
const path = (pathname: string) => (url: URL) => url.pathname === pathname;

async function signIn(page: Page, email: string, next: string) {
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(SEED_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("owner exports a workspace, schedules its deletion, and an admin cancels it", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const run = Date.now();
  const slug = `e2e-life-${run}`;
  const name = `E2E Lifecycle ${run}`;

  // A fresh workspace for the seeded Acme owner (deletion must not touch seed data).
  await signIn(page, "owner@acme.test", "/workspaces");
  await expect(page).toHaveURL(path("/workspaces"));
  // The seeded owner already has a (paid) workspace: the form is behind a small link.
  await page.getByText("Add another workspace").click();
  await page.getByLabel("Business name").fill(name);
  await page.getByLabel("Workspace address").fill(slug);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(path(`/t/${slug}`));

  // Export: the worker builds it; the owner downloads a gzip JSON bundle.
  await page.goto(`/t/${slug}/settings`);
  const privacy = page.getByTestId("data-privacy");
  await privacy.getByRole("button", { name: "Prepare an export" }).click();
  // The worker may finish before the "being prepared" notice can be seen; wait for the file.
  await expect(privacy.getByTestId("exports")).toBeVisible();
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("exports").getByText("ready")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 60_000 });
  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("exports").getByRole("button", { name: "Download" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(new RegExp(`^helixa-${slug}-.*\\.json\\.gz$`));
  const bundle = JSON.parse(gunzipSync(await readFile((await download.path())!)).toString("utf8"));
  expect(bundle.format).toBe("helixa-ai-export");
  expect(bundle.workspace.workspace.slug).toBe(slug);
  expect(JSON.stringify(bundle)).not.toMatch(/token_hash|ciphertext|ip_hash/);
  expect(bundle.members.length).toBe(1);

  // Deletion: the typed address is required; then the workspace is suspended.
  const form = page.getByTestId("delete-workspace-form");
  await form.getByLabel(`Type ${slug} to delete the workspace`).fill("wrong");
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Delete workspace" }).click();
  await expect(form.getByText("Type the workspace address exactly").first()).toBeVisible();
  await form.getByLabel(`Type ${slug} to delete the workspace`).fill(slug);
  await form.getByRole("checkbox").check(); // React resets the form after a rejected submit
  await form.getByRole("button", { name: "Delete workspace" }).click();
  await expect(page.getByTestId("deletion-scheduled")).toBeVisible();
  await page.goto(`/t/${slug}`);
  await expect(page.getByTestId("workspace-banner")).toContainText("scheduled for deletion");

  // A platform admin sees it and cancels it.
  const ctx = await browser.newContext();
  try {
    const admin = await ctx.newPage();
    await signIn(admin, "platform@helixa.test", "/admin/tenants");
    await expect(admin).toHaveURL(path("/mfa"));
    await admin.getByLabel("6-digit code").fill(totp(SEED_ADMIN_TOTP_SECRET));
    await admin.getByRole("button", { name: "Continue" }).click();
    await expect(admin).toHaveURL(path("/admin/tenants"));
    const row = admin.getByTestId("admin-tenant-row").filter({ hasText: slug });
    await expect(row.getByTestId("deletion-state")).toContainText("deleted after");
    await row.getByRole("link", { name }).click();
    await expect(admin.getByTestId("admin-deletion")).toBeVisible();
    await admin.getByRole("button", { name: "Cancel the deletion" }).click();
    await expect(admin.getByTestId("admin-deletion")).toHaveCount(0);
    await expect(admin.getByTestId("admin-tenant-status")).toContainText("active");
  } finally {
    await ctx.close();
  }

  // The owner's workspace is active again (a short trial may still show its countdown).
  await page.reload();
  await expect(
    page.getByTestId("workspace-banner").filter({ hasText: /deletion|suspended|paused/ }),
  ).toHaveCount(0);
});

test("an admin erases a customer's data from the inbox", async ({ page }) => {
  const run = Date.now();
  const name = `Erase Me ${run}`;
  const phone = `9475${String(run).slice(-6)}3`;
  await signIn(page, "admin@acme.test", "/t/acme-lanka/whatsapp");
  await expect(page).toHaveURL(path("/t/acme-lanka/whatsapp"));

  // Simulate the customer's message through the LOCAL MOCK.
  const status = page.getByTestId("whatsapp-status");
  await expect(status).toBeVisible();
  if ((await status.textContent())?.trim() !== "Connected") {
    await page.getByRole("button", { name: "Connect mock WhatsApp number" }).click();
    await expect(status).toHaveText("Connected", { timeout: 30_000 });
  }
  await page.getByLabel("Customer name", { exact: true }).fill(name);
  await page.getByLabel("Customer number", { exact: true }).fill(phone);
  await page.getByLabel("Message", { exact: true }).fill("Please delete my data.");
  await page.getByRole("button", { name: "Simulate incoming webhook" }).click();
  await expect(page.getByText("Simulated webhook delivered")).toBeVisible();

  await page.goto("/t/acme-lanka/inbox");
  await page.getByRole("link", { name: new RegExp(name) }).click({ timeout: 30_000 });
  await expect(page.getByTestId("conversation-title")).toHaveText(name);
  await page.getByText("Customer asked for their data to be deleted?").click();
  const form = page.getByTestId("erase-customer-form");
  await form.getByLabel("Type ERASE to confirm").fill("ERASE");
  await form.getByRole("button", { name: "Erase customer data" }).click();

  await expect(page).toHaveURL(path("/t/acme-lanka/inbox"));
  await expect(page.getByTestId("erased-notice")).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(name) })).toHaveCount(0);
});
