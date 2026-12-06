import type { Metadata } from "next";
import Link from "next/link";
import { brand } from "@helixa/config/brand";
import { LEGAL_UPDATED, LegalContact } from "../contact";

export const metadata: Metadata = { title: "Terms of Service" };

// Plain terms that match how the product works. Have them reviewed by a lawyer
// before relying on them.
export default function TermsPage() {
  return (
    <>
      <h1 data-testid="legal-title">Terms of Service</h1>
      <p>Last updated: {LEGAL_UPDATED}</p>
      <p>
        These terms apply to your use of {brand.productName} (&quot;Helixa&quot;, &quot;we&quot;),
        developed and operated by{" "}
        <a href="https://helacode.lk" rel="noopener">
          helacode.lk
        </a>
        . By creating an account or using Helixa you agree to them. If you use Helixa for a
        business, you confirm you may accept these terms for that business.
      </p>

      <h2>1. The service</h2>
      <p>
        Helixa connects a business&apos;s WhatsApp number to a shared inbox with an AI assistant,
        automated messages and team tools. Features and limits depend on your plan and may change
        over time.
      </p>

      <h2>2. Your account</h2>
      <ul>
        <li>Give accurate details and keep your password and two-step codes safe.</li>
        <li>
          You are responsible for what happens in your workspace, including your team members&apos;
          actions.
        </li>
        <li>You must be at least 18 years old.</li>
      </ul>

      <h2>3. Your responsibilities</h2>
      <ul>
        <li>Only connect WhatsApp numbers you own or are allowed to use.</li>
        <li>
          Follow WhatsApp&apos;s and Meta&apos;s terms and policies, and the laws that apply to your
          business.
        </li>
        <li>
          Get any permission your customers need to give before you message them, and respect
          requests to stop.
        </li>
        <li>
          Do not use Helixa for spam, bulk unsolicited messages, scams, illegal content, or to
          harass anyone.
        </li>
        <li>Do not try to break, overload or get around the security or limits of the service.</li>
      </ul>

      <h2>4. WhatsApp connections</h2>
      <p>
        You can connect with the Official WhatsApp Business API, or link your number with a QR code
        the way WhatsApp Web works. The QR link does not use Meta&apos;s WhatsApp Business API, so
        WhatsApp may limit the number at any time; you choose to use it knowing that. We cannot
        control WhatsApp&apos;s decisions about any number, and WhatsApp (Meta) charges are separate
        from our prices.
      </p>

      <h2>5. AI replies</h2>
      <p>
        The assistant answers from the knowledge you provide, but AI can make mistakes. You are
        responsible for checking your settings and knowledge, and for the replies sent to your
        customers. Your team can take over any conversation at any time.
      </p>

      <h2>6. Plans and payment</h2>
      <ul>
        <li>
          New workspaces start with a free trial. After that, a paid plan is needed to keep
          automated features running.
        </li>
        <li>
          Invoices are payable by the due date shown. If a payment is late, automated features may
          pause until it is paid.
        </li>
        <li>Prices can change; we will tell you before a change affects your plan.</li>
        <li>Unless the law requires otherwise, payments are not refundable.</li>
      </ul>

      <h2>7. Your data</h2>
      <p>
        Your workspace data belongs to you. You let us use it only to provide and improve the
        service, as described in our <Link href={brand.legal.privacyUrl}>Privacy Policy</Link>.
        Workspace owners can export their data and can delete the workspace at any time.
      </p>

      <h2>8. Suspension and deletion</h2>
      <p>
        We may suspend or delete a workspace that breaks these terms, puts others at risk, or is not
        paid for. Where we reasonably can, we will tell you first and give you a chance to fix the
        problem. A deletion you request takes effect 14 days later and can be cancelled until then.
      </p>

      <h2>9. Availability</h2>
      <p>
        We work to keep Helixa running, but it is provided &quot;as is&quot; and may sometimes be
        unavailable, for example during maintenance or when WhatsApp, Meta or another provider has a
        problem.
      </p>

      <h2>10. Liability</h2>
      <p>
        To the extent the law allows, we are not liable for indirect or consequential losses (such
        as lost profits, lost customers or a limited WhatsApp number), and our total liability is
        limited to the amount you paid us in the 3 months before the claim.
      </p>

      <h2>11. Changes to these terms</h2>
      <p>
        We may update these terms. We will post changes here and, for important changes, tell
        account owners in advance. Continuing to use Helixa after a change means you accept it.
      </p>

      <h2>12. Law</h2>
      <p>These terms are governed by the laws of Sri Lanka.</p>

      <h2>Contact</h2>
      <p>
        Questions about these terms: <LegalContact />.
      </p>
    </>
  );
}
