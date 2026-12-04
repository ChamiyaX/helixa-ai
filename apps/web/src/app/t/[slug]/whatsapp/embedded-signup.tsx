"use client";

/**
 * Meta Embedded Signup (v5) launcher for WhatsApp Business App coexistence.
 * Flow: server issues a single-use state → FB.login popup → the popup posts a
 * WA_EMBEDDED_SIGNUP session message (IDs) and FB.login returns a short-lived
 * code → both go to the server, which hands the code to the worker.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { completeEmbeddedSignupAction, startEmbeddedSignupAction } from "./actions";

type FbLoginResponse = { authResponse?: { code?: string } | null; status?: string };
type FbSdk = {
  init(opts: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(cb: (r: FbLoginResponse) => void, opts: Record<string, unknown>): void;
};
declare global {
  interface Window {
    FB?: FbSdk;
    fbAsyncInit?: () => void;
  }
}

type SessionInfo = { phoneNumberId: string; accountId: string; businessId?: string };

function loadSdk(appId: string, graphVersion: string): Promise<FbSdk> {
  if (window.FB) return Promise.resolve(window.FB);
  return new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version: graphVersion });
      resolve(window.FB!);
    };
    const script = document.createElement("script");
    script.src = "https://connect.facebook.net/en_US/sdk.js";
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onerror = () => reject(new Error("Could not load the Facebook SDK."));
    document.body.appendChild(script);
  });
}

function isFacebookOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return host === "facebook.com" || host.endsWith(".facebook.com");
  } catch {
    return false;
  }
}

export function EmbeddedSignupButton({ slug }: { slug: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    tone: "error" | "info" | "success";
    text: string;
  } | null>(null);
  const session = useRef<SessionInfo | null>(null);
  const outcome = useRef<"finished" | "cancelled" | "not_business_app" | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isFacebookOrigin(event.origin) || typeof event.data !== "string") return;
      let data: { type?: string; event?: string; data?: Record<string, unknown> };
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (data.type !== "WA_EMBEDDED_SIGNUP") return;
      if (data.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") {
        const d = data.data ?? {};
        const accounts = Array.isArray(d.messaging_account_ids) ? d.messaging_account_ids : [];
        // v5 returns messaging_account_ids; earlier versions returned waba_id.
        const accountId = String(accounts[0] ?? d.waba_id ?? "");
        session.current = {
          phoneNumberId: String(d.phone_number_id ?? ""),
          accountId,
          businessId: d.business_id ? String(d.business_id) : undefined,
        };
        outcome.current = "finished";
      } else if (data.event === "FINISH") {
        outcome.current = "not_business_app";
      } else if (data.event === "CANCEL") {
        outcome.current = "cancelled";
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const launch = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    session.current = null;
    outcome.current = null;
    try {
      const start = await startEmbeddedSignupAction(slug);
      if (!start.ok || !start.data) {
        setMessage({ tone: "error", text: start.ok ? "Could not start signup." : start.error });
        setBusy(false);
        return;
      }
      const launchData = start.data;
      const FB = await loadSdk(launchData.appId, launchData.graphVersion);
      FB.login(
        (response) => {
          void (async () => {
            const code = response.authResponse?.code;
            // The session message can arrive just after the login callback.
            for (
              let i = 0;
              i < 20 && !session.current && outcome.current !== "not_business_app";
              i++
            ) {
              await new Promise((r) => setTimeout(r, 150));
            }
            if (outcome.current === "not_business_app") {
              setMessage({
                tone: "error",
                text: "That number is not on the WhatsApp Business App. Helixa AI connects your existing WhatsApp Business App number (coexistence).",
              });
            } else if (!code || !session.current) {
              setMessage({
                tone: "info",
                text: "Signup was closed before it finished. You can try again any time.",
              });
            } else {
              const done = await completeEmbeddedSignupAction({
                slug,
                state: launchData.state,
                code,
                ...session.current,
              });
              setMessage(
                done.ok
                  ? { tone: "success", text: done.message ?? "Finishing the connection…" }
                  : { tone: "error", text: done.error },
              );
            }
            setBusy(false);
          })();
        },
        {
          config_id: launchData.configId,
          response_type: "code",
          override_default_response_type: true,
          extras: { version: launchData.embeddedSignupVersion },
        },
      );
    } catch {
      setMessage({
        tone: "error",
        text: "The WhatsApp signup window could not be opened. Check your pop-up blocker.",
      });
      setBusy(false);
    }
  }, [slug]);

  return (
    <div className="space-y-3">
      {message ? <Alert variant={message.tone}>{message.text}</Alert> : null}
      <Button onClick={launch} disabled={busy} aria-busy={busy}>
        {busy ? "Waiting for WhatsApp…" : "Connect WhatsApp Business App"}
      </Button>
    </div>
  );
}
