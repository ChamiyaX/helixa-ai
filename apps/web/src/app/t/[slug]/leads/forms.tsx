"use client";

import { useActionState } from "react";
import { Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton } from "@/components/shared";
import { updateLeadStatusAction } from "./actions";

export const LEAD_STATUS_LABELS: Record<string, string> = {
  new: "New",
  qualified: "Qualified",
  won: "Won",
  lost: "Lost",
};

export function LeadStatusForm({
  slug,
  leadId,
  status,
}: {
  slug: string;
  leadId: string;
  status: string;
}) {
  const [state, action] = useActionState(updateLeadStatusAction, null);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="leadId" value={leadId} />
      <Select name="status" defaultValue={status} aria-label="Lead status" className="h-8 w-32">
        {Object.entries(LEAD_STATUS_LABELS).map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
      <SubmitButton size="sm" variant="outline" pendingText="…">
        Save
      </SubmitButton>
      {state && !state.ok ? <FormMessage state={state} /> : null}
    </form>
  );
}
