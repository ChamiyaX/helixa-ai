/** Result type returned by server actions to forms. Never carries stack traces or SQL. */
export type ActionResult<T = undefined> =
  | { ok: true; data?: T; message?: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string[]> };

/**
 * Map Postgres / RPC error codes raised by our SQL functions to safe,
 * user-facing messages. Unknown errors become a generic message.
 */
const SAFE_MESSAGES: Record<string, string> = {
  "23505": "That value is already in use.",
  "42501": "You do not have permission to do that.",
  P0001: "The request could not be completed.",
  HX001: "Please verify your email address first.",
  HX002: "That workspace address is not available.",
  HX003: "You do not have permission to do that.",
  HX004: "This invitation is invalid or has expired.",
  HX005: "This invitation was sent to a different email address.",
  HX006: "A workspace must keep at least one owner.",
  HX007: "That member was not found.",
  HX008: "You cannot change your own role.",
  HX009: "That person is already a member of this workspace.",
  HX010: "Too many pending invitations. Revoke some before inviting more.",
  HX011: "This workspace is not active, so changes are disabled.",
  HX013: "The 24-hour reply window has closed. You can reply after the customer messages again.",
  HX014: "WhatsApp is not connected.",
  HX015: "This contact has opted out of messages.",
  HX016: "The WhatsApp connection attempt expired. Please start again.",
  HX017: "WhatsApp is already connected. Disconnect it first to connect another number.",
  HX018: "That is already in your knowledge base.",
  HX019:
    "This source can't be re-indexed right now (it is already being indexed, or failed the malware scan).",
  HX020:
    "This workspace has reached its plan's limit of knowledge sources. Delete some first, or upgrade your plan.",
  HX021: "This workspace has reached its limit of 50 keyword rules.",
  HX022:
    "Follow-ups are turned off. An owner, admin or supervisor can turn them on under Automation.",
  HX023: "This conversation already has 5 scheduled follow-ups. Cancel one first.",
  HX024: "That template is not approved for use. Sync templates and pick an approved one.",
  HX025:
    "This customer has not agreed to follow-up messages. Outside the 24-hour window, a template needs recorded consent.",
  HX026: "This customer turned off marketing messages. Use a utility template instead.",
  HX027:
    "Your plan has no free seats. Remove a member or revoke an invitation, or upgrade your plan.",
  HX029: "Your plan's storage is full. Delete some files, or upgrade your plan.",
  HX031: "This needs a Helixa platform account with two-step verification.",
  HX032: "That can't be done in the current billing state.",
  HX033: "Viewing customer content needs a support access grant for this workspace.",
  HX034: "This workspace is scheduled for deletion. Cancel the deletion first.",
  HX035:
    "An export is already being prepared, or today's limit of 3 exports is reached. Try again later.",
  HX036: "Type the workspace address exactly as shown to confirm.",
  HX037: "No deletion is scheduled for this workspace.",
  HX038: "The unofficial WhatsApp Web connection is not available.",
  HX039: "Tick both statements to continue.",
  HX040:
    "Another WhatsApp connection is active or being set up. Disconnect it first; connections are never switched automatically.",
  HX041: "The unofficial connection pilot is full. Please use the Official WhatsApp Cloud API.",
  HX042: "Follow-ups and templates are not available on the unofficial WhatsApp Web connection.",
  HX043: "Link your WhatsApp number with a QR code first. Notifications are sent from that number.",
  HX044: "Too many attempts. Please wait an hour and try again.",
  HX045: "No code is waiting. Send a new code.",
  HX046: "Use a different number: that one is the business WhatsApp number.",
  HX047: "Tick the box to agree before saving the number.",
  HX048: "Verify the personal number first.",
  HX049: "This notification cannot be sent again.",
  HX050: "There is not enough stock for one of the items.",
  HX051: "One of the products is not available.",
  HX052: "That change is not allowed for this order.",
  HX053: "That payment method is not available.",
  HX054: "Choose a delivery area that is available.",
  HX055: "Please check the order details.",
  HX056: "That store address is already taken.",
  HX057: "That name or SKU is already used.",
  HX058: "That would leave less stock than is reserved for open orders.",
  HX059: "That item was not found.",
  HX060: "That is more than was sent on this order.",
  HX061: "That is more than was received for this order.",
  HX062: "The new total would be less than what the customer has already paid.",
  HX063: "That item is already on the order. Change its quantity instead.",
  HX064: "This order has an invoice, so its items can no longer be changed.",
  HX065: "The discount on this order is more than the items that would be left.",
  HX066: "An order needs at least one item. Cancel the order instead.",
  HX067: "The discount cannot be more than the items total.",
  HX068: "A delivery address is needed for home delivery.",
  HX069: "Keep a phone number on this order.",
  HX070: "The free plan includes one workspace. Upgrade your workspace to add another.",
  HX071: "This product is in open orders. Archive it instead, or finish those orders first.",
  HX072: "Someone else changed this meanwhile. Reload the page and try again.",
  HX073:
    "This business has open orders. Schedule the deletion instead, or finish those orders first.",
  HX074: "There can be at most 50 custom instructions. Delete or merge some first.",
  "22023": "Please check the details you entered.",
};

export function safeErrorMessage(code: string | undefined | null): string {
  if (code && SAFE_MESSAGES[code]) return SAFE_MESSAGES[code];
  return "Something went wrong. Please try again.";
}
