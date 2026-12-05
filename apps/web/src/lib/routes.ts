/** Route roots that require a signed-in user (the root itself and everything below it). */
const PROTECTED_ROOTS = [
  "/t",
  "/workspaces",
  "/account",
  "/reset-password",
  "/mfa",
  "/admin",
] as const;

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_ROOTS.some((root) => pathname === root || pathname.startsWith(`${root}/`));
}

/** Request header the proxy sets to the requested pathname (server-side use only). */
export const REQUEST_PATH_HEADER = "x-helixa-path";
