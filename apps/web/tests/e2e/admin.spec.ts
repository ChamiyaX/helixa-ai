/**
 * Phase 8 platform admin and billing, end to end: two-step verification
 * (enrolment for a new user; the challenge for the seeded admin), the admin
 * area, issuing an invoice and recording a verified manual payment, suspending
 * and reactivating a workspace, the audit trail, what the owner sees, and that
 * the admin area does not exist for anyone else.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";
import { waitForEmailLink } from "./mailpit";
import { SEED_ADMIN_TOTP_SECRET, totp } from "./totp";

const SEED_PASSWORD = "HelixaDev2026!"; // local seed only (supabase/seed.sql)
const SLUG = "acme-lanka";
const ACME_ID = "00000000-0000-4000-b000-00000000000a";
const path = (pathname: string) => (url: URL) => url.pathname === pathname;

async function signIn(page: Page, email: string, password: string, next: string) {
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Sign in as the seeded platform admin and pass the two-step challenge. */
async function signInAdmin(page: Page, next = "/admin") {
  await signIn(page, "platform@helixa.test", SEED_PASSWORD, next);
  await expect(page).toHaveURL(path("/mfa"));
  await page.getByLabel("6-digit code").fill(totp(SEED_ADMIN_TOTP_SECRET));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(path(next));
}

async function asOwner<T>(browser: Browser, next: string, fn: (page: Page) => Promise<T>) {
  const ctx = await browser.newContext();
  try {
    const page = await ctx.newPage();
    await signIn(page, "owner@acme.test", SEED_PASSWORD, next);
    await expect(page).toHaveURL(path(next));
    return await fn(page);
  } finally {
    await ctx.close();
  }
}

test("the platform area does not exist for workspace users", async ({ page }) => {
  await signIn(page, "owner@acme.test", SEED_PASSWORD, `/t/${SLUG}`);
  await expect(page).toHaveURL(path(`/t/${SLUG}`));
  const res = await page.goto("/admin/tenants");
  expect(res?.status()).toBe(404);
  await expect(page.getByText("Page not found")).toBeVisible();
});

test("a user turns on two-step verification and needs it at the next sign-in", async ({ page }) => {
  const email = `mfa-${Date.now()}@example.test`;
  const password = "E2eTestPass2026";
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("E2E Two Step");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.goto(await waitForEmailLink(email));
  await expect(page).toHaveURL(path("/workspaces"));

  await page.goto("/account/security");
  await page.getByRole("button", { name: "Set up an authenticator app" }).click();
  const secret = (await page.getByTestId("mfa-secret").textContent())!.replace(/\s/g, "");
  await page.getByLabel("6-digit code").fill("000000");
  await page.getByRole("button", { name: "Turn on two-step verification" }).click();
  await expect(page.getByTestId("mfa-enroll").getByRole("alert")).toBeVisible();
  await page.getByLabel("6-digit code").fill(totp(secret));
  await page.getByRole("button", { name: "Turn on two-step verification" }).click();
  await expect(page.getByTestId("mfa-factors")).toBeVisible();

  // A new sign-in must pass the challenge before any page.
  await page.context().clearCookies();
  await signIn(page, email, password, "/workspaces");
  await expect(page).toHaveURL(path("/mfa"));
  await page.goto("/workspaces");
  await expect(page).toHaveURL(path("/mfa"));
  await page.getByLabel("6-digit code").fill(totp(secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(path("/workspaces"));
});

test("platform admin invoices, records a verified payment, suspends and reactivates", async ({
  page,
  browser,
}) => {
  await signInAdmin(page);
  await expect(page.getByRole("heading", { name: "Platform overview" })).toBeVisible();
  await expect(page.getByTestId("health")).toContainText("Database");

  await page.goto("/admin/tenants");
  await page.getByTestId("admin-tenants").getByRole("link", { name: "Acme Lanka" }).click();
  await expect(page).toHaveURL(path(`/admin/tenants/${ACME_ID}`));

  // Issue an invoice.
  const description = `E2E invoice ${Date.now()}`;
  await page.getByText("Issue an invoice").click();
  const invoiceForm = page.getByTestId("invoice-form");
  await invoiceForm.getByLabel("Amount").fill("1250.50");
  await invoiceForm.getByLabel("Description").fill(description);
  await invoiceForm.getByRole("button", { name: "Issue invoice" }).click();
  await expect(invoiceForm.getByText("Invoice issued.")).toBeVisible();
  const invoice = page.getByRole("listitem").filter({ hasText: description });
  await expect(invoice).toContainText("LKR 1,250.50");
  await expect(invoice).toContainText("open");

  // The invoice downloads as a PDF.
  const download = page.waitForEvent("download");
  await invoice.getByTestId("invoice-pdf").click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^invoice-HX-\d{4}-\d{6}\.pdf$/);
  const bytes = await (await import("node:fs/promises")).readFile((await file.path())!);
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");

  // Recording a payment needs an explicit check that the money arrived.
  await invoice.getByText("Record payment or void").click();
  const payment = invoice.getByTestId("payment-form");
  await payment.getByLabel("Bank / receipt reference").fill("E2E-BANK-REF");
  // (The browser blocks the submit; the server action checks it again.)
  await expect(payment.getByRole("checkbox")).toHaveAttribute("required", "");
  await payment.getByRole("button", { name: "Record payment" }).click();
  await expect(invoice).toContainText("open");
  await payment.getByRole("checkbox").check();
  await payment.getByRole("button", { name: "Record payment" }).click();
  await expect(invoice).toContainText("paid (recorded by staff)");

  // The owner sees the receipt, labelled as recorded by staff (not a gateway).
  await asOwner(browser, `/t/${SLUG}/billing`, async (owner) => {
    await expect(owner.getByTestId("plan-name")).toBeVisible();
    const row = owner.getByTestId("invoices").getByRole("row").filter({ hasText: description });
    await expect(row).toContainText("Paid");
    await row.getByRole("link", { name: "Receipt" }).click();
    await expect(owner.getByTestId("payment-confirmation")).toContainText(
      "recorded by Helixa staff",
    );
    await expect(owner.getByTestId("payment-confirmation")).toContainText("E2E-BANK-REF");
  });

  // Suspend, check the owner sees it, and always reactivate.
  const status = page.getByTestId("tenant-status-form");
  await status.getByLabel("Reason (kept in the audit log)").fill("E2E suspension check");
  await status.getByRole("button", { name: "Suspend workspace" }).click();
  try {
    await expect(status.getByText("Workspace suspended.")).toBeVisible();
    await asOwner(browser, `/t/${SLUG}`, async (owner) => {
      await expect(owner.getByTestId("workspace-banner")).toContainText(/suspended/i);
    });
  } finally {
    await page.reload();
    const again = page.getByTestId("tenant-status-form");
    await again.getByLabel("Reason (kept in the audit log)").fill("E2E reactivation");
    await again.getByRole("button", { name: "Reactivate workspace" }).click();
    await expect(again.getByText("Workspace reactivated.")).toBeVisible();
  }

  // Schedule a deletion (14-day grace), then always cancel it.
  const del = page.getByTestId("admin-delete-form");
  await del.getByLabel("Reason (kept in the audit log)").fill("E2E deletion check");
  await del.getByLabel(`Type ${SLUG} to confirm`).fill("wrong-address");
  await del.getByRole("button", { name: "Delete workspace" }).click();
  await expect(del.getByRole("alert")).toContainText("workspace address");
  // (A submitted form is reset, so fill it again.)
  await del.getByLabel("Reason (kept in the audit log)").fill("E2E deletion check");
  await del.getByLabel(`Type ${SLUG} to confirm`).fill(SLUG);
  await del.getByRole("button", { name: "Delete workspace" }).click();
  try {
    await expect(page.getByTestId("admin-deletion")).toBeVisible();
    await expect(page.getByTestId("admin-tenant-status")).toContainText("suspended");
  } finally {
    await page.reload();
    await page.getByTestId("admin-cancel-deletion-form").getByRole("button").click();
    await expect(page.getByTestId("admin-tenant-status")).toContainText("active");
  }

  // Every action is in the admin audit log.
  await page.goto("/admin/audit");
  const audit = page.getByTestId("admin-audit");
  for (const action of [
    "billing.invoice_created",
    "billing.payment_applied",
    "tenant.suspended",
    "tenant.reactivated",
    "tenant.deletion_requested",
    "tenant.deletion_canceled",
  ]) {
    await expect(audit.getByText(action).first()).toBeVisible();
  }
});
