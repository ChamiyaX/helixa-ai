/**
 * Tenant role-based access control.
 *
 * This matrix is the application-side mirror of the SQL policies and RPC checks
 * in supabase/migrations. Any change here MUST be made there too; the pgTAP
 * suite (supabase/tests) and rbac.test.ts cover both sides.
 */
export const TENANT_ROLES = ["owner", "admin", "supervisor", "agent", "viewer"] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];

export const PERMISSIONS = [
  "tenant.read",
  "tenant.billing",
  "tenant.delete",
  /** Download all workspace data (owner only; mirrors public.request_data_export). */
  "tenant.export",
  /** Erase a customer's data on request (mirrors public.erase_contact). */
  "contacts.erase",
  "members.read",
  "members.manage",
  "invitations.manage",
  "settings.manage",
  "audit.read",
  "whatsapp.manage",
  "assistant.manage",
  "knowledge.manage",
  "automation.manage",
  "conversations.read",
  "conversations.reply",
  "conversations.assign",
  "conversations.resume_ai",
  /** Products, stock, delivery areas, store settings (mirrors app.commerce_require 'manage'). */
  "commerce.manage",
  /** Create and progress orders, record payments (mirrors app.commerce_require 'orders'). */
  "orders.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL = [...PERMISSIONS];

const MATRIX: Record<TenantRole, readonly Permission[]> = {
  owner: ALL,
  admin: ALL.filter(
    (p) => p !== "tenant.billing" && p !== "tenant.delete" && p !== "tenant.export",
  ),
  supervisor: [
    "tenant.read",
    "members.read",
    "knowledge.manage",
    "automation.manage",
    "conversations.read",
    "conversations.reply",
    "conversations.assign",
    "conversations.resume_ai",
    "orders.manage",
  ],
  agent: [
    "tenant.read",
    "members.read",
    "conversations.read",
    "conversations.reply",
    "orders.manage",
  ],
  viewer: ["tenant.read", "members.read", "conversations.read"],
};

export function isTenantRole(value: unknown): value is TenantRole {
  return typeof value === "string" && (TENANT_ROLES as readonly string[]).includes(value);
}

export function can(role: TenantRole | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return MATRIX[role].includes(permission);
}

export function permissionsFor(role: TenantRole): readonly Permission[] {
  return MATRIX[role];
}

/**
 * Roles an actor may grant to (or remove from) another member.
 * Mirrors public.update_member_role / public.create_invitation in SQL:
 * only owners manage owners; admins manage admin and below.
 */
export function assignableRoles(actor: TenantRole): readonly TenantRole[] {
  if (actor === "owner") return TENANT_ROLES;
  if (actor === "admin") return ["admin", "supervisor", "agent", "viewer"];
  return [];
}

export const ROLE_LABELS: Record<TenantRole, string> = {
  owner: "Owner",
  admin: "Admin",
  supervisor: "Supervisor",
  agent: "Agent",
  viewer: "Read-only",
};
