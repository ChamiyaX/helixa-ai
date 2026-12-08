import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createProviders, formatMoney } from "@helixa/billing";
import { brand } from "@helixa/config/brand";
import { can } from "@helixa/core/rbac";
import { uuidSchema } from "@helixa/core/schemas";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";

export const metadata: Metadata = { title: "Invoice" };

const providers = createProviders({
  manualInstructions: process.env.BILLING_MANUAL_INSTRUCTIONS ?? null,
});

/** An invoice, and once paid, its receipt. Owner only. */
export default async function InvoicePage({
  params,
}: {
  params: Promise<{ slug: string; invoiceId: string }>;
}) {
  const { slug, invoiceId } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "tenant.billing")) return <NoAccess />;
  const id = uuidSchema.safeParse(invoiceId);
  if (!id.success) notFound();

  const supabase = await createClient();
  const [{ data: inv }, { data: events }] = await Promise.all([
    supabase
      .from("billing_invoices")
      .select(
        "id, number, status, amount_minor, currency, description, period_start, period_end, issued_at, due_at, paid_at, paid_verification, voided_at, provider",
      )
      .eq("tenant_id", tenant.id)
      .eq("id", id.data)
      .maybeSingle(),
    supabase
      .from("payment_events")
      .select("id, verification, result, reference, amount_minor, currency, received_at")
      .eq("invoice_id", id.data)
      .eq("result", "applied")
      .limit(1),
  ]);
  if (!inv) notFound();
  const payment = events?.[0];
  const instructions =
    inv.status === "open"
      ? providers.get(inv.provider)?.paymentInstructions({
          number: inv.number,
          amountMinor: inv.amount_minor,
          currency: inv.currency,
        })
      : null;

  return (
    <>
      <Link href={`/t/${tenant.slug}/billing`} className="text-sm text-accent hover:underline">
        ← Usage &amp; billing
      </Link>
      <Card data-testid="invoice">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>
              {inv.status === "paid" ? "Receipt" : "Invoice"} {inv.number}
            </CardTitle>
            {inv.status === "paid" ? (
              <Badge variant="success">Paid</Badge>
            ) : inv.status === "void" ? (
              <Badge variant="neutral">Void</Badge>
            ) : (
              <Badge variant="warning">Open</Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">From</dt>
              <dd>{brand.productName}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">To</dt>
              <dd>{tenant.name}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">For</dt>
              <dd>{inv.description}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Period</dt>
              <dd>
                {formatDateTime(inv.period_start)} – {formatDateTime(inv.period_end)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Issued</dt>
              <dd>{formatDateTime(inv.issued_at)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Due</dt>
              <dd>{formatDateTime(inv.due_at)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Amount</dt>
              <dd className="text-lg font-semibold tabular-nums">
                {formatMoney(inv.amount_minor, inv.currency)}
              </dd>
            </div>
          </dl>

          {inv.status === "paid" && inv.paid_at ? (
            <Alert variant="success" data-testid="payment-confirmation">
              Paid on {formatDateTime(inv.paid_at)}.{" "}
              {inv.paid_verification === "gateway_signature"
                ? "Confirmed by the payment provider."
                : "Payment received outside an online gateway and recorded by Helixa staff."}
              {payment?.reference ? ` Reference: ${payment.reference}.` : ""}
            </Alert>
          ) : null}
          {inv.status === "void" ? (
            <Alert>This invoice was cancelled and does not need to be paid.</Alert>
          ) : null}
          {instructions ? <Alert>{instructions}</Alert> : null}
          {inv.status === "open" && !instructions ? (
            <p className="text-muted-foreground">
              Contact Helixa at{" "}
              <a className="text-accent hover:underline" href={`mailto:${brand.billingEmail}`}>
                {brand.billingEmail}
              </a>{" "}
              for payment details.
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            This covers the Helixa AI subscription only. WhatsApp (Meta) messaging charges are
            billed separately.
          </p>
        </CardContent>
      </Card>
    </>
  );
}
