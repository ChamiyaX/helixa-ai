import { describe, expect, it } from "vitest";
import { replyDelayMs } from "./index";

describe("replyDelayMs", () => {
  it("keeps the default when nothing valid is set", () => {
    for (const v of [undefined, "", "abc", "-5", "1.5", "6000", "99999"]) {
      expect(replyDelayMs(v)).toBe(1000);
    }
  });
  it("accepts a whole number of milliseconds from 0 to 5000", () => {
    expect(replyDelayMs("0")).toBe(0);
    expect(replyDelayMs(" 400 ")).toBe(400);
    expect(replyDelayMs("5000")).toBe(5000);
  });
});
