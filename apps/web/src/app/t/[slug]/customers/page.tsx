import type { Metadata } from "next";
import Link from "next/link";
import { formatMoney } from "@helixa/core/commerce";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, EmptyState } from "@/components/ui/feedback";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

export const metadata: Metadata = { title: "Customers" };

const LIMIT = 200;

export default async function CustomersPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const { slug } = await params;
  const q = ((await searchParams).q ?? "").trim().slice(0, 80);
  const { tenant } = await getTenantContext(slug);
  const supabase = await createClient();
  const [{ data: customers, error }, { data: store }] = await Promise.all([
    supabase.rpc("customer_list", { p_tenant: tenant.id, p_search: q, p_limit: LIMIT }),
    supabase.from("stores").select("currency").eq("tenant_id", tenant.id).maybeSingle(),
  ]);
  if (error) throw new Error("Failed to load customers.");
  const currency = store?.currency ?? "LKR";
  const base = `/t/${tenant.slug}/customers`;

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Customers</h1>
      <p className="text-sm text-muted-foreground">
        People who have placed an order, most recent first (up to {LIMIT}).
      </p>
      <form method="get" className="mt-4 flex max-w-md gap-2" role="search">
        <Input
          name="q"
          defaultValue={q}
          placeholder="Name, phone or email"
          aria-label="Search customers"
          maxLength={80}
        />
        <Button type="submit" variant="outline">
          Search
        </Button>
        {q ? (
          <Link href={base} className="self-center text-sm text-accent hover:underline">
            Clear
          </Link>
        ) : null}
      </form>
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{q ? `Results for “${q}”` : "All customers"}</CardTitle>
          <CardDescription>
            Cancelled orders are not counted. A customer is added automatically with their first
            order.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {(customers ?? []).length === 0 ? (
            <EmptyState
              title={q ? "No customer matches" : "No customers yet"}
              description={
                q
                  ? "Try part of the name or the phone number."
                  : "Customers appear here once an order has been created."
              }
            />
          ) : (
            <Table data-testid="customers">
              <THead>
                <TR>
                  <TH>Customer</TH>
                  <TH>Phone</TH>
                  <TH>Orders</TH>
                  <TH>Total</TH>
                  <TH>Last order</TH>
                </TR>
              </THead>
              <TBody>
                {(customers ?? []).map((c) => (
                  <TR key={c.id} data-testid="customer-row">
                    <TD>
                      <Link
                        href={`${base}/${c.id}`}
                        className="font-medium text-accent hover:underline"
                      >
                        {c.name}
                      </Link>
                      {c.from_whatsapp ? (
                        <Badge variant="neutral" className="ml-2">
                          WhatsApp
                        </Badge>
                      ) : null}
                    </TD>
                    <TD>{c.phone_e164 ?? "—"}</TD>
                    <TD data-testid="customer-orders">{c.orders}</TD>
                    <TD>{formatMoney(c.spent, currency)}</TD>
                    <TD>{c.last_order_at ? formatDateTime(c.last_order_at) : "—"}</TD>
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
