import { describe, expect, it } from "vitest";
import { emailOr } from "./brand";

describe("emailOr", () => {
  it("uses a real address from the environment", () => {
    expect(emailOr(" help@example.com ", "support@helacode.lk")).toBe("help@example.com");
  });
  it("falls back when the setting is empty or a placeholder", () => {
    for (const v of [undefined, "", "  ", "<support email eka>", "REPLACE", "a@b", "a b@c.lk"]) {
      expect(emailOr(v, "support@helacode.lk")).toBe("support@helacode.lk");
    }
  });
});
