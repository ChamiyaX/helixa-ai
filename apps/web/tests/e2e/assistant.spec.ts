/**
 * Phase 6 assistant, end to end with the worker: test console, enabling with
 * confirmation, a grounded AI reply in the inbox, a handover when the knowledge
 * has no answer, and role limits. The assistant and embeddings are the
 * labelled LOCAL MOCKs (AI_USE_MOCK=true); WhatsApp is the LOCAL MOCK.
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

async function customerWrites(page: Page, name: string, phone: string, text: string) {
  await page.goto(`/t/${SLUG}/whatsapp`);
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

async function openConversation(page: Page, name: string) {
  const row = page.getByTestId("conversation-list").getByRole("link", { name: new RegExp(name) });
  // The webhook is processed by the worker in the background: search until it shows up.
  await expect(async () => {
    await page.goto(`/t/${SLUG}/inbox?q=${encodeURIComponent(name)}`);
    await expect(row).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await row.click();
  await expect(page.getByTestId("conversation-title")).toHaveText(name);
}

async function setEnabled(page: Page, on: boolean) {
  await page.goto(`/t/${SLUG}/assistant`);
  const box = page.getByLabel("Let the assistant reply to customers");
  if ((await box.isChecked()) === on) return;
  await box.setChecked(on);
  if (on)
    await page.getByLabel("I understand the assistant will message customers on its own").check();
  await page.getByRole("button", { name: "Save assistant" }).click();
  await expect(page.getByTestId("assistant-status")).toContainText(on ? "On" : "Off");
}

const phoneFor = (run: number, n: number) => `9475${String(run).slice(-6)}${n}`;

test.afterAll(async ({ browser }) => {
  // Leave the seeded workspace as other specs expect it: assistant off.
  const page = await browser.newPage();
  await signIn(page, "owner@acme.test", `/t/${SLUG}/assistant`);
  await setEnabled(page, false);
  await page.close();
});

test("owner tests the assistant, turns it on, and it answers (or hands over) in the inbox", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const run = Date.now();
  const product = `Helixa kettle ${run}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/knowledge`);

  // Knowledge the assistant can answer from.
  await page.locator("#kb-faq-q").fill(`How much is the ${product}?`);
  await page.locator("#kb-faq-a").fill(`The ${product} costs Rs. 4,500 with a six month warranty.`);
  await page.getByRole("button", { name: "Add FAQ" }).click();
  await expect(page.getByText("FAQ added.")).toBeVisible();
  await expect(
    page
      .getByTestId("knowledge-source")
      .filter({ hasText: `How much is the ${product}?` })
      .first()
      .getByTestId("source-status"),
  ).toHaveText("Ready", { timeout: 30_000 });

  // Test console: grounded answer with its source, clearly labelled MOCK.
  await page.goto(`/t/${SLUG}/assistant`);
  await expect(page.getByRole("heading", { name: "Assistant", level: 1 })).toBeVisible();
  await page.getByLabel("Ask like a customer would").fill(`What is the price of the ${product}?`);
  await page.getByRole("button", { name: "Ask" }).click();
  const result = page.getByTestId("test-result");
  await expect(result).toBeVisible({ timeout: 60_000 });
  await expect(result.getByTestId("test-reply")).toContainText("4,500");
  await expect(result.getByTestId("mock-assistant-badge")).toBeVisible();
  await expect(result.getByText("Cited")).toBeVisible();

  // A question the knowledge cannot answer would go to the team.
  await page.getByLabel("Ask like a customer would").fill("Do you repair car engines?");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.getByText("Would hand over to your team")).toBeVisible({ timeout: 60_000 });

  // Turning it on needs an explicit confirmation (workspaces now start with it on).
  await setEnabled(page, false);
  await page.getByLabel("Let the assistant reply to customers").check();
  await page.getByRole("button", { name: "Save assistant" }).click();
  await expect(
    page.getByText("Confirm that the assistant may reply to customers on its own."),
  ).toBeVisible();
  await page.getByLabel("I understand the assistant will message customers on its own").check();
  await page.getByRole("button", { name: "Save assistant" }).click();
  await expect(
    page.getByText("Saved. The assistant now replies to new customer messages."),
  ).toBeVisible();
  await expect(page.getByTestId("assistant-status")).toContainText("On");

  // A customer asks: the AI answers from the knowledge.
  const asker = `AI Customer ${run}`;
  await customerWrites(page, asker, phoneFor(run, 1), `How much is the ${product}?`);
  await openConversation(page, asker);
  await expect(page.getByTestId("thread")).toContainText("Rs. 4,500", { timeout: 45_000 });
  await expect(page.getByTestId("control-mode")).toHaveText("AI handling");

  // No knowledge for this: nothing invented, the team takes it.
  const other = `AI Handover ${run}`;
  await customerWrites(page, other, phoneFor(run, 2), "Do you repair car engines?");
  await openConversation(page, other);
  await expect(
    page.getByTestId("thread-event").filter({ hasText: "The AI handed this to your team" }),
  ).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId("control-mode")).toHaveText("Human handling");

  // Usage is metered on the assistant page; turning it off is immediate.
  await page.goto(`/t/${SLUG}/assistant`);
  await expect(page.getByTestId("assistant-usage")).toContainText("Answered");
  await setEnabled(page, false);
  await page.goto(`/t/${SLUG}/audit?category=assistant`);
  await expect(page.getByText("Assistant turned on").first()).toBeVisible();
});

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

test("a customer asks for a product photo and gets it with the product's details", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const run = Date.now();
  const name = `Photokettle ${run}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/products/new`);
  const form = page.getByTestId("product-form");
  await form.getByLabel("Name").fill(name);
  await form.getByLabel(/^Price/).fill("4500");
  await form.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByTestId("product-name")).toHaveText(name);
  const upload = page.getByTestId("image-form");
  await upload.getByLabel(/^Picture/).setInputFiles({
    name: "kettle.png",
    mimeType: "image/png",
    buffer: PNG_1X1,
  });
  await upload.getByRole("button", { name: "Add picture" }).click();
  await expect(page.getByTestId("product-image")).toHaveCount(1);
  // New products are active, so it is in the catalog the assistant reads.

  // The assistant may use the catalog (on by default; another test may have switched it off).
  await page.goto(`/t/${SLUG}/orders`);
  const orders = page.getByTestId("assistant-orders-form");
  if (!(await orders.getByRole("checkbox").isChecked())) {
    await orders.getByRole("checkbox").check();
    await orders.getByRole("button", { name: "Save" }).click();
    await expect(orders.getByText("The assistant can now take orders on WhatsApp.")).toBeVisible();
  }
  await setEnabled(page, true);

  const asker = `Photo Customer ${run}`;
  await customerWrites(page, asker, phoneFor(run, 5), `Can I see a photo of the ${name}?`);
  await openConversation(page, asker);
  const thread = page.getByTestId("thread");
  const photo = thread.getByTestId("message-photo");
  await expect(photo).toBeVisible({ timeout: 45_000 });
  await expect(photo).toHaveCount(1);
  // The picture really loads, and the product's details are under it.
  await expect
    .poll(() => photo.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
    .toBe(true);
  await expect(thread).toContainText(`*${name}*`);
  await expect(thread).toContainText("Price: LKR 4,500.00");
  await expect(page.getByTestId("control-mode")).toHaveText("AI handling");
  await setEnabled(page, false);
});

test("supervisors can test but not change the assistant; agents can only view it", async ({
  page,
}) => {
  await signIn(page, "supervisor@acme.test", `/t/${SLUG}/assistant`);
  await expect(
    page.getByText("You can view these settings. Owners and admins can change them."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save assistant" })).toHaveCount(0);
  await expect(page.getByLabel("Ask like a customer would")).toBeVisible();

  await page
    .getByRole("button", { name: "Sign out" })
    .click()
    .catch(() => {});
  await page.context().clearCookies();
  await signIn(page, "agent@acme.test", `/t/${SLUG}/assistant`);
  await expect(page.getByLabel("Ask like a customer would")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save assistant" })).toHaveCount(0);
});

test("owner sets how long the team may be inactive before the assistant helps again", async ({
  page,
}) => {
  await signIn(page, "owner@acme.test", `/t/${SLUG}/assistant`);
  const form = page.getByTestId("assist-form");
  await expect(page.getByLabel("Keep answering known questions after a handover")).toBeChecked();
  await form.getByLabel("Team inactive for (minutes)").fill("15");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText(/not replied for 15 minutes/)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Team inactive for (minutes)")).toHaveValue("15");

  // Back to the default so other tests see the usual behaviour.
  await page.getByLabel("Team inactive for (minutes)").fill("10");
  await page.getByTestId("assist-form").getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByTestId("assist-form").getByText(/not replied for 10 minutes/),
  ).toBeVisible();
});
