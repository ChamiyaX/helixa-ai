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
  /** One statement covering ownership and risk (one tick instead of two). */
  agreement?: string;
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
  // Shorter notice for the simpler page; automated replies now start on.
  "2026-12-2": {
    points: [
      "Your number is linked the same way WhatsApp Web works. You keep using WhatsApp on your phone as usual.",
      "Automatic replies (AI, welcome and away messages) start on. You can turn them off here at any time.",
      "Helixa only replies to customers who message you, within 24 hours of their last message. No bulk or marketing messages are sent, and anyone who sends STOP is not messaged again.",
      "This is an unofficial connection: it is not made or approved by Meta. WhatsApp can limit or block numbers that use unofficial apps, so a secondary number is a good choice.",
      "The link's keys are stored encrypted and deleted when you unlink. Scan the QR code only with your own phone.",
      "For WhatsApp's official business service, use the Official WhatsApp Business API option below.",
    ],
    ownership: "I own this WhatsApp number, or I am authorised by its owner to link it.",
    risk: "I understand this connection is unofficial and not approved by Meta, and that WhatsApp may limit or block this number.",
    agreement:
      "This is my number (or I have permission to link it), and I understand it is an unofficial connection.",
  },
  // Calmer wording (no "unofficial" label, no secondary-number advice). It
  // still says plainly that the link is not Meta's Business API and that
  // WhatsApp may limit the number; that fact must stay in every version.
  "2026-12-3": {
    points: [
      "Your number is linked the same way WhatsApp Web works. You keep using WhatsApp on your phone as usual.",
      "Automatic replies (AI, welcome and away messages) start on. You can turn them off here at any time.",
      "Helixa only replies to customers who message you, within 24 hours of their last message. No bulk or marketing messages are sent, and anyone who sends STOP is not messaged again.",
      "This link does not use Meta's WhatsApp Business API, so WhatsApp may limit the number at any time.",
      "The link's keys are stored encrypted and deleted when you unlink. Scan the QR code only with your own phone.",
      "For WhatsApp's official business service, use the Official WhatsApp Business API option below.",
    ],
    ownership: "I own this WhatsApp number, or I am authorised by its owner to link it.",
    risk: "I understand this link does not use Meta's WhatsApp Business API and that WhatsApp may limit this number.",
    agreement:
      "This is my number (or I have permission to link it), and I understand WhatsApp may limit it.",
  },
};
