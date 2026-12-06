/**
 * Versioned risk disclosure for the unofficial WhatsApp Web (Baileys) link.
 * The version an owner agreed to is stored with their consent
 * (whatsapp_connection_consents). Never edit a published version: add a new
 * one and point WHATSAPP_BAILEYS_DISCLOSURE_VERSION at it, so every owner
 * consents again on their next link.
 */
export type Disclosure = {
  points: string[];
  ownership: string;
  risk: string;
};

export const BAILEYS_DISCLOSURES: Record<string, Disclosure> = {
  "2026-12-1": {
    points: [
      "This is NOT the Official WhatsApp Business Platform (Cloud API). It links your number the way WhatsApp Web does, using the open-source Baileys library. It is not made, approved or supported by Meta or WhatsApp.",
      "WhatsApp's terms do not allow unofficial clients. WhatsApp may restrict, suspend or permanently ban this number at any time, without warning. Helixa AI cannot prevent that and cannot get a number back.",
      "Use a number you can afford to lose. Do not link your main business number.",
      "Helixa only answers customers who message you first, within 24 hours of their last message. No bulk, broadcast, marketing or template messages are sent. Customers who reply STOP are not messaged again.",
      "AI and automated replies stay off until you switch them on.",
      "The link's session keys are stored encrypted and deleted when you disconnect. Anyone who scans the QR code links the number: scan it only with your own phone.",
      "This option is an experimental pilot and may be withdrawn. For a supported, long-term setup, use the Official WhatsApp Cloud API.",
    ],
    ownership: "I own this WhatsApp number, or I am authorised by its owner to link it.",
    risk: "I understand this connection is unofficial and not approved by Meta, and that WhatsApp may restrict or ban this number.",
  },
};
