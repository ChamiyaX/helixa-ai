"use client";

/**
 * Optional WhatsApp Web (Baileys) link: consent form, QR while linking, and
 * controls. The QR matrix lives only in this component's memory (never in the
 * URL or browser storage) and is drawn as SVG from the server's module matrix.
 */
import { useActionState, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { QrMatrix } from "@helixa/jobs/baileys-qr";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { Alert } from "@/components/ui/feedback";
import {
  baileysStatusAction,
  cancelBaileysAction,
  disconnectBaileysAction,
  reconnectBaileysAction,
  setBaileysAutomationAction,
  startBaileysAction,
} from "./baileys-actions";
import type { Disclosure } from "./baileys-disclosure";

export function BaileysConsentForm({
  slug,
  version,
  disclosure,
}: {
  slug: string;
  version: string;
  disclosure: Disclosure;
}) {
  const [state, action] = useActionState(startBaileysAction, null);
  const combined = disclosure.agreement !== undefined;
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="disclosure_version" value={version} />
      <div
        tabIndex={0}
        role="region"
        aria-label="About this connection"
        className="max-h-44 overflow-y-auto rounded-md border border-border bg-background/60 p-3 text-sm focus-visible:outline-2 focus-visible:outline-accent sm:max-h-52"
        data-testid="baileys-notice"
      >
        <ul className="list-disc space-y-2 pl-5 text-muted-foreground">
          {disclosure.points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
      <FormMessage state={state} />
      {combined ? (
        <Tick name="agree" text={disclosure.agreement!} error={fieldError(state, "agree")} />
      ) : (
        <>
          <Tick
            name="ownership"
            text={disclosure.ownership}
            error={fieldError(state, "ownership")}
          />
          <Tick name="risk" text={disclosure.risk} error={fieldError(state, "risk")} />
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SubmitButton pendingText="Starting…" className="w-full sm:w-auto">
          Show QR code
        </SubmitButton>
        <span className="text-xs text-muted-foreground">Notice {version}</span>
      </div>
    </form>
  );
}

function Tick({ name, text, error }: { name: string; text: string; error?: string[] }) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" name={name} value="yes" className="mt-0.5 size-5 shrink-0" />
      <span>
        {text}
        {error?.length ? <span className="block text-destructive">{error[0]}</span> : null}
      </span>
    </label>
  );
}

/** Polls while linking, shows the QR, and refreshes the page when the state settles. */
export function BaileysLinking({ slug, initialState }: { slug: string; initialState: string }) {
  const router = useRouter();
  const [state, setState] = useState(initialState);
  const [qr, setQr] = useState<QrMatrix | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  useEffect(() => {
    let stopped = false;
    let last = initialState;
    const tick = () =>
      startTransition(async () => {
        if (stopped || document.visibilityState !== "visible") return;
        const res = await baileysStatusAction(slug);
        if (stopped) return;
        if (!res.ok || !res.data) {
          setError(res.ok ? null : res.error);
          return;
        }
        setError(null);
        setQr(res.data.qr);
        const next = res.data.state ?? "disconnected";
        setState(next);
        // Re-render the server card (status badge, controls) whenever the state moves.
        if (next !== last) {
          last = next;
          router.refresh();
        }
      });
    tick();
    const id = setInterval(tick, 2000);
    return () => {
      stopped = true;
      clearInterval(id);
      setQr(null);
    };
  }, [slug, router, initialState]);

  return (
    <div className="space-y-3">
      {error ? <Alert variant="error">{error}</Alert> : null}
      {state === "qr_ready" && qr ? (
        <div className="space-y-2">
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>Open WhatsApp on your phone.</li>
            <li>
              Tap <strong>Linked devices</strong> → <strong>Link a device</strong>.
            </li>
            <li>Point your phone at this code.</li>
          </ol>
          <div className="flex justify-center sm:justify-start">
            <QrSvg matrix={qr} />
          </div>
        </div>
      ) : state === "connecting" ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          Scanned. Finishing the link…
        </p>
      ) : (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          Preparing the QR code…
        </p>
      )}
      <CancelForm slug={slug} />
    </div>
  );
}

function QrSvg({ matrix }: { matrix: QrMatrix }) {
  const quiet = 4;
  const dim = matrix.size + quiet * 2;
  let d = "";
  for (let y = 0; y < matrix.size; y++) {
    for (let x = 0; x < matrix.size; x++) {
      if (matrix.modules[y * matrix.size + x] === "1") d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }
  }
  return (
    <svg
      viewBox={`0 0 ${dim} ${dim}`}
      width={264}
      height={264}
      style={{ width: "100%", maxWidth: 264, height: "auto" }}
      role="img"
      aria-label="WhatsApp link QR code"
      shapeRendering="crispEdges"
      className="rounded-md"
      data-testid="baileys-qr"
    >
      <rect width={dim} height={dim} fill="#ffffff" />
      <path d={d} fill="#000000" />
    </svg>
  );
}

function CancelForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(cancelBaileysAction, null);
  return (
    <form action={action}>
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <SubmitButton variant="ghost" pendingText="Cancelling…">
        Cancel
      </SubmitButton>
    </form>
  );
}

export function BaileysAutomationForm({ slug, enabled }: { slug: string; enabled: boolean }) {
  const [state, action] = useActionState(setBaileysAutomationAction, null);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="enabled" value={enabled ? "no" : "yes"} />
      <FormMessage state={state} />
      <p className="text-sm">
        Automatic replies: <strong>{enabled ? "on" : "off"}</strong>
      </p>
      <SubmitButton variant="outline" pendingText="Saving…">
        {enabled ? "Turn off" : "Turn on"}
      </SubmitButton>
    </form>
  );
}

export function BaileysReconnectForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(reconnectBaileysAction, null);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <SubmitButton variant="outline" pendingText="Reconnecting…">
        Reconnect
      </SubmitButton>
    </form>
  );
}

export function BaileysDisconnectForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(disconnectBaileysAction, null);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirm" value="yes" className="mt-1 size-4" />
        <span>
          Disconnect the WhatsApp Web link and delete its session keys.
          {fieldError(state, "confirm") ? (
            <span className="block text-destructive">{fieldError(state, "confirm")}</span>
          ) : null}
        </span>
      </label>
      <SubmitButton variant="destructive" pendingText="Disconnecting…">
        Disconnect WhatsApp Web
      </SubmitButton>
    </form>
  );
}
