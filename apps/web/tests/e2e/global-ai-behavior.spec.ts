/**
 * Global AI Behavior, end to end: the settings (validation, save, reset), the
 * custom instructions manager, the safe preview (it sends nothing), the
 * history with restore, the audit trail, and that business users cannot reach
 * any of it. Runs against the local stack with the mock AI.
 */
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
async function signInAdmin(page: Page, next: string) {
  await signIn(page, "platform@helixa.test", next);
  await expect(page).toHaveURL(path("/mfa"));
  await page.getByLabel("6-digit code").fill(totp(SEED_ADMIN_TOTP_SECRET));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(path(next));
}
const activeVersion = async (page: Page) =>
  Number((await page.getByTestId("behavior-version").innerText()).match(/version (\d+)/)![1]);

test.describe.configure({ mode: "serial" });

test("business users cannot reach the Global AI Behavior", async ({ page }) => {
  await signIn(page, "owner@beta.test", "/workspaces");
  await expect(page).toHaveURL(path("/workspaces"));
  for (const url of [
    "/admin/ai-behavior",
    "/admin/ai-behavior/instructions",
    "/admin/ai-behavior/preview",
    "/admin/ai-behavior/history",
  ]) {
    expect((await page.goto(url))?.status(), url).toBe(404);
  }
});

test("settings: an invalid value cannot be saved; a valid change is saved, versioned and audited", async ({
  page,
}) => {
  await signInAdmin(page, "/admin/ai-behavior");
  for (const title of [
    "1. Personality",
    "2. Communication style",
    "3. Language",
    "4. Sales behavior",
    "5. Product behavior",
    "6. Image handling",
    "7. Orders & bookings",
    "8. Knowledge & accuracy",
    "9. Human handover",
    "10. Conversation management",
    "11. Custom instructions",
  ]) {
    await expect(page.getByText(title, { exact: true })).toBeVisible();
  }
  const before = await activeVersion(page);
  const save = page.getByRole("button", { name: "Save Changes" });
  await page.getByLabel("Photos per reply (at most)").fill("9");
  await expect(save).toBeDisabled();
  await page.getByLabel("Photos per reply (at most)").fill("2");
  // Any tone other than the current one (the test can run again on the same data).
  const tone =
    (await page.getByLabel("Tone").inputValue()) === "professional" ? "formal" : "professional";
  await page.getByLabel("Tone").selectOption(tone);
  await save.click();
  await expect(
    page.getByText("Every business assistant uses it from its next reply."),
  ).toBeVisible();
  await expect.poll(() => activeVersion(page)).toBe(before + 1);
  await page.reload();
  await expect(page.getByLabel("Tone")).toHaveValue(tone);

  await page.goto("/admin/audit?module=ai");
  await expect(
    page.getByTestId("admin-audit").getByText("communication.tone").first(),
  ).toBeVisible();

  // Reset to Defaults (confirmed): the default tone is back, as a new version.
  await page.goto("/admin/ai-behavior");
  await page.getByRole("button", { name: "Reset to Defaults" }).click();
  await page.getByRole("button", { name: "Yes, reset to defaults" }).click();
  await expect(page.getByText("Settings reset to the platform defaults.")).toBeVisible();
  await expect(page.getByLabel("Tone")).toHaveValue("friendly");
  await expect.poll(() => activeVersion(page)).toBe(before + 2);
});

test("custom instructions: add, change priority, disable, search, delete", async ({ page }) => {
  await signInAdmin(page, "/admin/ai-behavior/instructions");
  const title = `Thank customers ${Date.now()}`;
  await page.getByRole("button", { name: "Add instruction" }).click();
  const editor = page.getByTestId("instruction-editor");
  await editor.getByLabel("Title").fill(title);
  await editor.getByLabel("Instruction").fill("Thank the customer warmly after every order.");
  await editor.getByLabel("Category").selectOption("orders");
  await editor.getByRole("button", { name: "Save instruction" }).click();
  const row = page.locator(`[data-testid=instruction][data-title="${title}"]`);
  await expect(row.getByTestId("priority")).toHaveText("Normal");
  await expect(row.getByTestId("state")).toHaveText("Enabled");

  await row.getByLabel(`Priority of ${title}`).selectOption("5");
  await expect(row.getByTestId("priority")).toHaveText("Critical");
  await row.getByRole("button", { name: "Disable" }).click();
  await expect(row.getByTestId("state")).toHaveText("Disabled");

  await page.getByLabel("Search").fill("no-such-instruction");
  await expect(row).toHaveCount(0);
  await page.getByLabel("Search").fill("thank customers");
  await expect(row).toHaveCount(1);
  await page.getByRole("combobox", { name: "Category" }).first().selectOption("orders");
  await expect(row).toHaveCount(1);

  await row.getByRole("button", { name: "Delete" }).click();
  await row.getByRole("button", { name: "Confirm delete" }).click();
  await expect(row).toHaveCount(0);
});

test("preview: the real pipeline in safe mode, with image consent and handover", async ({
  page,
}) => {
  await signInAdmin(page, "/admin/ai-behavior/preview");
  await page.getByRole("button", { name: /Wants a person/ }).click();
  await page.getByRole("button", { name: "Run preview" }).click();
  const result = page.getByTestId("preview-result");
  await expect(result).toContainText("Would hand over to the team");
  await expect(result).toContainText("customer_request");

  await page.getByRole("button", { name: /ඔව්/ }).click();
  await page.getByRole("button", { name: "Run preview" }).click();
  await expect(result).toContainText("Photo offer: accepted");
  await expect(result).toContainText("Would send photo of: Ceramic mug");
  await expect(result).toContainText("Decided without the model");
});

test("history: an earlier version is restored as a new version", async ({ page }) => {
  await signInAdmin(page, "/admin/ai-behavior/history");
  const current = await activeVersion(page);
  const target = current - 1;
  await page.getByRole("button", { name: `Restore version ${target}`, exact: true }).click();
  await page.getByLabel(`Type ${target} to confirm.`, { exact: false }).fill(String(target));
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(
    page.getByText(`Version ${target} restored as version ${current + 1}`),
  ).toBeVisible();
  await page.goto("/admin/audit?module=ai");
  await expect(
    page.getByTestId("admin-audit").getByText("ai.behavior_restored").first(),
  ).toBeVisible();
});
