"use client";

import { useActionState, useState } from "react";
import { Check, Copy } from "lucide-react";
import { ROLE_LABELS, type TenantRole } from "@helixa/core/rbac";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { Alert } from "@/components/ui/feedback";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import {
  changeRoleAction,
  inviteMemberAction,
  removeMemberAction,
  revokeInvitationAction,
} from "./actions";

export function InviteForm({ slug, roles }: { slug: string; roles: readonly TenantRole[] }) {
  const [state, action] = useActionState(inviteMemberAction, null);
  const invitable = roles.filter((r) => r !== "owner");
  return (
    <div className="space-y-4">
      <form
        action={action}
        className="grid gap-4 sm:grid-cols-[1fr_180px_auto] sm:items-end"
        noValidate
      >
        <input type="hidden" name="slug" value={slug} />
        <Field id="invite-email" label="Email" error={fieldError(state, "email")}>
          <Input id="invite-email" name="email" type="email" required autoComplete="off" />
        </Field>
        <Field id="invite-role" label="Role" error={fieldError(state, "role")}>
          <Select id="invite-role" name="role" defaultValue="agent">
            {invitable.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
        </Field>
        <SubmitButton pendingText="Inviting…">Create invite</SubmitButton>
      </form>
      {state && !state.ok ? <FormMessage state={state} /> : null}
      {state?.ok && state.data ? (
        <InviteLink url={state.data.inviteUrl} email={state.data.email} />
      ) : null}
    </div>
  );
}

function InviteLink({ url, email }: { url: string; email: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Alert variant="success" className="space-y-2">
      <p>
        Invitation created for <strong>{email}</strong>. Send them this link — it is shown only once
        and expires in 7 days. They must sign in with this email address to accept.
      </p>
      <div className="flex gap-2">
        <Input readOnly value={url} aria-label="Invitation link" className="font-mono text-xs" />
        <Button
          variant="outline"
          onClick={async () => {
            await navigator.clipboard.writeText(url);
            setCopied(true);
          }}
        >
          {copied ? (
            <Check className="size-4" aria-hidden />
          ) : (
            <Copy className="size-4" aria-hidden />
          )}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </Alert>
  );
}

export function RoleForm({
  slug,
  userId,
  currentRole,
  roles,
}: {
  slug: string;
  userId: string;
  currentRole: TenantRole;
  roles: readonly TenantRole[];
}) {
  const [state, action] = useActionState(changeRoleAction, null);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="userId" value={userId} />
      <Select name="role" defaultValue={currentRole} aria-label="Role" className="h-8 w-36">
        {roles.map((r) => (
          <option key={r} value={r}>
            {ROLE_LABELS[r]}
          </option>
        ))}
      </Select>
      <SubmitButton size="sm" variant="outline" pendingText="Saving…">
        Save
      </SubmitButton>
      {state && !state.ok ? (
        <span className="text-xs text-destructive" role="alert">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}

export function RemoveMemberForm({
  slug,
  userId,
  label,
  confirmText,
}: {
  slug: string;
  userId: string;
  label: string;
  confirmText: string;
}) {
  const [state, action] = useActionState(removeMemberAction, null);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm(confirmText)) e.preventDefault();
      }}
      className="flex items-center gap-2"
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="userId" value={userId} />
      <SubmitButton size="sm" variant="ghost" className="text-destructive" pendingText="…">
        {label}
      </SubmitButton>
      {state && !state.ok ? (
        <span className="text-xs text-destructive" role="alert">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}

export function RevokeInvitationForm({
  slug,
  invitationId,
}: {
  slug: string;
  invitationId: string;
}) {
  const [state, action] = useActionState(revokeInvitationAction, null);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="invitationId" value={invitationId} />
      <SubmitButton size="sm" variant="ghost" className="text-destructive" pendingText="…">
        Revoke
      </SubmitButton>
      {state && !state.ok ? (
        <span className="text-xs text-destructive" role="alert">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}
