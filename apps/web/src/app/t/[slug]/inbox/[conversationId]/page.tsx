import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { can } from "@helixa/core/rbac";
import { uuidSchema } from "@helixa/core/schemas";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { cn, formatDateTime } from "@/lib/utils";
import { AutoRefresh } from "@/components/auto-refresh";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";
import { ReplyForm } from "../reply-form";
import { SOURCE_LABELS, STATUS_LABELS, contactLabel } from "../shared";

export const metadata: Metadata = { title: "Conversation" };

const WINDOW_MS = 24 * 60 * 60 * 1000;

export default async function ConversationPage({
  params,
}: {
  params: Promise<{ slug: string; conversationId: string }>;
}) {
  const { slug, conversationId } = await params;
  if (!uuidSchema.safeParse(conversationId).success) notFound();
  const { tenant, role } = await getTenantContext(slug);
  const supabase = await createClient();

  const { data: conv } = await supabase
    .from("conversations")
    .select(
      "id, status, control_mode, last_inbound_at, connection_id, contacts (profile_name, app_contact_name, wa_id, username, opted_out_at), whatsapp_connections (status, is_mock)",
    )
    .eq("tenant_id", tenant.id)
    .eq("id", conversationId)
    .maybeSingle();
  if (!conv) notFound();

  const { data: messages, error } = await supabase
    .from("messages")
    .select("id, direction, source, body, type, status, error_title, occurred_at")
    .eq("tenant_id", tenant.id)
    .eq("conversation_id", conv.id)
    .order("occurred_at", { ascending: false })
    .limit(100);
  if (error) throw new Error("Failed to load messages.");
  const thread = (messages ?? []).toReversed();

  const connected = conv.whatsapp_connections?.status === "connected";
  // eslint-disable-next-line react-hooks/purity -- server component, rendered per request
  const now = Date.now();
  const inWindow =
    conv.last_inbound_at !== null && now - new Date(conv.last_inbound_at).getTime() < WINDOW_MS;
  const optedOut = Boolean(conv.contacts?.opted_out_at);
  const canReply = can(role, "conversations.reply");

  let blocked: string | null = null;
  if (!connected) blocked = "WhatsApp is not connected, so replies cannot be sent.";
  else if (optedOut) blocked = "This customer has opted out of messages.";
  else if (!inWindow)
    blocked =
      "More than 24 hours have passed since the customer's last message. WhatsApp only allows template messages now (coming later).";

  return (
    <>
      <AutoRefresh seconds={4} />
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={`/t/${tenant.slug}/inbox`}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← Inbox
        </Link>
      </div>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle data-testid="conversation-title">{contactLabel(conv.contacts)}</CardTitle>
            <Badge variant={conv.control_mode === "human" ? "warning" : "neutral"}>
              {conv.control_mode === "human" ? "Human handling" : "AI handling"}
            </Badge>
            {conv.whatsapp_connections?.is_mock ? <Badge variant="warning">MOCK</Badge> : null}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <ol className="space-y-3" aria-label="Messages" data-testid="thread">
            {thread.length === 0 ? (
              <li className="text-sm text-muted-foreground">No messages yet.</li>
            ) : null}
            {thread.map((m) => {
              const outbound = m.direction === "outbound";
              return (
                <li key={m.id} className={cn("flex", outbound ? "justify-end" : "justify-start")}>
                  <div
                    className={cn(
                      "max-w-[80%] rounded-lg px-3 py-2 text-sm",
                      outbound ? "bg-primary/10" : "bg-muted",
                    )}
                  >
                    <p className="whitespace-pre-wrap break-words">
                      {m.body ?? (
                        <span className="italic text-muted-foreground">[{m.type} message]</span>
                      )}
                    </p>
                    <p className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                      <span>{SOURCE_LABELS[m.source] ?? m.source}</span>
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
                <ReplyForm slug={tenant.slug} conversationId={conv.id} />
              </div>
            )
          ) : (
            <p className="text-sm text-muted-foreground">
              Your role can read conversations but not reply.
            </p>
          )}
        </CardContent>
      </Card>
    </>
  );
}
