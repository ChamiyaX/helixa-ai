/**
 * ⚠️ LOCAL MOCK ONLY. Simulates Meta delivering status webhooks for messages
 * sent through the mock Graph API, by POSTing signed webhooks to our own
 * webhook endpoint, so the real verification + ingestion path is exercised.
 */
import type { MockSend } from "@helixa/meta/mock";
import { mockStatusWebhook } from "@helixa/meta/mock";
import { signBody } from "@helixa/meta/signature";
import type { Logger } from "./logger";

export function createMockStatusLoop(opts: { appUrl: string; appSecret: string; log: Logger }) {
  const post = async (payload: object) => {
    const body = JSON.stringify(payload);
    try {
      const res = await fetch(new URL("/api/webhooks/meta", opts.appUrl), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Hub-Signature-256": signBody(body, opts.appSecret),
        },
        body,
      });
      if (!res.ok) opts.log.warn({ status: res.status }, "mock status webhook rejected");
    } catch {
      opts.log.warn("mock status webhook could not be delivered (is the web app running?)");
    }
  };
  return (send: MockSend) => {
    const accountId = send.phoneNumberId.slice(0, -2);
    const steps = [
      ["sent", 300],
      ["delivered", 800],
      ["read", 1500],
    ] as const;
    for (const [status, delay] of steps) {
      setTimeout(() => {
        void post(
          mockStatusWebhook({
            accountId,
            phoneNumberId: send.phoneNumberId,
            waMessageId: send.waMessageId,
            status,
            recipientWaId: send.to,
          }),
        );
      }, delay).unref();
    }
  };
}
