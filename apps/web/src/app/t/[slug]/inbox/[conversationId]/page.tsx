import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { can } from "@helixa/core/rbac";
import { localParts } from "@helixa/core/hours";
import { uuidSchema } from "@helixa/core/schemas";
import { getTenantContext } from "@/lib/auth";
import { imageUrl } from "@/lib/product-image";
import { createClient } from "@/lib/supabase/server";
import { cn, formatDateTime } from "@/lib/utils";
import { RealtimeRefresh } from "@/components/realtime-refresh";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";
import { ReplyForm } from "../reply-form";
import { AssignForm, NoteForm, ResumeAiForm, StatusForm, TakeOverForm } from "../thread-forms";
import {
  CancelFollowUpForm,
  ConsentForm,
  FollowUpForm,
  OptOutForm,
  EraseCustomerForm,
  type TemplateOption,
} from "../follow-up-forms";
import {
  CONVERSATION_STATUS_LABELS,
  AI_HANDOVER_REASONS,
  EVENT_LABELS,
  PURPOSE_LABELS,
  SOURCE_LABELS,
  STATUS_BADGE,
  STATUS_LABELS,
  contactLabel,
} from "../shared";

export const metadata: Metadata = { title: "Conversation" };

const WINDOW_MS = 24 * 60 * 60 * 1000;
const PAGE = 50;

/** The stored product picture of an image message we sent, if it has one. */
function photoPath(media: unknown): string | null {
  const m = media as { bucket?: unknown; path?: unknown } | null;
  return m && m.bucket === "product-images" && typeof m.path === "string" ? m.path : null;
}
const ASSIGNABLE = new Set(["owner", "admin", "supervisor", "agent"]);

type TimelineItem =
  | { kind: "message"; at: string; id: string; m: MessageRow }
  | { kind: "note"; at: string; id: string; body: string; author: string }
  | { kind: "event"; at: string; id: string; text: string };
type MessageRow = {
  id: string;
  direction: string;
  source: string;
  body: string | null;
  type: string;
  status: string;
  error_title: string | null;
  occurred_at: string;
  sent_by_user_id: string | null;
  purpose: string | null;
  media: unknown;
};

const FOLLOW_UP_STATUS: Record<string, string> = {
  scheduled: "Scheduled",
  sent: "Sent",
  cancelled: "Cancelled",
  skipped: "Not sent",
};
const FOLLOW_UP_REASONS: Record<string, string> = {
  CUSTOMER_REPLIED: "the customer replied",
  OPTED_OUT: "the customer opted out",
  WINDOW_CLOSED: "the 24-hour window had closed",
  NO_CONSENT: "no follow-up consent",
  CONSENT_WITHDRAWN: "consent was withdrawn",
  MARKETING_OPTED_OUT: "the customer stopped marketing messages",
  TEMPLATE_NOT_APPROVED: "the template is no longer approved",
  TEMPLATE_DELETED: "the template was deleted",
  DISABLED: "follow-ups were turned off",
  STALE: "it was more than a day late",
  CANCELLED_BY_TEAM: "cancelled by the team",
};

export default async function ConversationPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; conversationId: string }>;
  searchParams: Promise<{ before?: string }>;
}) {
  const { slug, conversationId } = await params;
  if (!uuidSchema.safeParse(conversationId).success) notFound();
  const { tenant, role, user } = await getTenantContext(slug);
  const rawBefore = (await searchParams).before;
  const before =
    rawBefore && !Number.isNaN(Date.parse(rawBefore)) ? new Date(rawBefore).toISOString() : null;
  const supabase = await createClient();

  const { data: conv } = await supabase
    .from("conversations")
    .select(
      "id, status, control_mode, assigned_user_id, unread_count, last_inbound_at, contact_id, contacts (profile_name, app_contact_name, wa_id, username, bsuid, opted_out_at, in_app_contacts, follow_up_consent_at, marketing_opted_out_at), whatsapp_connections (status, is_mock, provider)",
    )
    .eq("tenant_id", tenant.id)
    .eq("id", conversationId)
    .maybeSingle();
  if (!conv) notFound();

  if (conv.unread_count > 0 && !before) {
    // Idempotent; RLS-checked in the RPC. Failure only means the badge stays.
    await supabase.rpc("mark_conversation_read", { p_conversation: conv.id });
  }

  let messagesQuery = supabase
    .from("messages")
    .select(
      "id, direction, source, body, type, status, error_title, occurred_at, sent_by_user_id, purpose, media",
    )
    .eq("tenant_id", tenant.id)
    .eq("conversation_id", conv.id);
  if (before) messagesQuery = messagesQuery.lt("occurred_at", before);
  const { data: messageRows, error } = await messagesQuery
    .order("occurred_at", { ascending: false })
    .limit(PAGE + 1);
  if (error) throw new Error("Failed to load messages.");
  const hasEarlier = (messageRows ?? []).length > PAGE;
  const messages = (messageRows ?? []).slice(0, PAGE);
  const oldest = hasEarlier ? messages.at(-1)?.occurred_at : undefined;

  // Notes and handover events in the same window as the messages shown.
  const windowed = <
    T extends { gte: (c: string, v: string) => T; lt: (c: string, v: string) => T },
  >(
    q: T,
  ) => {
    let out = q;
    if (oldest) out = out.gte("created_at", oldest);
    if (before) out = out.lt("created_at", before);
    return out;
  };
  const [
    { data: notes },
    { data: events },
    { data: members },
    { data: followUps },
    { data: templateRows },
    { data: automation },
    { data: tzRow },
  ] = await Promise.all([
    windowed(
      supabase
        .from("internal_notes")
        .select("id, body, author_user_id, created_at")
        .eq("tenant_id", tenant.id)
        .eq("conversation_id", conv.id),
    ).order("created_at"),
    windowed(
      supabase
        .from("conversation_events")
        .select("id, kind, actor_user_id, metadata, created_at")
        .eq("tenant_id", tenant.id)
        .eq("conversation_id", conv.id),
    ).order("created_at"),
    supabase
      .from("tenant_memberships")
      .select("user_id, role, profiles (display_name, email)")
      .eq("tenant_id", tenant.id),
    supabase
      .from("scheduled_messages")
      .select("id, kind, body, send_at, status, reason, created_by")
      .eq("tenant_id", tenant.id)
      .eq("conversation_id", conv.id)
      .order("send_at", { ascending: false })
      .limit(10),
    supabase
      .from("whatsapp_templates")
      .select("id, name, language, category, body, param_count")
      .eq("tenant_id", tenant.id)
      .eq("status", "APPROVED")
      .eq("supported", true)
      .in("category", ["UTILITY", "MARKETING"])
      .order("name"),
    supabase
      .from("automation_settings")
      .select("enabled, followups_enabled")
      .eq("tenant_id", tenant.id)
      .maybeSingle(),
    supabase.from("tenant_settings").select("timezone").eq("tenant_id", tenant.id).maybeSingle(),
  ]);

  const names = new Map(
    (members ?? []).map((m) => [
      m.user_id,
      m.profiles?.display_name || m.profiles?.email || "Team member",
    ]),
  );
  const nameOf = (id: string | null | undefined) =>
    id ? (names.get(id) ?? "Former member") : "System";
  const assignable = (members ?? [])
    .filter((m) => ASSIGNABLE.has(m.role))
    .map((m) => ({ id: m.user_id, name: names.get(m.user_id) ?? "Team member" }));

  const timeline: TimelineItem[] = [
    ...messages.map((m) => ({ kind: "message" as const, at: m.occurred_at, id: m.id, m })),
    ...(notes ?? []).map((n) => ({
      kind: "note" as const,
      at: n.created_at,
      id: n.id,
      body: n.body,
      author: nameOf(n.author_user_id),
    })),
    ...(events ?? []).map((e) => ({
      kind: "event" as const,
      at: e.created_at,
      id: e.id,
      text: describeEvent(e.kind, nameOf(e.actor_user_id), e.metadata, nameOf),
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const contact = conv.contacts;
  const connected = conv.whatsapp_connections?.status === "connected";
  // eslint-disable-next-line react-hooks/purity -- server component, rendered per request
  const now = Date.now();
  const inWindow =
    conv.last_inbound_at !== null && now - new Date(conv.last_inbound_at).getTime() < WINDOW_MS;
  const canReply = can(role, "conversations.reply");
  const ids = { slug: tenant.slug, conversationId: conv.id };
  const followUpsOn = Boolean(automation?.enabled && automation.followups_enabled);
  const templates: TemplateOption[] = (templateRows ?? [])
    .filter((t) => t.category !== "MARKETING" || !contact?.marketing_opted_out_at)
    .map((t) => ({
      id: t.id,
      name: t.name,
      language: t.language,
      category: t.category,
      body: t.body,
      paramCount: t.param_count,
    }));
  const timezone = tzRow?.timezone ?? "Asia/Colombo";
  const inAnHour = localParts(timezone, new Date(now + 60 * 60 * 1000));
  const defaultAt = `${inAnHour.date}T${String(Math.floor(inAnHour.minutes / 60)).padStart(2, "0")}:${String(inAnHour.minutes % 60).padStart(2, "0")}`;

  let blocked: string | null = null;
  if (!connected) blocked = "WhatsApp is not connected, so replies cannot be sent.";
  else if (contact?.opted_out_at) blocked = "This customer has opted out of messages.";
  else if (!inWindow)
    blocked =
      "More than 24 hours have passed since the customer's last message. WhatsApp only allows approved templates now: schedule one as a follow-up.";

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href={`/t/${tenant.slug}/inbox`}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← Inbox
        </Link>
        <RealtimeRefresh
          tenantId={tenant.id}
          conversationId={conv.id}
          tables={["conversations", "messages", "conversation_events", "internal_notes"]}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
        <Card className="min-w-0">
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle data-testid="conversation-title">{contactLabel(contact)}</CardTitle>
              <Badge
                variant={conv.control_mode === "human" ? "warning" : "neutral"}
                data-testid="control-mode"
              >
                {conv.control_mode === "human" ? "Human handling" : "AI handling"}
              </Badge>
              <Badge
                variant={STATUS_BADGE[conv.status] ?? "neutral"}
                data-testid="conversation-status"
              >
                {CONVERSATION_STATUS_LABELS[conv.status] ?? conv.status}
              </Badge>
              {conv.whatsapp_connections?.is_mock ? <Badge variant="warning">MOCK</Badge> : null}
              {conv.whatsapp_connections?.provider === "baileys" ? (
                <Badge variant="warning">WhatsApp Web · unofficial</Badge>
              ) : null}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {hasEarlier && oldest ? (
              <div className="text-center">
                <Link
                  href={`/t/${tenant.slug}/inbox/${conv.id}?before=${encodeURIComponent(oldest)}`}
                  className="text-sm text-accent hover:underline"
                >
                  Show earlier messages
                </Link>
              </div>
            ) : null}
            {before ? (
              <div className="text-center">
                <Link
                  href={`/t/${tenant.slug}/inbox/${conv.id}`}
                  className="text-sm text-accent hover:underline"
                >
                  Back to latest
                </Link>
              </div>
            ) : null}
            <ol className="space-y-3" aria-label="Conversation" data-testid="thread">
              {timeline.length === 0 ? (
                <li className="text-sm text-muted-foreground">No messages yet.</li>
              ) : null}
              {timeline.map((item) => {
                if (item.kind === "event") {
                  return (
                    <li
                      key={item.id}
                      className="text-center text-xs text-muted-foreground"
                      data-testid="thread-event"
                    >
                      {item.text} · {formatDateTime(item.at)}
                    </li>
                  );
                }
                if (item.kind === "note") {
                  return (
                    <li key={item.id} className="flex justify-center" data-testid="thread-note">
                      <div className="w-full max-w-[90%] rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
                        <p className="text-[11px] font-medium uppercase text-muted-foreground">
                          Internal note · {item.author} · not sent to the customer
                        </p>
                        <p className="whitespace-pre-wrap break-words">{item.body}</p>
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          {formatDateTime(item.at)}
                        </p>
                      </div>
                    </li>
                  );
                }
                const m = item.m;
                const outbound = m.direction === "outbound";
                return (
                  <li
                    key={item.id}
                    className={cn("flex", outbound ? "justify-end" : "justify-start")}
                  >
                    <div
                      className={cn(
                        "max-w-[80%] rounded-lg px-3 py-2 text-sm",
                        outbound ? "bg-primary/20" : "bg-muted",
                      )}
                    >
                      {photoPath(m.media) ? (
                        // A product picture the assistant sent; the text below is its caption.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={imageUrl(photoPath(m.media)!)}
                          alt="Product photo sent to the customer"
                          loading="lazy"
                          className="mb-2 max-h-64 rounded-md object-contain"
                          data-testid="message-photo"
                        />
                      ) : null}
                      <p className="whitespace-pre-wrap break-words">
                        {m.body ?? (
                          <span className="italic text-muted-foreground">[{m.type} message]</span>
                        )}
                      </p>
                      <p className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                        <span>
                          {m.source === "agent" && m.sent_by_user_id
                            ? nameOf(m.sent_by_user_id)
                            : (SOURCE_LABELS[m.source] ?? m.source)}
                        </span>
                        {m.purpose ? (
                          <span data-testid="message-purpose">
                            {PURPOSE_LABELS[m.purpose] ?? m.purpose}
                          </span>
                        ) : null}
                        <span>{formatDateTime(m.occurred_at)}</span>
                        {outbound ? (
                          <span data-testid="message-status">
                            {STATUS_LABELS[m.status] ?? m.status}
                          </span>
                        ) : null}
                      </p>
                      {m.status === "failed" && m.error_title ? (
                        <p className="mt-1 text-xs text-destructive">{m.error_title}</p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
            {canReply ? (
              blocked ? (
                <Alert variant="info">{blocked}</Alert>
              ) : (
                <div className="border-t border-border pt-4">
                  <ReplyForm {...ids} />
                </div>
              )
            ) : (
              <p className="text-sm text-muted-foreground">
                Your role can read conversations but not reply.
              </p>
            )}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Customer</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="space-y-2 text-sm">
                <div>
                  <dt className="text-muted-foreground">WhatsApp number</dt>
                  <dd>{contact?.wa_id ? `+${contact.wa_id}` : "Hidden (privacy ID only)"}</dd>
                </div>
                {contact?.profile_name ? (
                  <div>
                    <dt className="text-muted-foreground">Profile name</dt>
                    <dd>{contact.profile_name}</dd>
                  </div>
                ) : null}
                <div>
                  <dt className="text-muted-foreground">In your app contacts</dt>
                  <dd>{contact?.in_app_contacts ? "Yes" : "No"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Messages</dt>
                  <dd data-testid="contact-consent">
                    {contact?.opted_out_at ? (
                      <Badge variant="danger">
                        Opted out {formatDateTime(contact.opted_out_at)}
                      </Badge>
                    ) : contact?.follow_up_consent_at ? (
                      <Badge variant="success">Agreed to follow-ups</Badge>
                    ) : (
                      <Badge variant="neutral">No follow-up consent</Badge>
                    )}
                    {contact?.marketing_opted_out_at ? (
                      <Badge variant="warning" className="ml-1">
                        Marketing stopped
                      </Badge>
                    ) : null}
                  </dd>
                </div>
              </dl>
              {!contact?.opted_out_at && canReply ? (
                <div className="mt-4 space-y-4 border-t border-border pt-4">
                  {can(role, "automation.manage") ? (
                    <ConsentForm {...ids} granted={Boolean(contact?.follow_up_consent_at)} />
                  ) : null}
                  <details>
                    <summary className="cursor-pointer text-sm text-muted-foreground">
                      Customer asked to stop?
                    </summary>
                    <div className="mt-2">
                      <OptOutForm {...ids} />
                    </div>
                  </details>
                </div>
              ) : null}
              {can(role, "contacts.erase") ? (
                <details className="mt-4 border-t border-border pt-4">
                  <summary className="cursor-pointer text-sm text-muted-foreground">
                    Customer asked for their data to be deleted?
                  </summary>
                  <div className="mt-2">
                    <EraseCustomerForm {...ids} />
                  </div>
                </details>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Handling</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <div className="space-y-2">
                <p>
                  <span className="text-muted-foreground">Assigned to: </span>
                  <span data-testid="assignee">
                    {conv.assigned_user_id ? nameOf(conv.assigned_user_id) : "Nobody"}
                  </span>
                </p>
                {canReply ? (
                  <AssignForm
                    {...ids}
                    assigneeId={conv.assigned_user_id}
                    meId={user.id}
                    canAssignOthers={can(role, "conversations.assign")}
                    members={assignable}
                  />
                ) : null}
              </div>

              {canReply ? (
                <div className="space-y-2 border-t border-border pt-4">
                  <StatusForm {...ids} status={conv.status} />
                </div>
              ) : null}

              <div className="space-y-2 border-t border-border pt-4">
                {conv.control_mode === "ai" ? (
                  <>
                    <p className="text-muted-foreground">
                      Automation and the AI assistant (when switched on) answer this customer. Take
                      over to reply yourself.
                    </p>
                    {canReply ? <TakeOverForm {...ids} /> : null}
                  </>
                ) : (
                  <>
                    <p className="text-muted-foreground">
                      A person is handling this customer, so the AI will not reply.
                    </p>
                    {can(role, "conversations.resume_ai") ? <ResumeAiForm {...ids} /> : null}
                  </>
                )}
              </div>

              {canReply ? (
                <div className="border-t border-border pt-4">
                  <NoteForm {...ids} />
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Follow-ups</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              {(followUps ?? []).length ? (
                <ul className="space-y-2" data-testid="follow-ups">
                  {(followUps ?? []).map((f) => (
                    <li key={f.id} className="rounded-md border border-border p-2">
                      <p className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-medium">{formatDateTime(f.send_at)}</span>
                        <Badge
                          variant={
                            f.status === "sent"
                              ? "success"
                              : f.status === "scheduled"
                                ? "neutral"
                                : "warning"
                          }
                        >
                          {FOLLOW_UP_STATUS[f.status] ?? f.status}
                        </Badge>
                      </p>
                      <p className="mt-1 line-clamp-3 text-xs text-muted-foreground">
                        {f.kind === "template" ? "Template: " : ""}
                        {f.body}
                      </p>
                      {f.reason ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Because {FOLLOW_UP_REASONS[f.reason] ?? f.reason.toLowerCase()}.
                        </p>
                      ) : null}
                      {f.status === "scheduled" &&
                      canReply &&
                      (can(role, "conversations.assign") || f.created_by === user.id) ? (
                        <CancelFollowUpForm {...ids} followUpId={f.id} />
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {!canReply ? null : contact?.opted_out_at ? (
                <p className="text-muted-foreground">This customer opted out: no follow-ups.</p>
              ) : !followUpsOn ? (
                <p className="text-muted-foreground">
                  Follow-ups are off. Turn them on under{" "}
                  <Link
                    href={`/t/${tenant.slug}/automation`}
                    className="text-accent hover:underline"
                  >
                    Automation
                  </Link>
                  .
                </p>
              ) : !connected ? (
                <p className="text-muted-foreground">Connect WhatsApp to schedule follow-ups.</p>
              ) : (
                <FollowUpForm
                  {...ids}
                  templates={templates}
                  inWindow={inWindow}
                  hasConsent={Boolean(contact?.follow_up_consent_at)}
                  defaultAt={defaultAt}
                />
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}

function describeEvent(
  kind: string,
  actor: string,
  metadata: unknown,
  nameOf: (id: string | null | undefined) => string,
): string {
  const meta = (metadata ?? {}) as Record<string, unknown>;
  switch (kind) {
    case "assigned":
      return `${actor} assigned this to ${nameOf(typeof meta.to === "string" ? meta.to : null)}`;
    case "unassigned":
      return `${actor} unassigned this conversation`;
    case "status_changed":
      return `${actor} marked this ${(CONVERSATION_STATUS_LABELS[String(meta.to)] ?? "updated").toLowerCase()}`;
    case "keyword_handover":
    case "opted_in":
      return EVENT_LABELS[kind]!;
    case "opted_out":
      return meta.source === "team"
        ? `${EVENT_LABELS.opted_out} (recorded by ${actor})`
        : EVENT_LABELS.opted_out!;
    case "ai_handover":
      return `${EVENT_LABELS.ai_handover}: ${AI_HANDOVER_REASONS[String(meta.reason)] ?? "it needs a person"}`;
    default:
      return `${EVENT_LABELS[kind] ?? kind}${kind === "handover_business_app" ? "" : ` by ${actor}`}`;
  }
}
