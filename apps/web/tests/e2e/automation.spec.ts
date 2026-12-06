/**
 * Phase 7 automation, end to end with the worker: settings, a keyword rule,
 * template sync, the welcome message, STOP (opt-out confirmation, then nothing
 * else and no replies allowed), scheduling and cancelling a follow-up, leads,
 * and role limits. WhatsApp is the labelled LOCAL MOCK.
 */
import { expect, test, type Page } from "@playwright/test";

const SEED_PASSWORD = "HelixaDev2026!"; // local seed only (supabase/seed.sql)
const SLUG = "acme-lanka";

async function signIn(page: Page, email: string, next: string) {
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(SEED_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL((url) => url.pathname === next);
}

async function ensureConnected(page: Page) {
  await page.goto(`/t/${SLUG}/whatsapp`);
  const status = page.getByTestId("whatsapp-status");
  await expect(status).toBeVisible();
  if ((await status.textContent())?.trim() !== "Connected") {
    await page.getByRole("button", { name: "Connect mock WhatsApp number" }).click();
    await expect(page.getByTestId("whatsapp-status")).toHaveText("Connected", { timeout: 30_000 });
  }
}

async function customerWrites(page: Page, name: string, phone: string, text: string) {
  await ensureConnected(page);
  await page.getByLabel("Customer name", { exact: true }).fill(name);
  await page.getByLabel("Customer number", { exact: true }).fill(phone);
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Simulate incoming webhook" }).click();
  await expect(page.getByText("Simulated webhook delivered")).toBeVisible();
}

async function openConversation(page: Page, name: string) {
  const row = page.getByTestId("conversation-list").getByRole("link", { name: new RegExp(name) });
  await expect(async () => {
    await page.goto(`/t/${SLUG}/inbox?q=${encodeURIComponent(name)}`);
    await expect(row).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await row.click();
  await expect(page.getByTestId("conversation-title")).toHaveText(name);
}

async function setAutomation(page: Page, on: boolean, welcome?: string) {
  await page.goto(`/t/${SLUG}/automation`);
  if (welcome) await page.getByLabel("Welcome message").fill(welcome);
  await page.getByLabel("Turn on automation").setChecked(on);
  await page.getByLabel("Welcome new customers").setChecked(on);
  await page.getByLabel("Allow scheduled follow-ups").setChecked(on);
  // Workspaces now start with the out-of-hours reply on; these tests run at any
  // hour, so keep it off to make the welcome the first automated message.
  await page.getByLabel("Reply when you are closed").setChecked(false);
  await page.getByRole("button", { name: "Save automation" }).click();
  await expect(page.getByTestId("automation-status")).toHaveText(on ? "On" : "Off");
}

const phoneFor = (run: number, n: number) => `9476${String(run).slice(-6)}${n}`;

test.afterAll(async ({ browser }) => {
  // Leave the seeded workspace as other specs expect it: automation off.
  const page = await browser.newPage();
  await signIn(page, "owner@acme.test", `/t/${SLUG}/automation`);
  await setAutomation(page, false);
  await page.close();
});

test("owner sets up automation; customers get a welcome, STOP is honoured, follow-ups schedule", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const run = Date.now();
  await signIn(page, "owner@acme.test", `/t/${SLUG}/automation`);
  await expect(page.getByRole("heading", { name: "Automation", level: 1 })).toBeVisible();

  // Settings: on, with a welcome message and follow-ups. Workspaces start with
  // automation on, so switch it off first to get a real "turned on" change.
  await setAutomation(page, false);
  await setAutomation(page, true, `Welcome to {{business_name}} ${run}!`);
  await expect(page.getByText("Saved. Automation is on.")).toBeVisible();

  // A keyword rule.
  await page.getByText("Add a rule").click();
  const form = page.getByTestId("new-rule-form");
  await form.getByLabel("Rule name").fill(`Opening hours ${run}`);
  await form.getByLabel("Keywords").fill(`hours${run}`);
  await form.getByLabel("Reply", { exact: true }).fill(`We are open 9 to 6 (${run}).`);
  await form.getByRole("button", { name: "Add rule" }).click();
  await expect(page.getByTestId("keyword-rules")).toContainText(`Opening hours ${run}`);

  // Templates from the (mock) WhatsApp account.
  await ensureConnected(page);
  await page.goto(`/t/${SLUG}/automation`);
  await page.getByRole("button", { name: "Sync templates from WhatsApp" }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("templates")).toContainText("order_follow_up", {
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });

  // A new customer: welcome message, then the keyword reply.
  const name = `Auto Customer ${run}`;
  await customerWrites(page, name, phoneFor(run, 1), "Hello!");
  await openConversation(page, name);
  await expect(page.getByTestId("thread")).toContainText(`Welcome to Acme Lanka ${run}!`, {
    timeout: 30_000,
  });
  await expect(page.getByTestId("message-purpose").first()).toHaveText("Welcome message");
  await customerWrites(page, name, phoneFor(run, 1), `what are your hours${run}?`);
  await openConversation(page, name);
  await expect(page.getByTestId("thread")).toContainText(`We are open 9 to 6 (${run}).`, {
    timeout: 30_000,
  });

  // Schedule a follow-up (inside the 24-hour window), see it, cancel it.
  await page.getByTestId("follow-up-form").getByLabel("Text").fill(`Checking in ${run}`);
  await page.getByRole("button", { name: "Schedule follow-up" }).click();
  await expect(page.getByText("Follow-up scheduled.")).toBeVisible();
  const followUps = page.getByTestId("follow-ups");
  await expect(followUps).toContainText(`Checking in ${run}`);
  await expect(followUps).toContainText("Scheduled");
  await followUps.getByRole("button", { name: "Cancel" }).click();
  await expect(followUps).toContainText("Cancelled");

  // STOP: one confirmation, then the customer is opted out everywhere.
  await customerWrites(page, name, phoneFor(run, 1), "STOP");
  await openConversation(page, name);
  await expect(
    page.getByTestId("thread-event").filter({ hasText: "The customer opted out of messages" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("thread")).toContainText("You won't receive any more messages");
  await expect(page.getByTestId("contact-consent")).toContainText("Opted out");
  await expect(page.getByText("This customer has opted out of messages.")).toBeVisible();
  await expect(page.getByLabel("Reply")).toHaveCount(0);
  await expect(page.getByText("This customer opted out: no follow-ups.")).toBeVisible();

  // Audit trail.
  await page.goto(`/t/${SLUG}/audit?category=automation`);
  await expect(page.getByText("Automation turned on").first()).toBeVisible();
  await page.goto(`/t/${SLUG}/audit?category=followup`);
  await expect(page.getByText("Follow-up cancelled").first()).toBeVisible();

  // Leads page is reachable.
  await page.goto(`/t/${SLUG}/leads`);
  await expect(page.getByRole("heading", { name: "Leads", level: 1 })).toBeVisible();
});

test("agents can view automation but not change it", async ({ page }) => {
  await signIn(page, "agent@acme.test", `/t/${SLUG}/automation`);
  await expect(
    page.getByText("You can view these settings. Owners, admins and supervisors can change them."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save automation" })).toHaveCount(0);
  await expect(page.getByText("Add a rule")).toHaveCount(0);
});
