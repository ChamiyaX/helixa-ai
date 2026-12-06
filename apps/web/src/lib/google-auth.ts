import "server-only";
import { parseGoogleAuthEnv } from "@helixa/config/env";

let enabled: boolean | undefined;

/** Whether "Continue with Google" is offered (AUTH_GOOGLE_ENABLED, off by default). */
export function googleSignInEnabled(): boolean {
  enabled ??= parseGoogleAuthEnv(process.env).AUTH_GOOGLE_ENABLED;
  return enabled;
}
