/**
 * Personal WhatsApp notifications in workspace settings. The seeded workspace
 * has no QR-linked number, and tests never use a real WhatsApp link, so this
 * covers the setup form, its validation, the "link first" state and role
 * limits. Delivery itself is covered by the worker's integration tests with a
 * fake link.
 */
import { expect, test, type Page } from "@playwright/test";

const SEED_PASSWORD = "HelixaDev2026!"; // local seed only (supabase/seed.sql)
const SLUG = "acme-lanka";

async function signIn(page: Page, email: string) {
  const next = `/t/${SLUG}/settings`;
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(SEED_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL((url) => url.pathname === next);
}

test("owner sees the setup card; the number is validated and needs consent and a linked number", async ({
  page,
}) => {
  await signIn(page, "owner@acme.test");
  const card = page.getByTestId("owner-notifications");
  await expect(card.getByText("Personal WhatsApp notifications")).toBeVisible();
  await expect(card.getByTestId("notify-no-link")).toBeVisible();
  // Nothing is "verified" before a number is even entered.
  await expect(card.getByTestId("notify-verified")).toHaveCount(0);

  const form = card.getByTestId("notify-number-form");
  await expect(form.getByLabel("Country")).toHaveValue("94");

  await form.getByLabel("Personal WhatsApp number").fill("12");
  await form.getByRole("button", { name: "Send verification code" }).click();
  await expect(form.getByText("Enter a valid mobile number").first()).toBeVisible();

  await form.getByLabel("Personal WhatsApp number").fill("077 123 4567");
  await form.getByRole("button", { name: "Send verification code" }).click();
  await expect(form.getByText("Tick the box to agree").first()).toBeVisible();

  await form.getByLabel("Personal WhatsApp number").fill("077 123 4567");
  await form.getByLabel(/I agree that Helixa AI sends notifications/).check();
  await form.getByRole("button", { name: "Send verification code" }).click();
  await expect(form.getByText("Link your WhatsApp number with a QR code first")).toBeVisible();

  // Still no number stored, and nothing marked verified.
  await page.reload();
  await expect(page.getByTestId("notify-number")).toHaveCount(0);
  await expect(page.getByTestId("notify-verified")).toHaveCount(0);
});

test("agents do not see the personal notification settings", async ({ page }) => {
  await signIn(page, "agent@acme.test");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await expect(page.getByTestId("owner-notifications")).toHaveCount(0);
});
