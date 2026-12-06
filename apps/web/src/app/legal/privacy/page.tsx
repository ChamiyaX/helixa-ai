import type { Metadata } from "next";
import Link from "next/link";
import { brand } from "@helixa/config/brand";
import { LEGAL_UPDATED, LegalContact } from "../contact";

export const metadata: Metadata = { title: "Privacy Policy" };

// Describes what the product actually does. Have it reviewed by a lawyer
// before relying on it; it makes no claim of compliance with any law.
export default function PrivacyPage() {
  return (
    <>
      <h1 data-testid="legal-title">Privacy Policy</h1>
      <p>Last updated: {LEGAL_UPDATED}</p>
      <p>
        {brand.productName} (&quot;Helixa&quot;, &quot;we&quot;) is a WhatsApp customer support
        service for businesses, developed and operated by{" "}
        <a href="https://helacode.lk" rel="noopener">
          helacode.lk
        </a>
        . This policy explains what information we handle, why, and the choices you have.
      </p>

      <h2>Two kinds of people</h2>
      <ul>
        <li>
          <strong>Users</strong>: business owners and team members who sign up and use Helixa.
        </li>
        <li>
          <strong>Customers</strong>: people who message a business on WhatsApp. The business
          decides to use Helixa for those conversations and is responsible for them; we handle
          customer messages only to provide the service to that business.
        </li>
      </ul>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Account details</strong>: name, email address and password (stored only as a
          secure hash). If you sign in with Google, we receive your name, email address and profile
          picture from Google.
        </li>
        <li>
          <strong>Workspace data</strong>: business name, settings, business hours, team members and
          roles, and the knowledge you upload (FAQs, documents, website text).
        </li>
        <li>
          <strong>WhatsApp data</strong>: customer names and phone numbers or WhatsApp IDs, messages
          and attachments, and details the business collects through lead questions and consent
          notes.
        </li>
        <li>
          <strong>Usage and billing</strong>: message and AI usage counts, plan, invoices and
          payment references.
        </li>
        <li>
          <strong>Security records</strong>: sign-in events and an audit log of important actions.
          IP addresses in the audit log are stored hashed.
        </li>
      </ul>

      <h2>How we use it</h2>
      <ul>
        <li>
          To run the service: receive and send WhatsApp messages, show conversations to the team,
          and produce AI and automated replies.
        </li>
        <li>
          To answer from the business&apos;s own knowledge, the assistant sends the customer&apos;s
          message and relevant knowledge text to our AI provider.
        </li>
        <li>To keep accounts secure, prevent abuse, enforce limits and fix problems.</li>
        <li>To bill for subscriptions and keep accounting records.</li>
        <li>To contact you about your account and the service.</li>
      </ul>
      <p>We do not sell personal information, and we do not use it for advertising.</p>

      <h2>Who we share it with</h2>
      <p>Only the service providers needed to run Helixa, each for its own part:</p>
      <ul>
        <li>Supabase: database, sign-in and file storage.</li>
        <li>OpenAI: generating AI replies and processing knowledge for search.</li>
        <li>Meta (WhatsApp): sending and receiving WhatsApp messages.</li>
        <li>Google: only if you choose &quot;Continue with Google&quot;.</li>
        <li>Our cloud server and email delivery providers.</li>
      </ul>
      <p>
        We may also disclose information when the law requires it. These providers may store or
        process data outside Sri Lanka, for example in Australia and the United States.
      </p>

      <h2>How long we keep it</h2>
      <ul>
        <li>
          Conversations: as long as the business chooses (it can set automatic deletion after 3 to
          120 months), or until it deletes them.
        </li>
        <li>Raw WhatsApp delivery records: 30 days.</li>
        <li>Audit logs and AI usage records: 2 years.</li>
        <li>Knowledge files: until the business deletes them.</li>
        <li>
          Invoices and payment records: kept for accounting, even after a workspace is deleted.
        </li>
      </ul>
      <p>
        When a workspace is deleted, its data is removed permanently 14 days after the request.
        Copies in backups are removed as those backups expire.
      </p>

      <h2>Your choices</h2>
      <ul>
        <li>
          Users can update their details, and workspace owners can export or delete their workspace
          from the settings.
        </li>
        <li>
          Customers can reply <strong>STOP</strong> to stop automated messages from a business.
        </li>
        <li>
          Customers who want their data deleted should ask the business they messaged; the business
          can erase a customer&apos;s data in Helixa.
        </li>
        <li>
          You can also contact us at <LegalContact />.
        </li>
      </ul>

      <h2>Security</h2>
      <p>
        Each workspace&apos;s data is kept separate, access depends on each team member&apos;s role,
        connection keys are stored encrypted, and staff access requires two-step verification. No
        system is perfectly secure, so please use a strong password and two-step verification.
      </p>

      <h2>Children</h2>
      <p>Helixa is a business service and is not meant for anyone under 18.</p>

      <h2>Changes</h2>
      <p>
        We will post any changes here and update the date above. For important changes we will tell
        account owners by email or in the app.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about this policy: <LegalContact />. See also our{" "}
        <Link href={brand.legal.termsUrl}>Terms of Service</Link>.
      </p>
    </>
  );
}
