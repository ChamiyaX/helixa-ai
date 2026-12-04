/**
 * WhatsApp coexistence against the LOCAL MOCK (META_USE_MOCK=true).
 * Nothing here talks to Meta: the mock Graph API runs inside the worker and the
 * "Simulate" form posts signed webhooks to this app's own endpoint.
 */
import { expect, test, type Page } from "@playwright/test";

const SEED_PASSWORD = "HelixaDev2026!"; // local seed only (supabase/seed.sql)
const SLUG = "beta-stores";

async function signIn(page: Page, email: string, next: string) {
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(SEED_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL((url) => url.pathname === next);
}

test("owner connects the mock number, receives a message and replies", async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now();
  // Ends in 5 so the mock never treats it as a failing recipient.
  const phone = `9477${String(run).slice(-6)}5`;
  const customer = `E2E Customer ${run}`;

  await signIn(page, "owner@beta.test", `/t/${SLUG}/whatsapp`);
  await expect(page.getByText("MOCK — not connected to Meta").first()).toBeVisible();

  // Start from a clean state if an earlier run left the number connected.
  const disconnect = page.getByRole("button", { name: "Disconnect WhatsApp" });
  if (await disconnect.isVisible()) {
    await page.getByRole("checkbox").check();
    await disconnect.click();
    await expect(page.getByTestId("whatsapp-status")).toHaveText("Disconnected");
  }

  await page.getByRole("button", { name: "Connect mock WhatsApp number" }).click();
  await expect(page.getByTestId("whatsapp-status")).toHaveText("Connected", { timeout: 30_000 });
  await expect(page.getByText("Yes (coexistence)")).toBeVisible();

  // A customer writes in.
  await page.getByLabel("Customer name", { exact: true }).fill(customer);
  await page.getByLabel("Customer number", { exact: true }).fill(phone);
  await page.getByLabel("Message", { exact: true }).fill("Hi! Do you deliver to Kandy?");
  await page.getByRole("button", { name: "Simulate incoming webhook" }).click();
  await expect(page.getByText("Simulated webhook delivered")).toBeVisible();

  await page
    .getByRole("navigation", { name: "Workspace" })
    .getByRole("link", { name: "Inbox" })
    .click();
  await expect(page).toHaveURL((url) => url.pathname === `/t/${SLUG}/inbox`);
  await page.getByRole("link", { name: new RegExp(customer) }).click({ timeout: 30_000 });
  await expect(page.getByTestId("conversation-title")).toHaveText(customer);
  await expect(page.getByTestId("thread")).toContainText("Do you deliver to Kandy?");

  // Reply; the mock reports sent → delivered → read through signed webhooks.
  await page.getByLabel("Reply").fill("Yes, we deliver island-wide.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByTestId("thread")).toContainText("Yes, we deliver island-wide.");
  await expect(page.getByText("Human handling")).toBeVisible();
  await expect(page.getByTestId("message-status").last()).toHaveText("Read", { timeout: 30_000 });
});

test("agents can read WhatsApp status but cannot connect or simulate", async ({ page }) => {
  await signIn(page, "agent@acme.test", "/t/acme-lanka/whatsapp");
  await expect(page.getByRole("heading", { name: "WhatsApp", level: 1 })).toBeVisible();
  await expect(
    page.getByText("Only owners and admins can connect or disconnect WhatsApp."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Connect/ })).toHaveCount(0);
  await expect(page.getByText("Diagnostics", { exact: true })).toHaveCount(0);
});
