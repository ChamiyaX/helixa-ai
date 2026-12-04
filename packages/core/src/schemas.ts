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

/** Minimum password policy; Supabase Auth enforces its own server-side settings as well. */
export const passwordSchema = z
  .string()
  .min(10, "Password must be at least 10 characters.")
  .max(128, "Password is too long.")
  .regex(/[a-z]/, "Include a lowercase letter.")
  .regex(/[A-Z]/, "Include an uppercase letter.")
  .regex(/[0-9]/, "Include a number.");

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
