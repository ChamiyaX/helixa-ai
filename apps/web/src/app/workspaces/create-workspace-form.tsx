"use client";

import { useActionState, useState } from "react";
import { suggestSlug } from "@helixa/core/schemas";
import { Field, Input } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { createWorkspaceAction } from "./actions";

export function CreateWorkspaceForm() {
  const [state, action] = useActionState(createWorkspaceAction, null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);

  return (
    <form action={action} className="space-y-4" noValidate>
      <FormMessage state={state} />
      <Field id="name" label="Business name" error={fieldError(state, "name")}>
        <Input
          id="name"
          name="name"
          required
          maxLength={80}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (!slugEdited) setSlug(suggestSlug(e.target.value));
          }}
        />
      </Field>
      <Field
        id="slug"
        label="Workspace address"
        hint="Lowercase letters, numbers and hyphens. Used in your workspace URL."
        error={fieldError(state, "slug")}
      >
        <div className="flex items-center rounded-md border border-border bg-muted pl-3 text-sm text-muted-foreground focus-within:outline-2 focus-within:outline-primary">
          <span aria-hidden>/t/</span>
          <Input
            id="slug"
            name="slug"
            required
            maxLength={40}
            value={slug}
            onChange={(e) => {
              setSlugEdited(true);
              setSlug(e.target.value.toLowerCase());
            }}
            className="rounded-l-none border-0 focus-visible:outline-0"
          />
        </div>
      </Field>
      <SubmitButton pendingText="Creating…">Create workspace</SubmitButton>
    </form>
  );
}
