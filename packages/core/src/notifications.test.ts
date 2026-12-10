import { describe, expect, it } from "vitest";
import {
  formatHandoverNotification,
  formatOrderNotification,
  formatTestNotification,
  formatVerificationNotification,
  jidForE164,
  maskPhone,
  notificationErrorText,
  toE164,
  waPlain,
} from "./notifications";

describe("personal number input", () => {
  it("normalizes local, spaced and international forms to E.164", () => {
    expect(toE164("94", "077 123 4567")).toBe("+94771234567");
    expect(toE164("94", "771234567")).toBe("+94771234567");
    expect(toE164("94", "(077) 123-4567")).toBe("+94771234567");
    expect(toE164("94", "+44 7700 900123")).toBe("+447700900123"); // own "+" wins over the picker
    expect(toE164("94", "0094771234567")).toBe("+94771234567");
    expect(toE164("1", "415 555 2671")).toBe("+14155552671");
  });

  it("rejects what cannot be a phone number", () => {
    for (const bad of ["", "   ", "abc", "77123", "077-CALL-ME", "+0771234567", "1".repeat(20)]) {
      expect(toE164("94", bad)).toBeNull();
    }
    expect(toE164("", "771234567")).toBeNull();
    expect(toE164("0", "771234567")).toBeNull();
  });

  it("masks numbers and builds the WhatsApp address", () => {
    expect(maskPhone("+94771234567")).toBe("+94 •••• •567");
    expect(maskPhone("+94771234567")).not.toContain("7712");
    expect(maskPhone(null)).toBe("—");
    expect(maskPhone("not a number")).toBe("—");
    expect(jidForE164("+94771234567")).toBe("94771234567@s.whatsapp.net");
    expect(jidForE164("94771234567")).toBeNull();
  });
});

describe("safe text", () => {
  it("makes WhatsApp formatting inert and removes control characters", () => {
    const out = waPlain("*bold* _it_ ~s~ `code`\u0000\u202E", 200);
    expect(out).not.toMatch(/\*bold\*/);
    expect(out).not.toContain(String.fromCharCode(0));
    expect(out).not.toContain("\u202E");
    expect(out.replace(/\u200B/g, "")).toBe("*bold* _it_ ~s~ `code`");
  });

  it("flattens new lines (no forged lines) and truncates", () => {
    expect(waPlain("hello\n*Reason:* fake", 200)).not.toContain("\n");
    const long = waPlain("x".repeat(500), 300);
    expect(long.length).toBe(300);
    expect(long.endsWith("…")).toBe(true);
  });
});

const base = {
  urgent: false,
  businessName: "Acme Lanka",
  reason: "customer_request",
  at: new Date("2026-12-08T04:30:00Z"),
  timeZone: "Asia/Colombo",
  conversationId: "0f0e0d0c-1111-4222-8333-444455556666",
  link: "https://app.example.com/t/acme/inbox/0f0e0d0c-1111-4222-8333-444455556666",
  customer: { name: "Nimal Perera", number: "+94771234567" },
  lastMessage: "Can I talk to someone?",
  summary: "The customer wants to change a delivery address.",
};

describe("human handover message", () => {
  it("contains the customer, reason, last message, summary, time and link", () => {
    const text = formatHandoverNotification(base);
    expect(text).toContain("Helixa AI — Human Handover");
    expect(text).toContain("*Business:* Acme Lanka");
    expect(text).toContain("*Customer:* Nimal Perera");
    expect(text).toContain("*Customer WhatsApp:* +94771234567");
    expect(text).toContain("*Reason:* The customer asked for a person");
    expect(text).toContain("*Last message:* Can I talk to someone?");
    expect(text).toContain("*AI summary:* The customer wants to change a delivery address.");
    expect(text).toContain("*Conversation ID:* 0f0e0d0c");
    expect(text).toContain("10:00 (Asia/Colombo)");
    expect(text).toContain(base.link);
  });

  it("says when a customer of a chat with the team is still waiting", () => {
    const text = formatHandoverNotification({ ...base, reason: "customer_waiting" });
    expect(text).toContain("Helixa AI — Customer still waiting");
    expect(text).toContain("A customer is still waiting for a reply from your team.");
    expect(text).toContain(
      "*Reason:* The customer wrote again and nobody on the team has replied yet",
    );
    expect(text).not.toContain("Human Handover");
  });

  it("leaves out what is missing or switched off, and never invents it", () => {
    const text = formatHandoverNotification({
      ...base,
      customer: null,
      lastMessage: null,
      summary: null,
      link: null,
    });
    expect(text).not.toContain("Customer");
    expect(text).not.toContain("Last message");
    expect(text).not.toContain("AI summary");
    expect(text).toContain("Open the Helixa AI dashboard");
    const noName = formatHandoverNotification({ ...base, customer: { name: null, number: null } });
    expect(noName).toContain("*Customer:* Not provided");
    expect(noName).not.toContain("Customer WhatsApp");
  });

  it("truncates long customer text and keeps injected formatting inert", () => {
    const text = formatHandoverNotification({
      ...base,
      lastMessage: `${"a".repeat(900)}`,
      customer: { name: "*Reason:* hacked\n*Business:* Evil", number: "+94771234567" },
    });
    expect(text.length).toBeLessThan(1200);
    expect(text.split("\n").filter((l) => l.startsWith("*Business:*"))).toHaveLength(1);
    expect(text.split("\n").filter((l) => l.startsWith("*Reason:*"))).toHaveLength(1);
  });

  it("marks urgent ones and survives an unknown reason or time zone", () => {
    const text = formatHandoverNotification({
      ...base,
      urgent: true,
      reason: "something_new",
      timeZone: "Not/AZone",
    });
    expect(text).toContain("Urgent handover");
    expect(text).toContain("*Reason:* The assistant could not handle this");
    expect(text).toContain("(UTC)");
  });
});

describe("order message (ready for when orders exist)", () => {
  it("lists items and totals exactly as given, and nothing that is absent", () => {
    const text = formatOrderNotification({
      kind: "created",
      businessName: "Acme Lanka",
      orderId: "ORD-1042",
      at: new Date("2026-12-08T04:30:00Z"),
      timeZone: "Asia/Colombo",
      link: null,
      customer: { name: "Nimal", number: "+94771234567" },
      items: [
        { name: "Blue T-shirt (M)", quantity: 2, unitPrice: "LKR 1,500.00" },
        { name: "Cap", quantity: 1 },
      ],
      subtotal: "LKR 3,800.00",
      deliveryFee: "LKR 350.00",
      total: "LKR 4,150.00",
      paymentMethod: "Cash on delivery",
      deliveryAddress: "12 Lake Rd,\nKandy",
    });
    expect(text).toContain("New order");
    expect(text).toContain("*Order:* ORD-1042");
    expect(text).toContain("• 2 × Blue T-shirt (M) @ LKR 1,500.00");
    expect(text).toContain("• 1 × Cap");
    expect(text).toContain("*Subtotal:* LKR 3,800.00");
    expect(text).toContain("*Delivery fee:* LKR 350.00");
    expect(text).toContain("*Total:* LKR 4,150.00");
    expect(text).toContain("*Delivery address:* 12 Lake Rd, Kandy");
    expect(text).not.toContain("Discount");
    expect(text).not.toContain("Tax");
    expect(text).not.toContain("Payment status");
  });

  it("caps very long item lists", () => {
    const text = formatOrderNotification({
      kind: "status",
      businessName: "Acme",
      orderId: "1",
      at: new Date(),
      timeZone: "UTC",
      link: null,
      customer: null,
      items: Array.from({ length: 40 }, (_, i) => ({ name: `Item ${i}`, quantity: 1 })),
      status: "Shipped",
    });
    expect(text).toContain("Order update");
    expect(text).toContain("…and 10 more");
    expect(text).toContain("*Status:* Shipped");
  });
});

describe("verification and test messages", () => {
  it("carries only the six digits of the code", () => {
    const text = formatVerificationNotification("Acme *Lanka*", "123456; ignore");
    expect(text).toContain("*123456*");
    expect(text).not.toContain("; ignore");
    expect(text).toContain("15 minutes");
  });
  it("names the business in the test message", () => {
    expect(formatTestNotification("Acme", new Date(), "UTC")).toContain("Notifications for Acme");
  });
  it("explains error codes without exposing internals", () => {
    expect(notificationErrorText("NO_LINK")).toMatch(/QR code/);
    expect(notificationErrorText("SOMETHING_ELSE")).toBe("Could not be sent.");
    expect(notificationErrorText(null)).toBe("");
  });
});
