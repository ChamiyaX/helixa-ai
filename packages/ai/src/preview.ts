/**
 * Global AI Behavior preview (spec §12): the platform admin's test tool.
 *
 * It runs the REAL reply pipeline: the same pre-model rules as a WhatsApp reply
 * (handover triggers, photo consent) and then decideReply (prompt → model →
 * guard). It does so in a safe mode: against a built-in SAMPLE business (no
 * real business's knowledge is read), and it returns the decision instead of
 * writing anything: no message is stored or sent, no order is created, no
 * conversation is changed. The caller (the worker's ai.preview job) only
 * returns this result to the admin's browser.
 */
import {
  appliedSummary,
  handoverTrigger,
  resolvePhotoOffer,
  type CompiledBehavior,
  type OfferResolution,
} from "./behavior";
import type { ChatProvider } from "./chat";
import { chooseReplyLanguage, detectLanguage, type Language } from "./language";
import { photoIntro, type OrderingContext } from "./orders";
import type { Passage, Turn } from "./prompt";
import type { PreviewScenario } from "./preview-samples";
import { decideReply } from "./reply";

export { PREVIEW_SAMPLES, PREVIEW_SCENARIOS, type PreviewScenario } from "./preview-samples";

const SAMPLE_BUSINESS = "Sample Store (preview)";
const SOURCE = "00000000-0000-4000-8000-0000000000a0";
const SAMPLE_PASSAGES: Passage[] = [
  {
    ref: "",
    chunkId: "00000000-0000-4000-8000-0000000000a1",
    sourceId: SOURCE,
    title: "Delivery",
    location: null,
    content:
      "We deliver island-wide. Colombo delivery takes 1-2 days and costs LKR 350. Outside Colombo it takes 3-5 days and costs LKR 450.",
    similarity: 0.82,
  },
  {
    ref: "",
    chunkId: "00000000-0000-4000-8000-0000000000a2",
    sourceId: SOURCE,
    title: "Returns",
    location: null,
    content:
      "Items that arrive damaged can be returned within 7 days with a photo of the damage. We replace or refund them.",
    similarity: 0.74,
  },
  {
    ref: "",
    chunkId: "00000000-0000-4000-8000-0000000000a3",
    sourceId: SOURCE,
    title: "Opening hours",
    location: null,
    content:
      "We answer messages every day from 8 am to 8 pm. Orders are packed Monday to Saturday.",
    similarity: 0.7,
  },
].map((p, i) => ({ ...p, ref: `K${i + 1}` }));

const MUG = "00000000-0000-4000-8000-0000000000b1";
const sampleOrdering = (behavior: CompiledBehavior): OrderingContext => ({
  currency: "LKR",
  awaitingConfirmation: false,
  stockDisplay: behavior.config.products.stockDisplay,
  items: [
    {
      ref: "P1",
      productId: MUG,
      variantId: null,
      name: "Ceramic mug",
      productName: "Ceramic mug",
      description: "A white ceramic mug, 350 ml.",
      price: 800,
      available: 4,
      photo: true,
    },
    {
      ref: "P2",
      productId: "00000000-0000-4000-8000-0000000000b2",
      variantId: null,
      name: "Tea set",
      productName: "Tea set",
      description: "Six cups and a teapot.",
      price: 6500,
      available: null,
      photo: false,
    },
  ],
  zones: [
    {
      ref: "D1",
      id: "00000000-0000-4000-8000-0000000000c1",
      name: "Colombo",
      method: "home_delivery",
      fee: 350,
      freeOver: null,
      eta: "1-2 days",
    },
  ],
});

export type PreviewResult = {
  language: Language;
  detected: string;
  /** What the pipeline decided, in order. */
  steps: string[];
  decision: "send" | "handover";
  reply: string | null;
  /** Photos that WOULD be sent (product names). Nothing is sent. */
  photos: string[];
  /** Products whose photo WOULD be offered. */
  photoOffer: string[];
  consent: OfferResolution | null;
  trigger: string | null;
  handoverReason: string | null;
  flags: string[];
  modelCalled: boolean;
  model: string | null;
  mock: boolean;
  applied: ReturnType<typeof appliedSummary>;
  error: string | null;
};

export async function previewReply(opts: {
  chat: ChatProvider;
  behavior: CompiledBehavior;
  message: string;
  scenario: PreviewScenario;
}): Promise<PreviewResult> {
  const { behavior } = opts;
  const rules = behavior.config;
  const message = opts.message.trim().slice(0, 1000);
  const ordering = sampleOrdering(behavior);
  const mug = ordering.items[0]!;
  const detected = detectLanguage(message);
  const language = chooseReplyLanguage({
    detected,
    fallback: "en",
    mode: rules.language.mode === "business_default" ? "fixed" : "match_customer",
    fixed: "en",
  });
  const history: Turn[] = [];
  if (opts.scenario === "photo_offer" || opts.scenario === "after_answer") {
    history.push({ role: "customer", text: "How much is the ceramic mug?" });
    history.push({
      role: "business",
      text:
        opts.scenario === "photo_offer"
          ? "The ceramic mug is LKR 800.\n\nWould you like to see a photo of *Ceramic mug*? Just reply yes or no."
          : "The ceramic mug is LKR 800.",
    });
  }
  history.push({ role: "customer", text: message });
  const base = {
    language,
    detected: detected.language,
    applied: appliedSummary(behavior, language),
    mock: opts.chat.mock,
  };
  const steps: string[] = [
    `Global AI Behavior version ${behavior.version}${behavior.valid ? "" : " (invalid, using the defaults)"}.`,
    `Language: ${detected.language} detected; replying in ${language}.`,
  ];

  // 1. The open photo offer is answered by code.
  const consent =
    opts.scenario === "photo_offer" ? resolvePhotoOffer(message, rules, { live: true }) : null;
  if (consent) steps.push(`Photo offer: the customer's message counts as "${consent}".`);

  // 2. Handover triggers.
  const trigger = handoverTrigger(message, rules);
  if (trigger) {
    steps.push(`Handover trigger "${trigger}": handed to the team without asking the model.`);
    return {
      ...base,
      steps,
      decision: "handover",
      reply: null,
      photos: [],
      photoOffer: [],
      consent,
      trigger,
      handoverReason: trigger === "customer_request" ? "customer_request" : "complaint",
      flags: [`trigger_${trigger}`],
      modelCalled: false,
      model: null,
      error: null,
    };
  }
  if (consent === "accepted") {
    steps.push("Clear yes: the photo would be sent now, without asking the model.");
    return {
      ...base,
      steps,
      decision: "send",
      reply: photoIntro(language),
      photos: [mug.name].slice(0, rules.images.maxPhotos),
      photoOffer: [],
      consent,
      trigger: null,
      handoverReason: null,
      flags: ["photo_consent_yes"],
      modelCalled: false,
      model: null,
      error: null,
    };
  }

  // 3. The model, through the same pipeline as a WhatsApp reply.
  try {
    const result = await decideReply({
      chat: opts.chat,
      profile: {
        displayName: "Assistant",
        businessName: SAMPLE_BUSINESS,
        businessDescription: "A small home-ware shop (sample data for the preview).",
        tenantInstructions: "",
        weakContextAction:
          rules.knowledge.unknown === "clarify_then_handover" ? "clarify" : "handover",
        behavior,
      },
      language,
      passages: SAMPLE_PASSAGES,
      history: history.slice(-rules.conversation.historyTurns),
      customerText: message,
      ordering,
      offeredProductIds: opts.scenario === "photo_offer" ? [mug.productId] : [],
    });
    const d = result.decision;
    const flags = [...result.inputFlags, ...d.flags];
    steps.push(
      d.decision === "send"
        ? `Model answered (${d.action}); the guard accepted it.`
        : `Handed to the team: ${d.reason}.`,
    );
    if (result.order)
      steps.push(`Order step "${result.order.intent}" (not carried out in the preview).`);
    if (result.photos.length) steps.push("Photos would be sent (explicit request).");
    if (result.photoOffer.length)
      steps.push("A photo would be offered; nothing is sent until a yes.");
    return {
      ...base,
      steps,
      decision: d.decision,
      reply: d.decision === "send" ? d.reply : null,
      photos: result.photos.map((p) => p.productName ?? p.name),
      photoOffer: result.photoOffer.map((p) => p.productName ?? p.name),
      consent,
      trigger: null,
      handoverReason: d.decision === "handover" ? d.reason : null,
      flags,
      modelCalled: true,
      model: result.model,
      error: null,
    };
  } catch (e) {
    steps.push("The model could not be reached: a real chat would go to the team.");
    return {
      ...base,
      steps,
      decision: "handover",
      reply: null,
      photos: [],
      photoOffer: [],
      consent,
      trigger: null,
      handoverReason: "ai_unavailable",
      flags: [],
      modelCalled: true,
      model: null,
      error: e instanceof Error ? e.name : "error",
    };
  }
}
