import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  formatMoney,
  ORDER_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
  type OrderStatus,
} from "@helixa/core/commerce";
import { can } from "@helixa/core/rbac";
import { uuidSchema } from "@helixa/core/schemas";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ORDER_STATUS_BADGE } from "../../orders/shared";
import { CustomerForm } from "../forms";

export const metadata: Metadata = { title: "Customer" };

export default async function CustomerPage({
  params,
}: {
  params: Promise<{ slug: string; customerId: string }>;
}) {
  const { slug, customerId } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!uuidSchema.safeParse(customerId).success) notFound();
  const canEdit = can(role, "orders.manage") && tenant.status === "active";
  const supabase = await createClient();
  const [{ data: customer }, { data: addresses }, { data: orders }] = await Promise.all([
    supabase
      .from("customers")
      .select("id, name, phone_e164, email, notes, contact_id, created_at")
      .eq("tenant_id", tenant.id)
      .eq("id", customerId)
      .maybeSingle(),
    supabase
      .from("customer_addresses")
      .select("id, line1, line2, city, instructions, last_used_at")
      .eq("tenant_id", tenant.id)
      .eq("customer_id", customerId)
      .order("last_used_at", { ascending: false }),
    supabase
      .from("orders")
      .select(
        "id, order_number, order_status, payment_status, grand_total, currency, created_at, conversation_id",
      )
      .eq("tenant_id", tenant.id)
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false })
      .limit(100),
  ]);
  if (!customer) notFound();
  const conversationId = (orders ?? []).find((o) => o.conversation_id)?.conversation_id ?? null;
  // Conversation history: the customer's WhatsApp contact, plus any chat an order came from.
  const orderConversationIds = [
    ...new Set((orders ?? []).map((o) => o.conversation_id).filter((v): v is string => !!v)),
  ];
  const conversationFilter = [
    customer.contact_id ? `contact_id.eq.${customer.contact_id}` : null,
    orderConversationIds.length ? `id.in.(${orderConversationIds.join(",")})` : null,
  ].filter(Boolean);
  const { data: conversations } = conversationFilter.length
    ? await supabase
        .from("conversations")
        .select("id, status, control_mode, last_message_at, created_at")
        .eq("tenant_id", tenant.id)
        .or(conversationFilter.join(","))
        .order("last_message_at", { ascending: false, nullsFirst: false })
        .limit(20)
    : { data: [] };

  return (
    <>
      <Link href={`/t/${tenant.slug}/customers`} className="text-sm text-accent hover:underline">
        ← Customers
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight" data-testid="customer-name">
        {customer.name}
      </h1>
      <p className="text-sm text-muted-foreground">
        {customer.phone_e164 ?? "No phone number"} · customer since{" "}
        {formatDateTime(customer.created_at)}
        {conversationId ? (
          <>
            {" · "}
            <Link
              href={`/t/${tenant.slug}/inbox/${conversationId}`}
              className="text-accent hover:underline"
            >
              Open the WhatsApp conversation
            </Link>
          </>
        ) : null}
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Details</CardTitle>
          <CardDescription>
            The phone number identifies the customer and cannot be changed here. Orders already
            placed keep the name they had.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {canEdit ? (
            <CustomerForm slug={tenant.slug} customer={customer} />
          ) : (
            <dl className="space-y-1 text-sm">
              <div>Email: {customer.email ?? "—"}</div>
              <div>Notes: {customer.notes || "—"}</div>
            </dl>
          )}
        </CardContent>
      </Card>

      <Card className="mt-6" data-testid="customer-conversations">
        <CardHeader>
          <CardTitle>Conversations</CardTitle>
          <CardDescription>WhatsApp conversations with this customer.</CardDescription>
        </CardHeader>
        <CardContent>
          {(conversations ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No conversations.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {(conversations ?? []).map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2">
                  <Link
                    href={`/t/${tenant.slug}/inbox/${c.id}`}
                    className="text-accent hover:underline"
                  >
                    Conversation started {formatDateTime(c.created_at)}
                  </Link>
                  <span className="text-xs text-muted-foreground">
                    {c.status} · {c.control_mode === "ai" ? "assistant" : "team"}
                    {c.last_message_at
                      ? ` · last message ${formatDateTime(c.last_message_at)}`
                      : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Addresses</CardTitle>
          <CardDescription>Saved from this customer&rsquo;s orders.</CardDescription>
        </CardHeader>
        <CardContent>
          {(addresses ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No address saved.</p>
          ) : (
            <ul className="space-y-2 text-sm" data-testid="customer-addresses">
              {(addresses ?? []).map((a) => (
                <li key={a.id}>
                  {[a.line1, a.line2, a.city].filter(Boolean).join(", ")}
                  {a.instructions ? (
                    <span className="block text-xs text-muted-foreground">{a.instructions}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Orders</CardTitle>
          <CardDescription>Newest first (up to 100).</CardDescription>
        </CardHeader>
        <CardContent>
          {(orders ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No orders.</p>
          ) : (
            <Table data-testid="customer-order-list">
              <THead>
                <TR>
                  <TH>Order</TH>
                  <TH>Total</TH>
                  <TH>Status</TH>
                  <TH>Payment</TH>
                  <TH>Placed</TH>
                </TR>
              </THead>
              <TBody>
                {(orders ?? []).map((o) => (
                  <TR key={o.id}>
                    <TD>
                      <Link
                        href={`/t/${tenant.slug}/orders/${o.id}`}
                        className="font-medium text-accent hover:underline"
                      >
                        {o.order_number}
                      </Link>
                    </TD>
                    <TD>{formatMoney(o.grand_total, o.currency)}</TD>
                    <TD>
                      <Badge variant={ORDER_STATUS_BADGE[o.order_status] ?? "neutral"}>
                        {ORDER_STATUS_LABELS[o.order_status as OrderStatus] ?? o.order_status}
                      </Badge>
                    </TD>
                    <TD>{PAYMENT_STATUS_LABELS[o.payment_status] ?? o.payment_status}</TD>
                    <TD>{formatDateTime(o.created_at)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
