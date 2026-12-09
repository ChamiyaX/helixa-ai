"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form-controls";
import { FormMessage, submitKeepingValues } from "@/components/shared";
import { restoreVersionAction } from "../actions";

/** Restore with a typed confirmation (the version number). */
export function RestoreVersion({ target, version }: { target: number; version: number }) {
  const [state, action, pending] = useActionState(restoreVersionAction, null);
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        Restore version {target}
      </Button>
    );
  }
  return (
    <form onSubmit={submitKeepingValues(action)} className="w-full space-y-2 sm:w-auto">
      <FormMessage state={state} />
      <input type="hidden" name="target" value={target} />
      <input type="hidden" name="version" value={version} />
      <label className="block text-xs" htmlFor={`confirm-${target}`}>
        Every business uses it from the next reply. Type {target} to confirm.
      </label>
      <div className="flex gap-2">
        <Input id={`confirm-${target}`} name="confirm" className="h-8 w-24" autoComplete="off" />
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Restoring…" : "Restore"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
