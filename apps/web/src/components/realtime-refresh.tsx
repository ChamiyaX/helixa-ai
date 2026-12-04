"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { browserClient } from "@/lib/supabase/client";

type Table = "conversations" | "messages" | "conversation_events" | "internal_notes";

/**
 * Re-render server data when rows change. Supabase Realtime applies RLS, so a
 * user only ever receives changes for workspaces they belong to; the filter
 * narrows it to this workspace (or one conversation). Only a "something
 * changed" signal is used: the data itself is re-read on the server.
 * Falls back to slow polling if the socket is not connected.
 */
export function RealtimeRefresh({
  tenantId,
  conversationId,
  tables,
}: {
  tenantId: string;
  conversationId?: string;
  tables: Table[];
}) {
  const router = useRouter();
  const [live, setLive] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const key = tables.join(",");

  useEffect(() => {
    const supabase = browserClient();
    const refresh = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => router.refresh(), 250);
    };
    const channel = supabase.channel(`inbox:${tenantId}:${conversationId ?? "all"}:${key}`);
    for (const table of key.split(",") as Table[]) {
      const filter =
        conversationId && table !== "conversations"
          ? `conversation_id=eq.${conversationId}`
          : conversationId
            ? `id=eq.${conversationId}`
            : `tenant_id=eq.${tenantId}`;
      channel.on("postgres_changes", { event: "*", schema: "public", table, filter }, refresh);
    }
    channel.subscribe((status) => setLive(status === "SUBSCRIBED"));

    const poll = setInterval(() => {
      if (document.visibilityState === "visible" && channel.state !== "joined") router.refresh();
    }, 15_000);
    return () => {
      clearInterval(poll);
      if (timer.current) clearTimeout(timer.current);
      void supabase.removeChannel(channel);
    };
  }, [router, tenantId, conversationId, key]);

  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
      data-testid="realtime-status"
      data-live={live ? "true" : "false"}
    >
      <span
        aria-hidden
        className={
          live ? "size-2 rounded-full bg-success" : "size-2 rounded-full bg-muted-foreground/50"
        }
      />
      {live ? "Live" : "Connecting…"}
    </span>
  );
}
