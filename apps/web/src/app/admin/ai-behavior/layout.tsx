import { formatDateTime } from "@/lib/utils";
import { loadGlobalBehavior } from "./data";
import { BehaviorTabs } from "./tabs";

/** Global AI Behavior: one configuration for every business's assistant. Platform admins only. */
export default async function GlobalAiBehaviorLayout({ children }: { children: React.ReactNode }) {
  const b = await loadGlobalBehavior();
  return (
    <>
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Global AI Behavior</h1>
        <p className="text-sm text-muted-foreground">
          How every business&rsquo;s WhatsApp assistant behaves. Stored once for the whole platform;
          businesses cannot change it. Changes apply from the next reply, with no restart.
        </p>
        <p className="text-xs text-muted-foreground" data-testid="behavior-version">
          Active version {b.version}
          {b.updatedBy
            ? ` · last changed ${formatDateTime(b.updatedAt)} by ${b.updatedBy}`
            : " · not changed yet"}
        </p>
      </div>
      <BehaviorTabs instructionCount={b.instructions.length} />
      {children}
    </>
  );
}
