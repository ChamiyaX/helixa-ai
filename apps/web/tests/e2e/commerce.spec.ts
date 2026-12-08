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

// The smallest valid PNG (1×1 pixel).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

test("owner: product pictures can be added, shown and removed", async ({ page }) => {
  const name = `E2E Picture ${Date.now()}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/products/new`);
  const form = page.getByTestId("product-form");
  await form.getByLabel("Name").fill(name);
  await form.getByLabel(/^Price/).fill("100");
  await form.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByTestId("product-name")).toHaveText(name);
  await expect(page.getByText("No pictures yet.")).toBeVisible();

  // A file that only pretends to be a picture is refused.
  const upload = page.getByTestId("image-form");
  await upload.getByLabel(/^Picture/).setInputFiles({
    name: "fake.png",
    mimeType: "image/png",
    buffer: Buffer.from("this is not a picture at all"),
  });
  await upload.getByRole("button", { name: "Add picture" }).click();
  await expect(upload.getByText("Use a JPEG, PNG or WebP picture.")).toBeVisible();

  await upload.getByLabel(/^Picture/).setInputFiles({
    name: "mug.png",
    mimeType: "image/png",
    buffer: PNG_1X1,
  });
  await upload.getByLabel("Description (optional)").fill("Front view");
  await upload.getByRole("button", { name: "Add picture" }).click();
  const picture = page.getByTestId("product-image");
  await expect(picture).toHaveCount(1);
  const img = picture.getByRole("img", { name: "Front view" });
  await expect(img).toBeVisible();
  // It really loads (public bucket URL, allowed by the Content-Security-Policy).
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
    .toBe(true);
  const src = await img.getAttribute("src");

  await picture.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("No pictures yet.")).toBeVisible();
  // The file itself is gone from storage, not just the row.
  await expect.poll(async () => (await page.request.get(src!)).status()).not.toBe(200);
});

test("owner: store details and the WhatsApp orders switch", async ({ page }) => {
  await signIn(page, "owner@acme.test", `/t/${SLUG}/orders`);

  const assistant = page.getByTestId("assistant-orders-form");
  const box = assistant.getByRole("checkbox");
  await box.check();
  await assistant.getByRole("button", { name: "Save" }).click();
  await expect(assistant.getByText("The assistant can now take orders on WhatsApp.")).toBeVisible();
  await page.reload();
  await expect(box).toBeChecked();
  await box.uncheck();
  await assistant.getByRole("button", { name: "Save" }).click();
  await expect(assistant.getByText("The assistant no longer takes orders.")).toBeVisible();

  await page.getByTestId("store-settings").click();
  const form = page.getByTestId("store-settings-form");
  const description = `Shop ${Date.now()}`;
  await form.getByLabel("Short description").fill(description);
  await form.getByLabel("Contact phone").fill("12");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Enter a full phone number.")).toBeVisible();
  // A wrong field does not wipe the others.
  await expect(form.getByLabel("Short description")).toHaveValue(description);
  await form.getByLabel("Contact phone").fill("077 123 4567");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved. Your store is not public.")).toBeVisible();
  await page.reload();
  await expect(form.getByLabel("Short description")).toHaveValue(description);
  await expect(form.getByLabel("Contact phone")).toHaveValue("+94771234567");
  await expect(form.getByLabel("Order number prefix")).toHaveValue("ORD");
  await expect(form.getByLabel("Accept cash on delivery")).toBeChecked();
});

test("an agent cannot open store details", async ({ page }) => {
  await signIn(page, "agent@acme.test", `/t/${SLUG}/orders`);
  await expect(page.getByTestId("store-settings")).toHaveCount(0);
  await expect(page.getByTestId("customer-order-messages-form")).toHaveCount(0);
  await expect(page.getByTestId("assistant-orders-form")).toHaveCount(0);
  await page.goto(`/t/${SLUG}/orders/settings`);
  await expect(page.getByText("You do not have access to this page")).toBeVisible();
});

test("customers and the sales report follow the orders", async ({ page }) => {
  const stamp = Date.now();
  const product = `E2E Lamp ${stamp}`;
  const customer = `Report Customer ${stamp}`;
  // A phone number of this test's own, so the customer is new.
  const local = `07${String(stamp).slice(-8)}`;
  const e164 = `+94${local.slice(1)}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/orders/reports`);
  const number = async (testId: string) =>
    Number((await page.getByTestId(testId).innerText()).replace(/[^0-9.]/g, ""));
  const ordersBefore = await number("report-orders");
  const salesBefore = await number("report-sales");

  await page.goto(`/t/${SLUG}/products/new`);
  const form = page.getByTestId("product-form");
  await form.getByLabel("Name").fill(product);
  await form.getByLabel(/^Price/).fill("2500");
  await form.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByTestId("product-name")).toHaveText(product);
  const row = page.getByTestId("stock-row");
  await row.getByLabel(/^Quantity for/).fill("4");
  await row.getByRole("button", { name: "Update" }).click();
  await expect(row.getByTestId("available")).toHaveText("4");

  await page.goto(`/t/${SLUG}/orders/new`);
  const order = page.getByTestId("order-form");
  await order
    .getByLabel("Item 1")
    .selectOption({ label: `${product} · LKR 2,500.00 · 4 available` });
  await order.getByLabel("Quantity 1").fill("2");
  await order.getByLabel("Name").fill(customer);
  await order.getByLabel("Phone").fill(local);
  await order.getByLabel("Address", { exact: true }).fill("5 Lake Road");
  await order.getByRole("button", { name: "Create order" }).click();
  await expect(page.getByTestId("order-number")).toHaveText(/^ORD-\d{5}$/);
  const total = Number(
    (await page.getByTestId("order-totals").innerText())
      .match(/Total\s+LKR ([0-9,.]+)/)![1]!
      .replace(/,/g, ""),
  );
  expect(total).toBeGreaterThanOrEqual(5000);

  // The order links to its customer.
  await page.getByTestId("order-customer").click();
  await expect(page.getByTestId("customer-name")).toHaveText(customer);
  await expect(page.getByText(e164)).toBeVisible();
  await expect(page.getByTestId("customer-addresses")).toContainText("5 Lake Road");
  await expect(page.getByTestId("customer-order-list")).toContainText("ORD-");

  // Notes; a wrong email does not wipe them.
  const details = page.getByTestId("customer-form");
  await details.getByLabel(/^Notes/).fill("Call before delivery");
  await details.getByLabel("Email").fill("not-an-email@x");
  await details.getByRole("button", { name: "Save" }).click();
  await expect(details.getByText("Customer saved.")).toHaveCount(0);
  await details.getByLabel("Email").fill("report@example.com");
  await details.getByRole("button", { name: "Save" }).click();
  await expect(details.getByText("Customer saved.")).toBeVisible();
  await page.reload();
  await expect(details.getByLabel(/^Notes/)).toHaveValue("Call before delivery");

  // Found by phone in the list, with one order.
  await page.getByRole("link", { name: "Customers", exact: true }).click();
  await page.getByLabel("Search customers").fill(local.slice(-6));
  await page.getByRole("button", { name: "Search" }).click();
  const found = page.getByTestId("customer-row");
  await expect(found).toHaveCount(1);
  await expect(found).toContainText(customer);
  await expect(found.getByTestId("customer-orders")).toHaveText("1");

  // The report moved by exactly this order.
  await page.goto(`/t/${SLUG}/orders`);
  await page.getByTestId("sales-report").click();
  await expect(page.getByRole("heading", { name: "Sales report" })).toBeVisible();
  expect(await number("report-orders")).toBe(ordersBefore + 1);
  expect(await number("report-sales")).toBeCloseTo(salesBefore + total, 2);
  await expect(page.getByTestId("report-products")).toContainText(product);
  await page.getByRole("link", { name: "Last 7 days" }).click();
  await expect(page).toHaveURL(/days=7/);
  await expect(page.getByTestId("report-days")).toBeVisible();
});

test("a viewer can read customers and the report but not edit a customer", async ({ page }) => {
  await signIn(page, "viewer@acme.test", `/t/${SLUG}/customers`);
  await expect(page.getByRole("heading", { name: "Customers", exact: true })).toBeVisible();
  const first = page.getByTestId("customer-row").first().getByRole("link");
  if (await first.count()) {
    await first.click();
    await expect(page.getByTestId("customer-name")).toBeVisible();
    await expect(page.getByTestId("customer-form")).toHaveCount(0);
  }
  await page.goto(`/t/${SLUG}/orders/reports`);
  await expect(page.getByTestId("report-figures")).toBeVisible();
});

test("an invoice is created once for an order and downloads as a PDF", async ({
  page,
  playwright,
}) => {
  const product = `E2E Invoice Item ${Date.now()}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/products/new`);
  const form = page.getByTestId("product-form");
  await form.getByLabel("Name").fill(product);
  await form.getByLabel(/^Price/).fill("1200");
  await form.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByTestId("product-name")).toHaveText(product);
  const row = page.getByTestId("stock-row");
  await row.getByLabel(/^Quantity for/).fill("3");
  await row.getByRole("button", { name: "Update" }).click();
  await expect(row.getByTestId("available")).toHaveText("3");

  await page.goto(`/t/${SLUG}/orders/new`);
  const order = page.getByTestId("order-form");
  await order
    .getByLabel("Item 1")
    .selectOption({ label: `${product} · LKR 1,200.00 · 3 available` });
  await order.getByLabel("Name").fill("Invoice Customer");
  await order.getByLabel("Phone").fill("077 555 0188");
  await order.getByLabel("Address", { exact: true }).fill("9 Temple Road");
  await order.getByRole("button", { name: "Create order" }).click();
  await expect(page.getByTestId("order-number")).toHaveText(/^ORD-\d{5}$/);
  const invoiceUrl = `${page.url()}/invoice`;

  // Nothing to download before the invoice exists.
  expect((await page.request.get(invoiceUrl)).status()).toBe(404);

  await page
    .getByTestId("issue-invoice-form")
    .getByRole("button", { name: "Create invoice" })
    .click();
  const number = page.getByTestId("invoice-number");
  await expect(number).toHaveText(/^INV-\d{5}$/);
  const invoiceNumber = await number.innerText();
  await expect(page.getByTestId("issue-invoice-form")).toHaveCount(0);
  await expect(page.getByTestId("invoice-script-note")).toHaveCount(0);

  const download = page.waitForEvent("download");
  await page.getByTestId("invoice-pdf").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`invoice-${invoiceNumber}.pdf`);
  const bytes = await (await import("node:fs/promises")).readFile((await file.path())!);
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");

  // The number does not change, and someone who is not signed in gets nothing.
  await page.reload();
  await expect(number).toHaveText(invoiceNumber);
  const anonymous = await playwright.request.newContext();
  const response = await anonymous.get(invoiceUrl, { maxRedirects: 0 });
  expect(response.status()).not.toBe(200);
  expect(response.headers()["content-type"] ?? "").not.toContain("pdf");
  await anonymous.dispose();
});

test("owner: the order updates switch can be turned on and off", async ({ page }) => {
  await signIn(page, "owner@acme.test", `/t/${SLUG}/orders`);
  const form = page.getByTestId("customer-order-messages-form");
  const box = form.getByRole("checkbox");
  // It starts switched on.
  await expect(box).toBeChecked();
  await box.uncheck();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Customers are no longer sent order updates.")).toBeVisible();
  await page.reload();
  await expect(box).not.toBeChecked();
  await box.check();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(
    form.getByText("Customers will be told when their WhatsApp order moves on."),
  ).toBeVisible();
  await page.reload();
  await expect(box).toBeChecked();
  await box.uncheck();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Customers are no longer sent order updates.")).toBeVisible();
  // An order entered by staff shows no customer update in its history.
  await page.getByTestId("order-row").first().getByRole("link").click();
  await expect(page.getByTestId("order-number")).toBeVisible();
  await expect(page.getByTestId("customer-update")).toHaveCount(0);
});

test("public store: publish, guest order, tracking, and closing again", async ({
  page,
  browser,
}) => {
  const name = `Web Mug ${Date.now()}`;
  const address = "acme-shop";
  // A phone number of its own, so repeated runs do not pile up on one customer.
  const phone = `+9476${String(Date.now()).slice(-7)}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/products`);
  await page.getByTestId("add-product").click();
  const product = page.getByTestId("product-form");
  await product.getByLabel("Name").fill(name);
  await product.getByLabel(/^Price/).fill("900");
  await product.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByTestId("product-name")).toHaveText(name);
  const row = page.getByTestId("stock-row");
  await row.getByLabel(/^Quantity for/).fill("4");
  await row.getByRole("button", { name: "Update" }).click();
  await expect(row.getByTestId("available")).toHaveText("4");

  // Not public yet: a visitor gets nothing.
  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  await page.goto(`/t/${SLUG}/orders/settings`);
  const form = page.getByTestId("store-settings-form");
  await form.getByLabel("Store address").fill(address);
  await form.getByLabel("Open the store to the public").uncheck();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved. Your store is not public.")).toBeVisible();
  expect((await visitor.goto(`/store/${address}`))?.status()).toBe(404);

  // A bad address is refused; then the owner opens the store.
  await form.getByLabel("Store address").fill("No Spaces!");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved.", { exact: false })).toHaveCount(0);
  await form.getByLabel("Store address").fill(address);
  await form.getByLabel("Open the store to the public").check();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved. Your store is open to the public.")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("store-live")).toContainText(`/store/${address}`);

  // The visitor is not signed in.
  await visitor.goto(`/store/${address}`);
  await expect(visitor.getByTestId("store-name")).toBeVisible();
  const card = visitor.getByTestId("store-product").filter({ hasText: name });
  await expect(card.getByTestId("store-price")).toContainText("LKR 900.00");
  await expect(card.getByText("Only 4 left")).toBeVisible();
  await expect(visitor.getByTestId("cart-link")).toHaveText("Cart (0)");
  await card.getByRole("button", { name: "Add to cart" }).click();
  await card.getByRole("button", { name: "Added. Add another" }).click();
  await expect(visitor.getByTestId("cart-link")).toHaveText("Cart (2)");
  await visitor.getByTestId("cart-link").click();

  await expect(visitor.getByTestId("cart-line")).toHaveCount(1);
  await expect(visitor.getByTestId("cart-line")).toContainText(name);
  await expect(visitor.getByTestId("cart-totals")).toContainText("LKR 1,800.00");
  const total = (await visitor.getByTestId("cart-total").innerText()).trim();
  const checkout = visitor.getByTestId("checkout-form");
  await checkout.getByLabel("Your name").fill("Kamal Web");
  await checkout.getByLabel("Phone number").fill("12");
  if (await checkout.getByLabel("Delivery address").count()) {
    await checkout.getByLabel("Delivery address").fill("45 Kandy Road");
    await checkout.getByLabel("City").fill("Kandy");
  }
  await checkout.getByRole("button", { name: "Place order" }).click();
  await expect(checkout.getByRole("alert").first()).toBeVisible();
  await expect(visitor).toHaveURL(new RegExp(`/store/${address}/checkout$`));
  await checkout.getByLabel("Phone number").fill(phone);
  await checkout.getByRole("button", { name: "Place order" }).click();

  // The tracking page, by its unguessable link.
  await expect(visitor).toHaveURL(new RegExp(`/store/${address}/order/[A-Za-z0-9_-]{32,}`));
  await expect(visitor.getByTestId("track-placed")).toBeVisible();
  const orderNumber = (await visitor.getByTestId("track-number").innerText()).trim();
  expect(orderNumber).toMatch(/ORD-\d{5}/);
  await expect(visitor.getByTestId("track-status")).toContainText(/waiting|received|pending/i);
  await expect(visitor.getByTestId("track-items")).toContainText(name);
  await expect(visitor.getByTestId("track-total")).toHaveText(total);
  await expect(visitor.getByText("45 Kandy Road")).toHaveCount(0);
  await expect(visitor.getByText(phone)).toHaveCount(0);
  const trackUrl = visitor.url().split("?")[0]!;
  // The cart was emptied, and a made-up link opens nothing.
  await visitor.goto(`/store/${address}`);
  await expect(visitor.getByTestId("cart-link")).toHaveText("Cart (0)");
  await expect(
    visitor.getByTestId("store-product").filter({ hasText: name }).getByText("Only 2 left"),
  ).toBeVisible();
  expect((await visitor.goto(`/store/${address}/order/${"x".repeat(48)}`))?.status()).toBe(404);

  // The owner sees it as a website order and confirms it.
  await page.goto(`/t/${SLUG}/orders?status=pending`);
  await page
    .getByTestId("orders")
    .getByRole("link", { name: /ORD-\d{5}/ })
    .filter({ hasText: orderNumber.match(/ORD-\d{5}/)![0] })
    .click();
  await expect(page.getByTestId("order-number")).toContainText(orderNumber.match(/ORD-\d{5}/)![0]);
  await expect(page.getByText("Website").first()).toBeVisible();
  await expect(page.getByText(phone)).toBeVisible();
  await expect(page.getByTestId("order-totals")).toContainText(total);
  await page.getByTestId("order-status-form").getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Confirmed");
  await visitor.goto(trackUrl);
  await expect(visitor.getByTestId("track-status")).toContainText(/confirmed/i);

  // Closing the store hides it; the tracking link still works.
  await page.goto(`/t/${SLUG}/orders/settings`);
  await form.getByLabel("Open the store to the public").uncheck();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved. Your store is not public.")).toBeVisible();
  expect((await visitor.goto(`/store/${address}`))?.status()).toBe(404);
  expect((await visitor.goto(trackUrl))?.status()).toBe(200);
  await expect(visitor.getByTestId("track-number")).toContainText(orderNumber);
  await visitorContext.close();
});

test("a return puts stock back and a refund is recorded on the order", async ({ page }) => {
  const name = `Return Cup ${Date.now()}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/products`);
  await page.getByTestId("add-product").click();
  const product = page.getByTestId("product-form");
  await product.getByLabel("Name").fill(name);
  await product.getByLabel(/^Price/).fill("1000");
  await product.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByTestId("product-name")).toHaveText(name);
  const productUrl = page.url();
  const row = page.getByTestId("stock-row");
  await row.getByLabel(/^Quantity for/).fill("5");
  await row.getByRole("button", { name: "Update" }).click();
  await expect(row.getByTestId("available")).toHaveText("5");

  await page.goto(`/t/${SLUG}/orders/new`);
  const order = page.getByTestId("order-form");
  await order.getByLabel("Item 1").selectOption({ label: `${name} · LKR 1,000.00 · 5 available` });
  await order.getByLabel("Quantity 1").fill("3");
  await order.getByLabel("Name").fill("Sunil Return");
  await order.getByLabel("Phone").fill("077 555 1212");
  await order.getByLabel("Address", { exact: true }).fill("9 Lake Road");
  await order.getByRole("button", { name: "Create order" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Pending");
  const orderUrl = page.url();
  const total = (await page.getByTestId("order-totals").innerText()).match(
    /Total\s*LKR ([\d,]+\.\d\d)/,
  )![1]!;

  // Nothing can come back before the order is sent.
  await expect(page.getByTestId("return-form")).toHaveCount(0);
  const status = page.getByTestId("order-status-form");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Confirmed");
  await status.getByLabel("New status").selectOption("ready_to_ship");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Ready to ship");
  await status.getByLabel("New status").selectOption("shipped");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Shipped");
  // No money received yet: nothing to refund.
  await expect(page.getByTestId("refund-form")).toHaveCount(0);
  await page.getByTestId("payment-form").getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByTestId("payment-status")).toHaveText("Paid");

  // One of the three comes back and goes on the shelf again.
  const ret = page.getByTestId("return-form");
  await ret.getByLabel("Why they came back").fill("Wrong size");
  await ret.getByRole("button", { name: "Record return" }).click();
  await expect(ret.getByText("Enter how many of an item came back.")).toBeVisible();
  await ret.getByLabel(`Returned: ${name}`).fill("1");
  await ret.getByRole("button", { name: "Record return" }).click();
  await expect(page.getByTestId("returns")).toContainText(`1 × ${name}`);
  await expect(page.getByTestId("returns")).toContainText("put back in stock · Wrong size");
  await expect(page.getByTestId("order-items")).toContainText("1 returned");
  await expect(page.getByTestId("return-form").getByText("(up to 2)")).toBeVisible();
  await expect(page.getByTestId("order-status")).toHaveText("Shipped");
  await expect(page.getByTestId("payment-status")).toHaveText("Paid");

  // The refund is its own step, and cannot exceed what was received.
  const refund = page.getByTestId("refund-form");
  await expect(refund.getByLabel(/^Amount given back/)).toHaveValue(total.replace(/,/g, ""));
  await refund.getByLabel(/^Amount given back/).fill("999999");
  await refund.getByLabel("Reason for the refund").fill("One cup returned");
  await refund.getByRole("button", { name: "Record refund" }).click();
  await expect(refund.getByText("That is more than was received for this order.")).toBeVisible();
  await refund.getByLabel(/^Amount given back/).fill("1000");
  await refund.getByRole("button", { name: "Record refund" }).click();
  await expect(page.getByTestId("payment-status")).toHaveText("Partly refunded");
  await expect(page.getByTestId("refunds")).toContainText("Refunded LKR 1,000.00 · Cash");
  await expect(page.getByTestId("refunds")).toContainText("One cup returned");
  await expect(page.getByTestId("order-totals")).toContainText("Refunded");

  // 5 − 3 sent + 1 back.
  await page.goto(productUrl);
  await expect(page.getByTestId("stock-row").getByTestId("on-hand")).toHaveText("3");
  await expect(page.getByTestId("movements")).toContainText("Returned from ORD-");

  // An agent can record a return but is not offered the refund.
  await page.context().clearCookies();
  await signIn(page, "agent@acme.test", new URL(orderUrl).pathname);
  await expect(page.getByTestId("return-form")).toBeVisible();
  await expect(page.getByTestId("refund-form")).toHaveCount(0);
});

test("the items of an order can be changed until it is ready to ship", async ({ page }) => {
  const stamp = Date.now();
  const first = `Edit Pen ${stamp}`;
  const second = `Edit Pad ${stamp}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/products`);
  const urls: Record<string, string> = {};
  for (const [name, price] of [
    [first, "200"],
    [second, "500"],
  ] as const) {
    await page.goto(`/t/${SLUG}/products`);
    await page.getByTestId("add-product").click();
    const product = page.getByTestId("product-form");
    await product.getByLabel("Name").fill(name);
    await product.getByLabel(/^Price/).fill(price);
    await product.getByRole("button", { name: "Add product" }).click();
    await expect(page.getByTestId("product-name")).toHaveText(name);
    urls[name] = page.url();
    const row = page.getByTestId("stock-row");
    await row.getByLabel(/^Quantity for/).fill("6");
    await row.getByRole("button", { name: "Update" }).click();
    await expect(row.getByTestId("available")).toHaveText("6");
  }

  await page.goto(`/t/${SLUG}/orders/new`);
  const order = page.getByTestId("order-form");
  await order.getByLabel("Item 1").selectOption({ label: `${first} · LKR 200.00 · 6 available` });
  await order.getByLabel("Quantity 1").fill("2");
  await order.getByLabel("Name").fill("Edit Customer");
  await order.getByLabel("Phone").fill("077 444 9090");
  await order.getByLabel("Address", { exact: true }).fill("3 Hill Street");
  await order.getByRole("button", { name: "Create order" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Pending");
  const orderUrl = page.url();
  await expect(page.getByTestId("items-edited")).toHaveCount(0);

  // More of the first item, and a second item added.
  await page.getByTestId("edit-items").click();
  const edit = page.getByTestId("edit-items-form");
  await edit.getByLabel(`Quantity of ${first}`).fill("4");
  await edit.getByRole("button", { name: "Add an item" }).click();
  // The item already on the order is not offered again.
  await expect(edit.getByLabel("New item 1").locator("option", { hasText: first })).toHaveCount(0);
  await edit
    .getByLabel("New item 1")
    .selectOption({ label: `${second} · LKR 500.00 · 6 available` });
  await edit.getByLabel("New quantity 1").fill("9");
  await expect(edit.getByText("Only 6 available.")).toBeVisible();
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(edit.getByText("There is not enough stock for one of the items.")).toBeVisible();
  await edit.getByLabel("New quantity 1").fill("1");
  await expect(page.getByTestId("edit-estimate")).toContainText("LKR 1,300.00");
  await edit.getByRole("button", { name: "Save changes" }).click();

  await expect(page).toHaveURL(orderUrl);
  await expect(page.getByTestId("order-items")).toContainText(second);
  await expect(page.getByTestId("order-totals")).toContainText("LKR 1,300.00");
  await expect(page.getByTestId("items-edited")).toBeVisible();
  await page.goto(urls[first]!);
  await expect(page.getByTestId("stock-row").getByTestId("available")).toHaveText("2");
  await page.goto(urls[second]!);
  await expect(page.getByTestId("stock-row").getByTestId("available")).toHaveText("5");

  // Take the first item off again.
  await page.goto(`${orderUrl}/edit`);
  await edit.getByLabel(`Quantity of ${first}`).fill("0");
  await expect(edit.getByText("Will be taken off the order")).toBeVisible();
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(orderUrl);
  await expect(page.getByTestId("order-items")).not.toContainText(first);
  await expect(page.getByTestId("order-totals")).toContainText("LKR 500.00");
  await page.goto(urls[first]!);
  await expect(page.getByTestId("stock-row").getByTestId("available")).toHaveText("6");

  // Once it is ready to ship the items are fixed.
  await page.goto(orderUrl);
  const status = page.getByTestId("order-status-form");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Confirmed");
  await expect(page.getByTestId("edit-items")).toBeVisible();
  await status.getByLabel("New status").selectOption("ready_to_ship");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Ready to ship");
  await expect(page.getByTestId("edit-items")).toHaveCount(0);
  await page.goto(`${orderUrl}/edit`);
  await expect(page.getByTestId("edit-blocked")).toBeVisible();

  // A viewer cannot open the screen.
  await page.context().clearCookies();
  await signIn(page, "viewer@acme.test", new URL(orderUrl).pathname);
  await expect(page.getByTestId("edit-items")).toHaveCount(0);
  await page.goto(`${orderUrl}/edit`);
  await expect(page.getByTestId("edit-items-form")).toHaveCount(0);
});

test("the customer, address and discount of an order can be corrected", async ({ page }) => {
  const name = `Detail Lamp ${Date.now()}`;
  await signIn(page, "owner@acme.test", `/t/${SLUG}/products`);
  await page.getByTestId("add-product").click();
  const product = page.getByTestId("product-form");
  await product.getByLabel("Name").fill(name);
  await product.getByLabel(/^Price/).fill("2000");
  await product.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByTestId("product-name")).toHaveText(name);
  const row = page.getByTestId("stock-row");
  await row.getByLabel(/^Quantity for/).fill("3");
  await row.getByRole("button", { name: "Update" }).click();
  await expect(row.getByTestId("available")).toHaveText("3");

  await page.goto(`/t/${SLUG}/orders/new`);
  const order = page.getByTestId("order-form");
  await order.getByLabel("Item 1").selectOption({ label: `${name} · LKR 2,000.00 · 3 available` });
  await order.getByLabel("Name").fill("Wrong Nmae");
  await order.getByLabel("Phone").fill("077 321 0001");
  await order.getByLabel("Address", { exact: true }).fill("1 Wrong Street");
  await order.getByRole("button", { name: "Create order" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Pending");
  const orderUrl = page.url();
  await expect(page.getByTestId("details-edited")).toHaveCount(0);
  const totalText = async () =>
    (await page.getByTestId("order-totals").innerText()).match(/Total\s*LKR ([\d,]+\.\d\d)/)![1]!;
  const before = Number((await totalText()).replace(/,/g, ""));

  await page.getByTestId("edit-details").click();
  const form = page.getByTestId("edit-details-form");
  await expect(form.getByLabel("Name")).toHaveValue("Wrong Nmae");
  await expect(form.getByLabel("Phone")).toHaveValue("+94773210001");
  await expect(form.getByLabel("Address", { exact: true })).toHaveValue("1 Wrong Street");
  await form.getByLabel("Name").fill("Right Name");
  await form.getByLabel("Phone").fill("12");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form.getByText("Enter a full phone number")).toBeVisible();
  // A wrong field does not wipe the others.
  await expect(form.getByLabel("Name")).toHaveValue("Right Name");
  await form.getByLabel("Phone").fill("077 321 0002");
  await form.getByLabel("Address", { exact: true }).fill("9 Right Road");
  await form.getByLabel("City").fill("Matara");
  await form.getByLabel(/^Discount/).fill("5000");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form.getByText("The discount cannot be more than the items total.")).toBeVisible();
  await form.getByLabel(/^Discount/).fill("250");
  await form.getByRole("button", { name: "Save changes" }).click();

  await expect(page).toHaveURL(orderUrl);
  await expect(page.getByTestId("details-edited")).toBeVisible();
  await expect(page.getByTestId("order-customer")).toHaveText("Right Name");
  await expect(page.getByText("+94773210002")).toBeVisible();
  await expect(page.getByText("9 Right Road, Matara")).toBeVisible();
  await expect(page.getByTestId("order-totals")).toContainText("Discount");
  expect(Number((await totalText()).replace(/,/g, ""))).toBe(before - 250);

  // The saved customer keeps the name and number the order was placed under.
  await page.getByTestId("order-customer").click();
  await expect(page.getByText("+94773210001").first()).toBeVisible();

  // Locked once the order is ready to ship.
  await page.goto(orderUrl);
  const status = page.getByTestId("order-status-form");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Confirmed");
  await status.getByLabel("New status").selectOption("ready_to_ship");
  await status.getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Ready to ship");
  await expect(page.getByTestId("edit-details")).toHaveCount(0);
  await page.goto(`${orderUrl}/details`);
  await expect(page.getByTestId("edit-blocked")).toBeVisible();
});

test("public store: search and a product's own page", async ({ page, browser }) => {
  const stamp = Date.now();
  const kettle = `Zeta Kettle ${stamp}`;
  const other = `Omega Tray ${stamp}`;
  const address = "acme-shop";
  await signIn(page, "owner@acme.test", `/t/${SLUG}/products`);
  for (const name of [kettle, other]) {
    await page.goto(`/t/${SLUG}/products`);
    await page.getByTestId("add-product").click();
    const product = page.getByTestId("product-form");
    await product.getByLabel("Name").fill(name);
    await product.getByLabel(/^Price/).fill("750");
    if (name === kettle) {
      await product.getByLabel("Description").fill(`Boils fast.\nCode word quokka${stamp}.`);
    }
    await product.getByRole("button", { name: "Add product" }).click();
    await expect(page.getByTestId("product-name")).toHaveText(name);
    const row = page.getByTestId("stock-row");
    await row.getByLabel(/^Quantity for/).fill("2");
    await row.getByRole("button", { name: "Update" }).click();
    await expect(row.getByTestId("available")).toHaveText("2");
  }
  await page.goto(`/t/${SLUG}/orders/settings`);
  const form = page.getByTestId("store-settings-form");
  await form.getByLabel("Store address").fill(address);
  await form.getByLabel("Open the store to the public").check();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved. Your store is open to the public.")).toBeVisible();

  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  await visitor.goto(`/store/${address}`);
  const cards = visitor.getByTestId("store-product");
  await expect(cards.filter({ hasText: kettle })).toHaveCount(1);
  await expect(cards.filter({ hasText: other })).toHaveCount(1);
  await expect(visitor.getByTestId("store-result-count")).toHaveCount(0);

  // A word from the description finds the product; the other one is gone.
  const search = visitor.getByTestId("store-search");
  await search.getByLabel("Search products").fill(`QUOKKA${stamp}`);
  await search.getByRole("button", { name: "Search" }).click();
  await expect(visitor).toHaveURL(/[?&]q=QUOKKA/);
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText(kettle);
  await expect(visitor.getByTestId("store-result-count")).toContainText(/^1 of \d+ products$/);
  await search.getByLabel("Search products").fill(`nothing-like-this-${stamp}`);
  await search.getByRole("button", { name: "Search" }).click();
  await expect(cards).toHaveCount(0);
  await expect(visitor.getByTestId("store-result-count")).toHaveText(
    "Nothing matches. Try another word.",
  );
  await visitor.getByRole("link", { name: "Show everything" }).click();
  await expect(cards.filter({ hasText: other })).toHaveCount(1);

  // The product's own page: full description, add to cart, back to the store.
  await cards.filter({ hasText: kettle }).getByTestId("store-product-link").click();
  await expect(visitor).toHaveURL(new RegExp(`/store/${address}/p/[0-9a-f-]{36}$`));
  await expect(visitor.getByTestId("product-title")).toHaveText(kettle);
  await expect(visitor.getByTestId("product-description")).toContainText("Boils fast.");
  await expect(visitor.getByTestId("store-price")).toContainText("LKR 750.00");
  await expect(visitor.getByText("Only 2 left")).toBeVisible();
  await visitor.getByRole("button", { name: "Add to cart" }).click();
  await expect(visitor.getByTestId("cart-link")).toHaveText("Cart (1)");
  const productUrl = visitor.url();
  await visitor.getByTestId("cart-link").click();
  await expect(visitor.getByTestId("cart-line")).toContainText(kettle);
  expect(
    (await visitor.goto(`/store/${address}/p/00000000-0000-4000-8000-000000000000`))?.status(),
  ).toBe(404);

  // Closed again: the product page goes with the store.
  await form.getByLabel("Open the store to the public").uncheck();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved. Your store is not public.")).toBeVisible();
  expect((await visitor.goto(productUrl))?.status()).toBe(404);
  await visitorContext.close();
});
