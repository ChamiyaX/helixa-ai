/**
 * Phase 4 inbox against the LOCAL MOCK (META_USE_MOCK=true): search, unread,
 * take over, notes, assignment, status, resume AI, realtime and agent limits.
 */
import { expect, test, type Page } from "@playwright/test";

const SEED_PASSWORD = "HelixaDev2026!"; // local seed only (supabase/seed.sql)

async function signIn(page: Page, email: string, next: string) {
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(SEED_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL((url) => url.pathname === next);
}

/** Connect the mock number if needed, then simulate a customer message. */
async function customerWrites(page: Page, slug: string, name: string, phone: string, text: string) {
  await page.goto(`/t/${slug}/whatsapp`);
  // Wait for the page before deciding whether the mock number still needs connecting.
  const status = page.getByTestId("whatsapp-status");
  await expect(status).toBeVisible();
  if ((await status.textContent())?.trim() !== "Connected") {
    await page.getByRole("button", { name: "Connect mock WhatsApp number" }).click();
    await expect(page.getByTestId("whatsapp-status")).toHaveText("Connected", { timeout: 30_000 });
  }
  await page.getByLabel("Customer name", { exact: true }).fill(name);
  await page.getByLabel("Customer number", { exact: true }).fill(phone);
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Simulate incoming webhook" }).click();
  await expect(page.getByText("Simulated webhook delivered")).toBeVisible();
}

const phoneFor = (run: number) => `9476${String(run).slice(-6)}5`;

test.beforeAll(async ({ browser }) => {
  // Workspaces now start with the assistant on. These tests drive the inbox by
  // hand, so keep the AI from handing conversations over on its own.
  const page = await browser.newPage();
  await signIn(page, "owner@beta.test", "/t/beta-stores/assistant");
  const box = page.getByLabel("Let the assistant reply to customers");
  if (await box.isChecked()) {
    await box.uncheck();
    await page.getByRole("button", { name: "Save assistant" }).click();
    await expect(page.getByTestId("assistant-status")).toContainText("Off");
  }
  await page.close();
});

test("owner works a conversation: search, take over, note, assign, resolve, resume AI", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const run = Date.now();
  const name = `Inbox Customer ${run}`;
  await signIn(page, "owner@beta.test", "/t/beta-stores/whatsapp");
  await customerWrites(page, "beta-stores", name, phoneFor(run), `Need a rice cooker ${run}`);

  // Search by message text finds it, with an unread badge.
  await page.goto(`/t/beta-stores/inbox?q=${run}`);
  const row = page.getByTestId("conversation-list").getByRole("link", { name: new RegExp(name) });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row.getByLabel("1 unread")).toBeVisible();
  await row.click();
  await expect(page.getByTestId("conversation-title")).toHaveText(name);
  await expect(page.getByTestId("control-mode")).toHaveText("AI handling");

  // Take over: control switches and the trail records it; taking over assigns to me.
  await page.getByRole("button", { name: "Take over from AI" }).click();
  await expect(page.getByTestId("control-mode")).toHaveText("Human handling");
  await expect(
    page.getByTestId("thread-event").filter({ hasText: "Taken over from the AI" }),
  ).toBeVisible();
  await expect(page.getByTestId("assignee")).toHaveText("Bimal Owner");

  // Internal note.
  await page.getByPlaceholder("Only your team sees this").fill(`Prefers Sinhala ${run}`);
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(
    page.getByTestId("thread-note").filter({ hasText: `Prefers Sinhala ${run}` }),
  ).toBeVisible();

  // Unassign, then resolve.
  await page.getByLabel("Assignee").selectOption("none");
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(page.getByTestId("assignee")).toHaveText("Nobody");
  await page.getByLabel("Status").selectOption("resolved");
  await page.getByRole("button", { name: "Update status" }).click();
  await expect(page.getByTestId("conversation-status")).toHaveText("Resolved");

  // Resume AI needs explicit confirmation.
  await page.getByRole("button", { name: "Resume AI" }).click();
  await expect(page.getByText("Tick the box to confirm.")).toBeVisible();
  await page.getByLabel("Let the AI assistant answer this customer again.").check();
  await page.getByRole("button", { name: "Resume AI" }).click();
  await expect(page.getByTestId("control-mode")).toHaveText("AI handling");
  await expect(
    page.getByTestId("thread-event").filter({ hasText: "Handed back to the AI" }),
  ).toBeVisible();

  // The resolved view lists it; the open view does not.
  await page.goto(`/t/beta-stores/inbox?view=resolved&q=${run}`);
  await expect(page.getByRole("link", { name: new RegExp(name) })).toBeVisible();
  await page.goto(`/t/beta-stores/inbox?q=${run}`);
  await expect(page.getByText("No matching conversations")).toBeVisible();

  // Audit trail.
  await page.goto("/t/beta-stores/audit?category=conversation");
  await expect(page.getByText("Conversation taken over from the AI").first()).toBeVisible();
  await expect(page.getByText("Conversation handed back to the AI").first()).toBeVisible();
});

test("an open conversation updates live when the customer writes again", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const run = Date.now();
  const name = `Live Customer ${run}`;
  const phone = phoneFor(run);
  await signIn(page, "owner@beta.test", "/t/beta-stores/whatsapp");
  await customerWrites(page, "beta-stores", name, phone, `First message ${run}`);

  const viewer = await context.newPage();
  await viewer.goto(`/t/beta-stores/inbox?q=${run}`);
  await viewer.getByRole("link", { name: new RegExp(name) }).click({ timeout: 30_000 });
  await expect(viewer.getByTestId("realtime-status")).toHaveAttribute("data-live", "true", {
    timeout: 15_000,
  });

  await customerWrites(page, "beta-stores", name, phone, `Second message ${run}`);
  // No reload on the viewer page: the change arrives over Realtime.
  await expect(viewer.getByTestId("thread")).toContainText(`Second message ${run}`, {
    timeout: 10_000,
  });
});

test("agents claim and take over, but cannot assign others or resume the AI", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const run = Date.now();
  const name = `Agent Customer ${run}`;
  const owner = await (await browser.newContext()).newPage();
  await signIn(owner, "owner@acme.test", "/t/acme-lanka/whatsapp");
  await customerWrites(owner, "acme-lanka", name, phoneFor(run), `Hello ${run}`);

  const agent = await (await browser.newContext()).newPage();
  await signIn(agent, "agent@acme.test", `/t/acme-lanka/inbox`);
  await agent.goto(`/t/acme-lanka/inbox?view=unassigned&q=${run}`);
  await agent.getByRole("link", { name: new RegExp(name) }).click({ timeout: 30_000 });

  await expect(agent.getByLabel("Assignee")).toHaveCount(0);
  await agent.getByRole("button", { name: "Assign to me" }).click();
  await expect(agent.getByTestId("assignee")).toHaveText(/Agent|agent/);
  await expect(agent.getByRole("button", { name: "Unassign me" })).toBeVisible();

  await agent.getByRole("button", { name: "Take over from AI" }).click();
  await expect(agent.getByTestId("control-mode")).toHaveText("Human handling");
  await expect(agent.getByRole("button", { name: "Resume AI" })).toHaveCount(0);

  const viewer = await (await browser.newContext()).newPage();
  await signIn(viewer, "viewer@acme.test", "/t/acme-lanka/inbox");
  await viewer.goto(`/t/acme-lanka/inbox?view=all&q=${run}`);
  await viewer.getByRole("link", { name: new RegExp(name) }).click({ timeout: 30_000 });
  await expect(viewer.getByText("Your role can read conversations but not reply.")).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Take over from AI" })).toHaveCount(0);
  await expect(viewer.getByRole("button", { name: "Add note" })).toHaveCount(0);
});
