import { describe, expect, it } from "vitest";
import { compileBehavior, DEFAULT_BEHAVIOR } from "./behavior";
import type { ChatProvider, ChatRequest } from "./chat";
import { PREVIEW_SAMPLES, previewReply } from "./preview";

function scripted(output: Record<string, unknown>): ChatProvider & { calls: ChatRequest[] } {
  const calls: ChatRequest[] = [];
  return {
    model: "scripted",
    mock: true,
    calls,
    async generate(req) {
      calls.push(req);
      return {
        output: {
          action: "answer",
          kind: "knowledge",
          reply: "",
          language: "en",
          citations: [],
          handover_reason: "none",
          summary: "",
          ...output,
        },
        refusal: null,
        incomplete: false,
        model: "scripted",
        usage: { inputTokens: 10, cachedTokens: 0, outputTokens: 5 },
      };
    },
  };
}
const behavior = compileBehavior(7, DEFAULT_BEHAVIOR, [
  {
    id: "i1",
    title: "Thank customers",
    description: "Thank the customer.",
    category: "general",
    priority: 5,
    enabled: true,
  },
]);
const price = { reply: "The ceramic mug is LKR 800.", citations: ["P1"], photos: ["P1"] };

describe("Global AI Behavior preview (safe mode)", () => {
  it("runs the real pipeline and shows which behaviour was applied", async () => {
    const chat = scripted(price);
    const r = await previewReply({
      chat,
      behavior,
      message: "How much is the mug?",
      scenario: "normal",
    });
    expect(chat.calls).toHaveLength(1);
    const prompt = JSON.stringify(chat.calls[0]);
    expect(prompt).toContain("HX-GLOBAL-BEHAVIOR");
    expect(prompt).toContain("Thank the customer.");
    expect(r.decision).toBe("send");
    expect(r.applied.version).toBe(7);
    expect(r.applied.instructions.map((i) => i.title)).toEqual(["Thank customers"]);
    // Ask first: the photo is offered, not sent.
    expect(r.photos).toEqual([]);
    expect(r.photoOffer).toEqual(["Ceramic mug"]);
    expect(r.reply).toContain("Would you like to see a photo of *Ceramic mug*?");
  });

  it("a yes to an offered photo is decided by code, in every language, without the model", async () => {
    for (const text of ["yes please", "ow", "ඔව්"]) {
      const chat = scripted(price);
      const r = await previewReply({ chat, behavior, message: text, scenario: "photo_offer" });
      expect(r.consent, text).toBe("accepted");
      expect(chat.calls).toHaveLength(0);
      expect(r.photos).toEqual(["Ceramic mug"]);
    }
  });

  it("a no declines; the model answers and the photo is not offered again", async () => {
    for (const text of ["no thanks", "epa thanks", "එපා"]) {
      const chat = scripted(price);
      const r = await previewReply({ chat, behavior, message: text, scenario: "photo_offer" });
      expect(r.consent, text).toBe("declined");
      expect(chat.calls).toHaveLength(1);
      expect(r.photos).toEqual([]);
      expect(r.photoOffer).toEqual([]);
    }
  });

  it("asking for a person hands over without the model; the trigger can be switched off", async () => {
    const chat = scripted(price);
    const r = await previewReply({
      chat,
      behavior,
      message: "Can I talk to a human please",
      scenario: "normal",
    });
    expect(r).toMatchObject({
      decision: "handover",
      trigger: "customer_request",
      modelCalled: false,
    });
    const off = compileBehavior(
      8,
      {
        ...DEFAULT_BEHAVIOR,
        handover: { ...DEFAULT_BEHAVIOR.handover, onHumanRequest: false },
      },
      [],
    );
    const chat2 = scripted({
      action: "handover",
      handover_reason: "customer_request",
      summary: "x",
    });
    const r2 = await previewReply({
      chat: chat2,
      behavior: off,
      message: "Can I talk to a human please",
      scenario: "normal",
    });
    expect(r2.trigger).toBeNull();
    expect(chat2.calls).toHaveLength(1);
  });

  it("an unknown question is handed over, never answered from thin air", async () => {
    const chat = scripted({ reply: "Yes, we have a shop in Kandy.", citations: [] });
    const r = await previewReply({
      chat,
      behavior,
      message: "Do you have a shop in Kandy?",
      scenario: "normal",
    });
    expect(r.decision).toBe("handover");
    expect(r.reply).toBeNull();
  });

  it("has samples in Sinhala, Singlish and English", () => {
    expect(new Set(PREVIEW_SAMPLES.map((s) => s.language))).toEqual(
      new Set(["en", "si", "singlish"]),
    );
  });
});
