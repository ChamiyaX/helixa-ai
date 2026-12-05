/**
 * Phase 5 knowledge base, end to end with the worker: FAQ, file upload and
 * delete, SSRF refusal in the form, and role limits. Embeddings are the
 * labelled LOCAL MOCK (AI_USE_MOCK=true); no malware scanner runs locally.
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

const source = (page: Page, title: string) =>
  page
    .getByTestId("knowledge-source")
    .filter({ has: page.getByTestId("source-title").getByText(title, { exact: true }) });

test("supervisor adds an FAQ and a file, sees them indexed, then deletes one", async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now();
  await signIn(page, "supervisor@acme.test", "/t/acme-lanka/knowledge");
  await expect(page.getByRole("heading", { name: "Knowledge", level: 1 })).toBeVisible();

  // FAQ
  const question = `Do you deliver to Kandy? ${run}`;
  await page.locator("#kb-faq-q").fill(question);
  await page
    .locator("#kb-faq-a")
    .fill("Yes. Delivery to Kandy costs Rs. 350 and takes 2 working days.");
  await page.getByRole("button", { name: "Add FAQ" }).click();
  await expect(page.getByText("FAQ added.")).toBeVisible();
  const faq = source(page, question);
  await expect(faq.getByTestId("source-status")).toHaveText("Ready", { timeout: 30_000 });
  await expect(faq.getByTestId("source-stats")).toContainText("1 passages from 1 document");
  await expect(page.getByTestId("mock-embeddings-badge")).toContainText("MOCK embeddings");

  // File upload (text)
  const title = `Opening hours ${run}`;
  await page.getByLabel("File", { exact: true }).setInputFiles({
    name: "hours.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      `We are open 9am to 6pm, Monday to Saturday. Closed on Poya days. (${run})`,
    ),
  });
  await page.getByLabel("Title (optional)").fill(title);
  await page.getByRole("button", { name: "Upload file" }).click();
  await expect(page.getByText("Added. Indexing starts in a moment.")).toBeVisible();
  const file = source(page, title);
  await expect(file.getByTestId("source-status")).toHaveText("Ready", { timeout: 30_000 });
  await expect(file.getByTestId("scan-status")).toHaveText("Not scanned (development)");

  // A disguised file is rejected before upload.
  await page.getByLabel("File", { exact: true }).setInputFiles({
    name: "invoice.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("MZ this is not a pdf"),
  });
  await page.getByRole("button", { name: "Upload file" }).click();
  await expect(page.getByText("This file is not a valid PDF.").first()).toBeVisible();

  // Delete the FAQ (confirmation required).
  await faq.getByText("Delete", { exact: true }).click();
  await faq.getByRole("button", { name: "Delete source" }).click();
  await expect(faq.getByText("Tick the box to confirm.")).toBeVisible();
  await faq.getByRole("checkbox").check();
  await faq.getByRole("button", { name: "Delete source" }).click();
  await expect(source(page, question)).toHaveCount(0);
});

test("website form refuses private addresses", async ({ page }) => {
  await signIn(page, "admin@acme.test", "/t/acme-lanka/knowledge");
  await page.getByLabel("Website address").fill("http://169.254.169.254/latest/meta-data/");
  await page.getByRole("button", { name: "Add website" }).click();
  await expect(page.getByText(/can't be used/).first()).toBeVisible();
  await page.getByLabel("Website address").fill("http://localhost:3000/");
  await page.getByRole("button", { name: "Add website" }).click();
  await expect(page.getByText(/can't be used/).first()).toBeVisible();
});

test("agents can read the knowledge base but not change it", async ({ page }) => {
  await signIn(page, "agent@acme.test", "/t/acme-lanka/knowledge");
  await expect(page.getByText("You can view the knowledge base.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add FAQ" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Upload file" })).toHaveCount(0);
});
