import { describe, expect, it } from "vitest";
import { assignableRoles, can, isTenantRole, PERMISSIONS, TENANT_ROLES } from "./rbac";
import {
  auditFilterSchema,
  createWorkspaceSchema,
  passwordSchema,
  PASSWORD_RULES,
  profileSchema,
  slugSchema,
  suggestSlug,
  workspaceSettingsSchema,
} from "./schemas";
import { safeRedirectPath } from "./redirect";
import { safeErrorMessage } from "./errors";

describe("rbac", () => {
  it("owner has every permission", () => {
    for (const p of PERMISSIONS) expect(can("owner", p)).toBe(true);
  });

  it("only owner can manage billing or delete the tenant", () => {
    for (const role of TENANT_ROLES) {
      expect(can(role, "tenant.billing")).toBe(role === "owner");
      expect(can(role, "tenant.delete")).toBe(role === "owner");
      expect(can(role, "tenant.export")).toBe(role === "owner");
      expect(can(role, "contacts.erase")).toBe(role === "owner" || role === "admin");
    }
  });

  it("only owner and admin can manage members and invitations (mirrors SQL)", () => {
    for (const role of TENANT_ROLES) {
      const expected = role === "owner" || role === "admin";
      expect(can(role, "members.manage")).toBe(expected);
      expect(can(role, "invitations.manage")).toBe(expected);
      expect(can(role, "audit.read")).toBe(expected);
    }
  });

  it("only owner and admin manage the catalog; viewers cannot touch orders (mirrors SQL)", () => {
    for (const role of TENANT_ROLES) {
      expect(can(role, "commerce.manage")).toBe(role === "owner" || role === "admin");
      expect(can(role, "orders.manage")).toBe(role !== "viewer");
    }
  });

  it("agents can reply but not assign or resume AI; viewers cannot reply", () => {
    expect(can("agent", "conversations.reply")).toBe(true);
    expect(can("agent", "conversations.assign")).toBe(false);
    expect(can("agent", "conversations.resume_ai")).toBe(false);
    expect(can("viewer", "conversations.reply")).toBe(false);
    expect(can("viewer", "conversations.read")).toBe(true);
  });

  it("no role means no permission", () => {
    expect(can(null, "tenant.read")).toBe(false);
    expect(can(undefined, "tenant.read")).toBe(false);
  });

  it("only owners may assign the owner role", () => {
    expect(assignableRoles("owner")).toContain("owner");
    expect(assignableRoles("admin")).not.toContain("owner");
    expect(assignableRoles("supervisor")).toHaveLength(0);
    expect(assignableRoles("agent")).toHaveLength(0);
  });

  it("validates role strings", () => {
    expect(isTenantRole("agent")).toBe(true);
    expect(isTenantRole("superuser")).toBe(false);
    expect(isTenantRole(1)).toBe(false);
  });
});

describe("slug and workspace schemas", () => {
  it.each(["acme", "acme-lanka", "a1b", "x".repeat(40)])("accepts %s", (s) => {
    expect(slugSchema.safeParse(s).success).toBe(true);
  });

  it.each(["ab", "-acme", "acme-", "Acme Lanka", "acme_lanka", "x".repeat(41), "admin", "api"])(
    "rejects %s",
    (s) => {
      expect(slugSchema.safeParse(s).success).toBe(false);
    },
  );

  it("lowercases and trims slugs", () => {
    expect(slugSchema.parse("  ACME  ")).toBe("acme");
  });

  it("validates workspace creation input", () => {
    expect(createWorkspaceSchema.safeParse({ name: "Acme", slug: "acme" }).success).toBe(true);
    expect(createWorkspaceSchema.safeParse({ name: "A", slug: "acme" }).success).toBe(false);
  });

  it("suggests slugs from names", () => {
    expect(suggestSlug("Acme Lanka (Pvt) Ltd")).toBe("acme-lanka-pvt-ltd");
    expect(suggestSlug("Café Ōsaka")).toBe("cafe-osaka");
    expect(suggestSlug("!!")).toBe("");
  });

  it("enforces password policy: 8 characters, upper- and lowercase letters and a number", () => {
    expect(passwordSchema.safeParse("Short1A").success).toBe(false); // 7 characters
    expect(passwordSchema.safeParse("Abcdefg1").success).toBe(true); // exactly 8
    expect(passwordSchema.safeParse("alllowercase123").success).toBe(false);
    expect(passwordSchema.safeParse("ALLUPPERCASE123").success).toBe(false);
    expect(passwordSchema.safeParse("NoNumbersHere").success).toBe(false);
    expect(passwordSchema.safeParse("GoodPassword123").success).toBe(true);
    expect(passwordSchema.safeParse(`Aa1${"x".repeat(126)}`).success).toBe(false); // 129
    // The first rule not met is the message shown.
    expect(passwordSchema.safeParse("abc").error?.issues[0]?.message).toBe(
      "Password must be at least 8 characters.",
    );
    expect(passwordSchema.safeParse("abcdefgh").error?.issues[0]?.message).toBe(
      "Include an uppercase letter.",
    );
    expect(PASSWORD_RULES.map((r) => r.test("Abcdefg1"))).toEqual([true, true, true, true]);
  });
});

describe("safeRedirectPath", () => {
  it.each([
    ["/t/acme", "/t/acme"],
    ["/t/acme?tab=1#x", "/t/acme?tab=1#x"],
    ["//evil.com", "/workspaces"],
    ["/\\evil.com", "/workspaces"],
    ["https://evil.com", "/workspaces"],
    ["javascript:alert(1)", "/workspaces"],
    ["/ok\\..\\evil", "/workspaces"],
    ["/line\nbreak", "/workspaces"],
    ["", "/workspaces"],
    [null, "/workspaces"],
  ])("%s -> %s", (input, expected) => {
    expect(safeRedirectPath(input)).toBe(expected);
  });
});

describe("safeErrorMessage", () => {
  it("maps known codes and hides unknown ones", () => {
    expect(safeErrorMessage("HX003")).toMatch(/permission/);
    expect(safeErrorMessage("XX999")).toBe("Something went wrong. Please try again.");
    expect(safeErrorMessage(undefined)).toBe("Something went wrong. Please try again.");
  });
});

describe("phase 2 schemas", () => {
  it("validates workspace settings", () => {
    const ok = workspaceSettingsSchema.safeParse({
      name: "Acme",
      timezone: "Asia/Colombo",
      defaultLanguage: "si",
      echoHandover: true,
    });
    expect(ok.success).toBe(true);
    expect(
      workspaceSettingsSchema.safeParse({
        name: "Acme",
        timezone: "Asia/Colombo; drop table",
        defaultLanguage: "en",
        echoHandover: true,
      }).success,
    ).toBe(false);
    expect(
      workspaceSettingsSchema.safeParse({
        name: "Acme",
        timezone: "UTC",
        defaultLanguage: "fr",
        echoHandover: false,
      }).success,
    ).toBe(false);
  });

  it("validates profiles", () => {
    expect(profileSchema.safeParse({ displayName: "Amaya", locale: "si" }).success).toBe(true);
    expect(profileSchema.safeParse({ displayName: " ", locale: "en" }).success).toBe(false);
  });

  it("drops invalid audit filters instead of failing", () => {
    const parsed = auditFilterSchema.parse({
      category: "member",
      actor: "not-a-uuid",
      from: "2026-12-01",
      to: "garbage",
      before: "2026-12-04T10:00:00.123456+00:00",
      beforeId: "x",
    });
    expect(parsed).toEqual({
      category: "member",
      actor: undefined,
      from: "2026-12-01",
      to: undefined,
      before: "2026-12-04T10:00:00.123456+00:00",
      beforeId: undefined,
    });
    expect(auditFilterSchema.parse({ category: "drop" }).category).toBeUndefined();
  });

  it("maps the inactive-workspace error", () => {
    expect(safeErrorMessage("HX011")).toMatch(/not active/);
  });
});
