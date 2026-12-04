import { z } from "zod";

export const INBOX_VIEWS = [
  { id: "open", label: "Open" },
  { id: "mine", label: "Mine" },
  { id: "unassigned", label: "Unassigned" },
  { id: "human", label: "Human handling" },
  { id: "resolved", label: "Resolved" },
  { id: "all", label: "All" },
] as const;
export type InboxView = (typeof INBOX_VIEWS)[number]["id"];

export const INBOX_PAGE_SIZE = 30;

const viewIds = INBOX_VIEWS.map((v) => v.id) as [InboxView, ...InboxView[]];

/** Invalid values are dropped (fall back to defaults) rather than rejected. */
export const inboxFilterSchema = z.object({
  view: z.enum(viewIds).catch("open"),
  q: z
    .string()
    .trim()
    .max(100)
    .optional()
    .catch(undefined)
    .transform((v) => (v && v.length >= 2 ? v : undefined)),
  before: z.iso.datetime({ offset: true }).optional().catch(undefined),
  beforeId: z.uuid().optional().catch(undefined),
});
export type InboxFilter = z.infer<typeof inboxFilterSchema>;

export function parseInboxFilter(raw: Record<string, string | string[] | undefined>): InboxFilter {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return inboxFilterSchema.parse({
    view: first(raw.view),
    q: first(raw.q),
    before: first(raw.before),
    beforeId: first(raw.beforeId),
  });
}

/** Link to the inbox keeping the view and search; paging params only when given. */
export function inboxHref(
  slug: string,
  filter: { view: InboxView; q?: string | undefined },
  page?: { before: string; beforeId: string },
): string {
  const params = new URLSearchParams();
  if (filter.view !== "open") params.set("view", filter.view);
  if (filter.q) params.set("q", filter.q);
  if (page) {
    params.set("before", page.before);
    params.set("beforeId", page.beforeId);
  }
  const qs = params.toString();
  return `/t/${slug}/inbox${qs ? `?${qs}` : ""}`;
}
