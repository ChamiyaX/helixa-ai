/** Preview samples and situations (no pipeline code: safe to use in the browser). */
import type { Language } from "./language";

export const PREVIEW_SCENARIOS = {
  normal: "A new message",
  photo_offer: "The assistant has just offered a product photo",
  after_answer: "The assistant already answered a question about a product",
} as const;
export type PreviewScenario = keyof typeof PREVIEW_SCENARIOS;

/** Ready-made test messages (spec §12: Sinhala, Singlish and English). */
export const PREVIEW_SAMPLES: {
  label: string;
  language: Language;
  scenario: PreviewScenario;
  text: string;
}[] = [
  {
    label: "Price question",
    language: "en",
    scenario: "normal",
    text: "How much is the ceramic mug?",
  },
  {
    label: "Unknown question",
    language: "en",
    scenario: "normal",
    text: "Do you have a shop in Kandy?",
  },
  {
    label: "Wants a person",
    language: "en",
    scenario: "normal",
    text: "Can I talk to a human please",
  },
  {
    label: "Complaint",
    language: "en",
    scenario: "normal",
    text: "My order came broken, this is terrible. I want a refund",
  },
  { label: "Yes to the photo", language: "en", scenario: "photo_offer", text: "yes please" },
  { label: "Mila kiyada", language: "singlish", scenario: "normal", text: "mug eke mila kiyada?" },
  { label: "Photo ekak", language: "singlish", scenario: "photo_offer", text: "ow" },
  { label: "Epa", language: "singlish", scenario: "photo_offer", text: "epa thanks" },
  { label: "මිල", language: "si", scenario: "normal", text: "මග් එකේ මිල කීයද?" },
  { label: "ඔව්", language: "si", scenario: "photo_offer", text: "ඔව්" },
  { label: "එපා", language: "si", scenario: "photo_offer", text: "එපා" },
];
