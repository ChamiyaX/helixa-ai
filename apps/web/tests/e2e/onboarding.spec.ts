import { expect, test, type Page } from "@playwright/test";
import { waitForEmailLink } from "./mailpit";

const PASSWORD = "E2eTestPass2026";

/** Match a URL by exact pathname (query strings like ?next=/t/... must not count). */
function path(pathname: string) {
  return (url: URL) => url.pathname === pathname;
}

async function signUp(page: Page, name: string, email: string, startUrl = "/sign-up") {
  await page.goto(startUrl);
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.goto(await waitForEmailLink(email));
}

test("sign up, verify, create a workspace, invite and accept", async ({ page, browser }) => {
  const run = Date.now();
  const ownerEmail = `owner-${run}@example.test`;
  const inviteeEmail = `invitee-${run}@example.test`;
  const slug = `e2e-${run}`;

  // Owner signs up and confirms via the email link
  await signUp(page, "E2E Owner", ownerEmail);
  await expect(page).toHaveURL(path("/workspaces"));

  // Create a workspace
  await page.getByLabel("Business name").fill(`E2E Business ${run}`);
  await page.getByLabel("Workspace address").fill(slug);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(path(`/t/${slug}`));
  await expect(page.getByRole("heading", { name: `E2E Business ${run}` })).toBeVisible();

  // Invite a team member
  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  await sidebar.getByRole("link", { name: "Team" }).click();
  await expect(page.getByRole("heading", { name: "Team", level: 1 })).toBeVisible();
  await page.getByLabel("Email").fill(inviteeEmail);
  await page.getByLabel("Role").first().selectOption("agent");
  await page.getByRole("button", { name: "Create invite" }).click();
  const inviteUrl = await page.getByLabel("Invitation link").inputValue();
  expect(inviteUrl).toMatch(/\/invite\/[0-9a-f]{64}$/);
  const invitePath = new URL(inviteUrl).pathname;

  // Invitee (fresh browser context) signs up from the invite link and accepts
  const ctx = await browser.newContext();
  const invitee = await ctx.newPage();
  await invitee.goto(invitePath);
  await invitee.getByRole("link", { name: "Create account" }).click();
  await expect(invitee).toHaveURL(path("/sign-up"));
  await signUp(invitee, "E2E Invitee", inviteeEmail, invitee.url());
  await expect(invitee).toHaveURL(path(invitePath));
  await invitee.getByRole("button", { name: "Accept invitation" }).click();
  await expect(invitee).toHaveURL(path(`/t/${slug}`));
  await ctx.close();

  // Owner sees the new member and the audit trail
  await page.reload();
  await expect(page.getByText(inviteeEmail)).toBeVisible();
  await sidebar.getByRole("link", { name: "Audit log" }).click();
  await expect(page.getByText("Invitation accepted")).toBeVisible();
});
