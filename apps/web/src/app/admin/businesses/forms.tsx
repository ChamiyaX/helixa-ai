"use client";

import { useActionState } from "react";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { endManagementAction, startManagementAction } from "./actions";

const MANAGE_SECTIONS = [
  { value: "overview", label: "Business overview" },
  { value: "store", label: "Business profile & store" },
  { value: "products", label: "Products & inventory" },
  { value: "customers", label: "Customers" },
  { value: "orders", label: "Orders" },
  { value: "knowledge", label: "Knowledge" },
  { value: "whatsapp", label: "WhatsApp" },
] as const;

/**
 * Open a time-boxed management session. The reason is kept in the audit log;
 * the session lets this admin act as an admin (not owner) of this business only.
 */
export function StartManagementForm({
  tenantId,
  defaultSection = "overview",
  compact = false,
}: {
  tenantId: string;
  defaultSection?: (typeof MANAGE_SECTIONS)[number]["value"];
  compact?: boolean;
}) {
  const [state, action] = useActionState(startManagementAction, null);
  const id = `mg-${tenantId.slice(0, 8)}`;
  return (
    <form action={action} className="space-y-3" data-testid="start-management-form">
      <input type="hidden" name="tenantId" value={tenantId} />
      <FormMessage state={state} />
      <Field
        id={`${id}-reason`}
        label="Reason (kept in the audit log)"
        error={fieldError(state, "reason")}
      >
        <Input
          id={`${id}-reason`}
          name="reason"
          minLength={10}
          maxLength={300}
          required
          placeholder="e.g. Customer asked us to fix their product prices"
        />
      </Field>
      <div className={compact ? "grid gap-3" : "grid gap-3 sm:grid-cols-2"}>
        <Field id={`${id}-hours`} label="Session length" error={fieldError(state, "hours")}>
          <Select id={`${id}-hours`} name="hours" defaultValue="4">
            <option value="1">1 hour</option>
            <option value="2">2 hours</option>
            <option value="4">4 hours</option>
            <option value="8">8 hours</option>
            <option value="12">12 hours</option>
          </Select>
        </Field>
        <Field id={`${id}-next`} label="Start on">
          <Select id={`${id}-next`} name="next" defaultValue={defaultSection}>
            {MANAGE_SECTIONS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <SubmitButton size="sm" pendingText="Opening…">
        Manage business
      </SubmitButton>
    </form>
  );
}

export function EndManagementForm({ tenantId }: { tenantId: string }) {
  const [state, action] = useActionState(endManagementAction, null);
  return (
    <form action={action} className="inline-flex items-center gap-2" data-testid="end-management">
      <input type="hidden" name="tenantId" value={tenantId} />
      <FormMessage state={state} />
      <SubmitButton size="sm" variant="outline" pendingText="Ending…">
        End session
      </SubmitButton>
    </form>
  );
}
