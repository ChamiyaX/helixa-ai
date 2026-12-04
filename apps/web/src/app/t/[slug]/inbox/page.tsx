import type { Metadata } from "next";
import Link from "next/link";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { AutoRefresh } from "@/components/auto-refresh";
import { Card } from "@/components/ui/card";
import { Alert, Badge, EmptyState } from "@/components/ui/feedback";
import { buttonVariants } from "@/components/ui/button";
import { contactLabel } from "./shared";

export const metadata: Metadata = { title: "Inbox" };

export default async function InboxPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant } = await getTenantContext(slug);
  const supabase = await createClient();

  const [{ data: conversations, error }, { data: live }] = await Promise.all([
    supabase
      .from("conversations")
      .select(
        "id, status, control_mode, last_message_at, last_message_preview, contacts (profile_name, app_contact_name, wa_id, username)",
      )
      .eq("tenant_id", tenant.id)
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(50),
    supabase
      .from("whatsapp_connections")
      .select("status")
      .eq("tenant_id", tenant.id)
      .neq("status", "disconnected")
      .maybeSingle(),
  ]);
  if (error) throw new Error("Failed to load conversations.");

  return (
    <>
      <AutoRefresh seconds={5} />
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Inbox</h1>
        <p className="text-sm text-muted-foreground">
          Basic view. Assignment, filters and AI controls arrive with the full inbox.
        </p>
      </div>
      {live?.status !== "connected" ? (
        <Alert variant="info">
          WhatsApp is not connected, so new messages will not arrive.{" "}
          <Link href={`/t/${tenant.slug}/whatsapp`} className="font-medium underline">
            Connect WhatsApp
          </Link>
        </Alert>
      ) : null}
      <Card>
        {conversations && conversations.length > 0 ? (
          <ul className="divide-y divide-border">
            {conversations.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/t/${tenant.slug}/inbox/${c.id}`}
                  className="flex items-start justify-between gap-4 px-5 py-4 hover:bg-muted/60"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium">{contactLabel(c.contacts)}</p>
                    <p className="truncate text-sm text-muted-foreground">
                      {c.last_message_preview ?? "—"}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className="text-xs text-muted-foreground">
                      {c.last_message_at ? formatDateTime(c.last_message_at) : ""}
                    </span>
                    <Badge variant={c.control_mode === "human" ? "warning" : "neutral"}>
                      {c.control_mode === "human" ? "Human" : "AI"}
                    </Badge>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No conversations yet"
            description="Messages from your customers appear here once WhatsApp is connected."
            action={
              <Link
                href={`/t/${tenant.slug}/whatsapp`}
                className={buttonVariants({ variant: "outline" })}
              >
                WhatsApp settings
              </Link>
            }
          />
        )}
      </Card>
    </>
  );
}
