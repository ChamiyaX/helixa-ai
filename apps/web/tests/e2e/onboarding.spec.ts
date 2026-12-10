import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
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

  // Back on the first page: the workspace stands out, and the free plan allows no second one.
  await page.goto("/workspaces");
  await expect(page.getByTestId("workspace-card")).toHaveCount(1);
  await expect(page.getByTestId("workspace-card")).toContainText(`E2E Business ${run}`);
  await expect(page.getByTestId("add-workspace-blocked")).toContainText(
    "The free plan includes one workspace.",
  );
  await expect(page.getByLabel("Business name")).toHaveCount(0);
  await page.getByRole("link", { name: `Upgrade E2E Business ${run}` }).click();
  await expect(page).toHaveURL(path(`/t/${slug}/billing`));
  await page.goto(`/t/${slug}`);

  // Invite a team member
  const sidebar = page.getByRole("navigation", { name: "Workspace" });
  await sidebar.getByRole("link", { name: "Team" }).click();
  await expect(page.getByRole("heading", { name: "Team", level: 1 })).toBeVisible();
  await page.getByLabel("Email").fill(inviteeEmail);
  await page.getByLabel("Role").first().selectOption("agent");
  await page.getByRole("button", { name: "Create invite" }).click();
  // The free trial is for one person: the invitation is refused with a clear reason.
  await expect(page.getByText("Your plan has no free seats.")).toBeVisible();

  // After an upgrade (set directly in the LOCAL database, well-known local default) it works.
  const db = postgres(
    process.env.ADMIN_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    { max: 1, onnotice: () => {} },
  );
  try {
    await db`update public.subscriptions set plan_id = 'growth'
               where tenant_id = (select id from public.tenants where slug = ${slug})`;
  } finally {
    await db.end({ timeout: 5 });
  }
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

  // Phase 2: edit workspace settings
  await sidebar.getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Workspace name").fill(`E2E Renamed ${run}`);
  await page.getByLabel("Default customer language").selectOption("si");
  await page.getByLabel(/Pause the AI when we reply/).uncheck();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await expect(page.getByRole("complementary").getByText(`E2E Renamed ${run}`)).toBeVisible();

  // The change is audited and the log can be filtered by event type
  await sidebar.getByRole("link", { name: "Audit log" }).click();
  await page.getByLabel("Event type").selectOption("settings");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("category") === "settings");
  await expect(page.getByRole("cell", { name: "Settings changed" })).toBeVisible();
  await expect(page.getByText("Language: English → Sinhala (සිංහල)")).toBeVisible();
  await expect(page.getByText("Invitation accepted")).toHaveCount(0);

  // Account page: update the display name
  await page.getByRole("complementary").getByRole("link", { name: "Account" }).click();
  await expect(page).toHaveURL(path("/account"));
  await page.getByLabel("Display name").fill("E2E Owner Renamed");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByText("Profile saved.")).toBeVisible();

  // Transfer ownership to the invitee; the previous owner becomes an admin
  await page.goto(`/t/${slug}/settings`);
  await page.getByLabel("New owner").selectOption({ label: `E2E Invitee (${inviteeEmail})` });
  await page.getByLabel(`Type ${slug} to confirm`).fill(slug);
  await page.getByRole("button", { name: "Transfer ownership" }).click();
  await expect(page).toHaveURL(path(`/t/${slug}/members`));
  await expect(page.getByRole("complementary").getByText("Admin", { exact: true })).toBeVisible();
  await page.goto(`/t/${slug}/settings`);
  await expect(page.getByRole("heading", { name: "Transfer ownership" })).toHaveCount(0);
  await page.goto(`/t/${slug}/audit?category=ownership`);
  await expect(page.getByText(`E2E Owner Renamed → E2E Invitee`)).toBeVisible();
});

test("the sign-up form helps with the password: live rules and Show/Hide", async ({ page }) => {
  await page.goto("/sign-up");
  const rules = page.getByTestId("password-rules").getByRole("listitem");
  await expect(rules).toHaveCount(4);
  await expect(rules.filter({ hasText: "At least 8 characters" })).toHaveAttribute(
    "data-met",
    "false",
  );
  const password = page.getByLabel("Password", { exact: true });
  await password.fill("abc");
  await expect(rules.filter({ hasText: "A lowercase letter" })).toHaveAttribute("data-met", "true");
  await expect(rules.filter({ hasText: "At least 8 characters" })).toHaveAttribute(
    "data-met",
    "false",
  );
  await password.fill("Abcdefg1");
  for (const rule of await rules.all()) await expect(rule).toHaveAttribute("data-met", "true");
  // Show and hide the typed password.
  await expect(password).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide" }).click();
  await expect(password).toHaveAttribute("type", "password");
  // A short password is still refused by the server, with the first rule not met.
  await page.getByLabel("Your name").fill("Short Pass");
  await page.getByLabel("Work email").fill(`short-${Date.now()}@example.test`);
  await password.fill("Abc1");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Password must be at least 8 characters.")).toBeVisible();
});

test("Google sign-in stays hidden and closed until it is configured", async ({ page, request }) => {
  // AUTH_GOOGLE_ENABLED is not set in the e2e environment.
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByTestId("google-sign-in")).toHaveCount(0);
  await page.goto("/sign-up");
  await expect(page.getByTestId("google-sign-in")).toHaveCount(0);
  for (const path of ["/auth/google?next=/workspaces", "/auth/callback?code=x"]) {
    const res = await request.get(path, { maxRedirects: 0 });
    expect(res.status()).toBe(404);
  }
});

test("the privacy policy and terms are public and linked from sign-up", async ({ page }) => {
  await page.goto("/sign-up");
  await page.getByTestId("signup-legal").getByRole("link", { name: "Terms of Service" }).click();
  await expect(page).toHaveURL(/\/legal\/terms$/);
  await expect(page.getByTestId("legal-title")).toHaveText("Terms of Service");
  await page.getByRole("banner").getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL(/\/legal\/privacy$/);
  await expect(page.getByTestId("legal-title")).toHaveText("Privacy Policy");
  await expect(
    page.getByRole("link", { name: "helacode.lk", exact: true }).first(),
  ).toHaveAttribute("href", "https://helacode.lk");
  // The footer carries the copyright and the two legal links, and no email address.
  const footer = page.getByTestId("site-footer");
  await expect(footer).toContainText("Helixa AI");
  await expect(footer.getByRole("link")).toHaveText(["Privacy", "Terms"]);
  await expect(footer).not.toContainText("@");
  // Privacy questions go to the support address.
  await expect(page.getByRole("link", { name: "support@helacode.lk" }).first()).toHaveAttribute(
    "href",
    "mailto:support@helacode.lk",
  );
});
