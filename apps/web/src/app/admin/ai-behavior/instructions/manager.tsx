"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import {
  INSTRUCTION_CATEGORIES,
  MAX_INSTRUCTIONS,
  PRIORITIES,
  type GlobalInstruction,
  type InstructionCategory,
} from "@helixa/ai/behavior";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, EmptyState } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, fieldError, submitKeepingValues } from "@/components/shared";
import { formatDateTime } from "@/lib/utils";
import {
  deleteInstructionAction,
  saveInstructionAction,
  setInstructionEnabledAction,
} from "../actions";

type State = Parameters<typeof saveInstructionAction>[0];
const CATEGORIES = Object.entries(INSTRUCTION_CATEGORIES) as [InstructionCategory, string][];
const PRIORITY_LIST = Object.entries(PRIORITIES)
  .map(([k, label]) => [Number(k), label] as const)
  .sort((a, b) => b[0] - a[0]);
const priorityLabel = (p: number) => PRIORITIES[p as keyof typeof PRIORITIES] ?? String(p);

/**
 * Custom Global Instructions (spec §10). They apply to every business, after
 * the global settings and before the business's own knowledge; enabled ones
 * only, highest priority first.
 */
export function InstructionsManager({
  instructions,
  version,
}: {
  instructions: GlobalInstruction[];
  version: number;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"" | InstructionCategory>("");
  const [editing, setEditing] = useState<GlobalInstruction | "new" | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return instructions.filter(
      (i) =>
        (!category || i.category === category) &&
        (!q || `${i.title}\n${i.description}`.toLowerCase().includes(q)),
    );
  }, [instructions, query, category]);
  const grouped = CATEGORIES.map(([key, label]) => ({
    key,
    label,
    items: shown.filter((i) => i.category === key),
  })).filter((g) => g.items.length);
  const full = instructions.length >= MAX_INSTRUCTIONS;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Custom instructions</CardTitle>
          <CardDescription>
            Any extra rule for every business&rsquo;s assistant. Enabled instructions are applied
            highest priority first; when two conflict, the higher priority wins. They never override
            the protected platform core rules or the global settings.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <Field id="instr-search" label="Search">
              <Input
                id="instr-search"
                type="search"
                placeholder="Title or text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </Field>
          </div>
          <div className="min-w-48">
            <Field id="instr-category" label="Category">
              <Select
                id="instr-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as InstructionCategory | "")}
              >
                <option value="">All categories</option>
                {CATEGORIES.map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Button type="button" disabled={full} onClick={() => setEditing("new")}>
            Add instruction
          </Button>
          {full ? (
            <p className="w-full text-xs text-muted-foreground">
              At most {MAX_INSTRUCTIONS} instructions. Delete or merge some to add more.
            </p>
          ) : null}
        </CardContent>
      </Card>

      {editing ? (
        <InstructionEditor
          key={editing === "new" ? "new" : editing.id}
          instruction={editing === "new" ? null : editing}
          version={version}
          onCancel={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            setSaved(message);
          }}
        />
      ) : null}
      {saved && !editing ? <FormMessage state={{ ok: true, message: saved }} /> : null}

      {instructions.length === 0 ? (
        <EmptyState
          title="No custom instructions yet"
          description="Add one to change how every business's assistant behaves, e.g. “Always thank the customer for their order.”"
        />
      ) : grouped.length === 0 ? (
        <p className="text-sm text-muted-foreground">No instructions match.</p>
      ) : (
        grouped.map((g) => (
          <section key={g.key} className="space-y-2" aria-label={g.label}>
            <h2 className="text-sm font-semibold text-muted-foreground">
              {g.label} ({g.items.length})
            </h2>
            <ul className="space-y-2">
              {g.items.map((i) => (
                <InstructionRow
                  key={i.id}
                  instruction={i}
                  version={version}
                  onEdit={() => setEditing(i)}
                />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function InstructionRow({
  instruction: i,
  version,
  onEdit,
}: {
  instruction: GlobalInstruction;
  version: number;
  onEdit: () => void;
}) {
  const [toggleState, toggle, toggling] = useActionState<State, FormData>(
    setInstructionEnabledAction,
    null,
  );
  const [deleteState, remove, deleting] = useActionState<State, FormData>(
    deleteInstructionAction,
    null,
  );
  const [priorityState, savePriority, saving] = useActionState<State, FormData>(
    saveInstructionAction,
    null,
  );
  const [confirm, setConfirm] = useState(false);
  return (
    <li
      className="space-y-2 rounded-lg border border-border p-3"
      data-testid="instruction"
      data-title={i.title}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">{i.title}</h3>
            <Badge variant={i.priority >= 4 ? "warning" : "neutral"} data-testid="priority">
              {priorityLabel(i.priority)}
            </Badge>
            <Badge variant={i.enabled ? "success" : "neutral"} data-testid="state">
              {i.enabled ? "Enabled" : "Disabled"}
            </Badge>
          </div>
          <p className="whitespace-pre-wrap text-sm">{i.description}</p>
          <p className="text-xs text-muted-foreground">
            Created {i.createdAt ? formatDateTime(i.createdAt) : "—"} · Updated{" "}
            {i.updatedAt ? formatDateTime(i.updatedAt) : "—"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form onSubmit={submitKeepingValues(savePriority)}>
            <input type="hidden" name="id" value={i.id} />
            <input type="hidden" name="version" value={version} />
            <input type="hidden" name="title" value={i.title} />
            <input type="hidden" name="description" value={i.description} />
            <input type="hidden" name="category" value={i.category} />
            {i.enabled ? <input type="hidden" name="enabled" value="on" /> : null}
            <label className="sr-only" htmlFor={`prio-${i.id}`}>
              Priority of {i.title}
            </label>
            <Select
              id={`prio-${i.id}`}
              name="priority"
              className="h-8 w-36"
              defaultValue={i.priority}
              disabled={saving}
              onChange={(e) => e.currentTarget.form?.requestSubmit()}
            >
              {PRIORITY_LIST.map(([p, label]) => (
                <option key={p} value={p}>
                  {label}
                </option>
              ))}
            </Select>
          </form>
          <form onSubmit={submitKeepingValues(toggle)}>
            <input type="hidden" name="id" value={i.id} />
            <input type="hidden" name="version" value={version} />
            <input type="hidden" name="enabled" value={String(!i.enabled)} />
            <Button type="submit" size="sm" variant="outline" disabled={toggling}>
              {i.enabled ? "Disable" : "Enable"}
            </Button>
          </form>
          <Button type="button" size="sm" variant="outline" onClick={onEdit}>
            Edit
          </Button>
          {confirm ? (
            <form onSubmit={submitKeepingValues(remove)} className="flex items-center gap-1">
              <input type="hidden" name="id" value={i.id} />
              <input type="hidden" name="version" value={version} />
              <Button type="submit" size="sm" variant="destructive" disabled={deleting}>
                Confirm delete
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(false)}>
                Cancel
              </Button>
            </form>
          ) : (
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(true)}>
              Delete
            </Button>
          )}
        </div>
      </div>
      <FormMessage state={toggleState?.ok === false ? toggleState : null} />
      <FormMessage state={deleteState?.ok === false ? deleteState : null} />
      <FormMessage state={priorityState?.ok === false ? priorityState : null} />
    </li>
  );
}

function InstructionEditor({
  instruction,
  version,
  onCancel,
  onSaved,
}: {
  instruction: GlobalInstruction | null;
  version: number;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const [state, action, pending] = useActionState<State, FormData>(saveInstructionAction, null);
  useEffect(() => {
    if (state?.ok) onSaved(state.message ?? "Saved.");
  }, [state, onSaved]);
  return (
    <Card data-testid="instruction-editor">
      <CardHeader>
        <CardTitle>{instruction ? "Edit instruction" : "Add instruction"}</CardTitle>
        <CardDescription>Applies to every business from its next reply.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submitKeepingValues(action)} className="grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="version" value={version} />
          {instruction ? <input type="hidden" name="id" value={instruction.id} /> : null}
          <div className="sm:col-span-2">
            <FormMessage state={state} />
          </div>
          <div className="sm:col-span-2">
            <Field id="instr-title" label="Title" error={fieldError(state, "title")}>
              <Input
                id="instr-title"
                name="title"
                required
                minLength={3}
                maxLength={120}
                defaultValue={instruction?.title}
              />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field
              id="instr-description"
              label="Instruction"
              hint="Write it as a rule for the assistant, e.g. “Thank the customer after every order.”"
              error={fieldError(state, "description")}
            >
              <textarea
                id="instr-description"
                name="description"
                required
                minLength={3}
                maxLength={2000}
                rows={4}
                defaultValue={instruction?.description}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent"
              />
            </Field>
          </div>
          <Field id="instr-cat" label="Category" error={fieldError(state, "category")}>
            <Select
              id="instr-cat"
              name="category"
              defaultValue={instruction?.category ?? "general"}
            >
              {CATEGORIES.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="instr-priority" label="Priority" error={fieldError(state, "priority")}>
            <Select id="instr-priority" name="priority" defaultValue={instruction?.priority ?? 2}>
              {PRIORITY_LIST.map(([p, label]) => (
                <option key={p} value={p}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" name="enabled" defaultChecked={instruction?.enabled ?? true} />
            Enabled
          </label>
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {pending ? "Saving…" : "Save instruction"}
            </Button>
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
