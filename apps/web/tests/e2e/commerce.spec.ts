/**
 * Products, stock and orders in the dashboard, against the local stack:
 * an owner adds a product and stock, creates an order (stock is reserved),
 * takes it through to shipped (stock is deducted) and records the payment.
 * Role limits: a viewer can look but not change; an agent cannot edit products.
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

test("owner: product, stock, order, shipping and payment", async ({ page }) => {
  const name = `E2E Shirt ${Date.now()}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/products`);
  await expect(page.getByRole("link", { name: "Orders" })).toBeVisible();

  // Product
  await page.getByTestId("add-product").click();
  const form = page.getByTestId("product-form");
  await form.getByLabel("Name").fill(name);
  await form.getByLabel(/^Price/).fill("-5");
  await form.getByRole("button", { name: "Add product" }).click();
  await expect(form.getByText("Cannot be negative.")).toBeVisible();
  await form.getByLabel(/^Price/).fill("1500");
  await form.getByLabel("Low-stock warning at").fill("2");
  await form.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByTestId("product-name")).toHaveText(name);
  const productUrl = page.url();

  // Stock: nothing yet, then 5 in.
  const row = page.getByTestId("stock-row");
  await expect(row.getByText("Out of stock")).toBeVisible();
  await row.getByLabel(/^Quantity for/).fill("5");
  await row.getByRole("button", { name: "Update" }).click();
  await expect(row.getByTestId("available")).toHaveText("5");
  await expect(page.getByTestId("movements").getByText("Stock in")).toBeVisible();

  // Order: 2 of them. Only what is available can be chosen.
  await page.goto(`/t/${SLUG}/orders/new`);
  const order = page.getByTestId("order-form");
  await order.getByLabel("Item 1").selectOption({ label: `${name} · LKR 1,500.00 · 5 available` });
  await order.getByLabel("Quantity 1").fill("9");
  await expect(order.getByText("Only 5 available.")).toBeVisible();
  await order.getByLabel("Quantity 1").fill("2");
  await expect(page.getByTestId("order-estimate")).toContainText("LKR 3,000.00");
  await order.getByLabel("Name").fill("Nimal Perera");
  await order.getByLabel("Phone").fill("12");
  await order.getByRole("button", { name: "Create order" }).click();
  await expect(order.getByText("Enter a full phone number")).toBeVisible();
  await order.getByLabel("Phone").fill("077 123 4567");
  await order.getByLabel("Address", { exact: true }).fill("12 Galle Road");
  await order.getByRole("button", { name: "Create order" }).click();

  await expect(page.getByTestId("order-number")).toHaveText(/^ORD-\d{5}$/);
  await expect(page.getByTestId("order-status")).toHaveText("Pending");
  await expect(page.getByTestId("payment-status")).toHaveText("Unpaid");
  await expect(page.getByTestId("order-items")).toContainText(name);
  await expect(page.getByTestId("order-totals")).toContainText("LKR 3,000.00");
  await expect(page.getByText("+94771234567")).toBeVisible();
  const orderUrl = page.url();

  // Reserved, not yet deducted.
  await page.goto(productUrl);
  await expect(page.getByTestId("stock-row").getByTestId("on-hand")).toHaveText("5");
  await expect(page.getByTestId("stock-row").getByTestId("available")).toHaveText("3");

  // Confirm -> ready to ship -> shipped.
  await page.goto(orderUrl);
  const status = page.getByTestId("order-status-form");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Confirmed");
  await status.getByLabel("New status").selectOption("ready_to_ship");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Ready to ship");
  await status.getByLabel("New status").selectOption("shipped");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Shipped");
  await expect(page.getByTestId("payment-status")).toHaveText("Unpaid");

  // Payment is its own step.
  const pay = page.getByTestId("payment-form");
  await expect(pay.getByLabel(/^Amount received/)).toHaveValue("3000.00");
  await pay.getByLabel(/^Amount received/).fill("9000");
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(pay.getByText("That is more than the balance due.")).toBeVisible();
  await pay.getByLabel(/^Amount received/).fill("3000");
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByTestId("payment-status")).toHaveText("Paid");
  await expect(page.getByTestId("payment-form")).toHaveCount(0);
  await expect(page.getByTestId("order-history")).toContainText("Shipped");

  // Shipped: off the count.
  await page.goto(productUrl);
  await expect(page.getByTestId("stock-row").getByTestId("on-hand")).toHaveText("3");
  await expect(page.getByTestId("stock-row").getByTestId("available")).toHaveText("3");
  await expect(page.getByTestId("movements").getByText("Sent out with an order")).toBeVisible();

  // And it is in the list.
  await page.goto(`/t/${SLUG}/orders?status=shipped`);
  await expect(page.getByTestId("orders")).toContainText("Nimal Perera");
});

test("cancelling an order needs a reason and puts the stock back", async ({ page }) => {
  const name = `E2E Mug ${Date.now()}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/products/new`);
  const form = page.getByTestId("product-form");
  await form.getByLabel("Name").fill(name);
  await form.getByLabel(/^Price/).fill("800");
  await form.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByTestId("product-name")).toHaveText(name);
  const productUrl = page.url();
  await page
    .getByTestId("stock-row")
    .getByLabel(/^Quantity for/)
    .fill("1");
  await page.getByTestId("stock-row").getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("stock-row").getByTestId("available")).toHaveText("1");

  await page.goto(`/t/${SLUG}/orders/new`);
  const order = page.getByTestId("order-form");
  await order.getByLabel("Item 1").selectOption({ label: `${name} · LKR 800.00 · 1 available` });
  await order.getByLabel("Name").fill("Kamal Silva");
  await order.getByLabel("Address", { exact: true }).fill("5 Kandy Road");
  await order.getByRole("button", { name: "Create order" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Pending");

  const status = page.getByTestId("order-status-form");
  await status.getByLabel("New status").selectOption("cancelled");
  await status.getByLabel("Reason").fill("Customer changed their mind");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Cancelled");
  await expect(page.getByTestId("order-status-form")).toHaveCount(0);
  await expect(page.getByTestId("payment-form")).toHaveCount(0);
  await expect(page.getByTestId("order-history")).toContainText("Customer changed their mind");

  await page.goto(productUrl);
  await expect(page.getByTestId("stock-row").getByTestId("available")).toHaveText("1");
});

test("a viewer can look but not change; an agent cannot edit products", async ({ page }) => {
  await signIn(page, "viewer@acme.test", `/t/${SLUG}/products`);
  await expect(page.getByRole("heading", { name: "Products", exact: true })).toBeVisible();
  await expect(page.getByTestId("add-product")).toHaveCount(0);
  await expect(page.getByTestId("category-form")).toHaveCount(0);
  await page.goto(`/t/${SLUG}/orders`);
  await expect(page.getByTestId("new-order")).toHaveCount(0);
  await page.goto(`/t/${SLUG}/orders/new`);
  await expect(page.getByText("You do not have access to this page")).toBeVisible();
  await page.goto(`/t/${SLUG}/orders/delivery`);
  await expect(page.getByText("You do not have access to this page")).toBeVisible();
});

test("an agent can create orders but not products or delivery areas", async ({ page }) => {
  await signIn(page, "agent@acme.test", `/t/${SLUG}/orders`);
  await expect(page.getByTestId("new-order")).toBeVisible();
  await expect(page.getByRole("link", { name: "Delivery areas" })).toHaveCount(0);
  await page.goto(`/t/${SLUG}/products/new`);
  await expect(page.getByText("You do not have access to this page")).toBeVisible();
});
