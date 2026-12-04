/**
 * Validate a post-auth redirect target. Only same-origin relative paths are
 * allowed, which prevents open redirects (e.g. "//evil.com", "/\\evil.com",
 * "https://evil.com", "javascript:").
 */
export function safeRedirectPath(
  target: string | null | undefined,
  fallback = "/workspaces",
): string {
  if (!target || typeof target !== "string") return fallback;
  if (target.length > 512) return fallback;
  if (!target.startsWith("/")) return fallback;
  if (target.startsWith("//") || target.startsWith("/\\")) return fallback;
  // Reject control characters and backslashes anywhere (browsers normalise "\" to "/").
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(target)) return fallback;
  try {
    const url = new URL(target, "http://helixa.invalid");
    if (url.origin !== "http://helixa.invalid") return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}
