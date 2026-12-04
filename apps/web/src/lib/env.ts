import { parsePublicEnv } from "@helixa/config/env";

// NEXT_PUBLIC_* must be referenced literally so Next.js can inline them in client bundles.
export const publicEnv = parsePublicEnv({
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
});

export function appUrl(path = "/"): string {
  return new URL(path, publicEnv.NEXT_PUBLIC_APP_URL).toString();
}
