import { z } from "zod";
import { TENANT_ROLES } from "./rbac";

/** Slugs that would collide with app routes or look official. Mirrored in SQL. */
export const RESERVED_SLUGS = [
  "admin",
  "api",
  "app",
  "auth",
  "billing",
  "dashboard",
  "helixa",
  "help",
  "invite",
  "login",
  "new",
  "settings",
  "signin",
  "signup",
  "support",
  "system",
  "t",
  "www",
] as const;

/** 3–40 chars, lowercase letters/digits/hyphens, no leading/trailing hyphen. Mirrored in SQL. */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(SLUG_PATTERN, "Use 3–40 lowercase letters, numbers or hyphens.")
  .refine((s) => !(RESERVED_SLUGS as readonly string[]).includes(s), "This address is reserved.");

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(2, "Name must be at least 2 characters.")
  .max(80, "Name must be at most 80 characters.");

export const createWorkspaceSchema = z.object({
  name: workspaceNameSchema,
  slug: slugSchema,
});

export const emailSchema = z.email("Enter a valid email address.").trim().toLowerCase().max(254);

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * The password rules, in the order the sign-up form shows them while the
 * person types. One list for the form's checklist and the server's check.
 * Supabase Auth enforces its own settings as well (keep them the same).
 */
export const PASSWORD_RULES = [
  {
    id: "length",
    label: `At least ${PASSWORD_MIN_LENGTH} characters`,
    error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`,
    test: (p: string) => p.length >= PASSWORD_MIN_LENGTH,
  },
  {
    id: "lower",
    label: "A lowercase letter (a–z)",
    error: "Include a lowercase letter.",
    test: (p: string) => /[a-z]/.test(p),
  },
  {
    id: "upper",
    label: "An uppercase letter (A–Z)",
    error: "Include an uppercase letter.",
    test: (p: string) => /[A-Z]/.test(p),
  },
  {
    id: "number",
    label: "A number (0–9)",
    error: "Include a number.",
    test: (p: string) => /[0-9]/.test(p),
  },
] as const;

export const passwordSchema = z
  .string()
  .max(PASSWORD_MAX_LENGTH, "Password is too long.")
  .superRefine((p, ctx) => {
    const failed = PASSWORD_RULES.find((r) => !r.test(p));
    if (failed) ctx.addIssue({ code: "custom", message: failed.error });
  });

export const signUpSchema = z.object({
  displayName: z.string().trim().min(1, "Enter your name.").max(80),
  email: emailSchema,
  password: passwordSchema,
});

export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Enter your password.").max(128),
});

export const roleSchema = z.enum(TENANT_ROLES);

export const inviteSchema = z.object({
  email: emailSchema,
  role: roleSchema,
});

export const uuidSchema = z.uuid();

export const LANGUAGES = ["en", "si", "singlish"] as const;
export type Language = (typeof LANGUAGES)[number];
export const LANGUAGE_LABELS: Record<Language, string> = {
  en: "English",
  si: "Sinhala (සිංහල)",
  singlish: "Singlish",
};

/** IANA time zone name; the database re-validates against pg_timezone_names. */
export const timezoneSchema = z
  .string()
  .trim()
  .min(1, "Choose a time zone.")
  .max(64)
  .regex(/^[A-Za-z0-9_+\-/]+$/, "Choose a valid time zone.");

/** Mirrors public.update_tenant_settings. Checkbox values arrive as "on" or are absent. */
export const workspaceSettingsSchema = z.object({
  name: workspaceNameSchema,
  timezone: timezoneSchema,
  defaultLanguage: z.enum(LANGUAGES, "Choose a language."),
  echoHandover: z.boolean(),
});

export const profileSchema = z.object({
  displayName: z.string().trim().min(1, "Enter your name.").max(80, "Name is too long."),
  locale: z.enum(["en", "si"], "Choose a language."),
});

/** Audit log filter query (all optional). */
export const AUDIT_CATEGORIES = [
  "tenant",
  "settings",
  "invitation",
  "member",
  "ownership",
  "whatsapp",
  "conversation",
  "knowledge",
  "assistant",
  "automation",
  "followup",
  "contact",
  "lead",
  "store",
  "product",
  "inventory",
  "customer",
  "order",
  "support",
] as const;
export const auditFilterSchema = z.object({
  category: z.enum(AUDIT_CATEGORIES).optional().catch(undefined),
  actor: z.uuid().optional().catch(undefined),
  from: z.iso.date().optional().catch(undefined),
  to: z.iso.date().optional().catch(undefined),
  /** Keyset cursor: created_at plus id as a tie-breaker for rows written in one transaction. */
  before: z.iso.datetime({ offset: true }).optional().catch(undefined),
  beforeId: z.uuid().optional().catch(undefined),
});
export type AuditFilter = z.infer<typeof auditFilterSchema>;

/** Suggest a slug from a workspace name (user can edit it). */
export function suggestSlug(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return base.length >= 3 ? base : "";
}
