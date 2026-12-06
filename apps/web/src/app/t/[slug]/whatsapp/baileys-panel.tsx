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
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="disclosure_version" value={version} />
      <ul className="list-disc space-y-2 pl-5 text-sm">
        {disclosure.points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      <FormMessage state={state} />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="ownership" value="yes" className="mt-1 size-4" />
        <span>
          {disclosure.ownership}
          {fieldError(state, "ownership") ? (
            <span className="block text-destructive">{fieldError(state, "ownership")}</span>
          ) : null}
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="risk" value="yes" className="mt-1 size-4" />
        <span>
          {disclosure.risk}
          {fieldError(state, "risk") ? (
            <span className="block text-destructive">{fieldError(state, "risk")}</span>
          ) : null}
        </span>
      </label>
      <p className="text-xs text-muted-foreground">Notice version {version}</p>
      <SubmitButton variant="outline" pendingText="Starting…">
        I agree — show the QR code
      </SubmitButton>
    </form>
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
          <p className="text-sm">
            On the phone that holds the number, open WhatsApp → <strong>Linked devices</strong> →{" "}
            <strong>Link a device</strong>, and scan this code. It changes every few seconds.
          </p>
          <QrSvg matrix={qr} />
        </div>
      ) : state === "connecting" ? (
        <p className="text-sm text-muted-foreground">QR scanned. Finishing the link…</p>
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
        Automated replies (AI, welcome, keywords, out-of-hours):{" "}
        <strong>{enabled ? "on" : "off"}</strong>. Your team can always reply from the inbox.
      </p>
      <SubmitButton variant="outline" pendingText="Saving…">
        {enabled ? "Turn automated replies off" : "Turn automated replies on"}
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
