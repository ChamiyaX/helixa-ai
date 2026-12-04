"use client";

import { useActionState, useEffect, useRef } from "react";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { sendReplyAction } from "./actions";

export function ReplyForm({ slug, conversationId }: { slug: string; conversationId: string }) {
  const [state, action] = useActionState(sendReplyAction, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);
  return (
    <form ref={ref} action={action} className="space-y-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="conversationId" value={conversationId} />
      {state && !state.ok ? <FormMessage state={state} /> : null}
      <label htmlFor="reply" className="sr-only">
        Reply
      </label>
      <textarea
        id="reply"
        name="body"
        rows={3}
        maxLength={4096}
        required
        placeholder="Type a reply…"
        aria-invalid={fieldError(state, "body") ? true : undefined}
        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary"
      />
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          Sending a reply pauses the AI for this customer.
        </p>
        <SubmitButton pendingText="Sending…">Send</SubmitButton>
      </div>
    </form>
  );
}
