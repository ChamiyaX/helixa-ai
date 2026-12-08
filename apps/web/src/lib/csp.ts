/**
 * Build the Content-Security-Policy for a request. Scripts are allowed only
 * with the per-request nonce ('strict-dynamic' lets Next.js load its chunks).
 * Meta's Embedded Signup SDK origins are added only on pages that need them.
 */
export function buildCsp(
  nonce: string,
  opts: { isDev: boolean; supabaseUrl: string; facebookSdk?: boolean },
): string {
  const fb = opts.facebookSdk;
  const supabase = new URL(opts.supabaseUrl);
  const supabaseWs = `${supabase.protocol === "https:" ? "wss:" : "ws:"}//${supabase.host}`;

  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(opts.isDev ? ["'unsafe-eval'"] : []),
      ...(fb ? ["https://connect.facebook.net"] : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    // Product pictures are served from the public storage bucket.
    "img-src": [
      "'self'",
      "blob:",
      "data:",
      supabase.origin,
      ...(fb ? ["https://www.facebook.com"] : []),
    ],
    "font-src": ["'self'"],
    "connect-src": [
      "'self'",
      supabase.origin,
      supabaseWs,
      ...(opts.isDev ? ["ws:"] : []),
      ...(fb
        ? ["https://www.facebook.com", "https://graph.facebook.com", "https://connect.facebook.net"]
        : []),
    ],
    "frame-src": fb ? ["https://www.facebook.com", "https://web.facebook.com"] : ["'none'"],
    "frame-ancestors": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "object-src": ["'none'"],
  };

  const policy = Object.entries(directives)
    .map(([k, v]) => `${k} ${v.join(" ")}`)
    .join("; ");
  return opts.isDev ? policy : `${policy}; upgrade-insecure-requests`;
}

export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
