import { NextResponse } from "next/server";
import { formatMoney } from "@helixa/billing";
import { brand } from "@helixa/config/brand";
import { uuidSchema } from "@helixa/core/schemas";
import { buildInvoicePdf, invoiceFileName } from "@/lib/invoice-pdf";
import { authorizePlatformAction } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";

const notFound = () => new NextResponse("Not found", { status: 404 });

/** Download an invoice (or receipt) as a PDF. Platform admins with two-step verification. */
export async function GET(_req: Request, { params }: { params: Promise<{ invoiceId: string }> }) {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return notFound();
  const id = uuidSchema.safeParse((await params).invoiceId);
  if (!id.success) return notFound();

  const supabase = await createClient();
  const { data: inv } = await supabase
    .from("billing_invoices")
    .select(
      "id, tenant_id, number, status, amount_minor, currency, description, period_start, period_end, issued_at, due_at, paid_at, paid_verification",
    )
    .eq("id", id.data)
    .maybeSingle();
  if (!inv) return notFound();

  const [{ data: tenant }, { data: events }] = await Promise.all([
    inv.tenant_id
      ? supabase.from("tenants").select("name, slug").eq("id", inv.tenant_id).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from("payment_events")
      .select("reference")
      .eq("invoice_id", inv.id)
      .eq("result", "applied")
      .limit(1),
  ]);

  const status = inv.status as "open" | "paid" | "void";
  const pdf = await buildInvoicePdf({
    number: inv.number,
    status,
    amount: formatMoney(inv.amount_minor, inv.currency),
    description: inv.description,
    periodStart: inv.period_start,
    periodEnd: inv.period_end,
    issuedAt: inv.issued_at,
    dueAt: inv.due_at,
    paidAt: inv.paid_at,
    paidVerification: inv.paid_verification,
    paymentReference: events?.[0]?.reference ?? null,
    from: { name: brand.productName, email: brand.billingEmail },
    to: { name: tenant?.name ?? "Deleted workspace", slug: tenant?.slug ?? "-" },
  });

  return new NextResponse(Buffer.from(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${invoiceFileName(inv.number, status)}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
